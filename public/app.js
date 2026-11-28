// Palimpsest app: the editor, local storage, export and the verify page.
// Everything stays in this browser. The page's security policy forbids connections to other sites.
import { newRecord, startSession, diff, kindOf, sha256, chain, flatten, textAt, parseRecord, verify, fmtDuration, FORMAT } from './core.js';
import { mountViewer, shortCode } from './viewer.js';

const $ = (id) => document.getElementById(id);
const editor = $('editor');
const SESSION_IDLE = 30 * 60 * 1000;
const ACTIVE_GAP = 30000;

// ---- storage (IndexedDB) -------------------------------------------------------------------
let dbp;
const db = () => (dbp ??= new Promise((res, rej) => {
  const r = indexedDB.open('palimpsest', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'id' });
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
}));
async function store(mode, fn) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('docs', mode);
    const req = fn(t.objectStore('docs'));
    t.oncomplete = () => res(req?.result);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}
const clean = (r) => ({ format: FORMAT, id: r.id, title: r.title || titleFrom(r.final), created: r.created, sessions: r.sessions.filter((s) => s.ops.length), final: r.final, chain: r.chain });
const titleFrom = (text) => (text.split('\n').find((l) => l.trim()) || 'Untitled').trim().slice(0, 80);

// ---- the document being written ---------------------------------------------------------------
let rec = null, session = null, t0 = 0, prev = '', h = '', lastActivity = 0, pendingType = '', edits = 0, activeMs = 0, saveTimer = 0, lastOpT = 0;

function openDoc(r) {
  rec = r;
  const flat = flatten(rec);
  prev = textAt(flat, flat.length);
  rec.final = prev;
  h = chain(rec).digest;
  rec.chain = h;
  session = null;
  edits = flat.length;
  activeMs = flat.length ? flat[flat.length - 1].active : 0;
  editor.value = prev;
  $('title').value = rec.title || '';
  try { localStorage.setItem('palimpsest:last', rec.id); } catch { /* private mode */ }
  status();
}

function ensureSession() {
  const now = performance.now();
  if (session && now - lastActivity < SESSION_IDLE) return;
  session = startSession(rec, new Date());
  t0 = now;
  lastOpT = 0;
  h = sha256(`${h}|S|${session.start}`);
}

function capture(inputType) {
  const cur = editor.value;
  const d = diff(prev, cur);
  if (!d) return;
  ensureSession();
  const t = Math.round(performance.now() - t0);
  const op = [t, d.pos, d.del, d.ins, kindOf(inputType, d.ins, d.del)];
  if (session.ops.length) activeMs += Math.min(t - lastOpT, ACTIVE_GAP);
  lastOpT = t;
  session.ops.push(op);
  h = sha256(`${h}|${JSON.stringify(op)}`);
  prev = cur;
  rec.final = cur;
  rec.chain = h;
  edits++;
  lastActivity = performance.now();
  status();
  scheduleSave();
}

function status(saved = false) {
  const words = (prev.trim().match(/\S+/g) || []).length;
  $('status-text').textContent = edits
    ? `Recording · ${edits.toLocaleString()} edits · ${fmtDuration(activeMs)} of writing · ${words.toLocaleString()} words${saved ? ' · saved on this device' : ''}`
    : 'Recording starts with your first keystroke';
  $('checkpoint').textContent = edits ? shortCode(h) : '—';
}
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 1200);
}
async function save() {
  clearTimeout(saveTimer);
  if (!rec) return;
  try { await store('readwrite', (s) => s.put({ ...rec, updated: Date.now() })); status(true); }
  catch (e) { toast(`Could not save to this browser's storage: ${e?.message || e}. Download a record to be safe.`); }
}
function mark(what) {
  if (session && session.ops.length) session.events.push([Math.round(performance.now() - t0), what]);
}

editor.addEventListener('beforeinput', (e) => { pendingType = e.inputType; });
editor.addEventListener('input', (e) => { capture(e.inputType || pendingType); pendingType = ''; });
// Anything that changes the text without an input event (extensions, scripts) is still recorded — as not typed.
setInterval(() => { if (rec && editor.value !== prev) capture(''); }, 3000);
$('title').addEventListener('input', () => { rec.title = $('title').value.trim(); scheduleSave(); });
window.addEventListener('blur', () => mark('blur'));
window.addEventListener('focus', () => mark('focus'));
document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
window.addEventListener('pagehide', () => { save(); });

$('copy-checkpoint').addEventListener('click', async () => {
  if (!edits) { toast('Write something first — the checkpoint is a fingerprint of your history so far.'); return; }
  const text = `Palimpsest checkpoint ${shortCode(h)} — "${rec.title || titleFrom(prev)}", ${new Date().toLocaleString()}`;
  try { await navigator.clipboard.writeText(text); toast('Checkpoint copied. Send it to someone (or yourself) now; it proves later that this record already existed.'); }
  catch { toast(text); }
});

// ---- views ------------------------------------------------------------------------------------------
const VIEWS = ['write', 'record', 'documents', 'verify', 'about'];
let viewer = null;
async function show(view) {
  if (!VIEWS.includes(view)) view = 'write';
  for (const v of VIEWS) $(`view-${v}`).hidden = v !== view;
  for (const a of document.querySelectorAll('.bar nav a')) { if (a.dataset.view === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
  viewer?.destroy?.();
  viewer = null;
  if (view === 'record') { await save(); viewer = mountViewer($('record-viewer'), clean(rec)); }
  if (view === 'documents') listDocs();
  if (view === 'write') editor.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', () => show(location.hash.slice(1)));

async function listDocs() {
  const docs = (await store('readonly', (s) => s.getAll())) || [];
  docs.sort((a, b) => (b.updated || 0) - (a.updated || 0));
  const ul = $('doc-list');
  ul.textContent = '';
  for (const d of docs) {
    const li = document.createElement('li');
    if (d.id === rec.id) li.className = 'current';
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = d.title || titleFrom(d.final || '');
    const meta = document.createElement('span');
    meta.className = 'meta';
    const n = d.sessions.reduce((a, s) => a + s.ops.length, 0);
    meta.textContent = `${((d.final || '').trim().match(/\S+/g) || []).length.toLocaleString()} words · ${n.toLocaleString()} edits · ${d.updated ? new Date(d.updated).toLocaleDateString(undefined, { dateStyle: 'medium' }) : ''}`;
    const open = document.createElement('button');
    open.textContent = d.id === rec.id ? 'Continue' : 'Open';
    open.addEventListener('click', async () => { await save(); openDoc(d); location.hash = '#write'; });
    const del = document.createElement('button');
    del.textContent = 'Delete';
    del.addEventListener('click', async () => {
      if (!confirm(`Delete "${name.textContent}" and its whole writing record from this device? This cannot be undone.`)) return;
      await store('readwrite', (s) => s.delete(d.id));
      if (d.id === rec.id) { const fresh = newRecord(); await store('readwrite', (s) => s.put({ ...fresh, updated: Date.now() })); openDoc(fresh); }
      listDocs();
    });
    li.append(name, meta, open, del);
    ul.append(li);
  }
}
$('new-doc').addEventListener('click', async () => {
  await save();
  const fresh = newRecord();
  await store('readwrite', (s) => s.put({ ...fresh, updated: Date.now() }));
  openDoc(fresh);
  location.hash = '#write';
});
$('import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const r = parseRecord(await file.text());
    const v = verify(r);
    if (!v.ok) { toast(`That record does not hold together (${v.problems[0]}) — it was not imported.`); return; }
    const existing = await store('readonly', (s) => s.get(r.id));
    if (existing && !confirm('This document is already on this device. Replace the copy here with the imported one?')) return;
    await save();
    await store('readwrite', (s) => s.put({ ...r, updated: Date.now() }));
    openDoc(r);
    location.hash = '#write';
    toast('Imported. New writing continues the same record.');
  } catch (err) { toast(`Could not read that file: ${err.message}`); }
});

// ---- export ---------------------------------------------------------------------------------------------
function download(name, type, content) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
const slug = () => (rec.title || titleFrom(prev)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'untitled';
const BS = String.fromCharCode(92);
const safeForScript = (s) => s.split('</').join(`<${BS}/`).split('<!--').join(`<${BS}!--`);
const noModuleSyntax = (src) => src.replace(/^import .*$/gm, '').replace(/^export\s+/gm, '');

async function exportHtml() {
  await save();
  const r = clean(rec);
  if (!r.sessions.length) { toast('There is nothing to export yet.'); return; }
  const [core, view, css] = await Promise.all(['core.js', 'viewer.js', 'viewer.css'].map((f) => fetch(f).then((x) => { if (!x.ok) throw new Error(f); return x.text(); })));
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">
<meta name="generator" content="Palimpsest">
<title>${esc(r.title)} — writing record</title>
<style>
body { margin: 0; padding: 36px 20px 60px; background: #f4efe4; }
@media (prefers-color-scheme: dark) { body { background: #191612; } }
${css}
</style>
</head>
<body>
<!-- This is a Palimpsest proof file: a text together with the full record of how it was written.
     It is a self-contained page that cannot contact the internet. Viewer source: https://github.com/Nyegaard/palimpsest -->
<div id="pv"></div>
<noscript><p>This file contains a writing record. Open it in a browser with JavaScript enabled to replay it.</p></noscript>
<script type="application/json" id="palimpsest-record">${safeForScript(JSON.stringify(r))}</script>
<script type="module">
${safeForScript(noModuleSyntax(core))}
${safeForScript(noModuleSyntax(view))}
mountViewer(document.getElementById('pv'), JSON.parse(document.getElementById('palimpsest-record').textContent), { embedded: true });
</script>
</body>
</html>
`;
  download(`${slug()}.palimpsest.html`, 'text/html', html);
  toast('Proof file downloaded. It opens in any browser, offline.');
}
$('export-html').addEventListener('click', () => exportHtml().catch((e) => toast(`Export failed: ${e.message}`)));
$('export-json').addEventListener('click', async () => { await save(); download(`${slug()}.palimpsest.json`, 'application/json', JSON.stringify(clean(rec))); });
$('export-txt').addEventListener('click', () => download(`${slug()}.txt`, 'text/plain', prev));

// ---- verify someone else's record -----------------------------------------------------------------------
async function verifyFile(file) {
  try {
    const r = parseRecord(await file.text());
    viewer?.destroy?.();
    viewer = mountViewer($('verify-viewer'), r);
    $('verify-viewer').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) { toast(`That does not look like a Palimpsest file: ${err.message}`); }
}
$('verify-file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) verifyFile(f); });
document.addEventListener('dragover', (e) => { if (!$('view-verify').hidden) { e.preventDefault(); $('drop').classList.add('over'); } });
document.addEventListener('dragleave', () => $('drop').classList.remove('over'));
document.addEventListener('drop', (e) => {
  if ($('view-verify').hidden) return;
  e.preventDefault();
  $('drop').classList.remove('over');
  const f = e.dataTransfer?.files?.[0];
  if (f) verifyFile(f);
});

// ---- misc ------------------------------------------------------------------------------------------------------
let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 6000);
}
$('intro-ok').addEventListener('click', () => { $('intro').hidden = true; try { localStorage.setItem('palimpsest:intro', '1'); } catch { /* ignore */ } editor.focus(); });

(async function init() {
  let last = null;
  try {
    const id = localStorage.getItem('palimpsest:last');
    if (id) last = await store('readonly', (s) => s.get(id));
    $('intro').hidden = !!localStorage.getItem('palimpsest:intro');
  } catch { $('intro').hidden = false; }
  openDoc(last || newRecord());
  show(location.hash.slice(1) || 'write');
  window.__palimpsest = { get record() { return clean(rec); } }; // for the curious, and for tests
})();
