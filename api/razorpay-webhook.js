import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getFirestore, FieldValue } from "firebase-admin/firestore";
import Razorpay from "razorpay";

// 1. Firebase Admin SDK Initialization
if (!getApps().length) {
  try {
    const serviceAccountStr = process.env.FIREBASE_SERVICE_ACCOUNT || "{}";
    let serviceAccount;
    try {
      serviceAccount = JSON.parse(serviceAccountStr);
    } catch (e) {
      serviceAccount = JSON.parse(Buffer.from(serviceAccountStr, "base64").toString("utf8"));
    }
    if (serviceAccount.private_key) {
      serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, "\n");
    }
    initializeApp({ credential: cert(serviceAccount) });
    console.log("✅ Firebase Admin Initialized");
  } catch (error) {
    console.error("❌ Firebase Admin Init Failed:", error);
  }
}

let db;
try { db = getFirestore(); } catch (e) { console.error("❌ Firestore init failed:", e); }

// 2. Package Config Helper
function getPackageConfig(planName) {
  const name = String(planName || "").toLowerCase();
  if (name.includes("long-term peace") || name.includes("2 years") || name.includes("2999")) {
    return { days: 730, visits: "16/16" };
  }
  if (name.includes("super protective") || name.includes("1999")) {
    return { days: 365, visits: "12/12" };
  }
  if (name.includes("family guard") || name.includes("999")) {
    return { days: 365, visits: "5/5" };
  }
  return { days: 365, visits: "3/3" };
}

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  };
}

export async function handler(event) {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: "Method Not Allowed" };
  }

  try {
    if (!db) return jsonResponse(500, { error: "Database not connected" });

    const headers = event.headers || {};
    const signature = headers["x-razorpay-signature"] || headers["X-Razorpay-Signature"];
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

    if (!signature || !webhookSecret) {
      return jsonResponse(400, { error: "Missing signature or secret" });
    }

    const rawBody = event.isBase64Encoded
      ? Buffer.from(event.body || "", "base64").toString("utf8")
      : event.body || "";

    const isValidSignature = Razorpay.validateWebhookSignature(rawBody, signature, webhookSecret);
    if (!isValidSignature) {
      console.error("❌ Invalid webhook signature");
      return jsonResponse(400, { error: "Invalid signature" });
    }

    console.log("✅ Signature verified");
    const eventData = JSON.parse(rawBody);

    const isPaymentEvent = eventData.event === "payment.captured" || eventData.event === "order.paid";
    if (!isPaymentEvent) {
      return jsonResponse(200, { status: "Ignored: not a payment event" });
    }

    let payment = {};
    if (eventData.event === "payment.captured") {
      payment = eventData.payload?.payment?.entity || {};
    } else if (eventData.event === "order.paid") {
      payment = eventData.payload?.payment?.entity || eventData.payload?.order?.entity || {};
    }

    const paymentId = payment.id;
    const orderId = payment.order_id;
    if (!paymentId || !orderId) {
      console.warn("⚠️ Missing paymentId or orderId");
      return jsonResponse(200, { status: "Ignored: missing data" });
    }

    // ✅ pending_orders से डेटा लाएं
    const pendingRef = db.collection("pending_orders").doc(orderId);
    const pendingDoc = await pendingRef.get();
    if (!pendingDoc.exists) {
      console.warn("⚠️ No pending order found for orderId:", orderId);
      return jsonResponse(200, { status: "Ignored: no pending order" });
    }

    const pendingData = pendingDoc.data();
    const userId = pendingData.userId;
    const itemType = pendingData.itemType || "product";
    const amountRupees = Number(pendingData.amount || 0);

    if (!userId) {
      return jsonResponse(200, { status: "Ignored: missing userId" });
    }

    const userRef = db.collection("users").doc(userId);

    if (itemType === "package") {
      const subRef = db.collection("subscriptions").doc(paymentId);
      const existingSub = await subRef.get();
      if (existingSub.exists) return jsonResponse(200, { status: "Already recorded" });

      const planName = pendingData.packageName || "Annual Repair Package";
      const pkgCfg = getPackageConfig(planName);
      const expiryDate = new Date(Date.now() + pkgCfg.days * 24 * 60 * 60 * 1000).toISOString();

      await subRef.set({
        userId,
        planName,
        price: amountRupees,
        paymentId,
        orderId,
        remainingVisits: pkgCfg.visits,
        expiryDate,
        status: "Active",
        createdAt: FieldValue.serverTimestamp(),
      });

      await userRef.set(
        { isPremium: true, activePlan: planName, planExpiry: expiryDate },
        { merge: true }
      );
      console.log("✅ Subscription saved:", paymentId);
    } else {
      const orderRef = db.collection("orders").doc(paymentId);
      const existingOrder = await orderRef.get();
      if (existingOrder.exists) return jsonResponse(200, { status: "Already recorded" });

      await orderRef.set({
        paymentId,
        orderId,
        userId,
        totalAmount: amountRupees,
        itemType: "product",
        items: pendingData.items || "Hardware Items",
        deliveryDetails: pendingData.deliveryDetails || {},
        status: "Processing",
        delivered: false,
        createdAt: FieldValue.serverTimestamp(),
      });
      console.log("✅ Order saved:", paymentId);
    }

    // Pending ऑर्डर हटाएं
    await pendingRef.delete();

    return jsonResponse(200, { status: "ok" });
  } catch (err) {
    console.error("❌ Webhook error:", err);
    return jsonResponse(500, { error: "Webhook processing failed" });
  }
}