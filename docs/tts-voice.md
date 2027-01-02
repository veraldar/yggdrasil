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

## Piece marks, the caption cursor and the feeling track (voice cursor, 12-07)

Spec: artifacts `voice-cursor-spec.md` rev 4 (what the card shows), plan `voice-emotion-plan.md` slice 1 (the
wire). The voice does not change: a client that does not ask gets today's bytes, and a framed answer's PCM is
today's PCM (the Mac cuts its own sentence pieces only).

- **Request** (one shape on every hop: phone → app → Mac, and phone → agent → app → Mac):
  `{text, lang, sid?, frames: true}` — the words only. The deck always asks for frames; the route forwards
  `frames` to the Mac's `/audio/speech_stream` (`input` = text). Over the room the deck puts it into the
  `tts_stream` RPC (UTF-8 cap 14 KB, else https); the agent forwards it to the route and answers
  `"framing": "v1"` when the route's answer had the header. Nothing about the feeling leaves the phone (a
  `segments` field from an older phone is never forwarded).
- **Answer**: `X-Tts-Framing: v1` (room: RPC `framing`) → `type u8 | length u32 LE | payload` frames:
  `0x01` PCM (int16 LE mono), `0x03` PIECE `{"i","charStart","charEnd","sample","via"}` before that piece's
  PCM (`sample` = PCM samples already sent = the piece's first sample; a piece ends at the next PIECE's
  `sample` or the stream's end; char offsets in UTF-16 units), `0x02` MARK accepted and ignored, other types
  skipped (`0x04` kept for word times). No header → raw PCM, as before. The route's metrics
  (`.diag/tts-*.log`) count PCM payload bytes only and add `framed: 1, pieces: N`.
- **Decoder** `lib/tts-frames.ts` (`FrameDecoder`: any chunk split, PCM handed on as it arrives).
- **Marks** `lib/speech-marks.ts` (pure): the piece table maps media sample ↔ character ↔ word/sentence.
  A piece's first word lights at its voice ONSET (the first 10 ms window over 0.012 FS, ≤ 0.6 s into the
  piece, else its first sample; Kokoro's lead-in is ~0.3 s): during the lead-in the previous word stays
  lit, before the reply's first word nothing is (the first sentence shows, all to come). Inside a
  finished piece the place is linear by characters over its VOICED time
  between anchors: the text's breaks (sentence ends, commas) matched in order to the pauses heard in the PCM
  (`VoiceMap`: 20 ms RMS windows, a pause = ≥ 100 ms under 0.012 of full scale; a small DP aligns them), so
  the cursor holds through a pause and the next word lights when the voice comes back. The piece still
  streaming uses the reply's samples per character so far, else the voice's pace learned on this device
  (`localStorage oz-tts-spc`, per language, from finished replies), else 0.075 s/char. No pieces (old door,
  old agent) = one piece over the whole text.
- **The feeling track** `lib/feel-plan.ts` (pure): MAIN writes a `<feel>` block after its words (the brain's
  `VOICE_TURN_NOTE` on voice turns, the agent's `CTX_TAG` for other brains, ask for it): a line without
  quotes = the feeling from the first word, then `"exact words": emotion [stance]`, each quote searched
  forward from the previous cue. 7 emotions (and the words for them, `EMO_SYNONYMS`), 3 stances (sincere
  default, sarcastic, deadpan); other lines and quotes not in the reply are dropped (diag `feel plan:
  dropped …`). The word as the model wrote it travels beside the seven (skin contract 1.1 `mood.face`, so a face can
  tell smug from proud; colours and voice read the seven only), and while the voice plays a live skin also gets the
  mouth shape `levels.shape` = open/wide/round/closed, estimated from the audio (`mouthShaper`). Read leniently (12-09, what the roots' models wrote): an arrow (`→ -> => ⇒`) wherever `:`
  stands; an in-line chain `"words": calm → proud` shares the quoted words out (feeling k from the quote's
  sentence k, else from the clause past its share); several blocks (or lines) with no quoted words share the whole
  reply the same way (otherwise the last block counts). A quote not in the reply word for word is read
  loosely at the sentence holding most of its meaningful words (`looseQuoteSpan`, ≥ half, from the clause
  of the first); a later line without quotes starts at the sentence after the previous feeling (the last
  one when it says "at the end"), never at the first word; a feeling alone in quotes is that feeling
  (12-09, home MAIN on qwen4: the card stayed on one feeling); a plan with no start line whose quotes all miss
  opens the reply with its first feeling (12-25: never a blank card). A hand-off line carries its block before the
  tool call, and the last tool result of a voice turn repeats the ask (`VOICE_TOOL_NOTE`;
  `sim/feel-handoff-model.py` measures it on the real model). qwen4 calls right after its line without a block, whatever
  the note says: `session_send` / `session_start` require a `feel` word, and the brain writes it as the line's block when
  the reply has no plan of its own (`add_call_feel`). The block is stripped from the chat
  bubble, the session list preview, the roots voice line and the speech (`chatText`, `buildSpeechRequest`);
  the full log keeps it. Legacy inline `[mood]` tags are cues at their exact word (never moved, never merged)
  when there is no plan. Cues carry `charStart` on the SPOKEN (cleaned) text.
- **A spoken reply is one speech** (R1231-24…27): every text of a coordinator's voice turn is read out in a row. Once it
  has said a line, text written beside further tool calls is held — not streamed, not in the reply, kept in
  `info.meta.held` — and the last text closes it (`Run::hold`). The word cap (`YGG_VOICE_MAX_WORDS`, 300) counts the whole
  turn; a spent cap leaves room for one closing sentence, and what the brain adds (a start that was refused, as one
  plain sentence: `claims::say_not_started`) is never cut. On the phone, an early reply that was said to its end no
  longer blocks the next one when the "run over" event is lost: the poll stands in for it, or the next turn's first sentence.
- **Cue timing**: each cue at the sample where its word is said — the piece's voice onset when a piece
  starts at its word (exact; the reply's first piece: its first sample, so the card opens with the planned
  feeling), else the marks' estimate inside the piece. They feed the `moodQueue` (media clock)
  with their stance; unframed replies start from the character-share guess and are re-placed when the
  stream ends. `ygg:mood` detail and `--stance` carry the stance; `ygg:mood-end` clears all three.
- **The card** (`app/session/[slug]/page.tsx` `.oz-deck`, `components/speech-caption.tsx`): the caption
  `.oz-caption` between the header and the seek bar (≤ 2 lines; said = ink, lit = `mark.oz-mark` in the
  feeling's colour, to come = `.tc` dim; a long sentence pages with a leading "…"), the first line names the
  emotion, or the stance when not sincere, instead of "speaking"; `data-emo` / `data-mood` / `data-stance`
  on the card; colour `--mc` from the theme (`work` info, `deleg` active, `err` danger, else success;
  deadpan = dim; 250 ms). Sarcastic: a wavy line under the lit word (a masked strip inside the word's box —
  a text-decoration wave under line 2 is cut by the 2-line clip). The caption store (`subscribeCaption`) is
  written by the deck's animation-frame loop only when the word changes: per word only the caption renders.
- **Rigs**: `sim/voice-marks/` — `door.mjs` (fake Mac door: a synthetic voice with known word times, or the
  Mac builder's real Kokoro fixture; also a twin's `SPEACHES_URL`), `server.mjs` + `proof.mjs` (the real
  `lib/speech.ts` in headless Chromium: piece starts and cues at the first animation frame, in-piece words
  and cues ≤ 0.3 s, pause/seek, old door, one piece), `room-road.sh` (private LiveKit + the real agent:
  room bytes = https bytes; old agent → raw), `bundle-size.mjs`. Phone width: `e2e/voice-cursor.spec.ts`
  (`playwright.voice-cursor.config.ts`, twin with `TWIN_SPEACHES_URL`).

## Hands-free: when the microphone is on

Hands-free starts with the mic on. "Off" always means the capture device is released (`releaseMicDevice`), the bars
are flat with "mic off", and the voice agent is told (`phone_mode {muted}`); it then brings the silence that ends the
last segment itself (`voice/agent.py` `_set_muted`). Every change is decided in `lib/hf-mute.ts` (pure).

**"classic"** (the default): a turn that is really sent turns the mic off, and the bars are the one control (no mute key).

| What happens | Mic |
|---|---|
| "over" (`free_state processing`; a bare "over" says `words: false`), or a tap on the bars with words | off ("sent") |
| a tap on the bars, mic on, nothing said | off ("by hand") |
| a tap on the bars, mic off | on — also over a reply, which keeps playing; kept words stay kept |
| "sent", and the reply has ended or was stopped with its ■, or no speech is coming | on by itself |
| "by hand" | only a tap opens it |
| a reply that comes by itself, mic on | stays on |

- A tapped send releases the device 300 ms after `commit_turn` went out, never before: the end of the words is still
  on its way (the agent sends no `free_state` for a tap).
- "No speech is coming" is judged from what is there, not from one event (`openAfter`): nothing on the deck or
  loading, no early reply, no commit unanswered. Then: 0.7 s once their turn's wait is over; 15 s when the turn is out,
  the strip shows work and no run is going; never while their turn's run goes on. The escape timers, a failed run and a
  stopped reply cut the wait short.
- Only their own turn's reply holds the mic. Once it was said (or given up on), a run that is not theirs (a report,
  another session's) does not, however long it takes; its reply comes with the mic on. Two things heard while
  their turn still waits do not count as its reply (`notTheirReply`): a report (`info.meta.autoReply`), and an
  earlier reply that was already there when the turn went out.
- The reason outlives a refresh and a reconnect (`localStorage oz-mic-muted`: `sent`, or `1` by hand). Leaving
  hands-free clears it. Flipping the chip to "new" opens a "sent" mic.
- While it is off nothing is heard: no spoken "stop" or "faster" over a reply, until a tap opens it.
- A page off screen may be refused the mic (Android Chrome): it then opens once the page is on screen again.

**"new"** (duplex 12-17): a sent turn leaves the mic on, the bars send, and the mute key turns it off and on.
