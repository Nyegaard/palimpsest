// Palimpsest viewer: replay a writing record, show where the text came from, check it.
// Used by the app and inlined (together with core.js) into every exported proof file.
import { flatten, verify, stats, provenance, fmtDuration, KINDS } from './core.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nf = new Intl.NumberFormat('en-US');
const when = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const day = (ms) => new Date(ms).toLocaleDateString(undefined, { dateStyle: 'medium' });
export const shortCode = (digest) => digest.slice(0, 16).match(/.{4}/g).join('-');

export function mountViewer(root, rec, opts = {}) {
  const v = verify(rec);
  const flat = flatten(rec);
  const st = stats(rec, flat);
  const n = flat.length;
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '0%');

  // playback clock: real gaps, but long pauses are shortened so a replay is watchable
  const playT = new Float64Array(n);
  for (let i = 0, t = 0; i < n; i++) { t += flat[i].firstOfSession ? 800 : Math.min(flat[i].gap, 1200); playT[i] = t; }
  // text checkpoints for instant scrubbing
  const STEP = 400;
  const marks = [''];
  { let text = ''; for (let i = 0; i < n; i++) { const o = flat[i]; text = text.slice(0, o.pos) + o.ins + text.slice(o.pos + o.del.length); if ((i + 1) % STEP === 0) marks.push(text); } }
  const stateAt = (k) => { // text after k edits
    const m = Math.floor(k / STEP);
    let text = marks[m];
    for (let i = m * STEP; i < k; i++) { const o = flat[i]; text = text.slice(0, o.pos) + o.ins + text.slice(o.pos + o.del.length); }
    return text;
  };

  const tiles = n ? [
    [fmtDuration(st.activeMs), 'spent writing', `${st.sessions} sitting${st.sessions === 1 ? '' : 's'} over ${st.days} day${st.days === 1 ? '' : 's'}. Pauses over 30 seconds are not counted.`],
    [`${nf.format(st.typedChars)}`, 'characters typed', `to arrive at a text of ${nf.format(st.finalChars)} characters (${nf.format(st.finalWords)} words). ${nf.format(st.deletedChars)} characters were deleted along the way.`],
    [pct(st.typedInFinal, st.finalChars), 'of the final text was typed here', `${pct(st.pastedInFinal, st.finalChars)} arrived by paste, drop or in one go (${nf.format(st.pastes.length + st.bulk.length)} insertion${st.pastes.length + st.bulk.length === 1 ? '' : 's'}).`],
    [pct(st.midEdits, st.edits), 'of edits were made mid-text', 'Going back to change earlier sentences is what revising looks like. Text that is merely copied out tends to be written start to finish.'],
    [fmtDuration(st.longestPauseMs), 'longest pause', (st.activeMs >= 60000 ? `Typing speed while active: about ${Math.round(st.charsPerMin)} characters a minute.` : "Pauses between keystrokes are part of the record.") + (st.awayMs ? ` The window was in the background for ${fmtDuration(st.awayMs)} in total.` : '')],
  ] : [];

  root.classList.add('pv');
  root.innerHTML = `
    <header class="pv-head">
      <p class="pv-kicker">Writing record</p>
      <h1>${esc(rec.title || 'Untitled')}</h1>
      <p class="pv-sub">${n ? `Written ${st.days > 1 ? `between ${esc(day(st.firstWall))} and ${esc(day(st.lastWall))}` : `on ${esc(day(st.firstWall))}`} · ${nf.format(st.finalWords)} words · ${nf.format(n)} recorded edits` : 'This record is empty.'}</p>
    </header>
    <div class="pv-verdict ${v.ok ? 'ok' : 'bad'}">
      ${v.ok ? `<strong>The record is consistent.</strong> Replaying all ${nf.format(n)} edits in order reproduces the final text exactly, and the record's fingerprint matches.`
        : `<strong>This record does not hold together.</strong><ul>${v.problems.slice(0, 8).map((p) => `<li>${esc(p)}</li>`).join('')}</ul>`}
      ${v.notes.length ? `<ul class="pv-notes">${v.notes.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
    </div>
    <div class="pv-tiles">${tiles.map(([big, label, more]) => `<div class="pv-tile"><b>${esc(big)}</b><span>${esc(label)}</span><p>${esc(more)}</p></div>`).join('')}</div>
    <section class="pv-replay" ${n ? '' : 'hidden'}>
      <div class="pv-modes" role="tablist">
        <button role="tab" data-mode="replay" aria-selected="true">Replay</button>
        <button role="tab" data-mode="origins" aria-selected="false">Where the text came from</button>
        <button role="tab" data-mode="erasures" aria-selected="false">With erasures</button>
      </div>
      <div class="pv-timeline"><canvas></canvas><div class="pv-playhead"></div></div>
      <div class="pv-controls">
        <button class="pv-play" type="button" aria-label="Play">▶</button>
        <select class="pv-speed" aria-label="Playback speed"><option value="1">1×</option><option value="4">4×</option><option value="16" selected>16×</option><option value="64">64×</option><option value="256">256×</option></select>
        <input class="pv-scrub" type="range" min="0" max="${n}" value="${n}" aria-label="Position in the writing history">
        <span class="pv-pos"></span>
      </div>
      <p class="pv-legend"></p>
      <div class="pv-text" tabindex="0"></div>
    </section>
    <section class="pv-pastes" ${st.pastes.length + st.bulk.length ? '' : 'hidden'}>
      <h2>Text that was not typed</h2>
      <ol>${[...st.pastes.map((p) => ({ ...p, how: 'Pasted' })), ...st.bulk.map((p) => ({ ...p, how: 'Inserted in one go' }))].sort((a, b) => a.wall - b.wall)
        .map((p) => `<li><span>${esc(p.how)} · ${esc(when(p.wall))} · ${nf.format(p.chars)} characters</span><q>${esc(p.text.slice(0, 220))}${p.text.length > 220 ? '…' : ''}</q></li>`).join('')}</ol>
      <p class="pv-fine">Pasting is not wrongdoing — people paste quotations, references and their own notes. This list simply shows what arrived whole.</p>
    </section>
    <section class="pv-check">
      <h2>Check a checkpoint</h2>
      <p>If the writer sent you a checkpoint code while they were working, paste it here. A match shows that this record already existed, up to that point, when the code was sent.</p>
      <div class="pv-checkrow"><input type="text" class="pv-code" placeholder="e.g. 3fa9-1c20-77be-0d41" spellcheck="false" autocomplete="off"><button type="button" class="pv-codebtn">Check</button></div>
      <p class="pv-coderesult" role="status"></p>
      <p class="pv-fine">Final fingerprint of this record: <code>${esc(v.digest ? shortCode(v.digest) : '—')}</code></p>
    </section>
    <section class="pv-limits">
      <h2>What this record can and cannot show</h2>
      <p>It shows what happened in one editor: when text appeared, in what order, what was deleted, and what arrived by paste. Hours of uneven typing, false starts and rewrites are hard to fake and easy to recognise.</p>
      <p>It cannot show what was in the writer's head, or on another screen. Someone can retype text they did not compose; that tends to look like fluent start-to-finish typing with little revision. A determined person with their own software could also fabricate a record — the timing checks catch only crude attempts, and checkpoints sent during the work make later fabrication much harder. Treat this as evidence about process, to be weighed alongside a conversation with the writer. It is not a verdict, in either direction.</p>
      ${opts.embedded ? '<p class="pv-fine">You are viewing this record with the viewer that came inside the file. To check it with an independent copy of the viewer, open the Palimpsest site and choose “Verify a record”.</p>' : ''}
    </section>`;

  if (!n) return;
  const $ = (sel) => root.querySelector(sel);
  const textEl = $('.pv-text'), scrub = $('.pv-scrub'), posEl = $('.pv-pos'), playBtn = $('.pv-play'), legend = $('.pv-legend');
  let mode = 'replay', index = n, playing = false, vt = 0, last = 0, raf = 0;

  // ---- timeline ----
  const canvas = $('.pv-timeline canvas'), head = $('.pv-playhead');
  const total = flat[n - 1].active || 1;
  const xOf = (i) => (i <= 0 ? 0 : flat[Math.min(i, n) - 1].active / total);
  function drawTimeline() {
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (!w) return;
    canvas.width = w * dpr; canvas.height = h * dpr;
    const c = canvas.getContext('2d');
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const css = getComputedStyle(root);
    const ink = css.getPropertyValue('--pv-ink').trim() || '#222', line = css.getPropertyValue('--pv-line').trim() || '#ccc', paste = css.getPropertyValue('--pv-paste').trim() || '#c80';
    let len = 0, max = 1;
    const lens = flat.map((o) => (len += o.ins.length - o.del.length));
    for (const l of lens) max = Math.max(max, l);
    c.clearRect(0, 0, w, h);
    c.strokeStyle = line; c.fillStyle = line; c.font = '11px system-ui, sans-serif';
    flat.forEach((o, i) => { if (o.firstOfSession) { const x = xOf(i) * w; c.fillRect(x, 0, 1, h); if (i === 0 || x > 40) c.fillText(day(o.wall), Math.min(x + 4, w - 70), 11); } });
    c.beginPath();
    c.moveTo(0, h - 2);
    for (let i = 0; i < n; i++) c.lineTo(xOf(i + 1) * w, h - 2 - (lens[i] / max) * (h - 18));
    c.strokeStyle = ink; c.lineWidth = 1.5; c.stroke();
    c.lineTo(w, h); c.lineTo(0, h); c.closePath(); c.globalAlpha = 0.08; c.fillStyle = ink; c.fill(); c.globalAlpha = 1;
    c.fillStyle = paste;
    flat.forEach((o, i) => { if (o.k === 'p' || o.k === 'r' || o.k === 'b') c.fillRect(xOf(i + 1) * w - 1.5, h - 2 - (lens[i] / max) * (h - 18) - 7, 3, 14); });
  }
  const seekFromX = (clientX) => {
    const r = canvas.getBoundingClientRect();
    const target = Math.min(1, Math.max(0, (clientX - r.left) / r.width)) * total;
    let lo = 0, hi = n;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (flat[mid].active < target) lo = mid + 1; else hi = mid; }
    go(Math.min(n, lo + 1));
  };
  canvas.addEventListener('pointerdown', (e) => { pause(); seekFromX(e.clientX); canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => { if (e.buttons) seekFromX(e.clientX); });

  // ---- text rendering ----
  const span = (cls, text) => (text ? `<span class="${cls}">${esc(text)}</span>` : '');
  function render() {
    head.style.left = `${xOf(index) * 100}%`;
    scrub.value = index;
    if (mode === 'replay') {
      const text = stateAt(index);
      const o = index > 0 ? flat[index - 1] : null;
      posEl.textContent = o ? `Edit ${nf.format(index)} of ${nf.format(n)} · ${when(o.wall)}` : 'Before the first keystroke';
      if (o) {
        const a = o.pos, b = o.pos + o.ins.length;
        textEl.innerHTML = esc(text.slice(0, a)) + (o.ins ? span(`pv-new k-${o.k}`, text.slice(a, b)) : '<span class="pv-caret"></span>') + (o.del && !o.ins ? '' : '') + esc(text.slice(b));
        const mark = textEl.querySelector('.pv-new, .pv-caret');
        if (mark) { const top = mark.offsetTop - textEl.offsetTop; if (top < textEl.scrollTop + 20 || top > textEl.scrollTop + textEl.clientHeight - 40) textEl.scrollTop = Math.max(0, top - textEl.clientHeight / 2); }
      } else textEl.textContent = '';
      legend.textContent = o ? (o.ins ? `${KINDS[o.k] || 'changed'}: ${o.ins.length > 60 ? `${nf.format(o.ins.length)} characters` : JSON.stringify(o.ins)}` : `deleted ${JSON.stringify(o.del.length > 60 ? o.del.slice(0, 60) + '…' : o.del)}`) : '';
    } else {
      const segs = provenance(flat, { upto: index, ghosts: mode === 'erasures' });
      textEl.innerHTML = segs.map((s) => span(s.dead ? 'pv-dead' : `k-${s.k}`, s.text)).join('');
      posEl.textContent = index === n ? 'Final text' : `After edit ${nf.format(index)} of ${nf.format(n)}`;
      legend.innerHTML = mode === 'origins'
        ? 'Plain text was typed here. <span class="k-p">Highlighted like this</span> was pasted or dropped in; <span class="k-b">like this</span> arrived in one go without a paste (dictation, autofill or another program).'
        : 'Erased text is left where it stood, <span class="pv-dead">struck through and faded</span> — every false start and second thought.';
    }
  }
  function go(i) { index = Math.min(n, Math.max(0, i)); render(); }
  function pause() { playing = false; cancelAnimationFrame(raf); playBtn.textContent = '▶'; playBtn.setAttribute('aria-label', 'Play'); }
  function play() {
    if (mode !== 'replay') setMode('replay');
    if (index >= n) index = 0;
    playing = true; playBtn.textContent = '❚❚'; playBtn.setAttribute('aria-label', 'Pause');
    vt = index > 0 ? playT[index - 1] : 0;
    last = performance.now();
    const tick = (now) => {
      if (!playing) return;
      vt += (now - last) * Number($('.pv-speed').value);
      last = now;
      let i = index;
      while (i < n && playT[i] <= vt) i++;
      if (i !== index) go(i);
      if (index >= n) { pause(); return; }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }
  function setMode(m) {
    mode = m;
    for (const b of root.querySelectorAll('.pv-modes button')) b.setAttribute('aria-selected', String(b.dataset.mode === m));
    if (m !== 'replay') pause();
    render();
  }
  playBtn.addEventListener('click', () => (playing ? pause() : play()));
  scrub.addEventListener('input', () => { pause(); go(Number(scrub.value)); });
  for (const b of root.querySelectorAll('.pv-modes button')) b.addEventListener('click', () => setMode(b.dataset.mode));
  textEl.addEventListener('keydown', (e) => { if (e.key === 'ArrowRight') go(index + 1); else if (e.key === 'ArrowLeft') go(index - 1); });

  $('.pv-codebtn').addEventListener('click', () => {
    const code = $('.pv-code').value.toLowerCase().replace(/[^0-9a-f]/g, '');
    const out = $('.pv-coderesult');
    if (code.length < 12) { out.textContent = 'That is too short to be a checkpoint code.'; return; }
    const at = v.digests.findIndex((d) => d.startsWith(code));
    if (at < 0) { out.textContent = 'No match. This code does not correspond to any point in this record.'; out.className = 'pv-coderesult bad'; return; }
    out.className = 'pv-coderesult ok';
    out.textContent = `Match: the code corresponds to this record after edit ${nf.format(at + 1)} of ${nf.format(n)}, made ${when(flat[at].wall)}. Everything up to that point existed when the code was created.`;
    setMode('replay'); go(at + 1);
  });

  new ResizeObserver(drawTimeline).observe(canvas);
  drawTimeline();
  render();
  return { destroy: pause };
}
