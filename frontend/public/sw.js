const shellCache = 'krikbuzz-shell-v2';
const shellLocation = '/';

async function saveShell(response) {
  if (!response.ok) return;
  const markup = await response.clone().text();
  const assets = [...new Set(markup.match(/\/assets\/[\w.-]+\.(?:js|css)(?=["'])/g) || [])];
  if (!assets.length) return; // The production build has immutable asset names.
  const cache = await caches.open(shellCache);
  await Promise.all(assets.map(async asset => {
    if (!await cache.match(asset, { ignoreVary: true })) await cache.add(asset);
  }));
  await cache.put(shellLocation, response);
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    await saveShell(await fetch(shellLocation));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil(Promise.all([
    self.clients.claim(),
    caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('krikbuzz-shell-') && key !== shellCache)
      .map(key => caches.delete(key))))
  ]));
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin ||
      url.pathname.startsWith('/api/') || event.request.headers.has('authorization')) return;
  if (event.request.mode === 'navigate' && url.pathname === '/') {
    event.respondWith((async () => {
      try {
        const response = await fetch(event.request);
        await saveShell(response.clone()).catch(() => {});
        return response;
      } catch {
        const cached = await caches.match(shellLocation, { cacheName: shellCache });
        if (!cached) return Response.error();
        if (url.searchParams.get('offline') === '1') return cached;
        url.searchParams.set('offline', '1');
        return Response.redirect(url.href, 302);
      }
    })());
  } else if (/^\/assets\/[\w.-]+\.(?:js|css)$/.test(url.pathname)) {
    // Immutable same-origin build assets are identical for navigation and module requests.
    event.respondWith(caches.match(event.request, { cacheName: shellCache, ignoreVary: true })
      .then(cached => cached || fetch(event.request)));
  }
});

self.addEventListener('push', event => {
  let data;
  try {
    data = event.data?.json();
  } catch {
    return;
  }
  if (!data || typeof data.title !== 'string' || typeof data.body !== 'string' ||
      typeof data.matchId !== 'string' || !Number.isSafeInteger(data.seq)) return;
  const shown = self.registration.showNotification(data.title, {
    body: data.body,
    tag: `krikbuzz-${data.receipt ? 'test' : 'wicket'}-${data.matchId}-${data.seq}`,
    data: { matchId: data.matchId },
    icon: '/app-icon-192.png'
  });
  event.waitUntil(data.receipt ? shown.then(() => confirmTest(data.receipt)) : shown);
});

async function confirmTest(receipt) {
  const response = await fetch('/api/push/receipt', {
    method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ receipt })
  });
  if (!response.ok) return;
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of windows) client.postMessage({ type: 'wicket-test-confirmed' });
}

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const matchId = event.notification.data?.matchId || 'demo';
  const url = new URL('/', self.location.origin);
  url.searchParams.set('match', matchId);
  url.hash = 'score';
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const sameMatch = windows.find(window => {
      try {
        const current = new URL(window.url);
        return current.origin === self.location.origin && current.pathname === '/' &&
          (current.searchParams.get('match') || 'demo') === matchId;
      } catch {
        return false;
      }
    });
    if (sameMatch) return sameMatch.focus();
    return self.clients.openWindow(url.href);
  })());
});
