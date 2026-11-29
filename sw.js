// sw.js - Advanced Service Worker for MD Enterprise
const CACHE_NAME = 'md-enterprise-v3';
const urlsToCache = [
  '/',
  '/index.html',
  '/about.html',
  '/gallery.html',
  '/store.html',
  '/services.html',
  '/packages.html',
  '/cart.html',
  '/login.html',
  '/account.html',
  '/privacy.html',
  '/refund.html',
  '/terms.html',
  '/desktop.css',
  '/mobile.css',
  '/auth-global.js',
  '/images/maurya_logo.png',
  '/images/icon-192.png',
  '/images/icon-512.png'
];

// 1. Install Event: Cache all core assets
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => {
        console.log('Opened cache');
        return cache.addAll(urlsToCache);
      })
  );
  // Force the waiting service worker to become the active service worker.
  self.skipWaiting();
});

// 2. Activate Event: Clean up old caches
self.addEventListener('activate', event => {
  const cacheWhitelist = [CACHE_NAME];
  event.waitUntil(
    caches.keys().then(cacheNames => {
      return Promise.all(
        cacheNames.map(cacheName => {
          if (cacheWhitelist.indexOf(cacheName) === -1) {
            return caches.delete(cacheName);
          }
        })
      );
    })
  );
  // Ensure that the new service worker takes control immediately.
  self.clients.claim();
});

// 3. Fetch Event: Serve from cache first, then network (Cache-First Strategy for static assets)
self.addEventListener('fetch', event => {
  // Do not intercept API calls (Razorpay, Firebase, etc.) or non-GET requests
  if (event.request.method !== 'GET' || event.request.url.includes('/api/') || event.request.url.includes('firebase')) {
    return;
  }

  event.respondWith(
    caches.match(event.request)
      .then(response => {
        // Cache hit - return response
        if (response) {
          return response;
        }

        // Not in cache - fetch from network
        return fetch(event.request).then(
          function (networkResponse) {
            // Check if we received a valid response
            if (!networkResponse || networkResponse.status !== 200 || networkResponse.type !== 'basic') {
              return networkResponse;
            }

            // IMPORTANT: Clone the response. A response is a stream
            // and because we want the browser to consume the response
            // as well as the cache consuming the response, we need
            // to clone it so we have two streams.
            var responseToCache = networkResponse.clone();

            caches.open(CACHE_NAME)
              .then(function (cache) {
                cache.put(event.request, responseToCache);
              });

            return networkResponse;
          }
        ).catch(() => {
          // If network fails and no cache, you could optionally return an offline page here
          // return caches.match('/offline.html');
        });
      })
  );
});