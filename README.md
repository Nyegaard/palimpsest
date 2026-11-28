# Palimpsest

**Live: https://palimpsest.christian-nyegaard.workers.dev**

**Write with a record of how you wrote it.**

AI-text detectors are unreliable, and when one is wrong the person accused has nothing to point to: a finished essay looks the same whether it took three days or three seconds. The *process* does not.

Palimpsest is a plain writing space that keeps the process — every sentence as it was typed, every deletion and second thought, anything pasted in — and turns it into a single file anyone can replay. (A palimpsest is a manuscript scraped clean and written over, where the earlier writing still shows through.)

- **Local and private.** No account, no server-side code, no analytics. The record lives in your browser. The site is served with a Content-Security-Policy that forbids connections to any other origin, so the page *cannot* send your writing anywhere.
- **A proof file you own.** Export one self-contained `.html` file: your text, its full history and a viewer. It opens offline in any browser and is itself locked down so it cannot contact the internet.
- **Replay, origins, erasures.** Watch the text being written; see which parts were typed, pasted or inserted in one go; or read the final text with every erased passage left in place.
- **Checks itself.** Every edit records the text it removed, so the history must replay exactly to the final text. A hash chain fingerprints the whole history, and timing checks call out machine-like input.
- **Checkpoints.** A short code under the editor fingerprints the history so far. Send it to someone while you work, and you can later prove the record already existed at that moment.
- **Honest about its limits.** A record is evidence about process, not a verdict. The site and every proof file say so, and say why.

## What it can and cannot show

It shows what happened in one editor: when text appeared, in what order, what was deleted and what arrived whole. Hours of uneven typing, false starts and rewrites are hard to fake and easy to recognise.

It cannot show what was in the writer's head or on another screen. Text can be retyped from elsewhere (which tends to look like fluent start-to-finish typing with little revision), and someone with their own software can fabricate a record — the built-in checks catch only crude attempts, and checkpoints sent during the work make later fabrication much harder. Use it alongside a conversation, never instead of one. And offer it; don't demand it: writing under mandatory keystroke recording is surveillance, and people who dictate or use assistive technology produce records that look different without doing anything wrong.

## The record format

A record is plain JSON (`palimpsest/1`):

```jsonc
{
  "format": "palimpsest/1",
  "id": "…", "title": "…", "created": "2026-11-02T08:59:00.000Z",
  "sessions": [{
    "start": "2026-11-02T09:00:00.000Z",
    "ops": [[1240, 0, "", "T", "t"], …],     // [ms into session, position, removed text, inserted text, kind]
    "events": [[93211, "blur"], [140002, "focus"]]
  }],
  "final": "The finished text",
  "chain": "sha-256 hash chain over every session start and op"
}
```

Kinds: `t` typed · `p` pasted · `r` dropped in · `b` inserted in one go (not a paste) · `a` autocorrected · `u`/`y` undo/redo · `d` deleted · `c` cut · `o` other.

`public/core.js` holds the whole model — diffing, replay, verification, provenance, the hash chain — as pure functions with no DOM, and is covered by `npm test`.

## Run it

```sh
python -m http.server 8000 --directory public   # any static file server works
npm test                                        # core tests (Node 18+)
npx wrangler deploy                             # Cloudflare Workers static assets
```

## Licence

MIT. Contributions welcome — particularly translations, accessibility improvements, and adversarial testing of the verification.
