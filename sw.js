// Offline und bei hängendem Netz aus dem Zwischenspeicher, sonst aus dem Netz (damit Updates ankommen)
const V = '1.0-2912', C = 'karten-v' + V, WAIT = 3000;
// V bei jeder Änderung hochzählen, auch in index.html. ?v= sorgt dafür, dass nie Dateien aus zwei Versionen gemischt werden
const OWN = ['./', 'index.html', `lib.js?v=${V}`, `app.js?v=${V}`, 'manifest.json', 'icon.png'];
const MATHJAX = 'https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-svg.js';
self.addEventListener('install', e => e.waitUntil(caches.open(C).then(async c => {
  await c.addAll(OWN.map(f => new Request(f, { cache: 'reload' })));  // nur vollständig, sonst bleibt die alte Version
  await c.add(MATHJAX).catch(() => {});
})));
// alte Versionen aufräumen, sonst sammelt sich bei jedem Update ein weiterer Zwischenspeicher an
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(keys =>
  Promise.all(keys.filter(k => k.startsWith('karten-') && k !== C).map(k => caches.delete(k))))));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || !e.request.url.startsWith('http')) return;
  const net = fetch(e.request, { cache: 'no-cache' }).then(r => {
    // Fehlerseiten nicht speichern (opaque = MathJax von der anderen Adresse)
    if (r.ok || r.type === 'opaque') { const copy = r.clone(); caches.open(C).then(c => c.put(e.request, copy)); }
    return r;
  });
  const late = new Promise(ok => setTimeout(ok, WAIT)).then(() => caches.match(e.request)).then(hit => hit || net);
  e.respondWith(Promise.race([net, late]).catch(() => caches.match(e.request)));
});
