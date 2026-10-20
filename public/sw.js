// Service worker : recoit les notifications push meme application fermee.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch { d = { titre: 'Alerte stock', corps: event.data?.text() }; }
  const titre = d.titre || 'Alerte stock';
  event.waitUntil((async () => {
    // Si l'application est ouverte, elle joue elle-meme le bip (son d'alerte) ; la notification reste obligatoire (userVisibleOnly).
    for (const c of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) c.postMessage({ type: 'alerte-push', silencieux: !!d.silencieux });
    await self.registration.showNotification(titre, {
      body: d.corps || '',
      tag: d.tag || 'alerte',
      renotify: true,              // rejoue le son/vibration meme si une notification de meme tag existe
      requireInteraction: d.tag !== 'test', // une alerte critique reste affichee jusqu'a action
      silent: !!d.silencieux,      // son desactive par l'utilisateur
      vibrate: [250, 100, 250, 100, 400],
      icon: '/icon-192.png', badge: '/icon-192.png',
      data: { url: d.url || '/' },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/', self.location.origin).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of wins) { if ('focus' in c) { await c.focus(); if ('navigate' in c) await c.navigate(url).catch(() => {}); return; } }
    await self.clients.openWindow(url);
  })());
});
