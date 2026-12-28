// Anki-Import (ZIP + SQLite), Kartenvorlagen und Zeitplan (FSRS-4.5). Ohne Fremdbibliotheken.
const td = new TextDecoder();

async function unzip(buf) {
  const b = new Uint8Array(buf), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let e = b.length - 22;
  while (e >= 0 && v.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('Das ist keine Anki-Datei (.apkg).');
  let p = v.getUint32(e + 16, true);
  const out = new Map();
  for (let i = 0; i < v.getUint16(e + 10, true); i++) {
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true);
    const n = v.getUint16(p + 28, true), x = v.getUint16(p + 30, true), c = v.getUint16(p + 32, true);
    const off = v.getUint32(p + 42, true);
    const name = td.decode(b.subarray(p + 46, p + 46 + n));
    const start = off + 30 + v.getUint16(off + 26, true) + v.getUint16(off + 28, true);
    const raw = b.subarray(start, start + size);
    out.set(name, async () => method === 0 ? raw : new Uint8Array(await new Response(
      new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()));
    p += 46 + n + x + c;
  }
  return out;
}

function sqlite(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ps = v.getUint16(16) === 1 ? 65536 : v.getUint16(16), U = ps - b[20];
  const varint = p => {
    let r = 0;
    for (let i = 0; i < 8; i++) { r = r * 128 + (b[p + i] & 127); if (!(b[p + i] & 128)) return [r, p + i + 1]; }
    return [r * 256 + b[p + 8], p + 9];
  };
  const value = (t, d, p) => {
    if (t === 0) return [null, 0];
    if (t <= 6) {
      const n = [1, 2, 3, 4, 6, 8][t - 1];
      let r = 0n;
      for (let i = 0; i < n; i++) r = (r << 8n) | BigInt(d[p + i]);
      return [Number(BigInt.asIntN(n * 8, r)), n];
    }
    if (t === 7) return [new DataView(d.buffer, d.byteOffset + p, 8).getFloat64(0), 8];
    if (t === 8 || t === 9) return [t - 8, 0];
    const n = (t - 12 - (t % 2)) / 2, s = d.subarray(p, p + n);
    return [t % 2 ? td.decode(s) : s, n];
  };
  function record(d) {
    let p = 0;
    const vi = () => { let r = 0, x; do { x = d[p++]; r = r * 128 + (x & 127); } while (x & 128); return r; };
    const hl = vi(), types = [];
    while (p < hl) types.push(vi());
    let q = hl;
    return types.map(t => { const [val, n] = value(t, d, q); q += n; return val; });
  }
  function walk(page, rows) {
    const base = (page - 1) * ps, h = base + (page === 1 ? 100 : 0);
    const kind = b[h], n = v.getUint16(h + 3), arr = h + (kind === 5 ? 12 : 8);
    for (let i = 0; i < n; i++) {
      let p = base + v.getUint16(arr + 2 * i);
      if (kind === 5) { walk(v.getUint32(p), rows); continue; }
      let len, rowid;
      [len, p] = varint(p); [rowid, p] = varint(p);
      const X = U - 35, M = Math.floor((U - 12) * 32 / 255) - 23, K = M + ((len - M) % (U - 4));
      const local = len <= X ? len : (K <= X ? K : M);
      const data = new Uint8Array(len);
      data.set(b.subarray(p, p + local));
      let got = local, next = len > local ? v.getUint32(p + local) : 0;
      while (next && got < len) {
        const o = (next - 1) * ps, take = Math.min(U - 4, len - got);
        data.set(b.subarray(o + 4, o + 4 + take), got);
        got += take; next = v.getUint32(o);
      }
      rows.push({ rowid, cols: record(data) });
    }
    if (kind === 5) walk(v.getUint32(h + 8), rows);
    return rows;
  }
  const master = walk(1, []);
  return name => {
    const t = master.find(r => r.cols[0] === 'table' && r.cols[1] === name);
    return t ? walk(t.cols[3], []) : [];
  };
}

function render(tpl, fields, ord, back, front) {
  let s = tpl;
  const filled = n => (fields[n] || '').replace(/<(?!img)[^>]*>|&nbsp;/g, '').trim() !== '';
  const cond = /\{\{([#^])([^}]+)\}\}([\s\S]*?)\{\{\/\2\}\}/g;
  for (let i = 0; i < 5; i++) s = s.replace(cond, (_, k, n, inner) => (k === '#') === filled(n) ? inner : '');
  return s.replace(/\{\{([^}]+)\}\}/g, (_, expr) => {
    if (expr === 'FrontSide') return front || '';
    const parts = expr.split(':'), name = parts.pop(), val = fields[name] || '';
    if (parts.includes('type')) return '';
    if (parts.includes('cloze'))
      return val.replace(/\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}(?!\})/g, (_, n, text, hint) =>
        +n !== ord + 1 ? text : back ? `<b class="cloze">${text}</b>` : `<b class="cloze">[${hint || '…'}]</b>`);
    return val;
  });
}

const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };

async function readApkg(buf) {
  const zip = await unzip(buf);
  const dbName = zip.has('collection.anki21') ? 'collection.anki21' : 'collection.anki2';
  if (zip.has('collection.anki21b') || !zip.has(dbName))
    throw new Error('Neues Anki-Format. Bitte beim Exportieren „Ältere Anki-Versionen unterstützen“ anhaken.');
  const table = sqlite(await zip.get(dbName)());
  const col = table('col')[0].cols;          // Spalte 9 = Notiztypen, 10 = Stapel
  const models = JSON.parse(col[9]), decks = JSON.parse(col[10]);
  const notes = new Map(table('notes').map(r => [r.rowid, r.cols]));
  const cards = [];
  for (const { cols: c } of table('cards')) {
    const note = notes.get(c[1]); if (!note) continue;
    const model = models[note[2]]; if (!model) continue;
    const values = note[6].split('\x1f');
    const fields = Object.fromEntries(model.flds.map((f, i) => [f.name, values[i] || '']));
    const t = model.type === 1 ? model.tmpls[0] : model.tmpls[c[3]]; if (!t) continue;
    const front = render(t.qfmt, fields, c[3], false);
    cards.push({ id: note[1] + ':' + c[3], deck: decks[c[2]]?.name || 'Import', front, back: render(t.afmt, fields, c[3], true, front) });
  }
  const media = [];
  if (zip.has('media')) {
    const map = JSON.parse(td.decode(await zip.get('media')()));
    for (const [key, name] of Object.entries(map)) {
      const type = MIME[name.split('.').pop().toLowerCase()];
      if (type && zip.has(key)) media.push({ name, type, data: await zip.get(key)() });
    }
  }
  return { cards, media };
}

// Zeitplan: FSRS-4.5 mit Standardgewichten. Note g: 1 falsch, 2 mit Mühe, 3 sicher, 4 sehr sicher.
const W = [0.4872, 1.4003, 3.7145, 13.8206, 5.1618, 1.2298, 0.8975, 0.031, 1.6474, 0.1367, 1.0461, 2.1072, 0.0793, 0.3246, 1.587, 0.2272, 2.8755];
const DAY = 864e5;
const clamp = (x, a, z) => Math.min(z, Math.max(a, x));

function schedule(card, g, now) {
  let s, d;
  if (!card.s) {
    s = W[g - 1];
    d = clamp(W[4] - (g - 3) * W[5], 1, 10);
  } else {
    const t = Math.max(0, (now - card.last) / DAY), R = Math.pow(1 + (19 / 81) * t / card.s, -0.5);
    d = clamp(W[7] * W[4] + (1 - W[7]) * (card.d - W[6] * (g - 3)), 1, 10);
    s = g === 1
      ? Math.min(card.s, W[11] * Math.pow(card.d, -W[12]) * (Math.pow(card.s + 1, W[13]) - 1) * Math.exp(W[14] * (1 - R)))
      : card.s * (1 + Math.exp(W[8]) * (11 - card.d) * Math.pow(card.s, -W[9]) * (Math.exp(W[10] * (1 - R)) - 1) * (g === 2 ? W[15] : g === 4 ? W[16] : 1));
  }
  // „falsch“ kommt nach 10 Minuten wieder, sonst nach gerundeter Stabilität in Tagen (90 % Behaltensziel)
  const due = g === 1 ? now + 10 * 60e3 : now + Math.max(1, Math.round(s)) * DAY;
  return { ...card, s, d, last: now, due };
}

// Fahrschul-Regel obendrauf: Nach „Falsch“ braucht es 2× richtig hintereinander. Einen großen Abstand gibt es erst,
// wenn die Karte an zwei verschiedenen Tagen richtig war, egal wie sicher man sich beim ersten Mal war.
function rate(card, g, now) {
  const next = schedule(card, g, now), day = new Date(now).toDateString();
  // Karten aus früheren Versionen: zuletzt richtig gilt als bestätigt
  let streak = card.streak ?? (card.s && card.log?.at(-1)?.[1] > 1 ? 2 : 0);
  let relearn = card.relearn || 0, streakDay = card.streakDay;  // relearn: so oft muss es noch richtig sein
  if (g === 1) { streak = 0; relearn = 2; }
  else if (relearn) { if (!--relearn) { streak = 1; streakDay = day; } }
  else if (streak !== 1 || streakDay !== day) { streak++; streakDay = day; }
  let due = next.due;
  if (relearn) due = now + 10 * 60e3;
  else if (streak < 2) due = Math.min(due, new Date(now).setHours(24, 0, 0, 0));  // spätestens morgen nochmal
  return { ...next, streak, relearn, streakDay, due };
}

if (typeof module !== 'undefined') module.exports = { readApkg, render, schedule, rate };
