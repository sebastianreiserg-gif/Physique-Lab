const CACHE_NAME = 'physique-lab-v231';
const ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './workout.css',
  './foodlog.css',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Cache-first for everything. For anything not already cached (like the Excel-parsing library,
// loaded from a CDN), fetch over the network and also store a copy on success — so external
// resources become available offline too, after their first successful load.
self.addEventListener('fetch', event => {
  event.respondWith(
    caches.match(event.request).then(cached => {
      if (cached) return cached;
      return fetch(event.request).then(response => {
        if (response && response.status === 200) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy)).catch(() => {});
        }
        return response;
      }).catch(() => cached);
    })
  );
});

// ---- Live workout notification: current set, and the rest countdown. One notification (one tag), updated in place.
const LIVE_TAG = 'physique-lab-rest-timer';
let live = null, run = 0, mutedRest = null;
const clock = ms => { const s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const wait = ms => new Promise(r => setTimeout(r, ms));
const shown = async () => (await self.registration.getNotifications({ tag: LIVE_TAG }))[0];

function show(title, body, extra) {
  return self.registration.showNotification(title, { body, tag: LIVE_TAG, icon: 'icon-192.png', badge: 'icon-192.png', silent: true, ...extra });
}
function showSet(s) { return show(s.name, s.line, { data: { live: s } }); }
function showRest(s) {
  if (mutedRest === s.restEnd) return; // swiped away: stay quiet until the rest is over
  const until = new Date(s.restEnd).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  return show('Rest ' + clock(s.restEnd - Date.now()), 'Next: ' + s.name + (s.line ? '\n' + s.line : '') + '\nEnds at ' + until,
    { data: { live: s }, actions: [{ action: 'skip', title: 'Skip rest' }, { action: 'add', title: '+30 sec' }] });
}
async function showOver(s, id) {
  const n = await shown();
  if (n && n.data && n.data.over === id) return; // already announced
  return show('Rest over: ' + s.name, s.line, { data: { live: { ...s, restEnd: null }, over: id }, silent: false, renotify: true, vibrate: [200, 100, 200] });
}
async function countdown(s) {
  const me = ++run, stop = Date.now() + 240000; // browsers end a worker's task after 5 minutes; the page starts a new one
  live = s;
  while (me === run && Date.now() < stop) {
    const left = s.restEnd - Date.now();
    if (left <= 0) { live = { ...s, restEnd: null }; await showOver(s, s.restEnd); return; }
    await showRest(s);
    const step = left > 15000 ? (left % 15000 || 15000) : left > 5000 ? left % 5000 || 5000 : left;
    await wait(Math.min(Math.max(step, 250), left));
  }
}
async function onLive(m) {
  if (m.clear) { run++; live = null; (await self.registration.getNotifications({ tag: LIVE_TAG })).forEach(n => n.close()); return; }
  if (m.over) { const n = await shown(), s = live || (n && n.data && n.data.live); run++; if (s) { live = { ...s, restEnd: null }; await showOver(s, m.over); } return; }
  const same = live && live.name === m.name && live.line === m.line && live.restEnd === m.restEnd;
  if (m.restEnd) { mutedRest = same ? mutedRest : null; await countdown(m); return; }
  const n = await shown();
  if (n && n.data && n.data.live && !n.data.live.restEnd && n.data.live.name === m.name && n.data.live.line === m.line) { run++; live = m; return; } // nothing new to say
  run++; live = m; await showSet(m);
}
self.addEventListener('message', e => { if (e.data && e.data.live) e.waitUntil(onLive(e.data.live)); });

self.addEventListener('notificationclose', e => { const s = e.notification.data && e.notification.data.live; if (s && s.restEnd) mutedRest = s.restEnd; });
self.addEventListener('notificationclick', e => {
  const s = e.notification.data && e.notification.data.live;
  e.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true }), tell = m => pages.forEach(p => p.postMessage(m));
    if (s && s.restEnd && e.action === 'skip') { run++; live = { ...s, restEnd: null }; tell({ liveAction: 'skip', restEnd: s.restEnd }); await showSet(live); return; }
    if (s && s.restEnd && e.action === 'add') { const next = { ...s, restEnd: Math.max(s.restEnd, Date.now()) + 30000 }; tell({ liveAction: 'add', restEnd: next.restEnd }); await countdown(next); return; }
    e.notification.close();
    if (pages.length) { await pages[0].focus(); tell({ liveAction: 'open' }); } else await self.clients.openWindow('./index.html?jump=live');
  })());
});
