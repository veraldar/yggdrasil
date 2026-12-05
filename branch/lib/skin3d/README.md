# Skins: a 3D avatar on the hands-free screen

A root can wear a **skin**: a VRM 1.0 avatar played by three.js 0.186 + three-vrm 3.6.1. The avatar's face
follows the reply's mood tags, its mouth follows the speech, and its body follows what the session is
doing. Without a skin pack the app is exactly as before: no request is made, nothing is drawn, nothing is
loaded.

## Code vs pack

- **This repo holds code only.** It must never hold the art (models, clips, posters, loops):
  `npm run bundle-check` fails on any `*.vrm`, `*.vrma`, `*.glb` or `vanta*` image tracked by git, in
  `public/`, in `artifacts-builtin/` or in the build.
- **A skin pack is private data.** It is installed into the root's file store
  (`data/files/blobs/<sha256>`) by `node scripts/skin-pack.mjs install <pack.src.json>`, run on the root's
  computer (the brain's `PUT /root/skin` accepts loopback only).
  - The manifest (`pack.json`, every file by hash) is a blob too.
  - The root's `data/root.json` gets `skin: {id, pack: <manifest sha256>}`; theme writes keep that key.
  - Every file is served immutable at `/api/file/<hash>`, and the service worker keeps `?cache=skin`
    files cache-first in `ygg-skin-v1`.
  - `skin-pack.mjs status | off` reads or removes the skin.

## Pieces

| file | what |
|---|---|
| `lib/skin3d/player.ts` | the player (VRM load, expressions, mouth, look-at, poses, clips, springs, live loop with hidden-pause and 30 fps idle, stats). The private repo's headless renderer scores frames with this same code. |
| `lib/skin3d/{types,aliases,chain,router,scheduler,feeds,pack}.ts` | pure logic with unit tests (`node --test lib/skin3d/*.test.mjs`): the owner's words → tags/states, `#chain=` ⇄ steps, A→B transfers (exit, then enter at 60 %, direct clips win), one chain clock (arrive = route + face fade, hold, loop, seek), session → body state, pack manifest |
| `components/skin/skin-slot.tsx` | poster first (from a manifest cached in localStorage: no round trip), then the 3D fades in; 2D loop on any 3D failure; renders nothing without a pack |
| `components/skin/skin3d.tsx` | the lazy 3D (three + three-vrm chunks): mood-queue ticks → face, speech level → mouth, state → clips; fallback on load error, WebGL loss or fps_p5 < 15 for 10 s; the `[skin3d]` diag line |
| `components/skin/lazy-slot.tsx`, `skin-host.ts`, `use-skin-state.ts` | how the session page mounts it at almost no cost: a plain `import()`, the app's services passed in (`speech`, `diag` and the mood queue are never imported by the lazy chunks, so webpack splits nothing out of other routes' chunks), the body state from the session |
| `app/skin/page.tsx` | the composer: state and emotion chips, add step, play, loop, share link `/skin#chain=happy/work,confused/idle,angry/idle` (`?t=<s>` holds the clock) |
| `app/api/skin/route.ts` | `GET` → the home root's skin pointer (`{skin: null}` without one or on an older brain) |
| `lib/skin/mood-queue.ts` `onTick`, `lib/speech.ts` `setSkinMounted` / `onSkinTick` | the live feeds: the skin listens to the speech loop's own ticks. While a skin is mounted the loop runs for every reply, so untagged replies move the mouth too. |

## Checks

- `node --test lib/skin3d/*.test.mjs lib/skin/mood-queue.test.mjs`
- `npm run build && npm run bundle-check`: route first-load vs `scripts/bundle-baseline.json`, the webpack
  runtime, the 3D chunks ≤ 280 KB gzip, the art guard. Re-baseline (`--write-baseline --next-dir <the
  merge base's .next>`) when a merge legitimately moves routes.
- `BIN=<root release build> SKIN3D_PACK=<pack.src.json> npx playwright test -c playwright.skin3d.config.ts`:
  - runs this tree's real brain and the built app;
  - covers no pack, install, poster, live 3D on SwiftShader, the diag line, the SW cache, a broken model →
    2D loop, and text mode untouched.
