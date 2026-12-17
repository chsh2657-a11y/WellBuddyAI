/* WellBuddy 웹 푸시: 결재 요청·승인·반려 알림을 띄우고, 누르면 그 화면을 연다 */
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: event.data ? event.data.text() : 'WellBuddy' };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'WellBuddy', {
      body: data.body || '',
      data: { link: data.link || '/' },
      tag: data.link || undefined,
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = (event.notification.data && event.notification.data.link) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      for (const w of windows) {
        if ('focus' in w) {
          w.navigate(link);
          return w.focus();
        }
      }
      return self.clients.openWindow(link);
    }),
  );
});
