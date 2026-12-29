const app = document.getElementById('app');
let db, cards = [], media = new Map(), urls = new Map(), queue = [], scope = '', panel = false;  // panel: auf dem iPhone Inhalt statt Bibliothek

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
  doc.querySelectorAll('script,noscript,template,style,iframe,object,embed,link,meta,form,base,svg,math,video,audio,source').forEach(e => e.remove());
  doc.body.querySelectorAll('*').forEach(el => {
    [...el.attributes].forEach(a => { if (!['src', 'class', 'style', 'alt', 'colspan', 'rowspan'].includes(a.name)) el.removeAttribute(a.name); });
    if (/position|url\s*\(|\\/i.test(el.getAttribute('style') || '')) el.removeAttribute('style');
    if (el.hasAttribute('class')) el.classList.contains('cloze') ? el.className = 'cloze' : el.removeAttribute('class');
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
// Designs: Farben und Knöpfe stehen in index.html unter dem jeweiligen Namen
const PRESETS = [['sonne', 'Sonnenaufgang'], ['schweden', 'Schweden'], ['wald', 'Nadelwald']];
const DEFAULTS = { theme: 'system', perDay: 20, size: 17, why: true, preset: 'sonne' };
let cfg = { ...DEFAULTS };
try { cfg = { ...cfg, ...JSON.parse(localStorage.getItem('cfg')) }; } catch {}
const systemDark = matchMedia('(prefers-color-scheme: dark)');
function applyCfg() {
  const root = document.documentElement;
  if (!PRESETS.some(([p]) => p === cfg.preset)) cfg.preset = DEFAULTS.preset;  // auch für Designs aus älteren Versionen
  root.dataset.p = cfg.preset;
  root.dataset.mode = cfg.theme === 'system' ? (systemDark.matches ? 'dark' : 'light') : cfg.theme;
  document.body.style.fontSize = cfg.size + 'px';
}
systemDark.addEventListener('change', applyCfg);

// Stapelnamen haben die Form „Fach::Thema“ (wie in Anki)
const subject = deck => deck.split('::')[0];
const topic = deck => deck.split('::').slice(1).join(': ') || 'Allgemein';

// Begrenzte Zahl neuer Karten pro Tag, damit sich die Wiederholungen nicht stauen
const today = () => new Date().toDateString();
// Dino-Serie: Tage in Folge mit mindestens einer bewerteten Karte
const yesterday = () => { const d = new Date(); d.setDate(d.getDate() - 1); return d.toDateString(); };
const streakData = () => { try { return JSON.parse(localStorage.getItem('streak')) || {}; } catch { return {}; } };
const saveStreak = (n, day) => localStorage.setItem('streak', JSON.stringify({ n, day }));
// gilt nur, wenn heute oder gestern gelernt wurde
const streakCount = () => { const { n, day } = streakData(); return day === today() || day === yesterday() ? n : 0; };
function countDay() {
  if (streakData().day !== today()) saveStreak(streakCount() + 1, today());
}
// Serie aus den Lernprotokollen der Karten übernehmen, wenn sie länger ist (Lerntage vor dem Dino oder vom anderen Gerät)
function streakFromLog() {
  const days = new Set(cards.flatMap(c => (c.log || []).filter(x => !x[2]).map(([t]) => new Date(t).toDateString())));
  const d = new Date(); d.setHours(12, 0, 0, 0);
  if (!days.has(d.toDateString())) d.setDate(d.getDate() - 1);
  const last = d.toDateString();
  let n = 0;
  while (days.has(d.toDateString())) { n++; d.setDate(d.getDate() - 1); }
  if (n > streakCount() || (n && n === streakCount() && last === today())) saveStreak(n, last);
}
function showDino() {
  dino.textContent = `${streakData().day === yesterday() ? '⌛ ' : ''}${streakCount()} 🦖`;
}

// Klausurtermine je Fach: { Fach: [Datum 'JJJJ-MM-TT', Tage am Ende nur zum Wiederholen] }
const exams = () => { try { return JSON.parse(localStorage.getItem('exams')) || {}; } catch { return {}; } };
const saveExams = e => localStorage.setItem('exams', JSON.stringify(e));
const midnight = (date, plus = 0) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + plus).getTime();
function examOf(fach, all = exams()) {
  if (!all[fach]) return null;
  const [date, reserve] = all[fach], [y, m, d] = date.split('-').map(Number), day = new Date(y, m - 1, d);
  const left = Math.round((midnight(day) - midnight(new Date())) / DAY);
  if (left < 0) return null;  // vorbei: das Fach läuft normal weiter
  // an diesen Tagen kommt jede Karte noch einmal dran
  const slots = Array.from({ length: Math.max(1, reserve) }, (_, i) => midnight(day, -1 - i));
  return { date, day: midnight(day), left, slots, spread: left > reserve ? left - reserve : left };
}
function setExam(fach, date) {
  const all = exams();
  delete all[fach];
  if (date) {
    all[fach] = [date, 0];
    all[fach][1] = Math.min(3, Math.floor((examOf(fach, all)?.left || 0) / 3));
  }
  saveExams(all);
}

// Eine Karte sitzt, wenn sie an zwei verschiedenen Tagen hintereinander richtig war und zuletzt „Sicher“ oder „Sehr sicher“
const known = c => !!c.s && !c.relearn && (c.streak ?? 2) >= 2 && (c.log?.at(-1)?.[1] ?? 3) > 2;

// Was ist heute dran? due: fällige Karten, must: so viele neue braucht ein Fach heute für seine Klausur,
// free: was danach vom Tageslimit für neue Karten übrig ist
function plan() {
  const now = Date.now(), tomorrow = midnight(new Date(), 1), day = today(), all = exams(), coming = new Map();
  for (const fach of Object.keys(all)) { const e = examOf(fach, all); if (e) coming.set(fach, { ...e, unseen: 0, started: 0, all: 0, known: 0 }); }
  let started = 0;
  const due = cards.filter(c => {
    const e = coming.size && coming.get(subject(c.deck));
    if (c.first === day) { started++; if (e) e.started++; }
    if (e) { e.all++; if (!c.s) e.unseen++; else if (known(c)) e.known++; }
    // eine Karte ist ab Beginn ihres Tages dran, nicht erst zur Uhrzeit vom letzten Mal; nur „Falsch“ wartet 10 Minuten
    if (c.relearn) return (c.due || 0) < now;
    let at = c.due || 0;
    // erst nach der Klausur wieder dran: vorher noch einmal zeigen, auf die letzten Tage verteilt
    if (e && c.s && at >= e.day && c.last < e.slots.at(-1)) at = e.slots[[...c.id].reduce((n, x) => n + x.charCodeAt(0), 0) % e.slots.length];
    // vor der Klausur kommt jede Karte täglich, bis sie sitzt
    if (e && c.s && !known(c)) at = Math.min(at, midnight(new Date(c.last), 1));
    return at < tomorrow;
  });
  let musts = 0;
  for (const e of coming.values()) {
    e.must = e.spread ? Math.min(e.unseen, Math.max(0, Math.ceil((e.unseen + e.started) / e.spread) - e.started)) : 0;
    musts += e.must;
  }
  return { due, exams: coming, free: Math.max(0, cfg.perDay - started - musts) };
}
// Karten eines Bereichs: Wiederholungen, dann neue (erst das Klausurpensum, dann bis zum Tageslimit)
function dueCards(key = scope, p = plan()) {
  const mine = p.due.filter(c => inside(c.deck, key)), must = new Map([...p.exams].map(([fach, e]) => [fach, e.must]));
  const first = [], rest = [];
  for (const c of mine) {
    if (c.s) continue;
    const n = must.get(subject(c.deck));
    if (n) { first.push(c); must.set(subject(c.deck), n - 1); } else rest.push(c);
  }
  return [...mine.filter(c => c.s), ...first, ...rest.slice(0, p.free)];
}
const inDays = n => n === 0 ? 'heute' : n === 1 ? 'morgen' : `in ${n} Tagen`;
function examInfo() {
  const p = plan().exams;
  if (!scope) return [...p].sort((x, y) => x[1].left - y[1].left).slice(0, 3).map(([fach, e]) => `${esc(fach)}: Klausur ${inDays(e.left)}, ${e.known} von ${e.all} Karten sitzen`).join('<br>');
  const e = p.get(subject(scope));
  if (!e) return '';
  return `Klausur ${inDays(e.left)}${e.left ? '' : '. Viel Erfolg!'}<br>${e.known} von ${e.all} Karten sitzen` + (e.must ? `, heute noch mindestens ${e.must} neue` : e.unseen && e.left ? ', neue Karten für heute geschafft' : '');
}

// Freiwillig mehr: alle Karten des Bereichs, neue und bekannte gemischt, ohne Tageslimit
const extraCards = () => cards.filter(c => inScope(c.deck));

// Umgedreht lernen: die Antwort wird zur Frage. Lückentexte bleiben, wie sie sind.
const DIRS = { front: 'Frage → Antwort', back: 'Antwort → Frage', mix: 'gemischt' };
const flipped = new Set();
function answerOf(c) {
  const m = c.back.match(/<hr[^>]*id=["']?answer["']?[^>]*>/i);
  if (m) return c.back.slice(m.index + m[0].length);
  return c.back.startsWith(c.front) ? c.back.slice(c.front.length).replace(/^\s*<hr[^>]*>/, '') : c.back;
}

// Bibliothek: angelegte Ordner plus alle Stapel, in denen Karten liegen
const stored = () => { try { return JSON.parse(localStorage.getItem('folders')) || []; } catch { return []; } };
const saveFolders = list => localStorage.setItem('folders', JSON.stringify([...new Set(list)]));
const allDecks = () => [...new Set([...stored(), ...cards.map(c => c.deck)])].sort((a, z) => a.localeCompare(z, 'de'));
const inside = (deck, folder) => !folder || deck === folder || deck.startsWith(folder + '::');
const inScope = deck => inside(deck, scope);

// Popup als normales Element
function popup() {
  const veil = document.createElement('div'), d = document.createElement('div');
  veil.className = 'veil'; d.className = 'dlg'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
  veil.append(d); document.body.append(veil);
  d.close = () => veil.remove();
  return d;
}

// Eigener Dialog statt prompt()/confirm(): mit input = true wird ein Text abgefragt
function ask(title, { input = false, value = '', ok = 'OK', cancel = 'Abbrechen' } = {}) {
  return new Promise(done => {
    const d = popup();
    d.innerHTML = `<p><b>${esc(title)}</b></p><div class="body">${input ? '<textarea rows="1" autocapitalize="off" autocorrect="off"></textarea>' : ''}</div>
      <div class="row"><button type="button">${esc(cancel)}</button><button type="button" class="primary">${esc(ok)}</button></div>`;
    const field = d.querySelector('textarea'), [no, yes] = d.querySelectorAll('button');
    const end = result => { d.close(); done(result); };
    no.onclick = () => end(null);
    yes.onclick = () => end(input ? field.value.replace(/::|\s+/g, ' ').trim() || null : true);
    if (field) { field.value = value; field.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); yes.click(); } }; }
  });
}

async function newFolder(parent) {
  const name = await ask(parent ? `Neues Thema in „${parent}“` : 'Neues Fach', { input: true, ok: 'Anlegen' });
  if (!name) return null;
  const full = parent ? parent + '::' + name : name;
  saveFolders([...stored(), full]);
  return full;
}

// Popup „Wohin sollen die Karten?“: erst Fach, dann Thema; eigene Aufklapplisten, die beim ersten Tippen öffnen.
// Neue Namen werden im selben Eingabefenster wie sonst abgefragt.
function chooseDeck(start, fresh = false) {  // fresh: über „+ Neues Fach“, noch nichts vorausgewählt
  return new Promise(done => {
    const d = popup();
    d.innerHTML = `<p><b>Wohin sollen die Karten?</b></p><div class="body">
      <p class="cap">Fach</p><div></div><p class="cap">Thema</p><div></div></div>
      <div class="row"><button type="button">Abbrechen</button><button type="button" class="primary">Weiter</button></div>`;
    const [subBox, topBox] = d.querySelectorAll('.body > div'), [no, yes] = d.querySelectorAll('.row button');
    const NEW = '::neu';  // „::“ kann in keinem Namen vorkommen
    const subjects = [...new Set(allDecks().map(subject))];
    let sub = fresh ? '' : start ? subject(start) : subjects[0] || '', top = fresh ? '' : start?.split('::').slice(1).join('::') || '', open = fresh ? 'sub' : '';
    const draw = () => {
      const topics = allDecks().filter(x => x.startsWith(sub + '::')).map(x => x.slice(sub.length + 2));
      const lists = {
        sub: [...new Set([...subjects, sub].filter(Boolean))].map(s => [s, s]).concat([[NEW, '+ Neues Fach …']]),
        top: [['', 'Ohne Thema'], ...[...new Set([...topics, top].filter(Boolean))].map(t => [t, t.replace(/::/g, ': ')]), [NEW, '+ Neues Thema …']],
      };
      for (const [id, box, value] of [['sub', subBox, sub], ['top', topBox, top]]) {
        box.innerHTML = `<button type="button" class="dd" aria-expanded="${open === id}"><span>${esc(lists[id].find(o => o[0] === value)?.[1] ?? 'Fach wählen')}</span>${open === id ? UP : DOWN}</button>` +
          (open === id ? `<div class="choices">${lists[id].map(([v, n], i) => `<button type="button" data-v="${i}" class="${v === value ? 'on' : ''}">${esc(n)}</button>`).join('')}</div>` : '');
        box.querySelector('.dd').onclick = () => { open = open === id ? '' : id; draw(); };
        box.querySelectorAll('[data-v]').forEach(btn => btn.onclick = async () => {
          let v = lists[id][btn.dataset.v][0];
          open = '';
          if (v === NEW) { draw(); v = await ask(id === 'sub' ? 'Neues Fach' : 'Neues Thema', { input: true, ok: 'Übernehmen' }); }
          if (v !== null) { if (id === 'sub') { if (v !== sub) top = ''; sub = v; } else top = v; }
          draw();
        });
      }
      yes.disabled = !sub;
    };
    const end = result => { d.close(); done(result); };
    no.onclick = () => end(null);
    yes.onclick = () => {
      const deck = top ? sub + '::' + top : sub;
      saveFolders([...stored(), deck]);
      end(deck);
    };
    draw();
  });
}
// „+ Neue Karte“: ist schon ein Thema gewählt, geht es direkt zur Karte, sonst erst „Wohin?“
async function addCard() {
  const deck = scope.includes('::') ? scope : await chooseDeck(scope);
  if (deck) { library(); form(null, deck); }
}
async function addSubject() {
  const deck = await chooseDeck('', true);
  if (!deck) return;
  scope = deck; expanded.add(subject(deck)); panel = true;
  library(); form(null, deck);
}

// Symbole
const icon = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
const DOWN = icon('M6 9l6 6 6-6'), UP = icon('M6 15l6-6 6 6');
const BACK = icon('M5 19h9a5.5 5.5 0 0 0 0-11H4M8 4L4 8l4 4');  // kommt von links, Bogen, zeigt nach links
const PENCIL = icon('M4 20l4-1L19 8a2.1 2.1 0 0 0-3-3L5 16l-1 4zM14 7l3 3');
const TRASH = icon('M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5');
const GEAR = icon('M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z');
gear.innerHTML = GEAR + 'Einstellungen';

// Bibliothek: Reihenfolge je Zeile ist Name, Anzahl, Klapp-Pfeil, Zahnrad (nur bei der gewählten Zeile)
const expanded = new Set();
function library() {
  showDino();
  const decks = allDecks();
  const subjects = [...new Set(decks.map(subject))];
  const topics = s => decks.filter(d => d.startsWith(s + '::'));
  const parents = subjects.filter(s => topics(s).length);
  const allOpen = parents.length > 0 && parents.every(s => expanded.has(s));
  const rows = [{ key: '', name: 'Alle Karten', fold: parents.length ? allOpen : null }];
  for (const s of subjects) {
    rows.push({ key: s, name: s, fold: topics(s).length ? expanded.has(s) : null });
    if (expanded.has(s)) topics(s).forEach(d => rows.push({ key: d, name: topic(d), sub: true, fold: null }));
  }
  const p = plan();
  const count = key => `<b>${dueCards(key, p).length}</b> / ${cards.filter(c => inside(c.deck, key)).length}`;
  side.innerHTML = `<h2>Bibliothek</h2>${cards.length ? '' : `<div class="phone">${welcome()}</div>`}${rows.map((r, i) => `<div class="frow${r.sub ? ' sub' : ''}${r.key === scope ? ' on' : ''}">
    <button class="name" data-i="${i}"><span>${esc(r.name)}</span><small>${count(r.key)}</small></button>
    ${r.fold === null ? '<span class="ico"></span>' : `<button class="ico" data-fold="${i}" aria-label="${r.fold ? 'Einklappen' : 'Ausklappen'}">${r.fold ? UP : DOWN}</button>`}
    ${r.key && !r.sub ? `<button class="ico" data-gear="${i}" aria-label="Bearbeiten">${GEAR}</button>` : '<span class="ico"></span>'}
  </div>`).join('')}<button id="newsub">+ Neues Fach</button>
  <div id="bk"><button id="save">↑ Export</button><label class="btn">↓ Import<input type="file" id="res" hidden></label></div>`;
  side.querySelectorAll('[data-i]').forEach(btn => btn.onclick = () => {
    scope = rows[btn.dataset.i].key; if (scope) expanded.add(subject(scope)); panel = true; home();
  });
  side.querySelectorAll('[data-fold]').forEach(btn => btn.onclick = () => {
    const r = rows[btn.dataset.fold];
    if (!r.key) parents.forEach(s => r.fold ? expanded.delete(s) : expanded.add(s));
    else r.fold ? expanded.delete(r.key) : expanded.add(r.key);
    library();
  });
  side.querySelectorAll('[data-gear]').forEach(btn => btn.onclick = () => { scope = rows[btn.dataset.gear].key; expanded.add(subject(scope)); panel = true; editFolder(); });
  save.onclick = backup;
  const input = res;  // festhalten: die Bibliothek kann neu gezeichnet werden, während die Dateiauswahl offen ist
  input.onchange = () => { const file = input.files[0]; input.value = ''; if (file) restore(file); };  // leeren, damit dieselbe Datei nochmal geht
  newsub.onclick = addSubject;
}

// Hinweis, solange es noch keine Karten gibt
const welcome = () => `<p>${navigator.standalone === false ? '<b>Zuerst installieren:</b> Teilen-Symbol antippen, dann „Zum Home-Bildschirm“. Öffne die App danach über das neue Symbol, denn Safari speichert getrennt.</p><p>' : ''}<b>Willkommen!</b> Mit „↓ Import“ lädst du eine Kartendatei, mit „+ Neues Fach“ schreibst du eigene Karten. Eine kurze Anleitung steht in den Einstellungen.</p>`;

const backButton = '<button class="back" id="up">‹ Zurück</button>';

function home(msg = '') {
  if (msg) panel = true;
  view('home');
  if (scope && !allDecks().some(d => inScope(d))) scope = '';
  library();
  const info = examInfo(), due = dueCards().length, extra = due ? [] : extraCards();
  const more = extra.length ? `Weiterlernen: alle ${extra.length} Karten` : '';
  app.innerHTML = `<button class="back phone" id="up">‹ Bibliothek</button><h1>${esc(scope ? label(scope) : 'Alle Karten')}</h1>${msg ? `<p><b>${esc(msg)}</b></p>` : ''}${cards.length ? '' : welcome()}${info ? `<p>${info}</p>` : ''}
  <button class="primary" id="go" ${due || more ? '' : 'disabled'}>${more || `Lernen: ${due} fällig`}</button>
  <button id="dir">Richtung: ${DIRS[cfg.dir] || DIRS.front}</button>
  <button id="showcards">Karten anzeigen</button>
  <button id="add">+ Neue Karte</button>`;
  up.onclick = () => { panel = false; home(); };
  dir.onclick = () => {
    const keys = Object.keys(DIRS);
    cfg.dir = keys[(keys.indexOf(cfg.dir || 'front') + 1) % keys.length]; localStorage.setItem('cfg', JSON.stringify(cfg));
    dir.textContent = 'Richtung: ' + DIRS[cfg.dir];
  };
  go.onclick = () => start(due ? dueCards() : extra); add.onclick = addCard; showcards.onclick = () => list();
}

const label = deck => deck.replace(/::/g, ': ');

async function renameFolder(path) {
  const name = await ask(path.includes('::') ? 'Thema umbenennen' : 'Fach umbenennen', { input: true, value: path.split('::').pop(), ok: 'Speichern' });
  if (!name) return;
  const to = path.includes('::') ? subject(path) + '::' + name : name;
  if (to !== path && allDecks().some(d => inside(d, to)) && !await ask(`„${label(to)}“ gibt es schon. Beide zusammenlegen?`, { ok: 'Zusammenlegen' })) return;
  const move = d => inside(d, path) ? to + d.slice(path.length) : d;
  await write('cards', cards.filter(c => inside(c.deck, path)).map(c => ({ ...c, deck: move(c.deck), moved: true, changed: Date.now() })));
  saveFolders(stored().map(move));
  const all = exams();
  if (all[path]) { all[to] ??= all[path]; if (to !== path) delete all[path]; saveExams(all); }
  if (expanded.has(path)) expanded.add(to);
  scope = move(scope);
  await load(); library(); editFolder();
}

async function deleteFolder(path) {
  const hit = cards.filter(c => inside(c.deck, path));
  if (!await ask(`„${label(path)}“ mit ${hit.length} Karten und Lernstand endgültig löschen?`, { ok: 'Löschen' })) return;
  await remove(hit.map(c => c.id));
  if (!path.includes('::')) setExam(path, '');
  // das Fach bleibt bestehen, wenn nur ein Thema gelöscht wird
  saveFolders([...stored().filter(d => !inside(d, path)), ...(path.includes('::') ? [subject(path)] : [])]);
  await load();
  if (path !== scope) { library(); return editFolder(); }
  scope = ''; home('Gelöscht.');
}

const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function editFolder() {
  view('edit');
  library();
  const isTopic = scope.includes('::'), kind = isTopic ? 'Thema' : 'Fach';
  const topics = isTopic ? [] : allDecks().filter(d => d.startsWith(scope + '::'));
  app.innerHTML = `<div class="head">${backButton}<span>${kind} bearbeiten</span></div>
  <div class="title"><h1>${esc(isTopic ? topic(scope) : scope)}</h1><button class="ico" id="ren" aria-label="Umbenennen">${PENCIL}</button></div>
  ${topics.length ? '<h3>Themen bearbeiten</h3>' : ''}${topics.map((d, i) => `<div class="frow"><span class="name">${esc(topic(d))}</span>
    <button class="ico" data-ren="${i}" aria-label="Umbenennen">${PENCIL}</button><button class="ico red" data-del="${i}" aria-label="Löschen">${TRASH}</button></div>`).join('')}
  ${isTopic ? '' : `<label class="opt">Klausurtermin<input type="date" id="exam" min="${iso(new Date())}" value="${examOf(scope)?.date || ''}"></label>${examOf(scope) ? '<button id="noexam">Termin entfernen</button>' : ''}<button id="newtopic">+ Neues Thema</button>`}
  <button id="share">${kind} teilen</button>
  <button class="danger" id="del">${kind} löschen</button>`;
  up.onclick = () => home();
  share.onclick = () => shareFolder(scope);
  ren.onclick = () => renameFolder(scope);
  if (!isTopic) {
    // erst beim Verlassen des Felds neu zeichnen, sonst schließt sich die Datumsauswahl beim Drehen
    exam.onchange = () => setExam(scope, exam.value);
    exam.onblur = () => { if (document.body.classList.contains('v-edit') && !!examOf(scope) !== !!document.getElementById('noexam')) editFolder(); };
    if (examOf(scope)) noexam.onclick = () => { setExam(scope, ''); editFolder(); };
  }
  if (!isTopic) newtopic.onclick = async () => { if (await newFolder(scope)) { expanded.add(scope); library(); editFolder(); } };
  del.onclick = () => deleteFolder(scope);
  app.querySelectorAll('[data-ren]').forEach(b => b.onclick = () => renameFolder(topics[b.dataset.ren]));
  app.querySelectorAll('[data-del]').forEach(b => b.onclick = () => deleteFolder(topics[b.dataset.del]));
}

function remove(ids) {
  return new Promise((ok, no) => {
    const t = db.transaction('cards', 'readwrite');
    ids.forEach(id => t.objectStore('cards').delete(id));
    t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error);
  });
}

function settings(msg = '') {
  panel = true;
  view('opts');
  const last = +localStorage.getItem('backup') || 0, lastDay = new Date(last).toDateString();
  const ago = lastDay === today() ? 'heute' : lastDay === yesterday() ? 'gestern' : `vor ${Math.round((Date.now() - last) / DAY)} Tagen`;
  const select = (id, label, options) => `<label class="opt">${label}<select id="${id}">${options.map(([v, n]) => `<option value="${v}" ${String(cfg[id]) === String(v) ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`;
  app.innerHTML = `${backButton}<h1>Einstellungen</h1>${msg ? `<p><b>${esc(msg)}</b></p>` : ''}
  ${select('preset', 'Design', PRESETS)}
  ${select('theme', 'Darstellung', [['system', 'Wie System'], ['light', 'Hell'], ['dark', 'Dunkel']])}
  ${select('size', 'Schriftgröße', [[15, 'Klein'], [17, 'Normal'], [20, 'Groß'], [23, 'Sehr groß']])}
  ${select('perDay', 'Neue Karten pro Tag', [[5, 5], [10, 10], [20, 20], [30, 30], [50, 50], [100, 100], [9999, 'Alle']])}
  ${select('why', '„Warum?“-Frage zeigen', [[true, 'An'], [false, 'Aus']])}
  <p><small>${last ? `Letzte Sicherung ${ago}.` : 'Noch keine Sicherung.'} Export und Import stehen links unten in der Bibliothek.</small></p>
  <details><summary>Kurze Anleitung</summary>
  <p><b>Karten importieren:</b> Mit „↓ Import“ in der Bibliothek eine Anki-Datei (.apkg) oder ein Backup laden. Beim Export aus Anki „Ältere Anki-Versionen unterstützen“ anhaken.</p>
  <p><b>Bibliothek:</b> „12 / 105“ heißt: Lernst du hier, sind heute 12 von 105 Karten dran.</p>
  <p><b>Lernen:</b> Beim Lernen erst selbst antworten, dann aufdecken und ehrlich bewerten. „Falsch“: nicht gewusst. „Mit Mühe“: richtig, aber mit Überlegen. „Sicher“: richtig ohne Zögern. „Sehr sicher“: sofort gewusst.</p>
  <p><b>Klausurtermin:</b> Beim Fach auf das Zahnrad tippen und das Datum eintragen. Die App verteilt die neuen Karten so, dass am Ende Zeit zum Wiederholen bleibt. Jede Karte kommt täglich, bis sie sitzt, also an zwei verschiedenen Tagen richtig war und zuletzt „Sicher“ oder „Sehr sicher“. In den letzten Tagen kommt jede noch einmal. Reicht das Tageslimit für neue Karten nicht für alle Fächer, haben Fächer mit Termin Vorrang.</p>
  <p><b>Umdrehen:</b> Mit „Richtung“ fragst du Frage, Antwort oder gemischt ab. Beide Richtungen teilen sich den Lernstand.</p>
  <p><b>Kartenarten:</b> Beim Erstellen „Normal“, „Bild“ oder „Lückentext“ wählen.</p>
  <p><b>Formeln:</b> Formeln zwischen <code>$ … $</code> (im Text) oder <code>$$ … $$</code> (eigene Zeile) schreiben. Ohne sie werden Brüche, Wurzeln und Indizes nicht korrekt dargestellt, sondern als Text mit Befehlen wie <code>\\frac</code> angezeigt. Die Knöpfe über dem Eingabefeld helfen beim Schreiben.</p>
  <p><b>Dino:</b> Jeder Tag, an dem du mindestens eine Karte bewertest, zählt. Karten, die du in unter einer Sekunde wegtippst, zählen nicht. Lässt du einen Tag aus, beginnt der Dino von vorn.</p>
  <p><b>Teilen:</b> Beim Fach auf das Zahnrad tippen, dann „Fach teilen“. Die Datei enthält nur die Karten, nicht deinen Lernstand.</p>
  <p><b>Sicherung:</b> Etwa einmal pro Woche „↑ Export“ tippen und die Datei in iCloud Drive ablegen. Ohne Sicherung sind gelöschte Daten weg. Zurückholen mit „↓ Import“. Hast du auf zwei Geräten gelernt, bleibt bei jeder Karte der neuere Lernstand. Achtung: Wer die App vom Home-Bildschirm löscht, löscht auch alle Karten.</p>
  </details>
  <p><small>Version 1.0 · 29.12.2026</small></p>`;
  up.onclick = () => home();
  for (const id of Object.keys(DEFAULTS)) {
    const el = document.getElementById(id);
    el.onchange = () => {
      cfg[id] = typeof DEFAULTS[id] === 'string' ? el.value : JSON.parse(el.value);
      localStorage.setItem('cfg', JSON.stringify(cfg)); applyCfg();
    };
  }
}

// Gleicher Bildname, anderer Inhalt (z. B. „image1.png“ aus zwei Sätzen): das neue Bild bekommt einen eigenen Namen,
// sonst würde es das vorhandene überschreiben. Der Name hängt am Inhalt, damit erneutes Importieren nichts verdoppelt.
function keepImagesApart(files, list) {
  const same = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
  for (const m of files) {
    const old = media.get(m.name);
    if (!old || same(old.data, m.data)) continue;
    const from = m.name, dot = from.lastIndexOf('.');
    const hash = m.data.reduce((h, v) => Math.imul(h ^ v, 16777619) >>> 0, 2166136261).toString(36);
    m.name = `${from.slice(0, dot)}-${hash}${from.slice(dot)}`;
    const names = [from, encodeURI(from)].map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const src = new RegExp(`(src=["']?)(?:${names})(?=["'\\s>])`, 'g');
    for (const c of list) {
      for (const key of ['front', 'back']) c[key] = c[key].replace(src, (_, pre) => pre + m.name);
      if (c.img === from) c.img = m.name;
    }
  }
}

// Fehlermeldungen: eigene Texte so zeigen, technische übersetzen
const explain = e => e.name === 'QuotaExceededError' ? 'Der Speicher ist voll. Es wurde nicht alles gespeichert.'
  : e.constructor === Error ? e.message : 'Das hat nicht geklappt. Die Datei ist vermutlich beschädigt oder unvollständig.';
window.addEventListener('unhandledrejection', e => {
  app.querySelectorAll('#ok,[data-g]').forEach(x => x.disabled = false);
  ask(e.reason?.name === 'QuotaExceededError' ? explain(e.reason) : 'Das Speichern hat nicht geklappt. Bitte noch einmal versuchen.');
});

// Anki-Dateien sind ZIP-Archive und beginnen mit „PK“; so ist egal, welcher Import-Knopf benutzt wird
const isZip = async file => (await file.slice(0, 2).text()) === 'PK';

async function importFile(file) {
  try {
    if (!await isZip(file)) return restore(file);
    app.textContent = 'Importiere …';
    const data = await readApkg(await file.arrayBuffer());
    const old = new Map(cards.map(c => [c.id, c]));
    keepImagesApart(data.media, data.cards);
    await write('media', data.media);
    await write('cards', data.cards.map(c => { const o = old.get(c.id); return o?.edited ? o : { ...o, ...c, deck: o?.moved ? o.deck : c.deck }; }));  // Lernstand bleibt erhalten
    await load(); scope = ''; home(`${data.cards.length} Karten importiert.`);
  } catch (e) { home(explain(e)); }
}

// Karten-HTML zurück in bearbeitbaren Text; Bilder und Tabellen werden zu Platzhaltern [Bild 1], [Tabelle 1]
function toText(html, images, tables = []) {
  const s = html.replace(/<table[\s\S]*?<\/table>/g, table => `[Tabelle ${tables.push(table)}]`).replace(/<img[^>]*>/g, tag => `[Bild ${images.push(tag)}]`)
    .replace(/\\\[|\\\]/g, '$$$$').replace(/\\\(|\\\)/g, '$$')
    .replace(/<br\s*\/?>|<\/(div|p|li)>/g, '\n').replace(/<hr[^>]*>/g, '\n');
  return new DOMParser().parseFromString(s, 'text/html').body.textContent.trim();
}

// Drei Kartenarten: normal, Bild (mit Überschrift) und Lückentext. Aus jeder [[Lücke]] wird eine eigene Karte.
const KINDS = [['', 'Normal'], ['img', 'Bild'], ['cloze', 'Lückentext']];
const GAP = /\[\[([\s\S]+?)\]\](?!\])/g;
// alle Karten, die aus demselben Lückentext entstanden sind
const siblings = c => c.kind === 'cloze' ? cards.filter(x => x.id.startsWith(c.id.replace(/\d+$/, ''))) : [c];

// Eingaben, die noch nicht gespeichert sind: vor dem Verlassen nachfragen
let unsaved = () => false;
const mayLeave = async () => !document.body.classList.contains('v-form') || !unsaved() || await ask('Eingabe verwerfen? Sie ist noch nicht gespeichert.', { ok: 'Verwerfen' });
// gilt auch für die Bibliothek daneben (iPad): den Tipp anhalten, fragen und dann ausführen
[side, gear].forEach(el => el.addEventListener('click', async e => {
  const hit = e.target.closest('button,label');
  if (!hit || hit.dataset.fold || !document.body.classList.contains('v-form') || !unsaved()) return;
  e.preventDefault(); e.stopPropagation();
  if (await mayLeave()) { unsaved = () => false; hit.click(); }
}, true));

function form(card, target_, back) {  // back: wohin danach (beim Lernen zurück zur Karte)
  panel = true;
  view('form');
  const images = [], tables = [];
  let kind = card?.kind || '', pictureName = card?.img || '', oldQ = '', oldA = '';
  if (kind) toText(card.back, images, tables);
  if (kind === 'cloze') { oldQ = card.src; oldA = card.extra; }
  else if (card) {
    const answer = card.back.startsWith(card.front) ? card.back.slice(card.front.length).replace(/^\s*<hr[^>]*>/, '') : card.back;
    oldQ = kind === 'img' ? card.title : toText(card.front, images, tables);
    oldA = toText(answer, images, tables);
  }
  const html = text => toHtml(text).replace(/\[Tabelle (\d+)\]/g, (m, n) => tables[n - 1] || m).replace(/\[Bild (\d+)\]/g, (m, n) => images[n - 1] || m);
  const done = () => back ? back() : card ? list(true) : home();
  let deck = card?.deck || target_, tableChanged = false;  // geänderte Tabelle: der Platzhalter im Text bleibt gleich
  app.innerHTML = `${backButton}<h2>${card ? 'Karte bearbeiten' : 'Neue Karte'}</h2>
  <div class="opt"><span id="where"></span><button class="back" id="change">Ändern</button></div>
  ${card ? '' : `<div class="row kinds">${KINDS.map(([v, n]) => `<button data-kind="${v}">${n}</button>`).join('')}</div>`}
  <textarea id="t" rows="1" placeholder="Überschrift" autocapitalize="off" autocorrect="off"></textarea>
  <div class="tools"><button id="gap">Lücke</button><button id="tab">Tabelle</button>${SNIPPETS.map((s, i) => `<button data-s="${i}">${s[0]}</button>`).join('')}<label class="btn"><span id="piclabel"></span><input type="file" id="pic" accept="image/*" hidden></label></div>
  <textarea id="f" autocapitalize="off" autocorrect="off"></textarea>
  <textarea id="b" rows="4" autocapitalize="off" autocorrect="off"></textarea>
  <small id="hint"></small>
  <div class="card" id="preview"></div>
  <button class="primary" id="ok">Speichern</button>${card ? '<button id="del">Karte löschen</button>' : ''}`;
  const showDeck = () => where.textContent = 'In: ' + label(deck);
  showDeck();
  change.onclick = async () => { const d = await chooseDeck(deck); if (d) { deck = d; showDeck(); library(); } };
  if (kind === 'img') t.value = oldQ; else f.value = oldQ;
  b.value = oldA;
  const state = () => [t.value, f.value, b.value, pictureName, deck].join('\n'), saved = state();
  unsaved = () => tableChanged || state() !== saved;

  // Karteninhalt aus den Feldern: eine Karte, beim Lückentext eine je Lücke
  const build = () => {
    if (kind === 'cloze') {
      const text = html(f.value), extra = b.value.trim() ? '<br><br>' + html(b.value) : '';
      return [...text.matchAll(GAP)].map((_, gap) => {
        const side = open => { let i = 0; return text.replace(GAP, (__, word) => i++ !== gap ? word : `<b class="cloze">${open ? word : '[…]'}</b>`); };
        return { front: side(false), back: side(true) + extra };
      });
    }
    const front = kind === 'img' ? (t.value.trim() ? `<b>${html(t.value.trim())}</b><br>` : '') + (pictureName ? `<img src="${pictureName}">` : '') : html(f.value);
    return [{ front, back: front + '<hr>' + html(b.value) }];
  };
  let target;
  const update = () => {
    const first = build()[0];
    const content = !first ? '' : kind === 'cloze' ? first.front + '<hr>' + first.back : first.back;
    preview.innerHTML = clean(content) + (window.MathJax?.typesetPromise ? '' : '<p><small>Formeldarstellung noch nicht geladen (Internet nötig).</small></p>');
    typeset();
  };
  const setKind = k => {
    kind = k;
    t.hidden = k !== 'img'; f.hidden = k === 'img'; gap.hidden = k !== 'cloze';
    f.rows = k === 'cloze' ? 4 : 3;
    f.placeholder = k === 'cloze' ? 'Ganzer Satz' : 'Eine Frage';
    b.placeholder = k === 'cloze' ? 'Zusatz nach dem Aufdecken (freiwillig)' : 'Antwort';
    piclabel.textContent = k !== 'img' ? '+ Bild' : pictureName ? 'Anderes Bild' : 'Bild wählen';
    hint.textContent = (k === 'cloze' ? 'Wort markieren und „Lücke“ tippen. Jede Lücke wird eine eigene Karte. Bei Formeln die ganze Formel samt $ markieren. '
      : 'Formeln zwischen $ … $ (im Text) oder $$ … $$ (eigene Zeile). ') + 'Tabelle ändern: in [Tabelle 1] tippen, dann „Tabelle“. ' + (card && !k ? 'Beim Speichern geht besondere Formatierung (z. B. fett) verloren.' : '');
    pic.parentElement.classList.toggle('main', k === 'img');  // beim Bildtyp ist das Bild die Hauptsache: oben und breit
    target = k === 'img' ? b : f;
    app.querySelectorAll('[data-kind]').forEach(x => x.classList.toggle('on', x.dataset.kind === k));
    update();
  };
  app.querySelectorAll('[data-kind]').forEach(btn => btn.onclick = () => setKind(btn.dataset.kind));
  [t, f, b].forEach(el => { el.onfocus = () => target = el; el.oninput = update; });
  t.onkeydown = e => { if (e.key === 'Enter') e.preventDefault(); };
  app.querySelectorAll('[data-s]').forEach(btn => btn.onclick = () => insert(target, SNIPPETS[btn.dataset.s][1]));
  gap.onclick = () => insert(f, '[[|]]');
  // Steht der Cursor in [Tabelle n], wird diese Tabelle geändert, sonst eine neue eingefügt
  tab.onclick = async () => {
    const el = target, at = el.selectionStart;
    const hit = [...el.value.matchAll(/\[Tabelle (\d+)\]/g)].find(m => at >= m.index && at <= m.index + m[0].length);
    const n = hit ? +hit[1] : 0;
    const old = n && tables[n - 1] && [...new DOMParser().parseFromString(tables[n - 1], 'text/html').querySelectorAll('tr')]
      .map(tr => [...tr.cells].map(cell => toText(cell.innerHTML, images)));
    const grid = await editTable(old || null);
    if (!grid) return;
    const table = `<table>${grid.map((row, r) => `<tr>${row.map(v => r ? `<td>${html(v)}</td>` : `<th>${html(v)}</th>`).join('')}</tr>`).join('')}</table>`;
    if (old) { tables[n - 1] = table; tableChanged = true; update(); }
    else insert(el, `[Tabelle ${tables.push(table)}]`);
  };
  pic.onchange = async () => {
    const file = pic.files[0];
    pic.value = '';
    if (!file) return;
    try {
      const name = await addImage(file);
      if (kind === 'img') { pictureName = name; setKind(kind); }
      else { images.push(`<img src="${name}">`); insert(target, `[Bild ${images.length}]`); }
    } catch { await ask('Dieses Bild konnte nicht gelesen werden.'); }
  };
  setKind(kind);
  up.onclick = async () => { if (await mayLeave()) done(); };
  if (card) del.onclick = async () => {
    const group = siblings(card);
    if (!await ask(group.length > 1 ? `Alle ${group.length} Karten dieses Lückentexts mit Lernstand löschen?` : 'Diese Karte mit Lernstand löschen?', { ok: 'Löschen' })) return;
    await remove(group.map(c => c.id));
    await load(); library(); done();
  };
  ok.onclick = async () => {
    const parts = build();
    const missing = kind === 'cloze' ? !parts.length && 'Markiere mindestens ein Wort und tippe „Lücke“.'
      : kind === 'img' ? (!pictureName && 'Es fehlt noch das Bild.') || (!b.value.trim() && 'Es fehlt noch die Antwort.')
      : (!f.value.trim() || !b.value.trim()) && 'Frage und Antwort ausfüllen.';
    if (missing) return ask(missing);
    ok.disabled = true;  // doppeltes Tippen legt sonst zwei Karten an
    const group = card ? siblings(card) : [];
    const base = card ? card.id.replace(/:\d+$/, '') : 'eigen:' + Date.now();
    // beim Lückentext bleibt der Lernstand beim selben Wort, auch wenn davor eine Lücke wegfällt oder dazukommt
    const word = c => c.back.match(/<b class="cloze">([\s\S]*?)<\/b>/)?.[1];
    const free = new Set(group), words = parts.map(part => kind === 'cloze' && word(part));
    const same = words.map(w => { const old = [...free].find(x => w && word(x) === w); free.delete(old); return old?.id; });
    const taken = new Set(same);
    const ids = parts.map((_, i) => {
      if (kind !== 'cloze') return card?.id || base;
      if (same[i]) return same[i];
      let k = i; while (taken.has(`${base}:${k}`)) k++;  // nur umgeschriebenes Wort: gleiche Stelle
      taken.add(`${base}:${k}`);
      return `${base}:${k}`;
    });
    const result = parts.map((part, i) => {
      const id = ids[i];
      // der Lernstand bleibt an seiner Karte
      const c = { ...group.find(x => x.id === id), id, deck };
      if (kind) Object.assign(c, part, { kind }, kind === 'cloze' ? { src: f.value, extra: b.value } : { title: t.value, img: pictureName });
      // unveränderter Text behält die ursprüngliche Formatierung
      else if (!card || tableChanged || f.value !== oldQ || b.value !== oldA) Object.assign(c, part);
      c.changed = Date.now();
      if (card) { c.edited = true; if (deck !== card.deck) c.moved = true; }
      return c;
    });
    await write('cards', result);
    await remove(group.map(x => x.id).filter(id => !result.some(c => c.id === id)));  // weggefallene Lücken
    await load(); library();
    if (card) return done();
    f.value = b.value = t.value = ''; pictureName = ''; images.length = tables.length = 0; setKind(kind); ok.disabled = false; (kind === 'img' ? t : f).focus();
  };
}

// Popup zum Ausfüllen einer Tabelle; die erste Zeile ist die Kopfzeile. Liefert die Felder oder null.
function editTable(start) {
  return new Promise(done => {
    const d = popup();
    let grid = (start || [['', ''], ['', ''], ['', '']]).map(row => [...row]);
    d.innerHTML = `<p><b>Tabelle</b></p><div class="body">
      <div class="tools"><button type="button" data-t="r+">+ Zeile</button><button type="button" data-t="r-">− Zeile</button><button type="button" data-t="c+">+ Spalte</button><button type="button" data-t="c-">− Spalte</button></div>
      <p class="cap">Wahrheitstabelle vorbereiten:</p><div class="tools"><button type="button" data-w="2">2 Eingänge</button><button type="button" data-w="3">3 Eingänge</button></div>
      <div id="grid"></div></div>
      <div class="row"><button type="button">Abbrechen</button><button type="button" class="primary">Einfügen</button></div>`;
    const box = d.querySelector('#grid'), [no, yes] = d.querySelectorAll('.row button');
    const draw = () => {
      box.style.gridTemplateColumns = `repeat(${grid[0].length}, minmax(56px, 1fr))`;
      box.innerHTML = grid.map((row, r) => row.map((_, c) => `<textarea rows="1" data-r="${r}" data-c="${c}" class="${r ? '' : 'th'}" aria-label="Zeile ${r + 1}, Spalte ${c + 1}" autocapitalize="off" autocorrect="off"></textarea>`).join('')).join('');
      box.querySelectorAll('textarea').forEach(el => {
        el.value = grid[el.dataset.r][el.dataset.c];
        el.oninput = () => grid[el.dataset.r][el.dataset.c] = el.value;
        el.onkeydown = e => { if (e.key === 'Enter') e.preventDefault(); };
      });
    };
    d.querySelectorAll('[data-t]').forEach(btn => btn.onclick = () => {
      const t = btn.dataset.t;
      if (t === 'r+' && grid.length < 12) grid.push(grid[0].map(() => ''));
      if (t === 'r-' && grid.length > 2) grid.pop();
      if (t === 'c+' && grid[0].length < 6) grid.forEach(row => row.push(''));
      if (t === 'c-' && grid[0].length > 1) grid.forEach(row => row.pop());
      draw();
    });
    d.querySelectorAll('[data-w]').forEach(btn => btn.onclick = () => {
      const n = +btn.dataset.w;
      grid = [[...'ABC'.slice(0, n), 'Y'], ...Array.from({ length: 2 ** n }, (_, i) => [...i.toString(2).padStart(n, '0'), ''])];
      draw();
    });
    const end = result => { d.close(); done(result); };
    no.onclick = () => end(null);
    yes.onclick = () => end(grid);
    draw();
  });
}

// Foto verkleinern (längste Seite 1600 Pixel) und bei den Medien ablegen
async function addImage(file) {
  const bitmap = await createImageBitmap(file), k = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * k); canvas.height = Math.round(bitmap.height * k);
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height);  // durchsichtige Zeichnungen bleiben lesbar
  g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.85));
  const item = { name: `eigen-${Date.now()}.jpg`, type: 'image/jpeg', data: new Uint8Array(await blob.arrayBuffer()) };
  await write('media', [item]);
  media.set(item.name, item);
  return item.name;
}

// Karten des gewählten Bereichs
let search = '';
function list(keep) {  // keep: nach dem Bearbeiten zurück, die Suche bleibt stehen
  panel = true;
  view('cards');
  app.innerHTML = `${backButton}<h2>${esc(scope ? label(scope) : 'Alle Karten')}</h2><textarea id="q" rows="1" autocapitalize="off" autocorrect="off" placeholder="Suchen …"></textarea><div id="hits"></div>`;
  up.onclick = () => home();
  const all = cards.filter(c => inScope(c.deck)).map(c => ({ c, text: toText(c.front, []), deck: label(c.deck) }));
  const update = () => {
    search = q.value;
    const found = all.filter(x => x.text.toLowerCase().includes(search.toLowerCase()));
    hits.innerHTML = found.slice(0, 100).map((x, i) => `<button class="item" data-i="${i}">${esc(x.text.slice(0, 90) || '(Bild)')}<br><small>${esc(x.deck)}</small></button>`).join('') +
      `<p><small>${found.length > 100 ? `100 von ${found.length} Karten. Such genauer.` : `${found.length} Karten`}</small></p>`;
    hits.querySelectorAll('[data-i]').forEach(btn => btn.onclick = () => form(found[btn.dataset.i].c));
  };
  q.value = keep ? search : ''; q.oninput = update; q.onkeydown = e => { if (e.key === 'Enter') e.preventDefault(); }; update();
}

// Sicherheit einer Karte (0 bis 1): Abrufwahrscheinlichkeit, gewichtet mit der Stabilität (voll ab 21 Tagen)
const safety = c => c.s ? Math.min(1, c.s / 21) * Math.pow(1 + (19 / 81) * Math.max(0, (Date.now() - c.last) / DAY) / c.s, -0.5) : 0;

function stats() {
  panel = true;
  view('stats');
  const log = cards.flatMap(c => c.log || []);
  const day = t => new Date(t).toDateString();
  const recent = log.filter(([t]) => t > Date.now() - 30 * DAY);
  const seen = cards.filter(c => c.s);
  const pie = (title, parts) => {
    const total = parts.reduce((a, p) => a + p[1], 0);
    let at = 0;
    const stops = parts.map(([, n, color]) => `${color} ${at}% ${at += total ? 100 * n / total : 0}%`).join(',');
    return `<section><b>${title}</b><div class="pie" style="background:${total ? `conic-gradient(${stops})` : '#8883'}"><span>${total}</span></div>
      <ul>${parts.map(([label, n, color]) => `<li><i style="background:${color}"></i>${label}: ${n}</li>`).join('')}</ul></section>`;
  };
  const rows = [...new Set(cards.map(c => c.deck))].sort((a, z) => a.localeCompare(z, 'de')).map(d => {
    const own = cards.filter(c => c.deck === d);
    const p = Math.round(100 * own.reduce((a, c) => a + safety(c), 0) / own.length);
    return `<tr><td>${esc(label(d))}</td><td><span class="meter"><i style="width:${p}%;background:${p < 40 ? 'var(--c1)' : p < 70 ? 'var(--c2)' : 'var(--c4)'}"></i></span></td><td>${p} %</td></tr>`;
  }).join('');
  app.innerHTML = `<div class="board">${backButton}
  <div class="tiles"><div><b>${log.filter(([t]) => day(t) === day(Date.now())).length}</b>heute</div><div><b>${streakCount()}</b>Tage in Folge</div><div><b>${recent.length ? Math.round(100 * recent.filter(([, g]) => g > 1).length / recent.length) + ' %' : '–'}</b>gewusst</div></div>
  <div class="pies">${pie('Kartenstand', [['Neu', cards.length - seen.length, '#8c9bb0'], ['Im Aufbau', seen.filter(c => c.s < 21).length, 'var(--c2)'], ['Sicher', seen.filter(c => c.s >= 21).length, 'var(--c4)']])}
  ${pie('Antworten, 30 Tage', ['Falsch', 'Mit Mühe', 'Sicher', 'Sehr sicher'].map((n, i) => [n, recent.filter(([, g]) => g === i + 1).length, `var(--c${i + 1})`]))}</div>
  <div class="table"><table><tr><th>Themenbereich</th><th></th><th>Sicher</th></tr>${rows}</table></div></div>`;
  up.onclick = () => home();
}

// Ansicht umschalten (steuert per CSS, was sichtbar ist)
function view(name) {
  document.body.className = 'v-' + name + (panel ? ' open' : '');
  window.scrollTo(0, 0);
}
gear.onclick = () => db && settings();
chart.onclick = () => db && stats();
// Tippen neben ein Feld schließt die Tastatur (pointerup: Wischen zum Scrollen zählt nicht)
document.addEventListener('pointerup', e => {
  const a = document.activeElement;
  if (a?.matches('textarea') && !e.target.closest('input,textarea,button,label,select,a')) a.blur();
});
// iOS zeigt den gedrückten Zustand (:active) nur, wenn auf Berührungen gehört wird
document.addEventListener('touchstart', () => {}, { passive: true });
// Zoomen abschalten (Zwei-Finger-Geste)
['gesturestart', 'gesturechange'].forEach(t => document.addEventListener(t, e => e.preventDefault(), { passive: false }));

let past = [];  // bewertete Karten dieser Runde, für „Vorherige“
// Durchklicken bemerken: Zeit von der Frage bis zur Bewertung, und wie viele Karten hintereinander zu schnell waren
const TOO_FAST = 1000;
let shownAt = 0, rushed = 0;
function start(list) {
  past = []; rushed = 0;
  queue = [...list];
  for (let i = queue.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [queue[i], queue[j]] = [queue[j], queue[i]]; }  // gemischt
  flipped.clear();
  for (const c of queue) if (!c.front.includes('class="cloze') && (cfg.dir === 'back' || (cfg.dir === 'mix' && Math.random() < 0.5))) flipped.add(c.id);
  show(false);
}

function fitImages() {
  const images = [...app.querySelectorAll('.card img')];
  if (document.body.classList.contains('v-study') === false || !images.length) return;
  images.forEach(i => i.style.maxHeight = '');
  // zweimal, weil sich nach dem ersten Verkleinern die Höhen noch ändern können
  for (let pass = 0; pass < 2; pass++) {
    const over = document.documentElement.scrollHeight - window.innerHeight;
    if (over <= 0) return;
    const total = images.reduce((sum, i) => sum + i.offsetHeight, 0);
    images.forEach(i => i.style.maxHeight = Math.max(80, Math.floor(i.offsetHeight * (total - over) / total)) + 'px');
  }
}
window.addEventListener('resize', fitImages);

function show(open) {
  const c = queue[0];
  const done = 'Fertig für jetzt.' + (+localStorage.getItem('backup') > Date.now() - 7 * DAY ? '' : ' Denk an die Sicherung.');
  if (!c && !past.length) return home(done);
  panel = true; view('study');
  if (!open) shownAt = performance.now();
  // oben: links raus, rechts vorherige Karte und Bearbeiten
  const top = `<button class="back" id="quit">‹ Beenden</button><div id="acts">${past.length ? `<button id="prev" aria-label="Vorherige Karte">${BACK}</button>` : ''}${c ? `<button id="edit" aria-label="Karte bearbeiten">${PENCIL}</button>` : ''}</div>`;
  const wire = () => {
    quit.onclick = () => home();
    if (past.length) document.getElementById('prev').onclick = previous;
  };
  // nach der letzten Karte noch hier bleiben, damit man sich korrigieren kann
  if (!c) { app.innerHTML = `${top}<p><b>${done}</b></p>`; return wire(); }
  app.innerHTML = `${top}<small>Noch ${queue.length} · ${esc(label(c.deck))}</small><div class="card">${clean(!flipped.has(c.id) ? (open ? c.back : c.front) : answerOf(c) + (open ? '<hr>' + c.front : ''))}</div>` +
    (open ? `${cfg.why ? '<p><small>Kurz für dich: Warum stimmt das?</small></p>' : ''}<div class="row">${['Falsch', 'Mit Mühe', 'Sicher', 'Sehr sicher'].map((n, i) => `<button class="g${i + 1}" data-g="${i + 1}">${n}</button>`).join('')}</div>`
          : '<button class="primary" id="flip">Antwort zeigen</button>') ;
  window.scrollTo(0, 0);
  app.querySelectorAll('.card img').forEach(i => i.onload = fitImages);
  fitImages();
  typeset()?.then(fitImages);
  wire();
  document.getElementById('edit').onclick = () => editInStudy(c, open);
  if (!open) flip.onclick = () => show(true);
  app.querySelectorAll('[data-g]').forEach(btn => btn.onclick = async () => {
    app.querySelectorAll('[data-g]').forEach(x => x.disabled = true);
    const g = +btn.dataset.g, next = rate(c, g, Date.now());
    quick = performance.now() - shownAt < TOO_FAST;
    next.log = [...(c.log || []), quick ? [next.last, g, 1] : [next.last, g]];  // 1: zu schnell, zählt nicht für den Dino
    if (!c.s) next.first = today();
    await write('cards', [next]);
    if (!quick) { countDay(); showDino(); }
    cards[cards.findIndex(x => x.id === c.id)] = next;
    past.push({ card: c, queue: [...queue] });
    queue.shift(); if (next.relearn) queue.splice(Math.min(g === 1 ? 5 : 8, queue.length), 0, next);  // noch nicht 2× richtig: kommt wieder
    rushed = quick && g > 1 ? rushed + 1 : 0;  // „Falsch“ darf schnell gehen
    if (rushed === 3) {
      rushed = 0;
      if (await ask('Das ging sehr schnell. Hast du die letzten drei Karten wirklich beantwortet?', { ok: 'Nochmal zeigen', cancel: 'Ja, weiter' })) for (let i = 0; i < 3; i++) await undo();
    }
    show(false);
  });
}

// Bewertung zurücknehmen: Lernstand und Reihenfolge wie vor dem Tipp
async function undo() {
  const last = past.pop();
  await write('cards', [last.card]);
  cards[cards.findIndex(x => x.id === last.card.id)] = last.card;
  queue = last.queue;
}
async function previous() {
  document.getElementById('prev').disabled = true;
  await undo();
  shownAt = -Infinity; rushed = 0;  // schon gesehen, Korrigieren darf schnell gehen
  show(true);
}

function editInStudy(card, open) {
  form(card, null, async () => {
    // Änderungen in die laufende Runde übernehmen, gelöschte Karten fallen raus
    const now = new Map(cards.map(x => [x.id, x]));
    const fresh = list => list.filter(x => now.has(x.id)).map(x => now.get(x.id));
    queue = fresh(queue);
    const keep = x => ({ ...x, ...content(now.get(x.id)) });
    past = past.filter(p => now.has(p.card.id)).map(p => ({ card: keep(p.card), queue: p.queue.filter(x => now.has(x.id)).map(keep) }));
    show(open && now.has(card.id));
  });
}

const toB64 = u => { let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); };
const fromB64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

const pack = list => list.map(m => ({ ...m, data: toB64(m.data) }));
async function send(content, name) {
  const file = new File([JSON.stringify({ app: 'karten', ...content })], name, { type: 'application/json' });
  if (navigator.canShare?.({ files: [file] })) return navigator.share({ files: [file] });
  const link = document.createElement('a'); link.href = URL.createObjectURL(file); link.download = file.name; link.click();
}
async function backup() {
  try {
    await send({ folders: stored(), streak: streakData(), exams: exams(), cards, media: pack([...media.values()]) }, `karten-sicherung-${iso(new Date())}.json`);
    localStorage.setItem('backup', Date.now()); home('Sicherung erstellt.');
  } catch (e) { if (e.name !== 'AbortError') home('Sicherung fehlgeschlagen: ' + e.message); }
}

// Lernstand einer Karte vom Inhalt trennen
const progress = ({ s, d, last, due, log, first, streak, relearn, streakDay }) => ({ s, d, last, due, log, first, streak, relearn, streakDay });
const content = ({ s, d, last, due, log, first, streak, relearn, streakDay, ...rest }) => rest;

// Ein Fach oder Thema weitergeben: nur die Karten und ihre Bilder, ohne Lernstand
async function shareFolder(path) {
  const list = cards.filter(c => inside(c.deck, path)).map(content);
  if (!list.length) return ask('Hier gibt es noch keine Karten zum Teilen.');
  const used = new Set();
  for (const c of list) {
    if (c.img) used.add(c.img);
    if (!/<img/i.test(c.front + c.back)) continue;
    new DOMParser().parseFromString(c.front + c.back, 'text/html').querySelectorAll('img').forEach(i => {
      const src = i.getAttribute('src') || ''; used.add(src);
      try { used.add(decodeURIComponent(src)); } catch {}
    });
  }
  const name = label(path).replace(/[^\p{L}\d]+/gu, '-').replace(/^-|-$/g, '');
  try { await send({ folders: stored().filter(d => inside(d, path)), cards: list, media: pack([...media.values()].filter(m => used.has(m.name))) }, `karten-${name || 'fach'}.json`); }
  catch (e) { if (e.name !== 'AbortError') ask('Teilen hat nicht geklappt: ' + e.message); }
}

// Gleiche Karte hier und in der Datei: der jüngere Lernstand und der zuletzt geänderte Text gewinnen
function merge(here, file) {
  if (!here) return file;
  const newer = (here.last || 0) > (file.last || 0) ? here : file;
  const log = [...new Map([...(here.log || []), ...(file.log || [])].map(x => [x[0], x])).values()].sort((x, y) => x[0] - y[0]);
  return { ...content((here.changed || 0) > (file.changed || 0) ? here : file), ...progress(newer), ...(log.length ? { log } : {}) };
}

async function restore(file) {
  try {
    if (await isZip(file)) return importFile(file);
    let d; try { d = JSON.parse(await file.text()); } catch { throw new Error('Diese Datei ist weder ein Anki-Satz (.apkg) noch eine Sicherung dieser App.'); }
    if (d.app !== 'karten') throw new Error('Das ist keine Sicherung dieser App.');
    if (!Array.isArray(d.cards) || !Array.isArray(d.media)) throw new Error('Die Sicherung ist unvollständig.');
    const local = new Map(cards.map(c => [c.id, c]));
    const kept = d.cards.filter(c => (local.get(c.id)?.last || 0) > (c.last || 0)).length;
    const files = d.media.map(m => ({ ...m, data: fromB64(m.data) }));
    keepImagesApart(files, d.cards);
    await write('media', files);
    await write('cards', d.cards.map(c => merge(local.get(c.id), c)));
    saveFolders([...stored(), ...(d.folders || [])]);
    saveExams({ ...d.exams, ...exams() });
    // die Serie mit dem jüngeren Lerntag gewinnt
    if (Date.parse(d.streak?.day) > (Date.parse(streakData().day) || 0)) saveStreak(+d.streak.n || 1, d.streak.day);
    await load(); streakFromLog(); scope = '';
    home(`${d.cards.length} Karten eingelesen.${kept ? ` Bei ${kept} war der Lernstand hier neuer und bleibt.` : ''}`);
  } catch (e) { home(explain(e)); }
}

(async () => {
  applyCfg();
  const open = indexedDB.open('karten', 1);
  open.onupgradeneeded = () => { open.result.createObjectStore('cards', { keyPath: 'id' }); open.result.createObjectStore('media', { keyPath: 'name' }); };
  db = await req(open);
  navigator.storage?.persist?.();
  navigator.serviceWorker?.register('sw.js');
  await load(); streakFromLog(); home();
  // am nächsten Tag den Dino neu zeichnen, wenn die App wieder nach vorn kommt
  document.addEventListener('visibilitychange', () => { if (!document.hidden && document.body.classList.contains('v-home') && !document.querySelector('.veil')) home(); });
})().catch(e => app.textContent = 'Fehler: ' + e.message);
