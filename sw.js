// Offline: erst Netz (damit Updates ankommen), sonst Zwischenspeicher
const C = 'karten-v0.28';
const FILES = ['./', 'index.html', 'lib.js', 'app.js', 'manifest.json', 'icon.png', 'https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-svg.js'];
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(c => Promise.allSettled(FILES.map(f => c.add(f))))));
// alte Versionen aufräumen, sonst sammelt sich bei jedem Update ein weiterer Zwischenspeicher an
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys =>
  Promise.all(keys.filter(k => k.startsWith('karten-') && k !== C).map(k => caches.delete(k))))));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith('http')) return;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => {
    // Fehlerseiten nicht speichern (opaque = MathJax von der anderen Adresse)
    if (r.ok || r.type === 'opaque') { const copy = r.clone(); caches.open(C).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request)));
});
