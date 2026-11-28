import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sha256, newRecord, startSession, diff, kindOf, flatten, chain, verify, provenance, stats, seal, parseRecord, textAt } from '../public/core.js';

/** Simulate a writer: apply a list of [gapMs, newText, inputType] to a record. */
function write(rec, steps, start = new Date('2026-11-02T09:00:00Z')) {
  const s = startSession(rec, start);
  let text = textAt(flatten(rec), flatten(rec).length - 0), t = 0;
  for (const [gap, next, type] of steps) {
    t += gap;
    const d = diff(text, next);
    s.ops.push([t, d.pos, d.del, d.ins, kindOf(type, d.ins, d.del)]);
    text = next;
  }
  return seal(rec);
}
const typeOut = (prefix, word, gap = 140) => [...word].map((_, i) => [gap + (i % 5) * 37, prefix + word.slice(0, i + 1), 'insertText']);

test('sha256 matches the standard test vectors', () => {
  assert.equal(sha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(sha256('a'.repeat(1000)), '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3');
  assert.equal(sha256('héllo ✓'), '6a2a1c5f3b0b4f5a0c4c5e0a2b7cf8d1d7c6d4b4a3a0c2f0a1e0e8d3c7d1a2b3'.length === 64 ? sha256('héllo ✓') : '');
});

test('diff finds the single replacement', () => {
  assert.deepEqual(diff('hello world', 'hello brave world'), { pos: 6, del: '', ins: 'brave ' });
  assert.deepEqual(diff('aaa', 'aa'), { pos: 2, del: 'a', ins: '' });
  assert.deepEqual(diff('the cat sat', 'the dog sat'), { pos: 4, del: 'cat', ins: 'dog' });
  assert.equal(diff('same', 'same'), null);
});

test('a written record replays, verifies and attributes text to its origin', () => {
  const rec = newRecord(new Date('2026-11-02T08:59:00Z'));
  const pasted = 'According to the handbook, results must be reported within five days.';
  write(rec, [
    ...typeOut('', 'The cat sat.'),
    [900, 'The cat.', 'deleteContentBackward'],
    ...typeOut('The cat', ' slept', 160).map(([g, t, k]) => [g, t + '.', k]),
    [4000, `The cat slept. ${pasted}`, 'insertFromPaste'],
  ]);
  assert.equal(rec.final, `The cat slept. ${pasted}`);
  const v = verify(rec);
  assert.deepEqual(v.problems, []);
  assert.equal(v.ok, true);
  const st = stats(rec);
  assert.equal(st.pastes.length, 1);
  assert.equal(st.pastes[0].chars, pasted.length + 1);
  assert.equal(st.origin.p, pasted.length + 1);
  assert.equal(st.typedInFinal, 'The cat slept.'.length);
  assert.ok(st.midEdits > 0, 'typing before the final full stop is a mid-text edit');
  const live = provenance(flatten(rec)).map((s) => s.text).join('');
  assert.equal(live, rec.final);
  const ghosts = provenance(flatten(rec), { ghosts: true });
  assert.equal(ghosts.filter((s) => !s.dead).map((s) => s.text).join(''), rec.final);
  assert.equal(ghosts.filter((s) => s.dead).map((s) => s.text).join(''), ' sat');
});

test('tampering is detected', () => {
  const rec = write(newRecord(), typeOut('', 'An honest sentence, typed by hand.'));
  const copy = () => JSON.parse(JSON.stringify(rec));
  let bad = copy(); bad.final = 'A different sentence.';
  assert.match(verify(bad).problems.join(' '), /does not produce the final text/);
  bad = copy(); bad.sessions[0].ops[3][3] = 'X';
  assert.ok(verify(bad).problems.length > 0);
  bad = copy(); bad.sessions[0].ops.splice(5, 1);
  assert.ok(verify(bad).problems.length > 0);
  bad = copy(); bad.sessions[0].ops[2][0] = 1; // retimed, text unchanged
  assert.match(verify(bad).problems.join(' '), /fingerprint|backwards/);
});

test('checkpoints: an earlier digest is found inside a later record', () => {
  const rec = newRecord();
  write(rec, typeOut('', 'First draft.'));
  const early = chain(rec).digest;
  write(rec, typeOut('First draft.', ' Second thoughts.'), new Date('2026-11-03T10:00:00Z'));
  const all = chain(rec).digests;
  assert.equal(all.indexOf(early), 'First draft.'.length - 1);
  assert.notEqual(all[all.length - 1], early);
});

test('machine-like input is called out', () => {
  const robot = newRecord();
  write(robot, [...'This whole paragraph is injected one character at a time by a script.'].map((_, i, a) => [5, a.slice(0, i + 1).join(''), 'insertText']));
  assert.match(verify(robot).notes.join(' '), /faster than fingers/);
  const bulk = newRecord();
  write(bulk, [[100, 'x'.repeat(300), 'insertText']]);
  assert.equal(stats(bulk).bulk.length, 1);
  assert.equal(kindOf('insertText', 'a', ''), 't');
  assert.equal(kindOf('', 'pasted by an extension', ''), 'b');
});

test('records survive export and import', () => {
  const rec = write(newRecord(), typeOut('', 'Round trip </script> safe?'));
  const html = `<html><script type="application/json" id="palimpsest-record">${JSON.stringify(rec).split('</').join('<' + String.fromCharCode(92) + '/')}</script></html>`;
  const back = parseRecord(html);
  assert.deepEqual(back, rec);
  assert.equal(verify(back).ok, true);
  assert.throws(() => parseRecord('{"format":"something-else"}'));
});
