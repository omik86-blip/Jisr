// عامل الخدمة: يحفظ ملفات التطبيق للعمل دون إنترنت. البيانات نفسها في IndexedDB.
const CACHE = 'jisr-app-202611281700';
const FILES = ['./', 'index.html', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.indexOf('jisr-') === 0 && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // طلبات الخادم لا تُخزَّن
  // الصفحة: الشبكة أولاً (لتصل التحديثات)، ثم النسخة المحفوظة عند انقطاع الإنترنت
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).then((r) => { const cp = r.clone(); caches.open(CACHE).then((c) => c.put('index.html', cp)); return r; })
      .catch(() => caches.match('index.html')));
    return;
  }
  e.respondWith(caches.match(e.request).then((hit) => hit || fetch(e.request)));
});

// ============ إشعارات الجوال ============
// يصل إشعار فارغ من خادم القسم، فيجلب عامل الخدمة الرسائل من «صندوق» هذا الجهاز ويعرضها.
async function pushMessages() {
  let msgs = [];
  try {
    const sub = await self.registration.pushManager.getSubscription();
    const hit = await (await caches.open('hbkh-push')).match('/__push-cfg');
    const cfg = hit ? await hit.json() : { servers: [] };
    for (const url of cfg.servers || []) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const r = await fetch(url, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'pushInbox', endpoint: sub && sub.endpoint }) });
          const j = await r.json();
          if (j.ok && j.messages) msgs = msgs.concat(j.messages);
          break;
        } catch (e) { await new Promise((res) => setTimeout(res, 1000 + Math.random() * 3000)); } // ازدحام: محاولة ثانية بعد ثوانٍ
      }
    }
  } catch (e) { /* لا شيء */ }
  return msgs;
}
self.addEventListener('push', (e) => {
  e.waitUntil(pushMessages().then((msgs) => {
    if (!msgs.length) msgs = [{ title: 'متابعة الحلقات', body: 'لديك تحديث جديد، افتح التطبيق للاطلاع.', url: '' }];
    const show = msgs.length > 3 ? [{ title: 'متابعة الحلقات (' + msgs.length + ')', body: msgs.map((m) => '• ' + m.title + ': ' + String(m.body).split('\n')[0]).join('\n'), url: msgs[0].url }] : msgs;
    return Promise.all(show.map((m, i) => self.registration.showNotification(m.title, {
      body: m.body, icon: 'icon-192.png', badge: 'icon-192.png', dir: 'rtl', lang: 'ar', tag: 'hbkh-' + Date.now() + '-' + i, data: { url: m.url || '' }
    })));
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL('./' + ((e.notification.data && e.notification.data.url) || ''), self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) { if ('focus' in c) { if ('navigate' in c) c.navigate(url).catch(() => {}); return c.focus(); } }
    return self.clients.openWindow(url);
  }));
});
