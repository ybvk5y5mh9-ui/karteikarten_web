const app = document.getElementById('app');
let db, cards = [], media = new Map(), urls = new Map(), queue = [], selected = null;

const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
function write(store, items) {
  return new Promise((ok, no) => {
    const t = db.transaction(store, 'readwrite');
    items.forEach(i => t.objectStore(store).put(i));
    t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error);
  });
}
const readAll = s => req(db.transaction(s).objectStore(s).getAll());
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function load() {
  cards = await readAll('cards');
  media = new Map((await readAll('media')).map(m => [m.name, m]));
  urls.forEach(u => URL.revokeObjectURL(u)); urls.clear();
}

// Kartentext aus fremden Dateien: nur harmlose Elemente behalten
function clean(html) {
  const doc = new DOMParser().parseFromString(html.replace(/\[sound:[^\]]*\]/g, ''), 'text/html');
  doc.querySelectorAll('script,style,iframe,object,embed,link,meta,form,base,svg,math,video,audio,source').forEach(e => e.remove());
  doc.body.querySelectorAll('*').forEach(el => {
    [...el.attributes].forEach(a => { if (!['src', 'class', 'style', 'alt', 'colspan', 'rowspan', 'id'].includes(a.name)) el.removeAttribute(a.name); });
    if (/url\s*\(/i.test(el.getAttribute('style') || '')) el.removeAttribute('style');
    const src = el.getAttribute('src');
    if (src === null) return;
    let name = src; try { name = decodeURIComponent(src); } catch {}
    const m = media.get(name) || media.get(src);
    if (!m) return el.removeAttribute('src');
    if (!urls.has(m.name)) urls.set(m.name, URL.createObjectURL(new Blob([m.data], { type: m.type })));
    el.setAttribute('src', urls.get(m.name));
  });
  return doc.body.innerHTML.replace(/\[\$\$\]([\s\S]*?)\[\/\$\$\]/g, '\\[$1\\]').replace(/\[\$\]([\s\S]*?)\[\/\$\]/g, '\\($1\\)');
}
const typeset = () => window.MathJax?.typesetPromise?.();

// Eigene Eingabe: $…$ und $$…$$ in die MathJax-Klammern umwandeln
const toHtml = text => esc(text)
  .replace(/\$\$([\s\S]+?)\$\$/g, (_, m) => `\\[${m}\\]`)
  .replace(/\$([^$\n]+?)\$/g, (_, m) => `\\(${m}\\)`)
  .replace(/\n/g, '<br>');

// Einfüge-Knöpfe; | markiert die Cursorposition
const SNIPPETS = [['$ $', '$|$'], ['Bruch', '\\frac{|}{}'], ['Wurzel', '\\sqrt{|}'], ['Hoch', '^{|}'], ['Index', '_{|}'],
  ['Vektor', '\\vec{|}'], ['·', '\\cdot '], ['Ω', '\\Omega '], ['α', '\\alpha '], ['∑', '\\sum_{|}^{}'], ['∫', '\\int_{|}^{}']];
function insert(el, snippet) {
  const a = el.selectionStart, z = el.selectionEnd, sel = el.value.slice(a, z);
  const [pre, post = ''] = snippet.split('|');
  el.setRangeText(pre + sel + post, a, z, 'end');
  const pos = a + pre.length + sel.length + (snippet.includes('|') ? 0 : post.length);
  el.focus(); el.setSelectionRange(pos, pos);
  el.dispatchEvent(new Event('input'));
}

// Einstellungen (pro Gerät)
const DEFAULTS = { theme: 'system', perDay: 20, size: 17, why: true };
let cfg = { ...DEFAULTS };
try { cfg = { ...cfg, ...JSON.parse(localStorage.getItem('cfg')) }; } catch {}
function applyCfg() {
  document.documentElement.style.colorScheme = cfg.theme === 'system' ? 'light dark' : cfg.theme;
  document.body.style.fontSize = cfg.size + 'px';
}

// Stapelnamen haben die Form „Fach::Thema“ (wie in Anki)
const subject = deck => deck.split('::')[0];
const topic = deck => deck.split('::').slice(1).join(' · ') || 'Allgemein';

// Begrenzte Zahl neuer Karten pro Tag, damit sich die Wiederholungen nicht stauen
const today = () => new Date().toDateString();
function dueCards() {
  const due = cards.filter(c => selected.has(c.deck) && (c.due || 0) <= Date.now());
  const left = Math.max(0, cfg.perDay - cards.filter(c => c.first === today()).length);
  return [...due.filter(c => c.s), ...due.filter(c => !c.s).slice(0, left)];
}

function home(msg = '') {
  const decks = [...new Set(cards.map(c => c.deck))].sort();
  if (!selected) selected = new Set(decks);
  const due = dueCards().length;
  const last = +localStorage.getItem('backup') || 0;
  const age = last ? Math.floor((Date.now() - last) / DAY) : null;
  const count = list => cards.filter(c => list.includes(c.deck)).length;
  const subjects = [...new Set(decks.map(subject))];
  app.innerHTML = `<h1>Karten</h1>${msg ? `<p><b>${esc(msg)}</b></p>` : ''}
  ${subjects.map((s, k) => {
    const list = decks.filter(d => subject(d) === s);
    return `<div class="fach"><label><input type="checkbox" data-s="${k}" ${list.every(d => selected.has(d)) ? 'checked' : ''}><b>${esc(s)}</b> <small>(${count(list)})</small></label>
    ${list.map(d => `<label class="thema"><input type="checkbox" data-i="${decks.indexOf(d)}" ${selected.has(d) ? 'checked' : ''}>${esc(topic(d))} <small>(${count([d])})</small></label>`).join('')}</div>`;
  }).join('') || '<p>Noch keine Karten.</p>'}
  <button class="primary" id="go" ${due ? '' : 'disabled'}>Lernen: ${due} fällig</button>
  <label class="btn">Anki-Datei importieren<input type="file" id="imp" accept=".apkg,.zip" hidden></label>
  <button id="add">Eigene Karte schreiben</button>
  <button id="opts">Einstellungen</button>`;
  app.querySelectorAll('[data-i]').forEach(box => box.onchange = () => { box.checked ? selected.add(decks[box.dataset.i]) : selected.delete(decks[box.dataset.i]); home(); });
  app.querySelectorAll('[data-s]').forEach(box => box.onchange = () => {
    decks.filter(d => subject(d) === subjects[box.dataset.s]).forEach(d => box.checked ? selected.add(d) : selected.delete(d)); home();
  });
  go.onclick = start; add.onclick = () => form(); opts.onclick = () => settings();
  imp.onchange = () => imp.files[0] && importFile(imp.files[0]);
}

function settings(msg = '') {
  const decks = [...new Set(cards.map(c => c.deck))].sort();
  const last = +localStorage.getItem('backup') || 0;
  const select = (id, label, options) => `<label class="opt">${label}<select id="${id}">${options.map(([v, n]) => `<option value="${v}" ${String(cfg[id]) === String(v) ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`;
  app.innerHTML = `<h2>Einstellungen</h2>${msg ? `<p><b>${esc(msg)}</b></p>` : ''}
  ${select('theme', 'Darstellung', [['system', 'Wie System'], ['light', 'Hell'], ['dark', 'Dunkel']])}
  ${select('size', 'Schriftgröße', [[15, 'Klein'], [17, 'Normal'], [20, 'Groß'], [23, 'Sehr groß']])}
  ${select('perDay', 'Neue Karten pro Tag', [[5, 5], [10, 10], [20, 20], [30, 30], [50, 50]])}
  ${select('why', '„Warum?“-Frage zeigen', [[true, 'An'], [false, 'Aus']])}
  <h3>Sicherung</h3>
  <button id="save">Sicherung speichern</button>
  <label class="btn">Sicherung wiederherstellen<input type="file" id="res" accept=".json" hidden></label>
  <p><small>${last ? `Letzte Sicherung vor ${Math.floor((Date.now() - last) / DAY)} Tagen.` : 'Noch keine Sicherung.'}</small></p>
  <h3>Stapel löschen</h3>
  ${decks.map((d, i) => `<button data-del="${i}">${esc(subject(d))} – ${esc(topic(d))} löschen</button>`).join('') || '<p><small>Keine Stapel.</small></p>'}
  <button class="primary" id="back">Zurück</button>`;
  for (const id of Object.keys(DEFAULTS)) {
    const el = document.getElementById(id);
    el.onchange = () => {
      cfg[id] = id === 'theme' ? el.value : JSON.parse(el.value);
      localStorage.setItem('cfg', JSON.stringify(cfg)); applyCfg();
    };
  }
  save.onclick = backup;
  res.onchange = () => res.files[0] && restore(res.files[0]);
  back.onclick = () => { selected = null; home(); };
  app.querySelectorAll('[data-del]').forEach(btn => btn.onclick = async () => {
    const deck = decks[btn.dataset.del];
    if (!confirm(`„${deck}“ mit Lernstand endgültig löschen?`)) return;
    await new Promise((ok, no) => {
      const t = db.transaction('cards', 'readwrite');
      cards.filter(c => c.deck === deck).forEach(c => t.objectStore('cards').delete(c.id));
      t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error);
    });
    await load(); selected = null; settings('Stapel gelöscht.');
  });
}

async function importFile(file) {
  try {
    app.textContent = 'Importiere …';
    const data = await readApkg(await file.arrayBuffer());
    const old = new Map(cards.map(c => [c.id, c]));
    await write('media', data.media);
    await write('cards', data.cards.map(c => ({ ...old.get(c.id), ...c })));  // Lernstand bleibt erhalten
    await load(); selected = null; home(`${data.cards.length} Karten importiert.`);
  } catch (e) { home(e.message); }
}

function form() {
  app.innerHTML = `<h2>Neue Karte</h2><input type="text" id="fach" list="faecher" placeholder="Fach, z. B. MKL"><datalist id="faecher">${[...new Set(cards.map(c => subject(c.deck)))].map(s => `<option value="${esc(s)}">`).join('')}</datalist>
  <input type="text" id="thema" placeholder="Thema (optional)">
  <div class="tools">${SNIPPETS.map((s, i) => `<button data-s="${i}">${s[0]}</button>`).join('')}</div>
  <textarea id="f" rows="3" placeholder="Eine Frage" autocapitalize="off" autocorrect="off"></textarea>
  <textarea id="b" rows="4" placeholder="Antwort" autocapitalize="off" autocorrect="off"></textarea>
  <small>Formeln zwischen $ … $ (im Text) oder $$ … $$ (eigene Zeile)</small>
  <div class="card" id="preview"></div>
  <button class="primary" id="ok">Speichern</button><button id="back">Zurück</button>`;
  let target = f;
  const update = () => {
    preview.innerHTML = (toHtml(f.value) + '<hr>' + toHtml(b.value)) + (window.MathJax?.typesetPromise ? '' : '<p><small>Formeldarstellung noch nicht geladen (Internet nötig).</small></p>');
    typeset();
  };
  [f, b].forEach(el => { el.onfocus = () => target = el; el.oninput = update; });
  app.querySelectorAll('[data-s]').forEach(btn => btn.onclick = () => insert(target, SNIPPETS[btn.dataset.s][1]));
  update();
  back.onclick = () => { selected = null; home(); };
  ok.onclick = async () => {
    if (!f.value.trim() || !b.value.trim()) return;
    const q = toHtml(f.value);
    const c = { id: 'eigen:' + Date.now(), deck: (fach.value.trim() || 'Eigene Karten') + (thema.value.trim() ? '::' + thema.value.trim() : ''), front: q, back: q + '<hr>' + toHtml(b.value) };
    await write('cards', [c]); cards.push(c); f.value = b.value = ''; update(); f.focus();
  };
}

function start() {
  queue = dueCards();
  for (let i = queue.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [queue[i], queue[j]] = [queue[j], queue[i]]; }  // gemischt
  show(false);
}

function show(open) {
  const c = queue[0];
  if (!c) return home('Fertig für jetzt.' + (+localStorage.getItem('backup') > Date.now() - 7 * DAY ? '' : ' Denk an die Sicherung.'));
  const label = g => { const ms = schedule(c, g, Date.now()).due - Date.now(); return ms < DAY ? '10 min' : Math.round(ms / DAY) + ' T'; };
  app.innerHTML = `<small>Noch ${queue.length} · ${esc(c.deck)}</small><div class="card">${clean(open ? c.back : c.front)}</div>` +
    (open ? `${cfg.why ? '<p><small>Kurz für dich: Warum stimmt das?</small></p>' : ''}<div class="row">${['Nochmal', 'Schwer', 'Gut', 'Leicht'].map((n, i) => `<button data-g="${i + 1}">${n}<br><small>${label(i + 1)}</small></button>`).join('')}</div>`
          : '<button class="primary" id="flip">Antwort zeigen</button>') + '<button id="quit">Beenden</button>';
  typeset();
  quit.onclick = () => home();
  if (!open) flip.onclick = () => show(true);
  app.querySelectorAll('[data-g]').forEach(btn => btn.onclick = async () => {
    app.querySelectorAll('[data-g]').forEach(x => x.disabled = true);
    const g = +btn.dataset.g, next = schedule(c, g, Date.now());
    if (!c.s) next.first = today();
    await write('cards', [next]);
    cards[cards.findIndex(x => x.id === c.id)] = next;
    queue.shift(); if (g === 1) queue.splice(Math.min(5, queue.length), 0, next);
    show(false);
  });
}

const toB64 = u => { let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); };
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function backup() {
  const json = JSON.stringify({ app: 'karten', cards, media: [...media.values()].map(m => ({ ...m, data: toB64(m.data) })) });
  const file = new File([json], `karten-sicherung-${new Date().toISOString().slice(0, 10)}.json`, { type: 'application/json' });
  try {
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file] });
    else { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); }
    localStorage.setItem('backup', Date.now()); settings('Sicherung erstellt.');
  } catch (e) { if (e.name !== 'AbortError') settings('Sicherung fehlgeschlagen: ' + e.message); }
}

async function restore(file) {
  try {
    const d = JSON.parse(await file.text());
    if (d.app !== 'karten') throw new Error('Das ist keine Sicherung dieser App.');
    await write('media', d.media.map(m => ({ ...m, data: fromB64(m.data) })));
    await write('cards', d.cards);
    await load(); selected = null; home(`${d.cards.length} Karten wiederhergestellt.`);
  } catch (e) { home(e.message); }
}

(async () => {
  applyCfg();
  const open = indexedDB.open('karten', 1);
  open.onupgradeneeded = () => { open.result.createObjectStore('cards', { keyPath: 'id' }); open.result.createObjectStore('media', { keyPath: 'name' }); };
  db = await req(open);
  navigator.storage?.persist?.();
  navigator.serviceWorker?.register('sw.js');
  await load(); home();
})().catch(e => app.textContent = 'Fehler: ' + e.message);
