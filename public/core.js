// Palimpsest core: the record of how a text came to be.
// Pure functions, no DOM, no network — runs in the app, inside exported proof files, and in Node tests.
//
// A record is:
//   { format: 'palimpsest/1', id, title, created, sessions: [{ start, ops, events }], final, chain }
// An op is [t, pos, del, ins, kind]: at t ms into the session, the text `del` at `pos` was replaced by `ins`.
// Because every op carries the text it removed, the whole history can be replayed and checked.

export const FORMAT = 'palimpsest/1';
export const KINDS = { t: 'typed', p: 'pasted', r: 'dropped in', b: 'inserted in one go', a: 'autocorrected', u: 'restored by undo', y: 'restored by redo', d: 'deleted', c: 'cut', o: 'other' };
const ACTIVE_GAP = 30000; // pauses longer than this do not count as writing time

// ---- SHA-256 (synchronous, so the chain can be computed anywhere) ----------------------------
const K = new Uint32Array(64);
{
  let n = 0;
  for (let c = 2; n < 64; c++) {
    let prime = true;
    for (let d = 2; d * d <= c; d++) if (c % d === 0) { prime = false; break; }
    if (prime) K[n++] = (Math.cbrt(c) % 1) * 4294967296;
  }
}
export function sha256(str) {
  const msg = new TextEncoder().encode(str);
  const len = msg.length;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(msg);
  padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor((len * 8) / 4294967296));
  dv.setUint32(padded.length - 4, (len * 8) >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let o = 0; o < padded.length; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15], b = w[i - 2];
      w[i] = (w[i - 16] + (((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3)) + w[i - 7] + (((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10))) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
      const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  return [...h].map((x) => x.toString(16).padStart(8, '0')).join('');
}

// ---- building a record -------------------------------------------------------------------------
export function newRecord(now = new Date()) {
  const rnd = Array.from({ length: 4 }, () => Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, '0')).join('');
  return { format: FORMAT, id: rnd, title: '', created: now.toISOString(), sessions: [], final: '', chain: '' };
}
export function startSession(rec, now = new Date()) {
  rec.sessions.push({ start: now.toISOString(), ops: [], events: [] });
  return rec.sessions[rec.sessions.length - 1];
}

/** The single replacement that turns `prev` into `cur` (common prefix and suffix removed). */
export function diff(prev, cur) {
  if (prev === cur) return null;
  const max = Math.min(prev.length, cur.length);
  let p = 0;
  while (p < max && prev.charCodeAt(p) === cur.charCodeAt(p)) p++;
  let s = 0;
  while (s < max - p && prev.charCodeAt(prev.length - 1 - s) === cur.charCodeAt(cur.length - 1 - s)) s++;
  return { pos: p, del: prev.slice(p, prev.length - s), ins: cur.slice(p, cur.length - s) };
}

/** Classify an edit from the browser's inputType. Honest by construction: anything unknown is not "typed". */
export function kindOf(inputType, ins, del) {
  const it = inputType || '';
  if (it === 'insertFromPaste' || it === 'insertFromPasteAsQuotation' || it === 'insertFromYank') return 'p';
  if (it === 'insertFromDrop') return 'r';
  if (it === 'historyUndo') return 'u';
  if (it === 'historyRedo') return 'y';
  if (it === 'deleteByCut') return 'c';
  if (it === 'insertReplacementText') return 'a';
  if (!ins) return 'd';
  if (it === 'insertText' || it === 'insertCompositionText' || it === 'insertLineBreak' || it === 'insertParagraph' || it === 'insertFromComposition') {
    return ins.length > 40 ? 'b' : 't'; // a whole paragraph arriving in one keystroke was not typed
  }
  return ins.length > 2 ? 'b' : 'o';
}

export const applyOp = (text, op) => text.slice(0, op[1]) + op[3] + text.slice(op[1] + op[2].length);

// ---- reading a record ----------------------------------------------------------------------------
/** All ops in order with wall-clock time and a compressed "active" clock. */
export function flatten(rec) {
  const out = [];
  let active = 0;
  rec.sessions.forEach((s, si) => {
    const base = Date.parse(s.start);
    let prevT = 0;
    s.ops.forEach((op, oi) => {
      const gap = oi === 0 ? 0 : Math.max(0, op[0] - prevT);
      active += Math.min(gap, ACTIVE_GAP);
      prevT = op[0];
      out.push({ s: si, t: op[0], wall: base + op[0], gap, active, pos: op[1], del: op[2], ins: op[3], k: op[4], firstOfSession: oi === 0 });
    });
  });
  return out;
}

/** Hash chain over the whole history. Any digest along the way can be handed out as a checkpoint. */
export function chain(rec) {
  let h = sha256(`${FORMAT}|${rec.id}|${rec.created}`);
  const digests = [];
  for (const s of rec.sessions) {
    h = sha256(`${h}|S|${s.start}`);
    for (const op of s.ops) {
      h = sha256(`${h}|${JSON.stringify(op)}`);
      digests.push(h);
    }
  }
  return { digest: h, digests };
}

export function textAt(flat, n, from = '', fromIndex = 0) {
  let text = from;
  for (let i = fromIndex; i < n; i++) text = text.slice(0, flat[i].pos) + flat[i].ins + text.slice(flat[i].pos + flat[i].del.length);
  return text;
}

/**
 * Check a record against itself. Returns problems (things that must not happen in a genuine
 * record) and notes (things a reader should weigh).
 */
export function verify(rec) {
  const problems = [], notes = [];
  if (!rec || rec.format !== FORMAT || !Array.isArray(rec.sessions)) return { ok: false, problems: ['This is not a Palimpsest record.'], notes, text: '', digests: [] };
  let text = '';
  let n = 0, lastStart = -Infinity;
  for (const [si, s] of rec.sessions.entries()) {
    const start = Date.parse(s.start);
    if (!Number.isFinite(start)) problems.push(`Session ${si + 1} has no valid start time.`);
    if (start < lastStart) problems.push(`Session ${si + 1} starts before the previous one.`);
    lastStart = start;
    let prevT = -1;
    for (const op of s.ops || []) {
      n++;
      if (!Array.isArray(op) || typeof op[0] !== 'number' || typeof op[1] !== 'number' || typeof op[2] !== 'string' || typeof op[3] !== 'string') { problems.push(`Edit ${n} is malformed.`); continue; }
      if (op[0] < prevT) problems.push(`Edit ${n} goes backwards in time.`);
      prevT = op[0];
      if (op[1] < 0 || text.substr(op[1], op[2].length) !== op[2]) { problems.push(`Edit ${n} removes text that was not there — the history does not fit together.`); if (problems.length > 20) break; }
      text = applyOp(text, op);
    }
  }
  if (text !== rec.final) problems.push('Replaying the edits does not produce the final text stored in the record.');
  const c = chain(rec);
  if (rec.chain && rec.chain !== c.digest) problems.push('The fingerprint stored in the record does not match its contents.');

  // Timing that people do not produce.
  const flat = flatten(rec);
  const typedGaps = flat.filter((o) => o.k === 't' && !o.firstOfSession && o.gap < 2000).map((o) => o.gap);
  let fastRun = 0, worstRun = 0;
  for (const o of flat) { if (o.k === 't' && !o.firstOfSession && o.gap < 12) { fastRun++; worstRun = Math.max(worstRun, fastRun); } else fastRun = 0; }
  if (worstRun >= 25) notes.push(`${worstRun} characters in a row arrived less than 12 ms apart — faster than fingers. That stretch was produced by software, not typed.`);
  if (typedGaps.length >= 200) {
    const mean = typedGaps.reduce((a, b) => a + b, 0) / typedGaps.length;
    const sd = Math.sqrt(typedGaps.reduce((a, b) => a + (b - mean) ** 2, 0) / typedGaps.length);
    if (sd / (mean || 1) < 0.12) notes.push('Keystroke timing is almost perfectly regular. Human typing is uneven; this looks like an automatic typer.');
  }
  return { ok: problems.length === 0, problems, notes, text, digests: c.digests, digest: c.digest };
}

/**
 * Where did each character of the text come from? Returns segments in document order.
 * With `ghosts`, erased text is kept in place and marked dead — the palimpsest itself.
 */
export function provenance(flat, { upto = flat.length, ghosts = false } = {}) {
  let segs = []; // {text, k, dead} in document order; dead = erased text kept in place
  for (let i = 0; i < upto; i++) {
    const o = flat[i];
    const end = o.pos + o.del.length;
    const out = [];
    let live = 0, placed = false;
    const place = () => {
      if (placed) return;
      placed = true;
      if (o.ins) out.push({ text: o.ins, k: o.k === 'd' || o.k === 'c' ? 'o' : o.k, dead: false });
    };
    for (const seg of segs) {
      if (seg.dead) { out.push(seg); continue; }
      const a = live, b = live + seg.text.length;
      live = b;
      if (b <= o.pos) { out.push(seg); continue; }
      if (a >= end) { place(); out.push(seg); continue; }
      const i0 = Math.max(0, o.pos - a), i1 = Math.min(seg.text.length, end - a);
      if (i0 > 0) out.push({ text: seg.text.slice(0, i0), k: seg.k, dead: false });
      if (i1 > i0 && ghosts) out.push({ text: seg.text.slice(i0, i1), k: seg.k, dead: true });
      if (i1 < seg.text.length) { place(); out.push({ text: seg.text.slice(i1), k: seg.k, dead: false }); }
    }
    place();
    segs = [];
    for (const s of out) {
      const last = segs[segs.length - 1];
      if (last && last.k === s.k && last.dead === s.dead) last.text += s.text; else segs.push(s);
    }
  }
  return segs;
}

export function stats(rec, flat = flatten(rec)) {
  const st = {
    edits: flat.length, sessions: rec.sessions.filter((s) => s.ops.length).length, finalChars: rec.final.length,
    finalWords: (rec.final.trim().match(/\S+/g) || []).length,
    activeMs: flat.length ? flat[flat.length - 1].active : 0,
    firstWall: flat.length ? flat[0].wall : null, lastWall: flat.length ? flat[flat.length - 1].wall : null,
    typedChars: 0, deletedChars: 0, pastes: [], bulk: [], midEdits: 0, longestPauseMs: 0, days: 0, origin: {}, awayMs: 0,
  };
  let len = 0;
  const days = new Set();
  for (const [index, o] of flat.entries()) {
    if (o.k === 't') st.typedChars += o.ins.length;
    st.deletedChars += o.del.length;
    if (o.k === 'p' || o.k === 'r') st.pastes.push({ wall: o.wall, chars: o.ins.length, text: o.ins, index });
    if (o.k === 'b') st.bulk.push({ wall: o.wall, chars: o.ins.length, text: o.ins });
    if (o.pos + o.del.length < len) st.midEdits++;
    if (!o.firstOfSession) st.longestPauseMs = Math.max(st.longestPauseMs, o.gap);
    len += o.ins.length - o.del.length;
    days.add(new Date(o.wall).toDateString());
  }
  st.days = days.size;
  for (const s of rec.sessions) {
    let away = null;
    for (const [t, what] of s.events || []) { if (what === 'blur') away = t; else if (what === 'focus' && away !== null) { st.awayMs += t - away; away = null; } }
  }
  for (const seg of provenance(flat)) st.origin[seg.k] = (st.origin[seg.k] || 0) + seg.text.length;
  st.pastedInFinal = (st.origin.p || 0) + (st.origin.r || 0) + (st.origin.b || 0);
  st.typedInFinal = (st.origin.t || 0) + (st.origin.a || 0);
  st.revisionRatio = st.finalChars ? (st.typedChars + st.pastes.reduce((a, p) => a + p.chars, 0)) / st.finalChars : 0;
  st.midEditShare = flat.length ? st.midEdits / flat.length : 0;
  st.charsPerMin = st.activeMs > 0 ? st.typedChars / (st.activeMs / 60000) : 0;
  return st;
}

/** Finalise before saving or exporting: store the final text and the chain fingerprint. */
export function seal(rec) {
  const flat = flatten(rec);
  rec.final = textAt(flat, flat.length);
  rec.chain = chain(rec).digest;
  if (!rec.title) rec.title = (rec.final.split('\n').find((l) => l.trim()) || 'Untitled').trim().slice(0, 80);
  return rec;
}

export function parseRecord(source) {
  let s = String(source);
  const m = s.match(/<script[^>]*id="palimpsest-record"[^>]*>([\s\S]*?)<\/script>/);
  if (m) s = m[1].replace(/<\\\//g, '</');
  const rec = JSON.parse(s);
  if (rec?.format !== FORMAT) throw new Error('Not a Palimpsest record.');
  return rec;
}

export function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
