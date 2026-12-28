const app = document.getElementById('app');
let db, cards = [], media = new Map(), urls = new Map(), queue = [], scope = '';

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
  const due = cards.filter(c => inScope(c.deck) && (c.due || 0) <= Date.now());
  const left = Math.max(0, cfg.perDay - cards.filter(c => c.first === today()).length);
  return [...due.filter(c => c.s), ...due.filter(c => !c.s).slice(0, left)];
}

// Bibliothek: angelegte Ordner plus alle Stapel, in denen Karten liegen
const stored = () => { try { return JSON.parse(localStorage.getItem('folders')) || []; } catch { return []; } };
const saveFolders = list => localStorage.setItem('folders', JSON.stringify([...new Set(list)]));
const allDecks = () => [...new Set([...stored(), ...cards.map(c => c.deck)])].sort((a, z) => a.localeCompare(z, 'de'));
const inside = (deck, folder) => !folder || deck === folder || deck.startsWith(folder + '::');
const inScope = deck => inside(deck, scope);

// prompt() ist ein Systemdialog, dort erscheint die Tastatur zuverlässig
function newFolder(parent) {
  const name = (prompt(parent ? `Neues Thema in „${parent}“:` : 'Name des neuen Fachs:') || '').replace(/::/g, ' ').trim();
  if (!name) return null;
  const full = parent ? parent + '::' + name : name;
  saveFolders([...stored(), full]);
  return full;
}

function library() {
  const decks = allDecks(), rows = [['', 'Alle Karten', 0]];
  for (const s of new Set(decks.map(subject))) {
    rows.push([s, s, 0]);
    decks.filter(d => d.startsWith(s + '::')).forEach(d => rows.push([d, topic(d), 1]));
  }
  side.innerHTML = `<h3>Bibliothek</h3>${rows.map(([key, name, sub], i) =>
    `<button class="${sub ? 'sub ' : ''}${key === scope ? 'on' : ''}" data-i="${i}">${esc(name)}<small>${cards.filter(c => inside(c.deck, key)).length}</small></button>`).join('')}
    <button id="newsub">+ Neues Fach</button>`;
  side.querySelectorAll('[data-i]').forEach(btn => btn.onclick = () => { scope = rows[btn.dataset.i][0]; home(); });
  newsub.onclick = () => { const n = newFolder(); if (n) { scope = n; home(); } };
}

function home(msg = '') {
  tab('learn');
  if (scope && !allDecks().some(d => inScope(d))) scope = '';
  library();
  const due = dueCards().length;
  app.innerHTML = `<h1>${esc(scope ? scope.replace(/::/g, ' · ') : 'Alle Karten')}</h1>${msg ? `<p><b>${esc(msg)}</b></p>` : ''}
  <button class="primary" id="go" ${due ? '' : 'disabled'}>Lernen: ${due} fällig</button>
  <button id="add">+ Neue Karte</button>
  ${scope && !scope.includes('::') ? '<button id="newtopic">+ Neues Thema in diesem Fach</button>' : ''}
  <label class="btn">Anki-Datei importieren<input type="file" id="imp" hidden></label>`;
  go.onclick = start; add.onclick = () => form();
  if (window.newtopic) newtopic.onclick = () => { const n = newFolder(scope); if (n) { scope = n; home(); } };
  imp.onchange = () => imp.files[0] && importFile(imp.files[0]);
}

function settings(msg = '') {
  tab('opts');
  const decks = allDecks();
  const last = +localStorage.getItem('backup') || 0;
  const select = (id, label, options) => `<label class="opt">${label}<select id="${id}">${options.map(([v, n]) => `<option value="${v}" ${String(cfg[id]) === String(v) ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`;
  app.innerHTML = `<h2>Einstellungen</h2>${msg ? `<p><b>${esc(msg)}</b></p>` : ''}
  ${select('theme', 'Darstellung', [['system', 'Wie System'], ['light', 'Hell'], ['dark', 'Dunkel']])}
  ${select('size', 'Schriftgröße', [[15, 'Klein'], [17, 'Normal'], [20, 'Groß'], [23, 'Sehr groß']])}
  ${select('perDay', 'Neue Karten pro Tag', [[5, 5], [10, 10], [20, 20], [30, 30], [50, 50]])}
  ${select('why', '„Warum?“-Frage zeigen', [[true, 'An'], [false, 'Aus']])}
  <details><summary>Kurze Anleitung</summary>
  <p><b>Karten holen:</b> Unter „Lernen“ eine Anki-Datei (.apkg) importieren oder eine eigene Karte schreiben. Beim Export aus Anki „Ältere Anki-Versionen unterstützen“ anhaken.</p>
  <p><b>Lernen:</b> Links in der Bibliothek ein Fach oder Thema wählen, „Lernen“ tippen, erst selbst antworten, dann aufdecken und ehrlich bewerten. „Nochmal“: nicht gewusst. „Schwer“: mit Mühe. „Gut“: gewusst. „Leicht“: sofort gewusst. Die Zahl darunter zeigt, wann die Karte wiederkommt.</p>
  <p><b>Regelmäßig:</b> Lieber täglich kurz als selten lang.</p>
  <p><b>Ändern:</b> Unter „Karten“ suchen und eine Karte antippen.</p>
  <p><b>Formeln:</b> Zwischen $ … $ oder $$ … $$, die Knöpfe über dem Eingabefeld helfen.</p>
  <p><b>Sicherung:</b> Etwa einmal pro Woche unten „Sicherung speichern“ und in iCloud Drive ablegen. Ohne Sicherung sind gelöschte Daten weg.</p>
  </details>
  <h3>Sicherung</h3>
  <button id="save">Sicherung speichern</button>
  <label class="btn">Sicherung wiederherstellen<input type="file" id="res" accept=".json" hidden></label>
  <p><small>${last ? `Letzte Sicherung vor ${Math.floor((Date.now() - last) / DAY)} Tagen.` : 'Noch keine Sicherung.'}</small></p>
  <h3>Stapel löschen</h3>
  ${decks.map((d, i) => `<button data-del="${i}">${esc(subject(d))} – ${esc(topic(d))} löschen</button>`).join('') || '<p><small>Keine Stapel.</small></p>'}`;
  for (const id of Object.keys(DEFAULTS)) {
    const el = document.getElementById(id);
    el.onchange = () => {
      cfg[id] = id === 'theme' ? el.value : JSON.parse(el.value);
      localStorage.setItem('cfg', JSON.stringify(cfg)); applyCfg();
    };
  }
  save.onclick = backup;
  res.onchange = () => res.files[0] && restore(res.files[0]);
  app.querySelectorAll('[data-del]').forEach(btn => btn.onclick = async () => {
    const deck = decks[btn.dataset.del];
    if (!confirm(`„${deck}“ mit Lernstand endgültig löschen?`)) return;
    await new Promise((ok, no) => {
      const t = db.transaction('cards', 'readwrite');
      cards.filter(c => c.deck === deck).forEach(c => t.objectStore('cards').delete(c.id));
      t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error);
    });
    saveFolders(stored().filter(d => d !== deck));
    await load(); settings('Stapel gelöscht.');
  });
}

async function importFile(file) {
  try {
    app.textContent = 'Importiere …';
    const data = await readApkg(await file.arrayBuffer());
    const old = new Map(cards.map(c => [c.id, c]));
    await write('media', data.media);
    await write('cards', data.cards.map(c => old.get(c.id)?.edited ? old.get(c.id) : { ...old.get(c.id), ...c }));  // Lernstand bleibt erhalten
    await load(); scope = ''; home(`${data.cards.length} Karten importiert.`);
  } catch (e) { home(e.message); }
}

// Karten-HTML zurück in bearbeitbaren Text; Bilder werden zu Platzhaltern [Bild 1]
function toText(html, images) {
  const s = html.replace(/<img[^>]*>/g, tag => `[Bild ${images.push(tag)}]`)
    .replace(/\\\[|\\\]/g, '$$$$').replace(/\\\(|\\\)/g, '$$')
    .replace(/<br\s*\/?>|<\/(div|p|li)>/g, '\n').replace(/<hr[^>]*>/g, '\n');
  return new DOMParser().parseFromString(s, 'text/html').body.textContent.trim();
}

function form(card) {
  tab(card ? 'cards' : 'learn');
  const images = [];
  const answer = card && (card.back.startsWith(card.front) ? card.back.slice(card.front.length).replace(/^\s*<hr[^>]*>/, '') : card.back);
  const oldQ = card ? toText(card.front, images) : '', oldA = card ? toText(answer, images) : '';
  const html = text => toHtml(text).replace(/\[Bild (\d+)\]/g, (m, n) => images[n - 1] || m);
  const done = () => card ? list() : home();
  const current = card?.deck || scope || allDecks()[0] || 'Eigene Karten';
  const options = chosen => [...new Set([...allDecks(), chosen])].map(d => `<option value="${esc(d)}" ${d === chosen ? 'selected' : ''}>${esc(d.replace(/::/g, ' · '))}</option>`).join('');
  app.innerHTML = `<h2>${card ? 'Karte bearbeiten' : 'Neue Karte'}</h2><label class="opt">Ablegen in<select id="folder">${options(current)}</select></label>
  <div class="row"><button id="ns">+ Fach</button><button id="nt">+ Thema</button></div>
  <div class="tools">${SNIPPETS.map((s, i) => `<button data-s="${i}">${s[0]}</button>`).join('')}</div>
  <textarea id="f" rows="3" placeholder="Eine Frage" autocapitalize="off" autocorrect="off"></textarea>
  <textarea id="b" rows="4" placeholder="Antwort" autocapitalize="off" autocorrect="off"></textarea>
  <small>Formeln zwischen $ … $ (im Text) oder $$ … $$ (eigene Zeile)${card ? '. Beim Speichern geht besondere Formatierung (z. B. fett, Tabellen) verloren.' : ''}</small>
  <div class="card" id="preview"></div>
  <button class="primary" id="ok">Speichern</button>${card ? '<button id="del">Karte löschen</button>' : ''}<button id="back">Zurück</button>`;
  const pick = n => { if (n) folder.innerHTML = options(n); };
  ns.onclick = () => pick(newFolder());
  nt.onclick = () => pick(newFolder(subject(folder.value)));
  if (card) {
    f.value = oldQ; b.value = oldA;
  }
  let target = f;
  const update = () => {
    preview.innerHTML = clean(html(f.value) + '<hr>' + html(b.value)) + (window.MathJax?.typesetPromise ? '' : '<p><small>Formeldarstellung noch nicht geladen (Internet nötig).</small></p>');
    typeset();
  };
  [f, b].forEach(el => { el.onfocus = () => target = el; el.oninput = update; });
  app.querySelectorAll('[data-s]').forEach(btn => btn.onclick = () => insert(target, SNIPPETS[btn.dataset.s][1]));
  update();
  back.onclick = done;
  if (card) del.onclick = async () => {
    if (!confirm('Diese Karte mit Lernstand löschen?')) return;
    await new Promise((ok, no) => {
      const t = db.transaction('cards', 'readwrite');
      t.objectStore('cards').delete(card.id);
      t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error);
    });
    await load(); list();
  };
  ok.onclick = async () => {
    if (!f.value.trim() || !b.value.trim()) return;
    const deck = folder.value;
    let c = { ...card, id: card?.id || 'eigen:' + Date.now(), deck };
    // unveränderter Text behält die ursprüngliche Formatierung
    if (!card || f.value !== oldQ || b.value !== oldA) {
      c.front = html(f.value); c.back = c.front + '<hr>' + html(b.value);
    }
    if (card) c.edited = true;
    await write('cards', [c]); await load();
    if (card) return list();
    f.value = b.value = ''; update(); f.focus();
  };
}

// Reiter „Karten“: suchen und antippen zum Bearbeiten
let search = '';
function list() {
  tab('cards');
  app.innerHTML = `<h2>Karten</h2><input type="text" id="q" placeholder="Suchen …"><div id="hits"></div>`;
  const all = cards.map(c => ({ c, text: toText(c.front, []), deck: c.deck.replace(/::/g, ' · ') }));
  const update = () => {
    search = q.value;
    const found = all.filter(x => (x.text + ' ' + x.deck).toLowerCase().includes(search.toLowerCase()));
    hits.innerHTML = found.slice(0, 100).map((x, i) => `<button class="item" data-i="${i}">${esc(x.text.slice(0, 90) || '(Bild)')}<br><small>${esc(x.deck)}</small></button>`).join('') +
      `<p><small>${found.length > 100 ? `100 von ${found.length} Karten. Such genauer.` : `${found.length} Karten`}</small></p>`;
    hits.querySelectorAll('[data-i]').forEach(btn => btn.onclick = () => form(found[btn.dataset.i].c));
  };
  q.value = search; q.oninput = update; update();
}

// Reiter „Statistik“: beruht auf dem Protokoll jeder Bewertung (card.log = [[Zeit, Note], …])
function stats() {
  tab('stats');
  const log = cards.flatMap(c => c.log || []);
  const day = t => new Date(t).toDateString();
  const shift = n => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return d; };
  const days = new Set(log.map(([t]) => day(t)));
  let streak = 0;
  for (let i = days.has(day(shift(0))) ? 0 : -1; days.has(day(shift(i))); i--) streak++;
  const recent = log.filter(([t]) => t > Date.now() - 30 * DAY);
  const seen = cards.filter(c => c.s);
  const pie = (title, parts) => {
    const total = parts.reduce((a, p) => a + p[1], 0);
    let at = 0;
    const stops = parts.map(([, n, color]) => `${color} ${at}% ${at += total ? 100 * n / total : 0}%`).join(',');
    return `<section><b>${title}</b><div class="pie" style="background:${total ? `conic-gradient(${stops})` : '#8883'}"><span>${total}</span></div>
      <ul>${parts.map(([label, n, color]) => `<li><i style="background:${color}"></i>${label}: ${n}</li>`).join('')}</ul></section>`;
  };
  const next = Array.from({ length: 7 }, (_, i) => {
    const d = shift(i);
    return [i ? d.toLocaleDateString('de', { weekday: 'short' }) : 'heute', seen.filter(c => i ? day(c.due) === day(d) : c.due <= d.setHours(23, 59, 59)).length];
  });
  const max = Math.max(1, ...next.map(d => d[1]));
  app.innerHTML = `<div class="board">
  <div class="tiles"><div><b>${log.filter(([t]) => day(t) === day(Date.now())).length}</b>heute</div><div><b>${streak}</b>Tage in Folge</div><div><b>${recent.length ? Math.round(100 * recent.filter(([, g]) => g > 1).length / recent.length) + ' %' : '–'}</b>gewusst</div></div>
  <div class="pies">${pie('Kartenstand', [['Neu', cards.length - seen.length, '#8c9bb0'], ['Im Aufbau', seen.filter(c => c.s < 21).length, '#d9a45b'], ['Sicher', seen.filter(c => c.s >= 21).length, '#6fa877']])}
  ${pie('Antworten, 30 Tage', ['Nochmal', 'Schwer', 'Gut', 'Leicht'].map((n, i) => [n, recent.filter(([, g]) => g === i + 1).length, ['#c96f6a', '#d9a45b', '#a8b96a', '#6fa877'][i]]))}</div>
  <b>Fällig in den nächsten Tagen</b><div class="bars">${next.map(([label, n]) => `<div><small>${n || ''}</small><i style="height:${Math.round(100 * n / max)}%"></i><small>${label}</small></div>`).join('')}</div></div>`;
}

function tab(name) {
  document.body.className = name;
  window.scrollTo(0, 0);
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
}
document.querySelectorAll('nav button').forEach(btn => btn.onclick = () => {
  if (!db) return;
  ({ learn: () => home(), cards: list, stats, opts: () => settings() })[btn.dataset.tab]();
});

function start() {
  queue = dueCards();
  for (let i = queue.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [queue[i], queue[j]] = [queue[j], queue[i]]; }  // gemischt
  show(false);
}

function show(open) {
  const c = queue[0];
  if (c) document.body.classList.add('study');
  if (!c) return home('Fertig für jetzt.' + (+localStorage.getItem('backup') > Date.now() - 7 * DAY ? '' : ' Denk an die Sicherung.'));
  const label = g => { const ms = schedule(c, g, Date.now()).due - Date.now(); return ms < DAY ? '10 min' : Math.round(ms / DAY) + ' T'; };
  app.innerHTML = `<small>Noch ${queue.length} · ${esc(c.deck)}</small><div class="card">${clean(open ? c.back : c.front)}</div>` +
    (open ? `${cfg.why ? '<p><small>Kurz für dich: Warum stimmt das?</small></p>' : ''}<div class="row">${['Nochmal', 'Schwer', 'Gut', 'Leicht'].map((n, i) => `<button class="g${i + 1}" data-g="${i + 1}">${n}<br><small>${label(i + 1)}</small></button>`).join('')}</div>`
          : '<button class="primary" id="flip">Antwort zeigen</button>') + '<button id="quit">Beenden</button>';
  typeset();
  quit.onclick = () => home();
  if (!open) flip.onclick = () => show(true);
  app.querySelectorAll('[data-g]').forEach(btn => btn.onclick = async () => {
    app.querySelectorAll('[data-g]').forEach(x => x.disabled = true);
    const g = +btn.dataset.g, next = schedule(c, g, Date.now());
    next.log = [...(c.log || []), [next.last, g]];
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
  const json = JSON.stringify({ app: 'karten', folders: stored(), cards, media: [...media.values()].map(m => ({ ...m, data: toB64(m.data) })) });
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
    saveFolders([...stored(), ...(d.folders || [])]);
    await load(); scope = ''; home(`${d.cards.length} Karten wiederhergestellt.`);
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
