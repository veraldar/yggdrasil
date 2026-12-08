# Switch roots by voice — slice 1 (S1–S6): the build plan

Lead: session "Root switch by voice" (ses_e00ee2d8179b4afeab4fc68a2846197f). Written 2026-12-08 from
spec rev 4 (`~/Work/root-coord-pwa/artifacts/root-switch-spec.md`, 2026-12-07 21:56) and the storyboard
(`root-switch-storyboard.html`). **The spec wins** over this plan and the storyboard. Owner's go:
2026-12-08 ~16:11 UTC ("the switch of main session should be implemented following the specs").

Base: `tree-next` 0f681668 (= live release 20261208-1528-0f681668). Lead branch/worktree:
`root-switch` at `~/Work/root-switch`. S7 exists. **S8 (sticky choice, hand-off note) is NOT built.**

## What exists today (facts the plan stands on)

- Voice commands: `branch/voice/agent.py` `VOICE_COMMANDS` / `command_of()` → `_rpc_phone("voice_command", {"cmd":…})`,
  acted on only in hands-free (`mode_state["mode"] == "free"`), no model turn. Held-mic turns go through the
  `commit_turn` RPC → `_commit_with_flush()` → `OpenCodeLLM` POSTs `/session/<sid>/message` (room name = session).
  Tests: `branch/voice/test_voice_commands.py` and siblings.
- Phone handlers of `voice_command`: `branch/app/session/[slug]/page.tsx` (~l.1777, `voiceCommand(cmd)`) and
  `branch/lib/roots-voice.ts` (~l.371, `applyVoiceCommand`, the front page's roots-bar hands-free).
- Roots: home `GET /root` → `{name:"omarchy", main, roots:[{name, main, main_proxy, reachable, build…}]}`.
  Live roots: debian-box, hub, loki, omarchy-lab, thor (all on build d9fbde76, `behind`).
  Home keeps one `card.kind="root-main"` proxy session per root (`root/src/roots.rs` `ensure_main_proxy`);
  a message to a proxy → `relay::forward` to the root's MAIN (passes `modality`). The app opens a root's MAIN
  by hand with `openSessionUrl(main_proxy, title)` (`branch/app/roots/[root]/page.tsx` `openRemoteMain`).
- A fast one-off model call exists in the brain: `upstream_once(st, model, system, user, max_tokens)`
  (main.rs ~6399; the tree digest uses it). Home's upstream = glm-5.3-flash (z.ai).
- Mood tags: `branch/lib/mood-tags.ts` (`[calm] [curious] [focused] [determined] [frustrated] [proud] [happy]`).

## Contracts (fixed here so the three builds run in parallel — change only through the lead)

**C1 · agent → phone, RPC `voice_command`** (existing method, new cmd):
`{"cmd":"switch","root":"thor","home":false,"reachable":true,"heard":"switch to tour","lang":"en"}`
- `root` = the canonical name from home's `GET /root` (`name` for home, `roots[].name` otherwise).
- `home` true when the target is the home root. `reachable` = `/root`'s flag (home: always true).
- `lang` = "fr" when a French verb was used, else "en".
- The phone answers `"ok"`; an old app answers `"unknown"` → the agent puts the words back into the
  turn buffer as ordinary speech (nothing lost, nothing acted).
- Also `{"cmd":"switch_dropped","root":"thor","lang":"en"}` (see C4).

**C2 · phone → agent, RPC `expect_yes`**: `{"then":"switch","root":"omarchy","ttl_ms":20000}` or
`{"then":"send","ttl_ms":20000}`. For `ttl_ms`, one WHOLE utterance that is a yes/no word
(yes, yeah, yep, sure, okay, please do, no, nope, not now, oui, ouais, d'accord, non; fillers stripped) acts
without "over":
- `then:"switch"`: yes → the agent sends C1 for that root (`heard` = the words); no → disarm, nothing sent.
- `then:"send"`: yes or no → committed as a normal turn to the room's session (the MAIN that asked).
- Any other speech disarms and goes on as today. `{"then":"none"}` disarms.

**C3 · brain, `POST /session/{id}/switch-line`** (new route; app route `POST /api/session/<id>/switch-line` passes it through):
- body `{"heard_after": <ms epoch|null>, "lang":"en"|"fr", "from":"omarchy", "heard":"switch to tour", "budget_ms":1300}`
- `{id}` = a MAIN session, or at home a `root-main` proxy → forwarded (peers/relay) to that root's brain on
  its MAIN with the same body and a deadline inside `budget_ms`.
- The brain writes ONE line with its fast upstream (`upstream_once`, thinking off, small max_tokens; model
  `YGG_SWITCH_LINE_MODEL` else the root's default), facts in: root name, busy or not, running sub-sessions,
  `waiting` = assistant replies in that MAIN after `heard_after`, the language, where the owner came from,
  and the MAIN's own flavour (its role prompt / root world, kept short). Rules given to the model (spec
  "The switch line"): status first, then ONE natural yes/no question, ≤ 12 words, names the root, never an
  imperative / never "say …", may start with one mood tag from the list. The brain checks the result
  (one line, names the root, ends with "?", ≤ ~16 words, tag in the list) — else it uses the fallback.
- Model late (budget) or failed → the brain uses the fallback "‹Root› here. Anything for me?" (FR "‹Root› ici. Quelque chose pour moi ?").
- Either way the line said is APPENDED to that MAIN's conversation as an assistant message with
  `meta.switch_line = true` (the transcript shows it as said at the switch). It is no turn: no run, no
  digest, no inbox report, no push. The next real turn of a harness engine (claude/codex/agy) that never saw
  it carries a hidden note of it ("At the switch you said: «…»"), so the MAIN knows what a "yes" answers.
- 200 `{"line":"[calm] Thor here — two jobs running, both quiet. Want a summary?","root":"thor","fallback":false,"waiting":2,"id":"<message id>"}`.
- An old joined root (404) / timeout / unreachable → non-200; the phone says its own fallback; nothing is written there.

**C4 · brain, a message to a proxy whose root does not answer**: refused before forwarding with
`503 {"error":"thor is not answering","code":"root_unreachable","root":"thor","sent":false}` (keep today's
status/error text if it already differs only by these fields). The agent maps a refused voice turn with
`code=root_unreachable, sent=false` to C1 `{"cmd":"switch_dropped","root":"thor"}`. `sent:false` only when
the brain KNOWS nothing reached the root (the spec says "that was not sent").

**C5 · phone → agent, RPC `phone_mode`** (added 12-08 after B4's acceptance dry run): `{"mode":"free"|"text"}`.
The agent's `mode_state["mode"]` starts "text" and the app never set the participant metadata the agent reads
(no token grants `canUpdateOwnMetadata`), so in every fresh room — hands-free start and after EVERY jump —
"switch to …" and the bare "yes" were ignored until one "… over". The phone sends `phone_mode` once the
agent is in the room (and again on every hands-free on/off), on the session page and on the roots bar. The agent
sets its mode from it (answers "ok"). Belt: an ARMED `expect_yes` acts whatever the mode (only a hold blocks it) —
the phone arms it only in hands-free. Old agent → the RPC fails → harmless.

**C3 says the root is dead (12-08, B4 step 10):** home's `reachable` flag can stay true ~30 s after a root dies,
so the agent sends `reachable:true` and the phone jumps. When C3 answers 502/503 WITHOUT `root_status` (the root
did not answer; 404 from an older root carries `root_status:404`; 504 = late), the phone goes back to where the
owner was and speaks the S5a notice ("‹Root› isn't answering — you're still on ‹current›."). 504 / `root_status:404`
→ the fallback line, as before.
**Amended 12-08 20:2x after B4's step 11 (a hung root, e.g. a sleeping Mac):** a 504 FROM THE BRAIN also means dead
— a live root always answers C3 by its own deadline (200 with `fallback:true` when its model is late), so home's 504
"‹root› did not answer in time" (≈3 s after C1) is a root that is not there. Only 404-from-an-older-root
(`root_status:404`) and the app route's OWN failures (marked as such, not the brain's) give the fallback line.
And the line / notice / fallback is never held back waiting for the new page's first transcript poll (that poll
goes through home to the root and can hang 20 s): whatever is to be said is said by the 2.0 s cap (or at the
dead-root verdict).

## The phone's flow (S1c–S6) — build B3

1. C1 `switch` arrives → the phase line under the dock shows `→ "switch to tour" · thor` (S1c).
2. Already on that root's MAIN (home page for home, the proxy page for a root) → speak
   "You're already with Thor." / "Tu es déjà avec Thor." No jump.
3. Not reachable (C1 flag, or the app's fresh roots data) → speak
   "Loki isn't answering — you're still on omarchy." / FR equivalent, with ‹current› = where you are. No jump; hands-free goes on.
4. Else: stop the reply being spoken; fire C3 at once (the target MAIN or proxy, `heard_after` = this
   device's heard watermark for that session); jump client-side (Next router, NO reload) to
   `/session/<MAIN_SLUG>` (home) or the root's proxy page (as `openRemoteMain`). Hands-free stays on, the mic
   permission and the unlocked audio carry over; the voice room reconnects for the new session (○ ○ ○).
5. Speak C3's line when it lands in time; else the phone's own fallback "‹Root› here. Anything for me?" (FR).
   **In time (lead decision 12-08, after B2 measured the real model at p50 1150 / p90 1290 ms):** the phone
   sends `budget_ms: 1800` and waits until the LATER of (1.5 s after the command) and (the new voice room is
   ready), never past 2.0 s after the command. The spec's reason for 1.5 s is "the jump and the reconnect
   take that long anyway"; a flat 1.5 s would leave joined roots (budget − 250 ms hop) on the fallback most
   of the time, against "no canned template as the main path". Mood tag → tone, never spoken. Exactly once: the line's message
   (C3 `id`) is marked heard/read so auto-speak never says it again.
6. Old replies are NOT read out on arrival: counted only; "catch up" reads them (existing backlog command).
7. After the line, the mic opens as today, and the phone arms C2 `{then:"send"}` so a bare "yes"/"no"
   reaches that MAIN.
8. S5b: C1 `switch_dropped` (or the page's own failed voice send on a proxy with `root_unreachable`) →
   speak "Thor stopped answering; that was not sent. Back to omarchy?" (FR) and arm C2
   `{then:"switch", root:<home>}`.
9. S6a root→root: same flow from a proxy page; home's page never shows in between.
   S6b: from the front page's roots bar hands-free (`lib/roots-voice.ts`) → open the target page, still
   hands-free. Held mic: the agent acts on release (B1). S6c: only the device spoken to moves (inherent).

Notices are fixed lines in EN and FR, said at once by the phone (same deck as the other voice commands).

## The builds (parallel, each in its own worktree off `root-switch`)

| id | branch / worktree | scope | engine |
|----|------------------|-------|--------|
| B1 | `rs-voice` · `~/Work/rs-voice` | voice agent: switch command (verbs EN/FR, sound-alike match on the live `/root` list, cached ≤10 s, refreshed on a miss), C1, C2, C4 mapping, held-mic intercept on `commit_turn`, `unknown` → words back to the buffer; pytest | claude/sonnet |
| B2 | `rs-brain` · `~/Work/rs-brain` | brain: C3 (local + proxy forward + fallback + append + harness note), C4; cargo tests; real-upstream latency measured on a twin (≤ 20 calls) | claude/opus |
| B3 | `rs-app` · `~/Work/rs-app` | app: the phone flow above, `/api/session/<id>/switch-line` route, EN/FR notices, roots-bar path; unit tests + Playwright on a rig (fake agent participant drives C1/C2 RPCs; fake brain for C3 fast / slow / 404) | claude/opus |

Sound-alikes from the spec (all required, tested): thor ← tour, tor, four · loki ← low key, lucky ·
omarchy ← main, home, back · omarchy-lab ← lab · debian-box ← debian. "switch to dark mode" → no command.
Verbs: EN switch to / switch over to / talk to / go to / go back to / back to / take me to;
FR passe à / passe sur / va sur / bascule sur / bascule vers / parle à / retour à / retourne sur.
A generic fuzzy match (phonetic + edit distance on the live names) only when it is unambiguous and close.

## Gates (lead, on the merged `root-switch` branch)

1. Each build: its own tests green, rerun 3× (timing-sensitive ones 5×), rebased on `root-switch`.
2. Lead merges B1+B2+B3, then runs: `cargo test --release` (root), `sim/tree-e2e.py` (under `env -i`), voice
   pytest, app unit tests + the new Playwright specs + the voice e2e specs that already exist, `npm run build`.
3. Acceptance on a twin with two roots (home + one joined root, one old-brain root for the 404 fallback):
   switch to root → line from the root's model; switch to main → home line with the waiting count;
   switch to a dead root → notice, no jump; drop after the jump → notice + "yes" → home; root→root;
   roots bar → root page hands-free; no reload (a window marker survives), mic + audio still live.
4. Integrator session: release + joined roots' brains swapped BEFORE the hub deploy (so thor/hub/loki/lab/
   debian-box write their own line), deploy brain + voice agent + apps, live probe on a throwaway path.

## Out of scope

S8 (sticky root on the home bar, hidden hand-off note). Pairing. Any re-point of the app at another root.

## Lead decision 12-08 20:5x — the line window (supersedes step 5's 1.5–2.0 s window)
A live root always answers C3 by its own deadline (budget − 250 ms hop): its model's line, or the brain-written
fallback (`fallback:true`), at ≈1.6–1.8 s after the command. Home answers 504 only for a root that does not answer
at all (≈3.05 s: its deadline + 1.5 s hop wait). So the phone says C3's line whenever it lands, waits for home's
verdict while C3 is pending, and says its own fallback only when nothing at all came by 3.5 s
(`LINE_VERDICT_MAX_MS`). A phone-side fallback at 2.0 s would only ever have fired for a dead root, saying
"‹Root› here…" right before "‹Root› isn't answering". Cost: a live root on a hop slower than ~2 s is silent until
its line lands (≤ ~3.1 s). (B3 rs-app-2 3b37378f.)

