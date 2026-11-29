import Razorpay from 'razorpay';
import { initializeApp, getApps, cert } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

// Firebase Admin Init
if (!getApps().length) {
  try {
    const serviceAccountStr = process.env.FIREBASE_SERVICE_ACCOUNT || "{}";
    let serviceAccount;
    try { serviceAccount = JSON.parse(serviceAccountStr); }
    catch (e) { serviceAccount = JSON.parse(Buffer.from(serviceAccountStr, "base64").toString("utf8")); }
    if (serviceAccount.private_key) serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, "\n");
    initializeApp({ credential: cert(serviceAccount) });
  } catch (error) { console.error("❌ Firebase Admin Init Failed:", error); }
}
let db;
try { db = getFirestore(); } catch (e) { console.error("❌ Firestore init failed:", e); }

function jsonResponse(statusCode, payload) {
  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
    },
    body: JSON.stringify(payload),
  };
}

export async function handler(event) {
  if (event.httpMethod === 'OPTIONS') return jsonResponse(200, {});
  if (event.httpMethod !== 'POST') return jsonResponse(405, { error: 'Method Not Allowed' });

  try {
    if (!db) return jsonResponse(500, { error: "Database not connected" });

    const body = event.isBase64Encoded
      ? Buffer.from(event.body || '', 'base64').toString('utf8')
      : event.body || '';

    const { amount, currency, userId, packageName, itemType, items, itemTitle, deliveryDetails } = JSON.parse(body || '{}');
    const numericAmount = Number(amount);

    if (!amount || Number.isNaN(numericAmount) || numericAmount <= 0) {
      return jsonResponse(400, { error: 'Valid amount is required' });
    }
    if (!userId) {
      return jsonResponse(400, { error: 'userId is required for payment tracking' });
    }

    const normalizedType = String(itemType || '').trim().toLowerCase();
    const resolvedType =
      normalizedType === 'package' || normalizedType === 'subscription' || Boolean(packageName)
        ? 'package'
        : 'product';

    const notes = { userId, itemType: resolvedType };

    if (resolvedType === 'package') {
      notes.packageName = packageName || 'Annual Repair Package';
    } else {
      const resolvedItems = items || itemTitle;
      if (resolvedItems) {
        notes.items = typeof resolvedItems === 'string' ? resolvedItems : JSON.stringify(resolvedItems);
      }
    }

    const razorpay = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: process.env.RAZORPAY_KEY_SECRET,
    });

    const options = {
      amount: Math.round(numericAmount * 100),
      currency: currency || 'INR',
      receipt: `receipt_${Date.now()}`,
      notes,
    };

    const order = await razorpay.orders.create(options);

    // ✅ Pending order सेव करें (वेबहुक के लिए)
    const pendingRef = db.collection('pending_orders').doc(order.id);
    await pendingRef.set({
      userId,
      items: items || itemTitle || [],
      deliveryDetails: deliveryDetails || {},
      amount: numericAmount,
      itemType: resolvedType,
      packageName: notes.packageName || null,
      status: 'pending',
      createdAt: new Date().toISOString()
    });

    return jsonResponse(200, {
      id: order.id,
      amount: order.amount,
      currency: order.currency,
    });
  } catch (error) {
    console.error('❌ Razorpay order creation failed:', error);
    return jsonResponse(500, { error: error.message || 'Order creation failed' });
  }
}