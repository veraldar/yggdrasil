# TTS voice pipeline — what works, what failed

State: 2026-09-27. Production: streaming deck « speak last reply » in the PWA.
French voice = Elise. English voice = base clone of `ref_voice.wav`.

## Production setup (works)

- Mac wrapper `deploy/mlx_wrapper.py` (live at `~/voice-stack/mlx_wrapper.py`,
  launchd `com.opencode.mlxvoice`, port 8001):
  - `POST /v1/audio/speech_stream` — ONE continuous generation per message
    (`stream=True, streaming_interval=4`), yields raw PCM int16 LE 24kHz mono.
    Single pass = speaker constant; there are no chunk boundaries to drift across.
  - `POST /v1/audio/speech` — non-streaming whole-clip WAV (used by livekit agent).
  - Model cache `_cached_model()` — weights load once per repo (per-request
    reload cost ~1-2s otherwise).
  - `mx.random.seed(body.seed)` pinned before generate (see limits below).
- Models:
  - French: `thaddeusk/Qwen3-TTS-12Hz-1.7B-Elise-v2` — CustomVoice fine-tune,
    single speaker `elise`, `french` in supported languages. (user-chosen)
  - English: `mlx-community/Kokoro-82M-bf16`, voice `af_heart`, lang `a`
    (user-chosen after audition; Kokoro lang codes are single letters
    a/b/e/f/h/i/p/j/z — `auto` asserts). Base clone `ref_voice.wav` retained
    for the livekit agent path only.
  - Do NOT use `mlx-community/Qwen3-TTS-*-MLX-4bit` variants for image/other —
    for TTS the `mlx-community` bf16 CustomVoice/VoiceDesign work; the
    `Qwen-Image` MLX ports are diffusers-incompatible (silent noise output).
- Sampling: `temperature 0.2, top_k 20, repetition_penalty 1.3` (0.2 → replay
  embedding sim 0.997; 0.3 → 0.99, more prosody drift).
- Proxy `pwa/app/api/tts/stream/route.ts`: PCM pass-through + X-Sample-Rate.
- Client `pwa/lib/speech.ts`: fetch stream → PCM → 6s WAV blobs
  (silence-trimmed ±120ms edges) → double-buffered native `<audio>` playlist.
  Pause = el.pause; seek = piece index + currentTime; speed = playbackRate.
- Deck UI: `pwa/app/session/[slug]/page.tsx` (icon-button toggle, loading
  card, seek bar, ⏸/▶, speed, ■ stop above the deck).
- env (pwa/.env.local): `SPEACHES_URL`, `TTS_MODEL`, `TTS_MODEL_FR`,
  `TTS_VOICE_FR`, `TTS_LANG_FR`.

## Root causes found (each broke the voice at some point)

- `lang_code` defaults to `"en"` in mlx_audio generate — French must be passed
  explicitly (`french`), else English phonology. Wrapper default is now `auto`.
- `mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-*`: invents a RANDOM speaker
  per request (instruct ≠ identity) — voice changes every chunk. Never use for
  multi-part text.
- Base model for French: clones the English reference speaker → English accent
  regardless of text language.
- WebAudio playback: phones suspend the AudioContext ~4s after screen-lock or
  tab-hide → silent playback while UI shows "playing". Native `<audio>` keeps
  playing in background — use it.
- Stale module state: timeline offset (`nextStart`) must reset when the audio
  context is recreated, else the first piece is scheduled tens of seconds in
  the future (silence).
- Sampling drift: temp 0.7 / top_k 50 (model defaults) wanders between voice
  registers (~115-265Hz F0 measured on same text). temp 0.3 / top_k 20 holds
  the register; top_k=1 and temp ≤0.15 degenerate into repetition loops
  (max_tokens exhaustion), mitigated by repetition_penalty 1.3.
- Small first chunk (first sentence only): sounded different from the rest and
  starved the pipeline at the start (pause after chunk 1). Uniform chunks beat
  tiny-first for consistency.
- Long generations (240c+) drift more than short ones — kept chunks ~110-150c
  in the deck era; superseded by streaming (no chunks at all).
- Franglais texts: client detects language ONCE per message and forces the
  model/lang; per-segment auto-detection flips pronunciation mid-message.

## Measurements (M3 Ultra, streaming, French)

- RTF ~0.27: 33s of audio synthesized in 12s; 5s pieces yielded every ~1.3s.
- First audio ≈ 4.3s (streaming_interval 4s) — the floor with this pipeline.
- Speaker-embedding cosine (base-model ECAPA encoder), vivian/serena tests:
  cross-paragraph 0.98-0.99; same text replay 0.99-0.997 (temp 0.2).
- Sampling has NO exploitable seed: `mx.random.categorical` + lazy streaming
  eval makes replay non-deterministic even with `mx.random.seed`. Same-seed
  replays vary slightly in prosody (speaker identity holds, ~0.99).
- Diag events: `[tts]` timings (wrapper log), `tts: first audio in Xms`,
  `ctx created/resume/state` (AudioContext), `boundary stall` (stream behind
  playback) — all land in `pwa/.diag/`.

## Late bugs (streaming player)

- Prebuffer start bug: playback began on the LATEST enqueued piece (content
  from ~12s in) instead of piece 0 — the chain must ALWAYS start at the first
  piece; later pieces only queue (onended chain advances).
- Pause vs natural-end race: ⏸ pressed at the very end of the last piece lost
  the race against the ended event → deck closed like a stop. userPaused now
  keeps the deck open paused.
- Reused audio elements: `removeAttribute('src')` is not enough — call
  `load()` to force position reset between plays.
- Piece boundary gaps: fixed with double-buffered elements (piece N+1
  preloaded on the twin while N plays; instant swap at the boundary).
- Piece size 10s (was 6s): half the boundaries, more stall margin.
- Prebuffer TWO pieces (~20s) before starting playback: absorbs network
  hiccups; first audio delayed ~2s only (stream runs 3× faster than playback).
- Boundary stall (stream behind playback): phase `loading`, resume in place
  when the stream catches up; diag `boundary stall` marks each occurrence.
- Listen chip anchored to the LAST assistant message (inline in the flow,
  label "listen", English UI); hidden while the deck is active and when the
  last message is the user's own.

## Client playback contract

- Toggle (idle) → `POST /api/tts/stream {text, lang}` → phase loading →
  playing (first PCM piece) → natural end returns to idle.
- ■ stop (active only, above the deck) = the only kill.
- Pause/resume: `AudioContext`-free — `audio.pause()/play()` on the active
  element; position frozen (currentTime).
- Seek: within received audio instant (piece index + currentTime); beyond:
  phase `loading` until the PCM stream reaches the target (PCM is dropped
  before the seek point).
- Speed: `audio.playbackRate` — applies live to the current piece.
- Prebuffer: playback starts after 2 pieces (~20s audio) — absorbs network
  hiccups; later boundary stalls show `synthesizing` and resume in place.

## Mood tags and marks (vanta emotion sync, 12-05)

A reply may carry `[calm|curious|focused|determined|frustrated|proud|happy]` (any case; other brackets and
tags in code stay plain text). `lib/mood-tags.ts` parses it once: **display** (chat, tags gone — the full-log
view passes `raw` and keeps them), **speech** (what the voice gets, tags gone), **segments**
`[{text, emo, mood, charStart}]` (mid-sentence tag → next sentence start; under 60 chars → merged forward,
first tag kept; untagged lead = `emo: null`).

- Request: `POST /api/tts/stream {text, lang, segments:[{emo,mood,charStart}], frames:true}`; `segments` and
  `frames` appear only for a reply that has a tag. `text` is tag-free; `segments` are cut points into it.
- Answer: `X-Tts-Framing: v1` → a framed body, else the raw PCM stream as always (old wrapper, no tags).
  Frame = `type u8 | length u32 LE | payload`; `0x01` PCM (int16 LE), `0x02` MARK
  (`{"i","emo","mood","sample"}`, `sample` = int16 samples already emitted; the MARK precedes its segment's
  PCM); unknown types are skipped. Same bytes over https and the LiveKit byte stream (the agent's RPC
  `tts_stream` forwards `segments`/`frames` and answers `framing`).
- `lib/speech.ts` keeps a mark table (`lib/mood-sync.ts`): `(piece, offset)`; a requestAnimationFrame loop
  fires a mark when the PLAYING element's `currentTime >= offset - lead` (media time: pause and
  playbackRate cannot skew it; `lead` = localStorage `oz-mood-lead-ms`, default 0). Without frames the
  marks are estimated by character share of the audio length known so far, re-anchored at every 10 s piece
  and when the stream ends. Seek re-arms; stop/end/barge-in clears the table.
- Output: `window` CustomEvent `ygg:mood` `{emo, mood, source:'tag', t, ms:250, via:'wrapper'|'estimate', ct, at}`
  and `--emo` / `--mood` set on `document.documentElement` (every skin below inherits them); `ygg:mood-end`
  (and the two properties removed) when the reply ends or is stopped.
- Wrapper (`trunk/deploy/mlx_wrapper.py`, repo copy): with `frames:true` + `segments` one `generate()` per
  segment, same voice/model/options, the seed set again before each, one MARK before each segment. Test:
  `trunk/deploy/mlx_wrapper_frames_test.py` (mocked generate). **The deployed wrapper on the Mac is a copy of
  this file and has not been updated.**
- Timing proof rig (headless Chromium, local Kokoro audio, fake wrapper): `sim/mood-sync/`.
