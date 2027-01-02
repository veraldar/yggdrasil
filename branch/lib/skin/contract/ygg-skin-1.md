# ygg-skin/1 — the skin contract

Status: 1.3.0 (rev 8 — 1 Jan: one optional field, `wait` (§2.1): the skin's own picture for the app's loading screen; 1.0 to 1.2 skins and hosts keep working; rev 7 — 30 Dec: one optional field, `hello.theme` (§4.2): the worn theme's id, so a live stage can dress in its theme's colours; 1.0 and 1.1 skins and hosts keep working; rev 6 — 26 Dec, Vanta's second head: three optional fields, `mood.face`, `levels.shape` and `hello.look` (§3.1, §4.2); 1.0 skins and 1.0 hosts keep working; rev 5.9.1 — 26 Dec, owner 07:47, wireframes rev 3.8.1 (5.9.1: the figure stands after the name): every session list has the MAIN bar at its foot in every set, and on MAIN, outside hands-free, a skin is only its small round figure in the header; big, and recede, only in hands-free; text only; rev 5.8.1 — 24 Dec, owner 14:39: the home session list's title is the home root's own name, not "BIFROST"; text only; rev 5.8 — 24 Dec, owner 14:37: a theme per skin, selectable for every skin; text only; rev 5.7 — 24 Dec, wireframes rev 3.1 (5cce4ba): one settings page per root (MAIN's block inside), a title-only settings header, a `skin` block, one theme rule for the host (stored id, then the device's light/dark); text only; rev 5.6 — 24 Dec, wireframes rev 3.0 (9e8f073): the app's working taps stay (session name → session settings, list title → root settings, `trunk` key → the trunk's own page); no gear; three-key session bar; skin and theme live on each root's settings page, saved on that root; text only; rev 5.5 — 23 Dec, wireframes 21abaee: no page title is a link, settings reached by the gear and by the session bar's settings key only, MAIN's session settings via a row; text only; rev 5.4 — 23 Dec, wireframes rev 2.9 part 2: the look page = a root's settings, first block; app settings by a gear key, first block look · per root; text only; rev 5.3 — 23 Dec, wireframes rev 2.9: ⋮ opens the session bar (four icon keys, drawn by the set) instead of a text dropdown; text only; rev 5.2 — 23 Dec, wireframes rev 2.8: no back key anywhere (the phone's back walks the history), square root tiles two per row in every set, `home` no longer on the session list; text only; rev 5.1 — 23 Dec, wireframes rev 2.7: the app's one header row, ⋮ menu, `sessions` as an icon; text only; rev 5 — 21 Dec, wireframes rev 2.6: one walk for every skin, `ui` sets, `flow` retired, `home` uses, fallback keeps the set; rev 4 — 20 Dec: `sessions` key, dock 130, no portrait slot; rev 3: the repo architecture of 20 Dec — `pack/` + `PACK.sha256`, kinds plain / drawn / live, themes as data, the state rule as code), 2026-12-20.
This file is the truth for the app host, the kit and every skin pack. This folder, `contract/`, is the contract: the app copies it at a pin
(`ygg-skin` commit + hash), nothing is generated from the app. Where a schema or `snapshot.ts` here and this text disagree, fix one of them in
the same commit. `contract/` = `ygg-skin-1.md` (this text), `snapshot.ts` (the types and the state rule, as code, with its tests),
`skin.schema.json`, `theme.schema.json`, `messages.schema.json` (the live messages), `story.json` (the 31 s story). The version is in `VERSION`.

Rev 6 (1.1) keeps every host rule of rev 5.10.
Rev 5.10 (26 Dec, owner 17:52 and 18:30; host rules, text only): outside hands-free the figure stands in MAIN's text at the right, without a circle; in hands-free it stands in the
messages' place and the strip keeps only stop, the voice bars and mute; `recede` has no effect any more. Where an older revision's note above says otherwise, §5 is right.

## 0. The rule

**The skin draws; the app acts.** A skin never runs code in the app's origin, never sees a control,
never writes back. The app keeps every tap, every word it shows in its own UI, and the order of lists.
A skin only gets a frame to draw in and a stream of facts.

## 1. Three kinds

| | plain | drawn | live |
|---|---|---|---|
| made of | themes (data), words; no stage | HTML, CSS, SVG, images as `data:` | one HTML file with script (three.js etc.), assets inlined |
| frame | none: the app's own UI in the root's world | `<iframe sandbox="allow-same-origin">` | `<iframe sandbox="allow-scripts">` (opaque origin) |
| CSP (sent by the host) | – | `sandbox allow-same-origin; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'none'; form-action 'none'; base-uri 'none'` | `sandbox allow-scripts; default-src 'none'; script-src 'wasm-unsafe-eval' blob: <sha256 of each inline script>; script-src-attr 'none'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src data: blob:; worker-src blob:; frame-src 'none'; form-action 'none'; base-uri 'none'` |
| fed by | – | the host writes attributes, CSS variables and text into its document | `postMessage` |
| may get text | – | yes (§4.4) | **never** |
| budget (stage files, summed) | none | ≤ 300 000 bytes, ready at `load` | ≤ 16 000 000 bytes, ready ≤ 3 s after `load` |

`plain` is a skin with no stage: it brings themes and words and nothing else (today's look of the app is one, `yggdrasil`, built into the app).
A drawn stage must work with script disabled. A live stage must not use the network in any way (the CSP allows none; the kit also counts
requests). A live stage must not use WebRTC (the sealed frame does not block it; the kit fails a stage whose source names `RTCPeerConnection`).
Sizes are decimal (1 KB = 1000 bytes). The whole pack may not exceed 1 MB (plain), 1.5 MB (drawn) or 20 MB (live).

## 2. The pack (one git repo per skin)

```
<repo>/
  pack/                  EXACTLY what ships: every regular file in it is part of the pack, nothing outside it is
    skin.json            the manifest (contract/skin.schema.json)
    stage/<slot>.html    a drawn stage (slot = presence | home | main)         ┐ none for a plain skin;
    stage/<slot>.live.html  a live stage                                       ┘ the file name IS the declaration
    themes/<id>.json     one theme per id in skin.json `themes` (contract/theme.schema.json)
    words.json           the skin's words for app strings (optional; waits for the app's one words file, v1.1)
    preview.webp         ≤ 200 000 bytes, 3:2, what the picker shows
    RECIPE.md            how this skin is built and changed (for an agent)
    …                    anything else the skin ships (a live skin's inlined assets are inside its one html file)
  PACK.sha256            file hashes of pack/; its hash is the pack id (§2.2)
  conformance.json       the last kit result (written by `kit/ygg-skin check`); not part of the pack
  src/ scripts/ tests/   how the pack is made — free; never reaches the app
```
Only `pack/` reaches the app: the host fetches `pack/` at the pinned commit and nothing else. Because the pack is a folder and not a list,
a file cannot be left out of the hash by forgetting to name it; and a source file cannot ship by accident.

### 2.1 skin.json
```json
{
  "id": "blob",                       // [a-z][a-z0-9-]{1,30}, unique in the registry
  "name": "Mímir",
  "version": "1.0.0",                 // semver of the skin
  "interface": ">=1.0 <2",            // the ygg-skin versions it speaks
  "kind": "drawn",                    // "plain" | "drawn" | "live"
  "slots": ["presence", "home"],      // places it draws, from presence | home | main; [] for a plain skin
  "looks": ["mochi"],                 // optional: the faces of the stage (ids); the first is the default
  "themes": ["mochi-day", "mochi-night"],   // theme ids; each is the file themes/<id>.json; may be []
  "default": "mochi-day",              // the fallback theme, worn by the host's rule (§6); required when there are themes
  "budget": { "bytes": 300000 },      // optional: the skin's own ceiling for its stage files, ≤ the kind's maximum
  "words": "words.json",              // optional
  "voice": { "mochi": { "voice": "af_heart", "speed": 1.05 } },   // optional, per look: the speech voice the app asks for
  "preview": "preview.webp",          // optional name; the file preview.webp must exist
  "wait": "wait.webp",                // optional (1.3): the skin's picture for the app's loading screen
  "channels": ["state", "voice", "levels", "mood", "counts"],   // optional: what it reads; "text" for drawn skins only
  "poses": ["working", "delegating", "done", "error", "in", "out", "speaking", "listening"],   // optional: drawn distinctly
  "recede": true,                     // retired: accepted, without effect (§5)
  "ui": "soft",                       // optional: "plain" (default) | "soft" | "edge" — which of the app's UI sets the skin wears (§5, §6)
  "flow": "list"                      // retired: accepted and ignored (§5); the kit warns
}
```
- `kind` decides what must be in the pack: **plain** has `slots: []` and no stage; **drawn** has a `stage/<slot>.html` for each slot;
  **live** has a `stage/<slot>.live.html` for each slot.
- `looks`: one stage file serves every look (it reads `data-look` / `snap.look`). The look worn is chosen per root. A **theme** is a different
  thing: a palette for the app (§6), chosen per root too, and not tied to a look.
- `slots`: `presence` (MAIN's figure, §5), `home` (the skin's small round figure, §5), `main` (all of MAIN's page).
- `ui`: which of the app's three UI sets the skin wears: `plain` (default; today's look: square, rows), `soft` (rounded square tiles and round cards, bubbles, pill keys) or
  `edge` (dark square tiles and full-width bars with a cut corner, a state edge, spaced caps). A set is **the app's code**: it fixes the root tile, the layout of the root list and of
  the session list, the shape of keys and fields, of messages and the type. A pack only **names** a set; it brings no CSS and no script for the app's own pages
  (§6 safety rule, unchanged). A new set is an app release and a contract revision, never a pack. A host that does not know the value wears `plain`.
- `flow`: **retired** (rev 5). Every skin walks the same path (§5). The field is still accepted, whatever of its old values (`list` | `main`), and ignored; the kit
  warns about it. Old packs stay valid (1.x compatible).
- `poses`: the poses the stage draws distinctly; the kit checks each one differs from `idle`. `needs` in the list means "the needs overlay is drawn".
  A pose not listed is drawn as its fallback (§3.2). Absent = the stage claims none.
- `wait` (1.3): the picture the app's loading screen shows while a page of this skin is being dressed. One `.webp` with transparency, ≤ 24 000 bytes: one, two or
  three **squares in a row**: the figure; the figure with its eyes shut; what floats around it. The figure stands in the lower middle of its square, without a ground shadow.
  The app moves it (a soft hop, a blink, the third square in its own time) and keeps it on the phone, so the next page shows it in its first frame.
  Without it, or on a host that does not know it, the app shows a drawing of its own.
- `voice`: per look: the speech door voice id and speed the app asks for while this look is worn.

### 2.2 Pack id
`PACK.sha256` is a `sha256sum`-style file of `pack/`: one line `<sha256 hex of the file bytes>␣␣<path relative to pack/>` per regular
file, sorted by path (bytewise on the UTF-8 form: `-` before `/`, uppercase before lowercase, `é` after `z`), `/` separators, LF line ends, a
trailing LF. A path has no `.` or `..` part, no empty part, no backslash and no control character; symlinks and other non-regular entries are refused.
**The pack id is the sha256 of the bytes of `PACK.sha256`** (hex). It is the only id the host stores and serves a pack by, and it can be checked by
hand: `(cd pack && find . -type f | sed 's|^\./||' | LC_ALL=C sort | xargs sha256sum) | sha256sum`.
Tools: `kit/ygg-skin pack` writes `PACK.sha256`; `kit/pack-hash.mjs` (node) and `kit/pack_hash.py` (python) and the host's own implementations (Rust, TS)
must agree on `kit/fixtures/hash-vectors.json` (five packs, six refusals).

### 2.3 Pins, versions and the registry line
A skin is named by **repo + commit + pack id**. The contract is versioned by `VERSION` (semver): 1.1 only adds and never removes, so 1.0
skins keep working; 2.0 breaks, and the app then carries an adapter. A skin runs when the app's contract version is inside its `interface`
range. `registry.json` (this repo) lists released skins, one line each:
`{ "id", "name"?, "repo", "commit": "<40 hex>", "sha256": "<pack id>", "version", "kind", "interface" }` — the path is always `pack/`; `name`
is the pack's display name (`skin.json` `name`) for the host's install picks, and a line without it is shown by its id.

## 3. The snapshot

### 3.1 Types (`contract/snapshot.ts` is the source — the types and the rule below, as code; the app copies it at its pin)
```ts
type State = 'idle' | 'working' | 'delegating' | 'done' | 'error' | 'in' | 'out';   // the work state (§3.2)
type Pose  = State | 'speaking' | 'listening';                                        // the voice on top of it
type Snapshot = {
  v: 1;
  look: string;                                   // the look worn ('' for a skin with no looks)
  state: { main: State; pose: Pose; since: number };   // since = ms timestamp of the last change of main
  needs: boolean;                                 // the "needs you" overlay is ON (§3.2) — not a state
  kbd: boolean;                                   // the on-screen keyboard is open (visualViewport < layout height)
  voice: { link: 'off'|'connecting'|'ready'; mode: string; turnOpen: boolean; holding: boolean;
           tone: 'idle'|'heard'|'working'|'speaking'|'drop'; badge: string;
           speech: 'idle'|'loading'|'playing'|'paused'; speaking: boolean; listening: boolean };
  mood: { emo: Emo | null; stance: 'sarcastic' | 'deadpan' | null; face?: string };   // face: 1.1, optional (below)
  counts: { subs: number; needs: number };       // counts.needs = cards waiting (also while the overlay waits)
  caps: { delegating: boolean; error: boolean; fileIn: boolean; fileOut: boolean; levels: boolean; mood: boolean };
  text?: { caption?: string; asks?: string[]; title?: string };   // drawn skins only
};
type Emo = 'calm'|'curious'|'focused'|'determined'|'frustrated'|'proud'|'happy';
// read every frame, never an event: mouth = the reply's loudness, mic = the owner's voice, 0..1
type Levels = { mouth: number; mic: number };
```

### 3.2 The state rule (host side, normative — one rule for the app, the kit and every skin)
**Work state**, one value: `error` > `in` (file in) > `out` (file out) > `working` > `delegating` > `done` > `idle`.
Holds: `error` stays until the next run starts (like today's red dot — dismissing the banner does not clear it,
a new run does); `in` 2.5 s; `out` 4 s; `done` 3.2 s, then `idle`. A turn that ends while sub-sessions still
work is `delegating`, and is `done` only when the last one ends.

**Needs you is an overlay, not a state**: `needs` is true while a card asks the owner **and** the work state is
`idle`, `done` or `working`; it never replaces the state, and it waits (is false) during `error`, `in`, `out` and
`delegating`. `counts.needs` is the number of waiting cards whatever the overlay does.

**Pose** = the voice on top of the work state: `speaking` > `listening` > the work state. While the voice runs it takes the stage over the
work states, and the work state resumes when the voice part ends. **A held `error` stays as an overlay badge while the voice runs**: `state.main`
is still `error` (`data-state="error"`) and `state.pose` is `speaking` / `listening`; a stage draws the badge when `state.main` is `error`
and the pose is a voice pose. With no voice the pose is `error` itself.

**Where the rule lives**: in `snapshot.ts` (`workStateOf`, `needsOverlay`, `poseOf`, `nextStamps`, `HOLD`) — the app builds its snapshot with it and
the kit's tests run the same file against `story.json`, so they cannot disagree.

**Changes**: a stage cross-fades between states in 250 ms; with reduced motion it cuts. The host says which
(`data-motion` on a drawn stage, `motion` in a live `hello`, §4); the stage does it.

Fallbacks for a pose a skin does not list in `poses`: `delegating`→`working`, `in`/`out`→`done`,
`listening`→`idle`, `speaking`→`idle` (the mouth still moves with `--v`); an unlisted `needs` overlay is simply
not drawn. `caps`: what this root can supply. An old brain that does not pass sub-session events says
`delegating:false`; a skin then never sees `delegating`.

## 4. Feeding a stage

### 4.1 Drawn: what the host writes on the stage's `<html>`
| attribute / variable | values |
|---|---|
| `data-kind="drawn"` | written by the **skin** (the host refuses a drawn stage without it) |
| `data-slot` | the slot this frame fills: `presence` · `dock` (the presence stage again, in hands-free) · `home` · `main` |
| `data-look` | the look id |
| `data-pose` | the pose (§3.1) |
| `data-state` | the work state (`state.main`) — still `error` while the voice has the pose, for the badge (§3.2) |
| `data-needs` | `1` while the needs overlay is on, else absent |
| `data-emo` | the feeling while `speaking`, else absent |
| `data-stance` | `sarcastic` / `deadpan` while speaking, else absent |
| `data-link` | `off` / `connecting` / `ready` |
| `data-kbd` | `1` while the on-screen keyboard is open, else absent |
| `data-motion` | `reduce` / `full`, always present (§3.2) |
| `--v` | mouth level 0..1, every frame, quantised to 1/64 (`<number>`, register it with `@property … inherits:true`); on `<html>`, or on the `data-levels` element below |
| `--m` | mic level 0..1, every frame, quantised to 1/64; same place as `--v` |
| `--subs`, `--needs` | counts (integers), on `<html>` |

**Where the levels go.** A drawn stage MAY mark exactly one element with the attribute `data-levels`. If present, the host writes `--v` and `--m` on that
element instead of `<html>`, quantised to 1/64, and skips writes whose value did not change. The stage must not read `--v` / `--m` outside that element's
subtree. (Why: a custom property changed on `<html>` restyles the whole document at the mouth's rate, 25 times a second; on a small subtree it costs a
fraction of that. The helper `quantiseLevel` in `snapshot.ts` is the rounding.) Without the attribute the levels stay on `<html>`, as before. The kit
feeds levels the same way and fails a stage that marks more than one element (`drawn.levels-marker`) or reads the levels outside the marked subtree
(the mouth then never moves: `run.mouth`).

The host writes nothing else into a drawn document except §4.4 text. Selectors such as
`[data-pose=working] .eyes{…}` and `[data-needs] .mark{…}` are the intended way to draw states.

### 4.2 Live: messages
Host → stage (`frame.contentWindow.postMessage(msg, '*')`):
```js
{ ygg: 'skin/1', kind: 'hello', slot, w, h, motion, look?, theme? }  // after load (and again if `motion` or `theme` changes); the stage answers 'ready'
                                                       //   look (1.1): the worn look, so a stage with several draws the right one first
                                                       //   theme (1.2): the id of the worn theme, one of the pack's own `themes`
                                                       //   slot: 'presence'|'dock'|'home'|'main'; w,h: the frame's CSS px; motion: 'reduce'|'full'
{ ygg: 'skin/1', kind: 'snap', look, state, since, pose, needs, kbd,   // on every change
  voice: { speaking, listening, link }, mood: { emo, stance, face? }, counts: { subs, needs } }
{ ygg: 'skin/1', kind: 'mood', emo, stance, weights, face? }  // on every change of feeling; weights: { <emo>: 0..1 } over the 7 feelings
                                                       //   stance: 'sarcastic' | 'deadpan' | null (the app's "sincere" is null)
{ ygg: 'skin/1', kind: 'levels', mouth, mic, shape? }  // at least every 40 ms while either is non-zero, one zero after
```
**The optional fields (1.1).** `mood.face`, `levels.shape` and `hello.look` (a stage that does not read the last takes the look
from `snap`). A host that does not send them is a 1.0 host; a stage that does not read them is a 1.0 stage. Both
sides keep working: a stage MUST draw correctly without them.
- `mood.face` — the field `face` of the `mood` message and of the `snap`'s `mood` object: the feeling word as the model wrote it for the
  words being said, one lowercase word (`^[a-z]{1,24}$`). `emo` stays one of the seven (it drives the colours); `face` is finer, for a
  stage that has more faces. Words a stage may want to draw: `neutral calm happy determined focused surprised curious skeptical angry
  frustrated sad smug sarcastic exhausted tired proud sly greed shy jealous envy suspicious eager furious bored deadpan`. The host passes
  the word on as it is, so others arrive too: **a stage ignores a word it does not know** and draws `emo`.
- `levels.shape` — the field `shape` of the `levels` message: `{ open, wide, round, closed }`, each 0..1, the mouth the assistant's voice
  is making right now: jaw open (a), lips spread (ee), lips rounded (oo), lips together (m b p, and silence). Four weights of their own
  (they need not add up to 1); `mouth` stays the loudness. Sent while the voice plays; absent otherwise (a stage then uses `mouth` alone).

- `hello.theme` (1.2) — the id of the theme the root wears, one of the manifest's `themes`; the host sends the `hello` again when it changes. Only the id
  is sent: the colours are in the pack's own `themes/<id>.json`, which a stage carries itself if it wants them. Without the field, or for an id it does
  not know, **a stage draws the manifest's `default`**.

Drawn stages get none of these (no new attribute or variable).
**Render rate (guidance for live stages).** A live stage should render at ≤ 30 fps while nothing moves fast (idle, working, delegating, done, needs),
and at full rate only while speaking or listening and during the 250 ms cross-fades; it stops rendering while `document.visibilityState` is `hidden`.
(A sealed frame cannot be measured by the host, so the stage keeps its own cost down; `perf { fps }` reports what it achieves.)

Stage → host (`parent.postMessage(msg, '*')`): `{ ygg: 'skin/1', kind: 'ready' }` once the first frame is drawn,
and again on each `hello`; and `{ ygg: 'skin/1', kind: 'perf', fps }` once a second while it runs (the frame rate it
measures itself — the host cannot see a sealed frame's). Nothing else. `parent` may be an envelope of the host rather than its
page: the envelope's CSP names the stage's own URL as the only address the frame may load, and it passes on exactly the messages of this section.
A stage that navigates itself reaches nothing and is taken down. The messages are typed in `snapshot.ts` and described by `messages.schema.json`. The host ignores any other message. Unknown
fields must be ignored by the stage (forward compatible). A live stage never receives text.

### 4.3 Stage-mode
A live stage file is the stage, not a demo page: no UI chrome, no own audio, no pointer handling
(the frame has `pointer-events:none`), its canvas fills the frame. Frames are about 360×170 to 412×260 CSS px
(presence, dock), 56×56 (home) or the full viewport, 360×640 to 412×915 (main).

### 4.4 Text (drawn only, channel `text`)
Elements with `data-ygg-text="caption"`, `"title"` or `"asks"` get their `textContent` set by the host.
Nothing is ever parsed as HTML.

What each element gets (host rule, 1.0): `title` — the page's name ("MAIN"); `caption` — the sentence being
said right now, on the audio clock (empty when nothing is said); `asks` — the cards asking the owner, one per
line (joined with `\n`, at most 5, each cut at 140 characters; style the element `white-space: pre-line`).

### 4.5 Readiness and fallback (host)
The bytes get 15 s; then a drawn stage is ready at `load` (if `data-kind="drawn"` is present) and a live
stage must say `ready` within 3 s after `load`. Otherwise, or on any error, **that place drops the figure within 1 s and the page keeps its UI set and colours** (§5, Fallback).
A stage that runs under 15 frames a second for 10 s is dropped the same way — a live stage reports its rate in `perf`; a `main` stage that sends
no `perf` for 10 s is dropped too. Other fallbacks — the skin itself cannot be worn — land on the compiled-in `yggdrasil` in the root's last world (the root's `theme`,
never cleared): no skin chosen (an old brain, or nobody picked) · the skin is not in the library or its pack id does not match its pin ·
the skin's `interface` range does not contain the app's contract version (not offered; if worn, `yggdrasil`).

## 5. Slots
Three places, each a rectangle the app owns; a stage only shows (taps pass through it to the app) and the app keeps every control above it.
- **In the text, or in hands-free** (rev 5.10, a host rule for every skin). On MAIN's page, home's and every other root's, the skin stands **in the text** while hands-free is off:
  reading, typing, hold-to-talk, listen, a reply being spoken. **Nothing of the skin is in the header, above the chat or behind it**, and no scrim or page tint is left. Hands-free on:
  the figure stands in the messages' place (`presence`) or as the full page (`main`), so one figure at a time. Hands-free off: back in the text.
  - The figure: at the right of the message text near the top of the view, and the lines run round it. No circle, no ground, no frame line. 128 × 99 px (a drawn `presence` stage),
    128 × 144 px (a live `main` stage), 96 × 96 px faded at its edges (a pack with only `home`), a little less on a narrow phone. It is not a key: it has no tap of its own. It never covers text:
    beside a wide table or code block it goes to the first height where it is whole.
  - A drawn pack shows its `presence` stage here without its ground (`data-slot="home"`, the larger drawing). **A pack with `main` and no `home`** (Vanta 1.3.1): the host shows
    that same live `main` frame, cropped to the bust and faded out at its edges; a portrait frame, so the stage keeps its composition. One frame for as long as the page wears the skin:
    hands-free on or off never loads it again. A pack with neither: no figure.
  - It shows the same facts as before (state, mood, mouth level). A figure that fails or is dropped for its frame rate: no figure, and the text takes the whole width.
- `presence`: MAIN's figure **in hands-free** (`data-slot="dock"` / `slot: 'dock'`, the names stay; the stage must scale to its frame): it stands in the messages' place, without a ground.
  Under it is one line of the app's: what was heard, or what is being said; a tap on it while a reply is spoken opens the speech controls. The strip below has only stop, the voice bars and
  mute. The messages stay loaded but hidden; search or the full log brings them back. The frame has `pointer-events:none`. A stage that fails leaves the messages as they were.
- `home`: the skin's small round figure — a drawn or live stage, scaled to its frame (36 to 96 px square; the kit checks it at 56×56). It shows **in these places only**:
  the skin's tile on the root list (about 54 px: MAIN's face in that root's tile), the header of MAIN's page in hands-free while the on-screen
  keyboard is up (36 px), MAIN's text for a pack that has no `presence` (96 px, above), and the right end of the MAIN bar under the session list (46 px in `soft`). **Never on a session row, never beside a list's title, never in another session's
  header** (rev 2.8: the face next to the list's title read as a key, and MAIN's state already shows on that
  root's tile one step up). The stage simplifies itself (an orbit becomes a ring) and must still show working and error at that size (the kit checks both
  against idle). A skin without a `home` stage shows the app's own badge in those places. Many moving figures in a list cost frames; the app's dot already tells the state.
- `main`: a full page behind MAIN's session page, **in hands-free only** (rev 5.9; outside it the bust in the text, above) — **MAIN only**: a live frame is never in a list or on another session's page (those wear the skin's set and
  theme, §5 below, but carry no stage frame). Any skin may claim it (in practice a live one). The frame is fixed, full width and 100lvh high
  (the keyboard never resizes it; `kbd` / `data-kbd` tells the stage, only the host's scrim deepens), `pointer-events:none`,
  never gets text. The app keeps all its UI above it (header, chat, composer, voice) under a readable scrim, and anchors
  MAIN's message list to the bottom. Framing: a portrait stage, 360×640 to 412×915; the subject in the upper half, the
  lower half calm and dark enough for the chat scrim (the kit checks its mean luminance). In hands-free
  the messages are hidden, so the subject is free; the app's line and strip stay above it. `hello` tells the stage `slot: 'main'` and its size; the stage sends `perf`.
  **Hidden when covered:** the host sets `visibility:hidden` on the main layer whenever something covers it (a sheet, another page), so a sealed
  frame stops rendering (and a stage that watches `document.visibilityState` stops too).
  **Recede** (`"recede": true` in `skin.json`) is retired (rev 5.10): accepted, without effect. In hands-free the figure already has the messages' place, so nothing fades away
  and every tap does what it says.
- **The walk** (every skin; `flow` is retired). Root list → tap a root → **that root's MAIN** → the `sessions` icon key → that root's **session list** → a
  session. **Back is the phone's back**, one level at a time, as plain history: session → session list → MAIN → root list, then out of the app. The app draws **no back key on any
  page, in any set** (rev 2.8) — not in the header, not on the root list, not on a list's MAIN bar, not on the app's own pages either; the `roots` key is a place (it opens
  the root list), not a back key. Every forward step of the walk is a push, never a replace. A cold entry (a link, a notification, a reload straight into a session or a
  list) seeds the missing parents once, so back still steps up one level instead of leaving the app; an open overlay (the session bar and its sheets, the artifacts viewer)
  pushes one entry, so back closes it before it leaves the page. yggdrasil walks it too (a root tap used to open the
  session list). The skin never defines navigation: the path is the app's.
  - **UI set** (`ui`, §2): the set decides the *shape* of the root tile, the root list, the session list, keys, fields and messages; the skin's **theme** (§6) the
    colours. So a skin is a look and feel, not one layout in other colours. yggdrasil wears `plain`, Mochi `soft`, Vanta `edge` (their repos say so; the contract does
    not hard-wire it). Both the set and the theme dress **every page of that root** — MAIN, its session list, other sessions, settings.
  - **Root list: a grid of square (1:1) tiles, two per row, in every set** (plain too; 320, 360 and 412 px wide are always two columns, never three). The page wears the
    **home root's** skin (its set and theme); each tile wears **its own root's** skin (set and theme) at the same square size, so a root on another skin keeps its own
    tile: plain a flat square with the app's border, soft a rounded square (24 px radius, not a circle) carrying the skin's `home` figure, edge a dark square with a 16 px
    cut corner and a 3 px state edge. Each tile says the name, the state, the system and the running count, and no word is cut: the tile never grows past square, the type
    shrinks instead. No portrait, live frame, still, glow or scan line in any list.
  - **Session rows are plain in every skin**: the role first (`MAI LEA BUI FIX REV RES TRM`; a word chip in `soft`, a `[ROLE]` code in `edge`), then the row. No figure
    per row.
  - **The MAIN bar: at the foot of every session list, in every set** (rev 5.9; it replaces rev 2.8, where `soft` and `edge` had none), on home's list and on every other root's. It is the app's bar and
    behaves as in `plain`: on **home's** list a tap opens MAIN and a hold talks to it; on **another root's** list a tap opens that root's MAIN and a hold does nothing; a root that is off says so in it.
    The set dresses it, without the tree's roots (they are `plain`'s drawing): `soft` a round card 60 px high that floats 12 px from the sides, with the skin's `home` figure at its right end; `edge` a dark
    full-width bar 60 px high with a 16 px cut corner and the 3 px state edge, no figure unless the pack has a `home` stage, and never an image of a `main` skin. The new-session key sits above the bar; the
    bar covers no row, key or toast, with the phone's safe area.
  - **The header is the app's, the same in every UI set and under any skin** (a pack ships no header and cannot change it). **The app's working taps stay** (rev 3.0): the
    session name, the list title and the `trunk` key are links today and remain links. **There is no back key** (rev 2.8): back is the phone's back. Keys are drawn in the
    shape of the set (plain, soft, edge); a key that would lead where another key on the same page leads is left out. No page has a gear.
    - **A session page (MAIN included):** `[roots] name … [artifacts] [sessions + asks badge] [⋮]` — `sessions` on MAIN only (a session's own back already goes to the list),
      `artifacts` where the page has one. **The session's name is a link.** **On a MAIN page it shows the root's display name** (the home root's name on home's MAIN, a root's own name on its MAIN) and
      opens **that root's settings page at its MAIN block** (`/roots/<root>/settings#main`; home: `/settings#main`) — the same page as that root's list title. MAIN's own
      session-settings URL redirects there. Only the shown text changes; the stored title does not. **Every other session's name opens that session's own settings**
      (`/session/<slug>/settings`), in every set, and shows its own title.
    - **The session list:** `[roots] title … [requests (home's list only)] [artifacts] [refresh]` in every set (the soft and edge lists carry artifacts and refresh beside
      their own keys; search sits in the list's own row, not in the header). **The title is a link to that root's settings page:** every list reads its own root's name — the home root's own name on the home list (never "BIFROST") and the root's name on another root's list — and opens
      `/settings` on home and `/roots/<root>/settings` on another root. It is the same page the name on that root's MAIN opens. No `sessions` key (this is the list) and no ⋮.
    - **The root list:** its header carries the plain title **`roots`** (not a link) and a sub line that counts roots ("4 roots · 1 asks you"); the page wears the home root's set and theme. The word key
      **`trunk`** (accessible name "trunk · computers, devices, owner"), drawn per set, opens the trunk's own page, served by the trunk itself; that page **never wears a skin**.
      The `roots` key is never called the trunk, and "computers" appears on the trunk's page only.
    - **`roots`** is the roots key, first on the left of every header; it opens the root list.
    - **⋮ opens the session bar (icon keys, drawn by the set)**, closed by default and on every page load. The bar is a second row right under the header, part of the
      header block and in the flow (it pushes the page down by its own height and covers nothing), only on pages that have ⋮ (MAIN and a session, never a list). It holds
      **three icon-only keys, no text, label or tooltip on screen** (each has an accessible name), the same three in the same order in every set: show details (the full log
      and the session card), what this session knows (context), search the transcript. **Session settings are reached by the name**, not by a bar key. ⋮ shows as on while
      the bar is open. It closes on ⋮ again, on any bar key (the key opens its thing and the bar folds) and on the phone's back (opening the bar pushes one history entry).
      There is no dropdown or list of text rows. **The set draws the bar** — plain square line keys under ⋮ with a rule below, soft round keys on a tinted pill tray, edge
      three equal cut-corner keys across the width with a 3 px edge — but never changes what the keys do. "Different per skin" means exactly this: the skin's `ui` set picks
      the bar's look; a pack never ships CSS or script for the app's pages, and a new look is an app release (§6).
    - **`sessions` is an icon key** (a bulleted list), not the word, with the count of sessions of this root that ask for the user as its badge (on `edge` keys the
      badge sits bottom-right inside the key, the cut corner clips the top-right). It is the way from MAIN to the list. The header stays while the skin speaks. It stays when the skin falls back. The MAIN bar under the list (below) opens MAIN; it is not a back key.
    The header is app-wide, not behind the skins switch: yggdrasil's `plain` set wears it too.
  - **Fallback** (a figure fails, §4.5): the page **keeps its set and its colours** and loses only the figure (the app's own badge takes its place on a tile; MAIN's text and the MAIN bar show none; in hands-free the messages stay). A live `main` that
    fails or stalls becomes **its set's page in its colours** — for `edge`, an edge page in the skin's colours — within 1 s. Only a skin that cannot be worn at all (not
    in the library, pin mismatch, interface out of range) lands on the compiled-in `yggdrasil` in the root's last world.
  A root stores its skin; the set belongs to the skin, and a theme is stored per skin on the root (§5, root settings; §6).

- **One settings page per root** (`/roots/<root>/settings`; the tree's home has `/settings`). The name on that root's MAIN (at its MAIN block) and that root's session-list
  title both open it, and nothing else does. **Its header is the title only** — `settings` on home, `settings · <root>` on another root: **no roots key, no back key, no key
  of any kind, and the title is not a link; the phone's back is the way out.** The same holds for every settings page, a session's own settings included. The page wears
  the set and theme of the root it belongs to. The blocks, in the app's order and words:
  - **home** (`/settings`): about · **skin** · account & devices › · harnesses › · roles › · walk-through · voice tests · **MAIN**;
  - **another root:** set a model (when the app shows it) · **skin** · harnesses › · roles › · this host · **MAIN** · remove `<root>`.
  - **The MAIN block** holds MAIN's own session settings as the app draws them (the root's own MAIN, with that root's roles, engines and models); it has no block of its own
    to delete. The word is **roles**, never "agents".
  - **The `skin` block** (titled "skin"):
    - **One row per installed skin** — small preview, name, `kind · UI set` (`built in · plain` for yggdrasil), `current` on the worn skin — and under it that skin's **own
      theme cards**, one per entry of its pack's `themes`, in the app's world-card layout (preview, name, six swatches, `current`), **each card in that theme's own colours**.
      yggdrasil's row has its eight worlds.
    - A skin whose `themes` include **both a light and a dark scheme** also gets an **"as the phone"** card, first: it stores no theme, so the device's colour scheme decides
      (§6).
    - **One tap on a theme card wears that skin in that theme on this root.** Each skin keeps its own last theme on the root: wearing another skin never clears it.
    - A tap takes effect at once — no confirm, no reload — and the root list then shows that root's tile in its new skin (and, if the root is the home root, the whole root-list
      page takes the new skin). **The choice is saved on that root's own computer.** A root that is off or too old answers the app's existing message, and nothing is queued.
  A voice choice per root is not part of 1.0.

## 6. Themes and words
- **UI sets are not themes and not packs.** `ui` (§2) names one of the app's built-in sets (`plain`, `soft`, `edge`); the shapes — tiles, rows, keys, fields, messages,
  type — are the app's own code. A theme only colours them. The safety rule below does not move: a pack ships **no CSS and no script** for the app's pages, and a new
  set arrives with an app release (and a contract revision), never inside a pack.
- `themes/<id>.json` (`theme.schema.json`) — **data only**: a pack never brings CSS or script for the app's own page. The app checks every value and
  maps the tokens to its own custom properties (`--oz-*`) itself.
  ```json
  { "id": "drift", "desc": "moonlit light · dotted rules", "scheme": "light", "tone": "relaxed, easygoing",
    "tokens": { "bg": "#e6e0f6", "surface": "#f4f1fc", "surface-hover": "#ece6fa", "border": "rgba(36,29,69,.18)", "text": "#241d45",
                "dim": "#625b80", "success": "#1f6f6a", "active": "#845710", "danger": "#a3354f", "info": "#3e56a0",
                "rule": "dotted", "tick": 0 } }
  ```
  `id` is the file's name and one of `skin.json` `themes`; `scheme` is `light` or `dark`; `tone` is the tone of voice of this world; the ten
  colours are hex or `rgb()/rgba()/hsl()/hsla()`; `rule` is `solid | dotted | dashed | double`; `tick` is `0` or `1` (corner ticks). A world
  of the app *is* a theme: the old per-root `theme` field is kept as the root's "last world" and means `skin {id:"yggdrasil", theme:<world>}`.
  The shape of every control, the font and the icons stay in the app, for every skin: a skin swaps values, words and a stage. (More of the look becomes
  swappable by becoming a token first — a 1.x addition, never a removal.)
  **Which theme the host wears** — one rule for every skin, for every root that wears it:
  1. a **stored theme id the pack has** — the root's stored theme *for the skin being worn*;
  2. else the pack's `default`, if its `scheme` matches the device's colour scheme (light or dark);
  3. else the first theme in `themes` order whose `scheme` matches;
  4. else the `default`.
  So a pack that brings a light and a dark theme follows the phone. A stored id the pack does not have is not an error: the rule just carries on at step 2. The theme is stored **per skin** on the root: each skin keeps its own last theme, and switching skins never clears another skin's theme; the host passes the worn skin's own stored
  id into this rule. The host keeps one stored theme per skin id (its storage is the host's). There are no
  aliases, and nothing is migrated: the stored id is left as it is (it matters again if a later pack lists it). A pack may rename or drop its themes at any
  release.
- `words.json`: `{ "<app string key>": "<the skin's word>" }`. Keys the host does not know are ignored.
  The host's key list is `kit/words-keys.json`. (The app reads words from v1.1; the file is optional until then.)

## 7. Registry and install
`registry.json` (this repo) is a list of lines (§2.3):
```json
{ "id": "blob", "name": "Mímir", "repo": "<owner>/skin-blob", "commit": "<40-hex>", "sha256": "<pack id>", "version": "1.0.0", "kind": "drawn", "interface": ">=1.0 <2" }
```
Install (host): fetch `pack/` at the pinned commit with the host's own git credentials, compute the pack id and refuse on mismatch, run the static
checks of the kit (§8.1), store the files under the id. Nothing is installed from a branch name; an update is offered and chosen, never automatic;
rolling back is wearing the earlier id. Bytes live in the home root's library; other roots are given the id and get the bytes from home. Only the
built-in `yggdrasil` is ever copied into the app repo (it is public): `skins/skins.lock.json` names the contract and that pack (repo, commit,
version, pack id) and tests hold the copied bytes to the lock.

### 7.1 Brain endpoints (host side, informative)
- A root's settings page and its `skin` block are described in §5.
- `GET /skins` → installed packs `[{ id, sha256, kind, name, looks, version }]`
- `POST /skins/install` `{ line }` → installs a registry line (home only)
- `GET /skin/<sha256>/<path>` → a pack file (only files of `pack/`; `Content-Type` by extension)
- `PUT /root/skin` `{ id, sha256?, look?, theme? }` / `PUT /roots/<name>/skin` → the choice per root, reported in the
  root's snapshot as `skin: { id, sha256, look, theme }, skin_rev` (like `theme`, `theme_rev`); `look` = a look id or
  null (no stage / default), `theme` = an id of the skin's `themes` or null — it sets **that skin's own** stored theme (null = "as the phone", §6), and the stored themes of the other skins are kept; `{ id: null }` =
  no skin. For the built-in skin (`yggdrasil`) `sha256` may be omitted: the app and brain know the pinned hash.
  Every root wears `yggdrasil` until another skin is chosen; `PUT /root/theme <w>` is `PUT /root/skin
  { id: "yggdrasil", theme: <w> }` (both stay in sync); choosing another skin keeps the world stored — it is the
  fallback when a stage fails.
- App: `GET /api/skin/<sha256>/<path>` serves a pack file with the CSP of its kind (§1).
- `GET /skins/registry` → `{ lines, reason? }` (optional; `reason`: plain words when the list could not be read and may be old or empty): the registry's lines, read by the brain from the registry
  repo (never by the phone) — the settings page's skin block offers them as one-tap installs; without it the page only takes a
  pasted line.
- `GET /root` carries `skin`, `skin_rev`, `caps` and `counts` (`{ main, subs, needs }`: where a page that opens
  now starts); the same fields ride each joined root in `roots[]`. An old brain on a joined root does not know the skin route: the skin block then
  offers `yggdrasil`'s worlds only, through today's theme route.

### 7.2 Run lines (host side, informative)
A brain whose `caps` say so tells the page what it did not know before by saying a line on its `/event` bus:
`{"type":"run.line","properties":{"sid":"ses_…","line":"…"}}` (the key is `sid`, never `sessionID`). The app
writes `data: <line>` into the `/api/run-events?slug=…` stream of that session. Lines (a page ignores any it
does not know): `tree|{"subs":N,"needs":N}` (to MAIN), `file|in|<name>`, `file|out|<name>`, `error|<why>`. A
page that finds no `caps` keeps polling the home's tree and artifacts every 3 s, as before.

## 8. The kit (`kit/`)
`kit/ygg-skin pack <repo>` (write `PACK.sha256`) · `check <repo|pack dir>` (static + run checks, writes `conformance.json`) ·
`release <repo>` (the gate before a registry line). It has no dependencies of its own; the run checks need Playwright and Chromium,
found through `YGG_SKIN_PLAYWRIGHT` (kit/README.md). A *repo* is checked with its `PACK.sha256`; a bare pack dir is checked without it.
### 8.1 Static checks
`skin.json` valid against `skin.schema.json`, `interface` range contains 1.1 (the kit's version; `>=1.0 <2` does), ids consistent (`default` is a theme, `voice` keys are looks,
`recede` only with `main`); `PACK.sha256` matches the files of `pack/` (no symlinks, safe paths); every named file exists (a stage for each slot by
the naming convention, `themes/<id>.json`, `words`, `preview.webp`); budgets (§1: stage files summed ≤ `budget.bytes` ≤ the kind's maximum; the whole
pack by kind); drawn stages: no `<script`, no `on*=` attributes, no `javascript:`, no `url(` other than `data:` or `#id`, no `<link`, no `<iframe`,
no `http:`/`https:` references (the W3C `xmlns` namespace strings are not references), `data-kind="drawn"` present; live stage: single file, no
`http:`/`https:` URLs outside comments in markup attributes, no `RTCPeerConnection`; theme files valid against `theme.schema.json` with `id` = the
file name, no `themes/*.json` outside `skin.json` `themes`; words 1–40 printable characters; preview ≤ 200 000 bytes, 3:2 `.webp`; `wait` ≤ 24 000 bytes, one to three squares in a row, with transparency.
A skin with no stage (kind `plain`) is checked statically only.
### 8.2 Run checks (headless Chromium, the stage framed exactly as §1)
For every stage slot the manifest names (presence: 360×172 and 412×260; main: 360×640 and 412×915; home: 56×56):
- ready within budget (§4.5), the frame told its `slot`, size and `motion` (`hello` / `data-slot`, `data-motion`);
- 0 network requests and 0 console errors while the feeder runs;
- every pose listed in `poses` renders differently from `idle` (screenshot comparison), for every look;
- `needs`: the overlay over `idle` and over `working` renders differently from the same state without it (when `poses` lists `needs`);
- `error-badge`: with the voice on (`listening`, else `speaking`) and a held error, the frame differs from the same voice pose without the
  error (when `poses` lists `error` and a voice pose);
- looks render differently from each other;
- while `speaking`, mouth 0 vs 1 renders differently (when `levels` is read);
- `motion`: a drawn stage with `data-motion="reduce"` runs no CSS transition after a state change (a cut); a live
  stage is not checked (the check says `skip`);
- a live stage sends `perf` about once a second and, on a `main` slot, at least 15 fps (scaled by `--slow-host`);
- `main` framing: the lower half of the idle frame is calm and dark (mean luminance ≤ 0.45, grid contrast low);
- `home` (56×56): ready, clean, and working / error (when listed) differ from idle;
- the feeder story (§8.3) runs to the end without the stage throwing.
### 8.3 The feeder
`contract/story.json`: the 31 s story — a timed list of snapshots and level tracks, following §3.2 (`snapshot.test.mjs` runs the rule over every step):
idle 0–3 s · working 3–7 (needs overlay on from 5) · delegating 7–11 (needs waits) · done 11–14.2 (overlay on) · idle 14.2–15 (overlay on) ·
in 15–17.5 · out 17.5–21.5 · error 21.5–24.5 (held until the next run; the voice listens 22.5–23.5 under it: pose `listening`, `state.main`
`error`) · working 24.5–26 (overlay on) · listening 26–28 (mic track) · speaking 28–31 (mouth track; four moments of one reply:
calm → curious → proud → calm with the sarcastic stance, each with its `mood` weights, a `face` word, and the mouth `shapes` of 1.1).
The kit's pose and mouth checks send neither `face` nor `shape` (a 1.0 host); the story sends both. `kit/feeder/feed.js` plays it into a framed stage of either kind
(drawn: attributes + variables; live: messages, `hello` with slot/size/motion, `snap`, `mood`, `levels` every 40 ms, and it collects the stage's `perf`);
the kit, the template's preview and the host's skin block all use it.
### 8.4 Output
`kit/ygg-skin check <repo>` prints one line per check and writes `<repo>/conformance.json`:
`{ interface: "1.1", kit: "<kit version>", sha256: "<pack id>", at: "<ISO>", pass: bool, checks: [...] }`.
`release` adds: `pack/` and `PACK.sha256` committed, no home-directory path, tailnet host, key or token in `pack/`, a full run (not partial, not `--fast`),
then prints the registry line (§2.3) for `HEAD` and the tag to cut (`v<version>`).
