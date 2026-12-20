# ygg-skin/1 — the skin contract

Status: 1.0.0-draft (rev 2: stage-less skins, themes, slots main/badge, state rule, mood/perf messages), 2026-12-20. This file is the truth for the app host, the kit and every skin pack.
Where a schema in `schema/` and this text disagree, fix one of them in the same commit.

## 0. The rule

**The skin draws; the app acts.** A skin never runs code in the app's origin, never sees a control,
never writes back. The app keeps every tap, every word it shows in its own UI, and the order of lists.
A skin only gets a frame to draw in and a stream of facts.

## 1. Two kinds

| | drawn | live |
|---|---|---|
| made of | HTML, CSS, SVG, images as `data:` | one HTML file with script (three.js etc.), assets inlined |
| frame | `<iframe sandbox="allow-same-origin">` | `<iframe sandbox="allow-scripts">` (opaque origin) |
| CSP (sent by the host) | `sandbox allow-same-origin; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; frame-src 'none'; form-action 'none'; base-uri 'none'` | `sandbox allow-scripts; default-src 'none'; script-src 'wasm-unsafe-eval' blob: <sha256 of each inline script>; script-src-attr 'none'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src data: blob:; worker-src blob:; frame-src 'none'; form-action 'none'; base-uri 'none'` |
| fed by | the host writes attributes, CSS variables and text into its document | `postMessage` |
| may get text | yes (§4.4) | **never** |
| budget | ≤ 300 KB per stage file, ready at `load` | ≤ 16 MB per stage file, ready ≤ 3 s after `load` |

A drawn stage must work with script disabled. A live stage must not use the network in any way
(the CSP allows none; the kit also counts requests). A live stage must not use WebRTC (the sealed
frame does not block it; the kit fails a stage whose source names `RTCPeerConnection`).

## 2. The pack (one git repo per skin)

```
skin.json             the manifest (schema/skin.schema.json)
RECIPE.md             how this skin is built and changed (for an agent)
preview.webp          ≤ 200 KB, 3:2, what the picker shows
stage/presence.html   the presence slot (optional: a skin may have no stage at all)
stage/main.live.html  the main slot — a full page behind MAIN's session page (optional, §5)
stage/home.html       the home slot (optional)
badge/<look>-<pose>.webp  round stills for the badge slot of a live skin (optional, §5)
themes/<theme>.json   { "name", "vars": { "--oz-*": … } }, one per theme (optional, §6)
words.json            the skin's words for app strings (optional)
conformance.json      the last kit result (written by `kit/check`)
```
Anything else in the repo (build sources, scripts, tests) is allowed but is **not part of the pack**:
only the files listed in `skin.json` (`slots`, `themes`, `words`, `preview`, `badge`) plus `skin.json` itself
are. (`RECIPE.md` and `conformance.json` are not part of the pack hash: the conformance file records the hash.)

A skin with **no stage** is valid (`"slots": {}`, no looks, no poses): it brings themes and words only. Today's
look of the app is such a skin, `yggdrasil` (the app ships it built in). The kit runs its static checks, themes
and words, and no run checks.

### 2.1 skin.json
```json
{
  "id": "blob",                       // [a-z][a-z0-9-]{1,30}, unique in the registry
  "name": "Blob",
  "version": "1.0.0",                 // semver of the skin
  "interface": ">=1.0 <2",            // the ygg-skin versions it speaks
  "kind": "drawn",                    // "drawn" | "live"
  "slots": { "presence": "stage/presence.html", "home": "stage/home.html",
             "main": { "stage": "stage/main.live.html", "recede": true } },   // all optional; main: a path, or {stage, recede}
  "looks": [ { "id": "mochi", "name": "Mochi" }, { "id": "deep", "name": "Deep" } ],   // may be empty (no stage)
  "themes": { "dusk": "themes/dusk.json", "dawn": "themes/dawn.json" },   // theme id -> file; independent of looks
  "defaultTheme": "dusk",             // optional: a key of themes
  "words": "words.json",
  "voice": { "mochi": { "voice": "af_heart", "speed": 1.05 }, "deep": { "voice": "am_onyx", "speed": 0.95 } },
  "badge": { "mochi": { "idle": "badge/mochi-idle.webp", "working": "badge/mochi-working.webp" } },   // live skins, §5
  "preview": "preview.webp",
  "channels": ["state", "voice", "levels", "mood", "counts"],   // what it reads; "text" allowed for drawn only
  "poses": ["idle","working","delegating","done","error","needs","in","out","speaking","listening"]
}
```
- `looks`: the faces of the stage — at least one when the skin has a stage, none otherwise. The first is the default.
  The look worn is chosen per root. A **theme** is a different thing: a palette for the app (§6), chosen per root too,
  and not tied to a look.
- `slots`: `presence`, `home`, `main` — each an HTML stage file (`main` may be `{ "stage": path, "recede": true }`,
  §5). `{}` = no stage.
- `voice`: optional, per look: the speech door voice id and speed the app asks for while this look is worn.
- `poses`: the poses the stage draws distinctly. A pose not listed is drawn as its fallback (§3.2).

### 2.2 Pack hash
`sha256` of a pack = sha256 over the UTF-8 text made of one line per pack file, sorted by path:
`<path>\t<sha256 hex of the file bytes>\n` (paths relative to the repo root, `/` separators). The pack files are
`skin.json` plus every file `skin.json` names: the stage of each slot (the `stage` of an object-form slot), each
theme file, `words`, `preview` and each `badge` still — a file named twice is hashed once. Order is bytewise on the
UTF-8 path (`-` sorts before `/`, uppercase before lowercase).
This is the only id the host stores and serves a pack by. Tools: `kit/pack-hash` (node) and the host's
own implementation must agree on `kit/fixtures/hash-vectors.json`.

## 3. The snapshot

### 3.1 Types (the host's `lib/skin/snapshot.ts` is the source; `types/ygg-skin.d.ts` is generated from it)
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
  mood: { emo: Emo | null; stance: 'sarcastic' | 'deadpan' | null };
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

**Pose** = the voice on top of the work state: `error` > `speaking` > `listening` > the work state.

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
| `data-slot` | the slot this frame fills: `presence` · `dock` · `badge` · `main` (a stage may simplify itself, e.g. a ring at badge size) |
| `data-look` | the look id |
| `data-pose` | the pose (§3.1) |
| `data-state` | the work state (`state.main`) |
| `data-needs` | `1` while the needs overlay is on, else absent |
| `data-emo` | the feeling while `speaking`, else absent |
| `data-stance` | `sarcastic` / `deadpan` while speaking, else absent |
| `data-link` | `off` / `connecting` / `ready` |
| `data-kbd` | `1` while the on-screen keyboard is open, else absent |
| `data-motion` | `reduce` / `full`, always present (§3.2) |
| `--v` | mouth level 0..1, every frame (`<number>`, register it with `@property … inherits:true`) |
| `--m` | mic level 0..1, every frame |
| `--subs`, `--needs` | counts (integers) |

The host writes nothing else into a drawn document except §4.4 text. Selectors such as
`[data-pose=working] .eyes{…}` and `[data-needs] .mark{…}` are the intended way to draw states.

### 4.2 Live: messages
Host → stage (`frame.contentWindow.postMessage(msg, '*')`):
```js
{ ygg: 'skin/1', kind: 'hello', slot, w, h, motion }   // after load (and again if `motion` changes); the stage answers 'ready'
                                                       //   slot: 'presence'|'dock'|'main'; w,h: the frame's CSS px; motion: 'reduce'|'full'
{ ygg: 'skin/1', kind: 'snap', look, state, since, pose, needs, kbd,   // on every change
  voice: { speaking, listening, link }, mood: { emo, stance }, counts: { subs, needs } }
{ ygg: 'skin/1', kind: 'mood', emo, stance, weights }  // on every change of feeling; weights: { <emo>: 0..1 } for the 7 feelings
{ ygg: 'skin/1', kind: 'levels', mouth, mic }          // at least every 40 ms while either is non-zero, one zero after
```
Stage → host (`parent.postMessage(msg, '*')`): `{ ygg: 'skin/1', kind: 'ready' }` once the first frame is drawn,
and again on each `hello`; and `{ ygg: 'skin/1', kind: 'perf', fps }` once a second while it runs (the frame rate it
measures itself — the host cannot see a sealed frame's). Nothing else. The host ignores any other message. Unknown
fields must be ignored by the stage (forward compatible). A live stage never receives text.

### 4.3 Stage-mode
A live stage file is the stage, not a demo page: no UI chrome, no own audio, no pointer handling
(the frame has `pointer-events:none`), its canvas fills the frame. Frames are about 360×170 to 412×260 CSS px
(presence, dock) or the full viewport, 360×640 to 412×915 (main).

### 4.4 Text (drawn only, channel `text`)
Elements with `data-ygg-text="caption"`, `"title"` or `"asks"` get their `textContent` set by the host.
Nothing is ever parsed as HTML.

What each element gets (host rule, 1.0): `title` — the page's name ("MAIN"); `caption` — the sentence being
said right now, on the audio clock (empty when nothing is said); `asks` — the cards asking the owner, one per
line (joined with `\n`, at most 5, each cut at 140 characters; style the element `white-space: pre-line`).

### 4.5 Readiness and fallback (host)
The bytes get 15 s; then a drawn stage is ready at `load` (if `data-kind="drawn"` is present) and a live
stage must say `ready` within 3 s after `load`. Otherwise, or on any error, the slot shows nothing and the
app looks as it does without a skin. A `main` stage is also dropped when its `perf` says under 15 fps for 10 s,
or when no `perf` arrives for 10 s: MAIN's page is then today's page.

## 5. Slots
- `presence`: MAIN's figure, above the chat on MAIN's session page (height 172 px at 360 px width) and in the
  hands-free dock (same file, smaller frame; the stage must scale to its frame). **Host rule (decided by the
  app host, 1.0):** one frame at a time. While hands-free is on, the presence moves into the dock — the
  strip's whole area, the full width × 96 px, behind the mic bars (the bars stay mounted, they feed the mic
  level, and are hidden only behind a stage that is ready) — and the slot above the chat is not shown; leaving
  hands-free puts it back (the stage loads again from the cache). The strip's tap (send what you said) stays
  the app's: the frame has `pointer-events:none`. A dock stage that fails leaves the bars as they were.
- `home`: optional; the list area's decoration. Not used by the host in 1.0.
- `badge`: a round figure of at most 56 px — the home roots bar, MAIN's header when the keyboard is open, the header
  badge and list row of other sessions (they have no stage). A **drawn** skin gets its presence stage again at badge
  size with `data-slot="badge"` and simplifies itself (an orbit becomes a ring). A **live** skin gets no frame there:
  its pack ships stills `badge/<look>-<pose>.webp` (square, circle-cropped by the host, ≤ 60 KB each, at least idle /
  working / needs / error / speaking) listed in `skin.json` `badge`; a missing pose is drawn as idle, a skin without
  `badge` shows the host's own badge.
- `main`: a full page behind MAIN's session page — **MAIN only**; home, roots, other sessions and settings stay as they
  are. Any skin may claim it (`slots.main`; in practice a live one). The frame is fixed, full width and 100lvh high
  (the keyboard never resizes it; `kbd` / `data-kbd` tells the stage, only the host's scrim deepens), `pointer-events:none`,
  never gets text. The app keeps all its UI above it (header, chat, composer, voice) under a readable scrim, and anchors
  MAIN's message list to the bottom. Framing: a portrait stage, 360×640 to 412×915; the subject in the upper half, the
  lower half calm and dark enough for the chat scrim (the kit checks its mean luminance). Hands-free: it stays, the dock
  floats over it on its own opaque card. `hello` tells the stage `slot: 'main'` and its size; the stage sends `perf`.
  While a reply is spoken, a `main` skin that declares `"recede": true` (`slots.main = { "stage": …, "recede": true }`)
  gets the screen: the app's message list and composer fade away (caption and the minimal controls stay), and return
  within 250 ms on a tap, the keyboard or the end of the reply (reduced motion: a cut) — a host rule; the stage only
  follows the feeling (`mood`) and the mouth level.

## 6. Themes and words
- `themes/<theme>.json`: `{ "name": "Dusk", "vars": { "--oz-bg": "#…", … } }` — `vars` holds only custom properties
  whose names start with `--oz-`, values are colours or lengths, no `url(`; nothing else is allowed at the top
  (the earlier flat form `{ "--oz-bg": … }` is still read, deprecated). `skin.json` `themes` maps a theme id to its
  file, `defaultTheme` names the one worn when none is chosen. The host applies the chosen theme like a world theme
  (a world *is* a theme: the old per-root `theme` field means `skin {id:"yggdrasil", theme:<world>}`). A theme is
  chosen per root, independently of the look.
- `words.json`: `{ "<app string key>": "<the skin's word>" }`. Keys the host does not know are ignored.
  The host's key list is `kit/words-keys.json`.

## 7. Registry and install
`registry.json` (this repo) is a list of lines:
```json
{ "id": "blob", "repo": "dweeb-xyz/skin-blob", "commit": "<40-hex>", "sha256": "<pack hash>",
  "kind": "drawn", "interface": ">=1.0 <2", "looks": ["mochi","deep"] }
```
Install (host): fetch the pinned commit of the repo with the host's own git credentials, keep only the pack
files (§2), compute the pack hash and refuse on mismatch, run the static checks of the kit (§8.1), store the
files under the hash. Nothing is installed from a branch name. Bytes live in the home root's library; other
roots are given the hash and get the bytes from home.

### 7.1 Brain endpoints (host side, informative)
- `GET /skins` → installed packs `[{ id, sha256, kind, name, looks, version }]`
- `POST /skins/install` `{ line }` → installs a registry line (home only)
- `GET /skin/<sha256>/<path>` → a pack file (only pack files; `Content-Type` by extension)
- `PUT /root/skin` `{ id, sha256?, look?, theme? }` / `PUT /roots/<name>/skin` → the choice per root, reported in the
  root's snapshot as `skin: { id, sha256, look, theme }, skin_rev` (like `theme`, `theme_rev`); `look` = a look id or
  null (no stage / default), `theme` = a key of the skin's `themes` or null (its `defaultTheme`); `{ id: null }` =
  no skin. For the built-in skin (`yggdrasil`) `sha256` may be omitted: the app and brain know the pinned hash.
  Every root wears `yggdrasil` until another skin is chosen; `PUT /root/theme <w>` is `PUT /root/skin
  { id: "yggdrasil", theme: <w> }` (both stay in sync); choosing another skin keeps the world stored — it is the
  fallback when a stage fails.
- App: `GET /api/skin/<sha256>/<path>` serves a pack file with the CSP of its kind (§1).
- `GET /skins/registry` → `{ lines }` (optional): the registry's lines, read by the brain from the registry
  repo (never by the phone) — the look page offers them as one-tap installs; without it the page only takes a
  pasted line.
- `GET /root` carries `skin`, `skin_rev`, `caps` and `counts` (`{ main, subs, needs }`: where a page that opens
  now starts); the same fields ride each joined root in `roots[]`.

### 7.2 Run lines (host side, informative)
A brain whose `caps` say so tells the page what it did not know before by saying a line on its `/event` bus:
`{"type":"run.line","properties":{"sid":"ses_…","line":"…"}}` (the key is `sid`, never `sessionID`). The app
writes `data: <line>` into the `/api/run-events?slug=…` stream of that session. Lines (a page ignores any it
does not know): `tree|{"subs":N,"needs":N}` (to MAIN), `file|in|<name>`, `file|out|<name>`, `error|<why>`. A
page that finds no `caps` keeps polling the home's tree and artifacts every 3 s, as before.

## 8. The kit (`kit/`)
### 8.1 Static checks
skin.json valid against the schema; every referenced file exists; budgets (§1); drawn stages: no `<script`,
no `on*=` attributes, no `javascript:`, no `url(` other than `data:` or `#id`, no `<link`, no `<iframe`, no
`http:`/`https:` references (the W3C `xmlns` namespace strings are not references); live stage: single file,
no `http:`/`https:` URLs outside comments in markup attributes, no `RTCPeerConnection`; `data-kind="drawn"`
present on drawn stages; theme files `{ name, vars }` with only `--oz-*` keys and no `url(`; `defaultTheme` and
`badge` look ids exist; badge stills square webp ≤ 60 KB; preview size. A skin with no stage (`slots {}`) is
checked statically only.
### 8.2 Run checks (headless Chromium, the stage framed exactly as §1)
For every stage slot the manifest names (presence: 360×172 and 412×260; main: 360×640 and 412×915; home: 360×172):
- ready within budget (§4.5), the frame told its `slot`, size and `motion` (`hello` / `data-slot`, `data-motion`);
- 0 network requests and 0 console errors while the feeder runs;
- every pose listed in `poses` renders differently from `idle` (screenshot comparison), for every look;
- `needs`: the overlay over `idle` and over `working` renders differently from the same state without it
  (checked when `poses` lists `needs`);
- looks render differently from each other;
- while `speaking`, mouth 0 vs 1 renders differently (when `levels` is read);
- `motion`: a drawn stage with `data-motion="reduce"` runs no CSS transition after a state change (a cut); a live
  stage is not checked (the check says `skip`);
- a live stage sends `perf` about once a second and, on a `main` slot, at least 15 fps (scaled by `--slow-host`);
- `main` framing: the lower half of the idle frame is calm and dark (mean luminance ≤ 0.45, grid contrast low);
- the feeder story (§8.3) runs to the end without the stage throwing.
### 8.3 The feeder
`kit/feeder/story.json`: the 31 s story — a timed list of snapshots and level tracks, following §3.2:
idle 0–3 s · working 3–7 (needs overlay on over it from 5) · delegating 7–11 (needs waits) · done 11–14.2 (overlay on) ·
idle 14.2–15 (overlay on) · in 15–17.5 · out 17.5–21.5 · error 21.5–24.5 (held until the next run) · working 24.5–26
(overlay on) · listening 26–28 (mic track) · speaking 28–31 (mouth track; feelings calm → curious → proud, then proud
with the sarcastic stance). `kit/feeder/feed.js` plays it into a framed stage of either kind (drawn: attributes +
variables; live: messages, `hello` with slot/size/motion, `snap`, `mood`, `levels`, and it collects the stage's `perf`);
the kit, the template's preview and the host's look page all use it.
### 8.4 Output
`kit/check <pack dir>` prints one line per check and writes `conformance.json`:
`{ interface: "1.0", kit: "<kit version>", sha256: "<pack hash>", at: "<ISO>", pass: bool, checks: [...] }`.
