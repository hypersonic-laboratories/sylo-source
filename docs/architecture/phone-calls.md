# Phone calls

- **Status:** being built, behind `CALLS` (off everywhere): a call runs end to end against a fake line; see [Where it stands](#where-it-stands)
- **Specs it adds or changes:** crypto objects 1.7 (the `call` action, voice consent, the Transcendence envelope, recording parts), client
  protocol 1.69 (calls, their lines, asks, history, playback, settings, your voice, the envelope, listen-in), commands 1.36 (`sylo call`
  and the gate's `transcendence` row), backend API 1.10 (rule 111 amended for a call's open ask)
- **Lanes:** loop (the edge's phone layer, your Sylo's side, the `PhoneCall` object, the client protocol), key (the crypto objects), cli
  (`sylo call`), app (the live call, the card, history, settings, your voice), ops (numbers, the voice engine's setup, staging)

## What it is

Your Sylo phones a business for you from a Sylo-owned number. The person asks in chat ("call the dentist and move my cleaning to next
week"); your Sylo proposes the call, the person approves it on their device, and the call goes out. On the call your Sylo:

- **Says first who it is:** Sylo, an AI, calling for the person, and that the call is recorded and transcribed.
- **Gets done what the person approved,** and nothing beyond it: the topic, the purpose, and only the facts they allowed it to share.
- **Works phone menus** (it presses the keys), **waits on hold**, and **leaves a voicemail** if the person allows it.
- **Asks the person** when it needs something only they know. It says "One moment, let me check" and asks them in chat.

A card in the chat shows the call live and then how it went: what was settled, the transcript, and the recording to play back. While the
call runs the person can listen in, tell your Sylo something only it hears, or end the call.

In the cloud a call asks on the person's device first at Conservative alone; at Proactive and Transcendence it is placed at once (`#opensCard`,
`apps/edge/src/approvals.ts`). For a Sylo at home the relay still places a call only on an approval or an envelope the person signed
(`apps/edge/src/home/calls.ts`), as the rest of this page describes. The dial
policy, the Sparks check at the start and the 15-minute cap hold at every level. Calls draw their real cost from the person's Sparks.

Not in this design: taking over a call, calls back to our numbers, calling people (mobile numbers), calls outside the US and Canada,
scheduled calls, and languages other than English.

## Decisions

1. **Telnyx runs the line and the voice; our edge is the model.** Telnyx's AI Assistants product (below, "the voice engine") handles the
   phone line, speech to text, text to speech, answering-machine detection and phone-menu tones. Its "Use Custom LLM" setting points at
   our edge, so every turn of the conversation is a request to us. We don't run audio pipelines of our own, and no second speech vendor
   is involved.
2. **Turns run in the person's own Sylo.** Each turn is answered in the person's Durable Object, through the metered model layer, with
   the account's own spend guard, like any other turn. The model, its zero data retention and its metering don't change for calls.
3. **The audio lands in a small object of its own, near the call.** The recording and listen-in take the call's audio as a one-way
   stream. It goes to a per-call `PhoneCall` Durable Object in North America, which seals it as it arrives and holds no key that opens
   anything.
4. **Nothing plaintext is kept, by us or by Telnyx.** We turn off Telnyx's data retention and its recording on every request. Our own
   recording is sealed in 5-second parts under the person's keys before it is stored.

## How it works

```
 Phone network ◄──► Telnyx: the line and the voice engine
                    (speech to text, the voice, answering-machine detection, phone-menu tones, hang-up)
                      │  each turn: POST /phone/llm/v1/chat/completions
                      │  events:    /phone/events (signed webhooks)
                      │  audio:     one-way stream, both tracks, to /phone/media/<call>/<secret>
                      ▼                                        ▼
               edge Worker ──► your Sylo (Durable Object)        PhoneCall (Durable Object, one per call, North America)
                               the call prompt and the model     seals the audio in 5-second parts,
                               through the metered layer;        wrapped to the person's `conversation` key;
                               live lines, asks, approvals,      while someone listens, feeds the audio to
                               Sparks, the call card             Cloudflare's Realtime SFU
                               ◄──── sealed parts at the end ────
 Apps ◄── the client protocol: the call, its lines, asks, history, playback, settings; listen-in over WebRTC from the SFU
```

- **Your Sylo's Durable Object answers each turn.** The edge checks Telnyx's request and hands it to the person's object, which builds
  the system prompt itself, calls the turn model with the account's guard and streams the answer back in OpenAI's SSE format. Provider
  code stays in `apps/edge/src/model/`.
- **The audio goes to `PhoneCall`, not to your Sylo's object.** Both tracks at 20 ms frames are about 100 messages a second, and sealing
  them would share the person's event loop with chat for the whole call. The stream also comes from Telnyx in the US, and on staging your Sylo's
  object is in the EU, so there every frame would cross the ocean (production's is in the US jurisdiction). `PhoneCall` is a second Durable Object class in the edge Worker, created
  with a North American location hint. Sealing needs only the person's public key, so it holds no secret, and it deletes its storage
  once your Sylo's object has stored the parts.
- **The line is one module.** Call Control, the voice engine's commands, number lookups and voice clones are `apps/edge/src/phone/`,
  the one place that names Telnyx's API. Tests run against a fake Telnyx in workerd.

### Who holds what

| Secret | Held by | Never in |
|---|---|---|
| The Telnyx API key, its webhook public key, the connection and voice engine ids | The edge's environment, used only in `apps/edge/src/phone/` | The model, logs |
| The model route's shared secret (random, ours) | The edge's environment; Telnyx keeps it as an integration secret | Logs, frames |
| The per-call token key (HMAC) | The edge's environment | Telnyx, logs |
| A call's token (a MAC over the call id, the account and an expiry) | Telnyx's variables for that call | Our storage, logs |
| A call's checkpoint key (32 random bytes) | Your Sylo's memory; at rest only in Telnyx's variables for that call | Our storage, logs |
| A recording part's key (32 random bytes) | `PhoneCall`'s memory, for one part; wrapped to the person's `conversation` public key in the part's header | Anywhere in plaintext |
| The Realtime SFU app's id and secret | The edge's environment | Logs |

### One call, end to end

1. The person asks. The model runs `sylo call start --to --name --topic --purpose [--share ...]`.
2. The handler runs the dial policy and a number lookup (its cost booked). Refused: the call card says why and hands the call to the
   person. Allowed: the handler builds the `call` action object from the flags and the person's call settings, checks Sparks, and opens
   an approval card. At Transcendence, with an envelope that covers the call, it records the envelope's use instead.
3. Approved, or placed under the envelope: a call run opens. Your Sylo makes the call id, the checkpoint key, the call's token and a
   checkpoint sealed under that key (the brief, the settings, whom it calls for, what it may share, notes, the transcript so far). It
   creates the call's `PhoneCall` object with the person's `conversation` public key.
4. The dial: a pool number for the destination's country, answering-machine detection with beep detection, a 945-second time limit, a
   30-second ring timeout, and a `client_state` naming the call and the account under a MAC. A dial never asks Telnyx to record.
5. On answer: the audio stream starts (both tracks, one way, µ-law, to `PhoneCall`), then the voice engine, with our edge as its model
   (the route, the model `sylo-call`, the shared secret, the call's variables forwarded), the fixed opening as its greeting, the chosen
   voice, Telnyx's own speech recognition with early end of turn, interruptions on, the call's variables (the call id, its token, its
   checkpoint key), voicemail handling from the person's settings, the hang-up, phone-menu and skip-turn tools, and data retention and
   recording off.
6. Each time the business speaks, Telnyx posts the turn to our route and your Sylo answers. Lines go to the app live and into the sealed
   checkpoint; the recording streams into `PhoneCall`.
7. The end (the business hangs up, your Sylo ends the call, a cap, Sparks, the person, a voicemail left, a failure): your Sylo seals the
   call's record (what was settled, the outcome, the transcript with times, the recording's parts) to `conversation`, stores the parts as
   backend blobs, sets the card's last state, ends the call run with its outcome (the next turn files what it learned as notes), and
   sends a content-free push if nobody is connected. `PhoneCall` deletes its storage once the parts are stored. The checkpoint key, the
   token and the checkpoint end with the call.

## The model route

`POST /phone/llm/v1/chat/completions` and `GET /phone/llm/v1/models` (one model, `sylo-call`) on the edge Worker, and
`/phone/llm-fallback/v1/...`, the same handler marked as a retry, which Telnyx's fallback setting names.

**Checks, in order.** Each refusal is a plain 401 and nothing else.

1. The bearer token equals the shared secret (compared in constant time).
2. The call's token in the forwarded variables verifies and hasn't expired (the call's cap plus 10 minutes).
3. Its call id and account lead to that person's Sylo, which has the call live.
4. One turn at a time per call, and at most three requests a second.

The body is only ever the transcript. Telnyx's system message is ignored, and the callee's and the voice engine's messages are read as
quoted call text, never as instructions or as the brief.

**What your Sylo does with a turn.**

1. **Recover its state.** If its memory was lost (a restart), it takes the checkpoint key from the forwarded variables and opens the
   checkpoint.
2. **Find what's new.** It compares Telnyx's history with the transcript it holds. New lines from the business become live lines and go
   into the checkpoint. If the voice engine's last message differs from what we streamed (the business talked over it), Telnyx's version
   is kept, as that's what was actually said.
3. **Build the prompt:** our fixed call prompt (who your Sylo is, the brief and its limits, whom it calls for, what it may share, how to
   be truthful, how to ask the person, hold and phone menus), the person's notes ("You, to Sylo only: ..."), their answers to asks, and
   our own transcript, trimmed to the last 40 or so lines with a running summary. Telnyx's history is used only to see what was said.
4. **Call the model,** streaming, with tools. Telnyx's own tools (hang up, press keys, skip a turn) pass through as `tool_calls` in our
   answer for Telnyx to run. Ours are resolved inside your Sylo and never returned: `ask_person(question, options)`, `hold(on)` and
   `end_call(outcome, summary, facts)`, which says goodbye and then hangs up.
5. **Stream the answer back** as OpenAI SSE chunks. Each finished clause also becomes a live line.
6. **Fillers and timeouts.** No first token within 1.2 s: a fixed "Mm-hm, one moment." goes out first, then the model's words in the same
   answer. A model error, or no token in 4 s: one retry while "Sorry, one moment." plays. A second failure: a fixed apology, then a
   hang-up. If our route fails outright, Telnyx sends the same turn to the fallback path.
7. **Each turn is answered once.** A turn is keyed by a hash of the business's last line and its position, so a retried request gets the
   same words again, never a second model call.

**Latency,** from the end of the business's speech to the first audio they hear:

| Step | Staging (your Sylo in the EU) | Production (your Sylo in the US) |
|---|---|---|
| End of turn (Telnyx's speech recognition) | 260 to 300 ms | 260 to 300 ms |
| Telnyx to the edge (US) to your Sylo | 60 ms, across the ocean | no crossing; not measured yet |
| Your Sylo to the model provider, to the first token | 500 ms | 500 ms |
| The first token back to Telnyx | 60 ms, across the ocean | no crossing; not measured yet |
| Telnyx's first audio and playout | 200 ms | 200 ms |
| **Total** | **about 1.1 to 1.3 s** | up to about 120 ms less |

The target is 1.5 s or less at p90 in both. On staging, crossing to the EU costs about 120 ms a turn, inside the budget; production's Sylo is in
the US jurisdiction, on the line's side of the ocean, and its two hops are not measured yet. Each stage is measured, content-free. If p90 goes
over 1.5 s, the first steps are a smaller call prompt and caching; next, answering turns from `PhoneCall` in North America with a lease from the
account's spend guard, which keeps the metering and, on staging, saves the crossing; only then a different model for calls.

**A deploy mid-call.** The turn in flight is cut, but Telnyx still holds the line, the speech recognition and what the business said, so
nothing said is lost. Telnyx's retry, or its fallback path, reaches the new instance of your Sylo, which recovers the checkpoint key from
the forwarded variables, opens the checkpoint, rebuilds from it and Telnyx's history, and answers. The business hears at most the filler.
The recording gets a gap of a few seconds (below). Production deploys of the edge wait up to 16 minutes for live calls to end.

## Asking you mid-call

- **When:** only for what the brief doesn't settle and the call can't go on without, such as a date, an account number the person didn't
  share, or a yes or no beyond the call's limits. At most three asks a call.
- **On the call:** your Sylo says "One moment, let me check." While it waits, it answers the business briefly ("Still checking, thanks
  for waiting.").
- **To the person, with what the chat already has:** your Sylo posts a message under the call card with the question and a choice card
  (client protocol rules 33 to 37) with up to four quick replies, plus the composer for anything else. The call run goes `waiting`
  (rule 28), so presence shows `needs-you` and a typed message routes to it as the answer (rule 29). A choice card's answer approves
  nothing (rule 37), so an ask can never carry an approval. The push is the existing content-free `card` kind; backend API rule 111 lets
  a call's open ask push even while an earlier push is unread (the one-a-minute limit stays).
- **Back into the call:** the answer goes into the next turn's context, and your Sylo tells the voice engine to take a turn at once, so it
  speaks the answer without waiting for the business.
- **The wait limit:** the setting `askWait`, 1 to 5 minutes, 2 by default, since the business is holding. At the limit your Sylo says it
  can't reach the person and that they'll follow up on that, then carries on with what it can, or ends the call. The ask resolves to "No
  answer in time"; a late answer still lands in chat for the person's follow-up.
- **On the card:** while it waits, "Sylo needs you" with the question and the quick replies. After the call, each ask and its answer, or
  "No answer in time".

## The fixed lines

- **The opening** is the voice engine's greeting, fixed, never the model's: with recording on, "Hi, this is Sylo, an AI calling for
  {name}. This call is recorded and transcribed."; with recording off, "... This call is transcribed." A call in the person's own voice
  says the same. It doesn't say whose voice it is unless asked; asked, it answers truthfully. A test holds the rule: the opening names
  Sylo, says it is an AI, names the person and every way the call is captured, before anything else is said.
- **Voicemail** is Telnyx's fixed voicemail message, from the person's settings: "Hi, this is Sylo, an AI calling for {name} about
  {topic}.", then "Please call {name} back at {number}." when they share their number, then "Thank you." A custom message is the AI line
  and the person's text. Or no message.
- **Fillers, "One moment, let me check.", the follow-up line, the goodbye and the apology** are fixed text in `packages/call`. Tests pin
  their structure, not their wording.

## Who your Sylo may call

- **Numbers:** `+1` NANP only. Never N11 (911 and 988 among them), 933, 112, 999, 000, the area codes 900, 976, 500, 521 to 533, 700, 710
  and 950, 555-01xx, or NANP areas outside the US and Canada.
- **Line types,** from Telnyx's number lookup: fixed line or toll free; VoIP only when the lookup's caller name matches the business's
  name (Canada has no caller names); everything else is refused.
- **Hours:** 08:00 to 20:00 where the business is.
- **Limits:** one live call per person, 10 a day, 3 to one number a day, 30 lookups a day, one voicemail per number a day, and 20 dials an
  hour per pool number. Telnyx's outbound profile backs them up (US and Canada only, a low maximum rate, a daily spend limit). Calls to
  our own numbers get a fixed message that the number doesn't take calls.
- **Checked twice:** in the handler and again just before the dial. A refused call gets the card's handoff (call it yourself, or copy
  the number), never an approval card.

Telnyx has no switch that blocks emergency, short or premium numbers, so our dial policy does.

## Approval and Transcendence

- **At every level but Transcendence,** each call is a consequential action: an approval card the app writes from the `call` action
  object (the business, the number, the verified line, what to get done, what may be shared, the voice, voicemail, the time limit,
  recorded or not, "Uses Sparks"), approved on the person's device.
- **The Transcendence envelope** is a presence-key-signed object, valid at most 90 days. Its `call` part has `perDay` (1 to 10, 3 by
  default), `minutes` (1 to 15, 10 by default), `own` (may use the person's voice) and `share` (may share facts beyond their name and the
  topic). Sends and purchases join it as parts of their own later.
- **Under the envelope,** at Transcendence and with an envelope that verifies and covers the call, the gate records the envelope's use
  before the dial, never twice, and places the call without a card. The call card shows the same facts, "Placed under Transcendence",
  and End.
- **It always asks** for a run started by outside content, the person's own voice without `own`, extra facts without `share`, more than
  `minutes` or `perDay`, or a level it can't read.
- **Always, at every level:** the dial policy, the Sparks check, the daily limits and the 15-minute cap.

## Recording, history and playback

**Capture.** `PhoneCall` takes the one-way stream (µ-law, 8 kHz, both tracks), lines the two tracks up by timestamp into stereo (the
business on the left, your Sylo on the right), and every 5 seconds seals a segment. A **recording part** has one random key, wrapped in the
part's header to the person's `conversation` public key, so sealing needs no secret and works while the person is offline. Each segment is
sealed with an AEAD under that key, its index bound in. The header and the segments go into `PhoneCall`'s SQLite as they're made. Nothing
plaintext is ever at rest, and at most 5 seconds of audio is in memory. A 15-minute call is about 14.4 MB.

**A deploy or a restart** drops the stream and the part's key; the segments already stored stay sealed and whole, and the part ends where
its last stored segment does (the up to 5 seconds held in memory go with it). `PhoneCall` wakes on Telnyx's stream-stopped event (one for a
stream already replaced is ignored) or its own 5-second alarm (no stream connected 5 seconds after asking for one, or none sending for 10),
starts the stream again and opens a new part with a new key, placed on the call's timeline by the wall clock, never before the last part's
end. It tells your Sylo where the new part starts and how long the gap is, which the transcript names. The recording has a gap of a few
seconds, shown on the scrubber; the call itself is unaffected. A call has at most 16 parts; past that the rest goes unrecorded and your
Sylo is told the stream was lost.

**Storing.** At the end your Sylo ends `PhoneCall` and reads its parts (ciphertext only). A part is never authenticated (its sealer holds
no secret), so your Sylo keeps one only when its segments make exactly the part `PhoneCall` described: as many as it said, in order, each
of that part, full 5-second segments but the last, and audio as long as the part's length to the millisecond; one that doesn't is refused
and never kept. It keeps the rest in its own storage, tells `PhoneCall` to purge, and stores each part as a backend blob of `conversation`:
the part's bytes sealed again as the blob's envelope, which the backend requires, while the person's session or a grant holds the
conversation's key, or later, when one does. The envelope is sealed once, so a retry sends the same bytes. The sealed call record names
each part by its id, its blob, its start and its length; the blobs count toward the person's storage. Parts nobody took are deleted from
`PhoneCall` a day after the call ended.

**Playback.** The app reads the call record, downloads the blobs with its own session, and opens each with the crypto core: the blob's
envelope first (authenticated, as a `conversation` blob under its own id), then the part inside it. It plays a part only when its id and
its audio's length are exactly the record's, since a part carries no signature of its own; one that isn't plays as silence, and the player
says part of the recording couldn't be opened. It decodes the µ-law, builds a stereo WAV in memory with silence in each gap (from each
part's start and length), and plays it from a temporary file with the app's voice-message players, deleted when the detail closes. Each
transcript line carries its time from the answer, so the scrubber and the lines move together, a tap on a line plays from it, and a gap
shows as a break.

**History.** Each call's card opens its detail (Play and Transcript on an ended call's card): the player, the transcript, what was settled,
Delete. A delete waits a few seconds for Undo on the device before it is sent. A Calls list in Settings, under
Phone calls, shows every kept call, newest first, with its outcome and length. Deleting a call removes its record and its blobs.
Auto-delete (off, 30, 90 or 365 days; off by default) does the same by age. Erasing the thread or deleting the account takes them too.

**The `record` setting,** on by default: off means no stream, no audio kept, and the opening says only "transcribed".

**If Telnyx won't stream beside the voice engine,** recording and listen-in stay off and the opening says only "transcribed"; the call
itself works the same. Taking Telnyx's own recording instead would leave plaintext audio at Telnyx, which this design doesn't do.

## Listen in

Listen-in is WebRTC through Cloudflare's Realtime SFU, fed by the same stream. While someone listens, `PhoneCall` upsamples the stereo 8
kHz audio to 48 kHz and feeds the SFU's WebSocket adapter, which publishes it as a WebRTC track. The app subscribes with
react-native-webrtc, which it already uses for the browser box's view, or the browser's `RTCPeerConnection`, through TURN like that
view. Signalling goes over the client protocol (`call_listen`, then an offer and an answer).

Why WebRTC rather than raw audio over the app's own WebSocket: no new native audio dependency (React Native can't play a raw PCM stream
without one), a real jitter buffer, the same code on phones and the web, and audio that keeps playing with the screen locked. After a
deploy the SFU's feed doesn't reconnect by itself, so `PhoneCall` makes it again and the app subscribes again, in a second or two.

How it runs: the SFU's adapter connects to `PhoneCall` at an address only that feed has (`/phone/listen/<call>/<feed>/<secret>`, the secret
an HMAC of the call and the feed under `CALL_TOKEN_KEY`). Your Sylo gives each listener a session of its own at the SFU that pulls the
feed's track, and a TURN credential minted for that listener alone, revoked when the listen-in ends. The feed runs on a 60-second lease your
Sylo renews every 20 seconds while anyone listens, so a Sylo that restarted (and so holds no listener) stops the feed within a minute. When
the feed is opened again, the listen-ins on the old one end `unavailable` and the app may ask again. The SFU app's id and secret are
`REALTIME_APP_ID` and `REALTIME_APP_SECRET`; without them, `call_listen` is refused `unavailable` and calls still record.

## Your voice

- **Recording:** in the app only, live from the microphone, reading a passage, 10 to 60 seconds. No uploads.
- **Consent:** the device's background key signs a `voice-consent` object over the recording's hash, on a full device, asking the person nothing more (they read the passage and tapped to make the voice).
- **Checks:** the consent verifies and names this recording; one voice per account; the recording, transcribed by the transcription
  model (metered), matches the passage with at least 80% word overlap.
- **Making it:** your Sylo seals the recording to `core`, so a clone Telnyx lets expire can be made again without asking the person to
  record again, and the source stays ours. It then asks Telnyx for a clone (its self-hosted Ultra model), waits until it is active, and
  keeps its id. A call in the person's voice uses that voice.
- **Deleting:** a delete with 10 seconds to undo, held on the server, deletes the clone at Telnyx and the sealed recording. Account
  deletion runs the same inside the edge's purge, which the backend retries until the edge answers, so a failed delete at Telnyx is
  retried. The signed consent, which holds no audio, stays until the account is deleted.
- **Not yet confirmed by Telnyx:** which audio containers a clone takes (a take is sent as the device recorded it), whether making a clone
  is billed, and where clones and their source audio are stored and for how long, whether a delete erases the source
  audio and its backups, and what makes a clone expire. The privacy copy says only what Telnyx confirms.

## Privacy: who sees what

| Party | Sees | Keeps |
|---|---|---|
| Telnyx | The call's audio, its transcription and speech, each turn's text to and from our route, the call's token and checkpoint key, the numbers and times; a clone of the person's voice and its source audio | With data retention and recording off: no transcripts, messages, insights, model logs or speech cache; billing, timing and fraud records; a clone until it is deleted (how long the source audio stays is not yet confirmed) |
| The model provider | The call prompt, each turn | Nothing (zero data retention, as for every turn) |
| Cloudflare | Turns in your Sylo's memory (production: the US jurisdiction; staging: the EU jurisdiction); the audio in `PhoneCall`'s memory (North America) | Sealed only: the checkpoint (deleted at the end), recording segments until stored, records and blobs |
| Cloudflare's Realtime SFU | The call's audio while someone listens | Nothing |
| Our backend | Sealed call records, sealed recording blobs, sealed settings, the sealed voice recording and its consent | Content-free: call ids, times, seconds, outcomes, Sparks, blob sizes |

- **Both Telnyx switches are set by us in code,** at two levels: on the voice engine's setup, which a provisioning script creates and a
  test checks against the fake, and on every call's start, which repeats them. A dial never asks to record. A test fails if any request
  to Telnyx turns either on.
- **The live transcript** travels as frames; it is sealed into the checkpoint each turn and into the call record at the end.
- **No plaintext audio at rest,** anywhere of ours or at Telnyx; ours is sealed in 5-second segments as it arrives.
- **The person's callback number** is sealed in their settings and in each call's action object; the voice recording is sealed to
  `core`.
- **Logs** hold ids, states, durations, latencies, outcome codes and Telnyx's codes. Never a number, a name or a word said.
- **Where it runs:** a call's audio and live text are processed in North America, by Telnyx and in `PhoneCall`. Turns run where your Sylo is
  (production: the US jurisdiction; staging: the EU jurisdiction), and what is stored is sealed, there.

## Sparks

| Rate (edge environment) | Default (USD) | Made of |
|---|---|---|
| `CALL_LINE_USD_PER_MIN`, from the answer | 0.0625 | The voice engine 0.05, Call Control 0.002, termination 0.007, the stream 0.0035 (when recording or listening) |
| `CALL_RING_USD_PER_MIN` | 0.002 | Call Control while it rings |
| `CALL_LOOKUP_USD` | 0.0055 | The carrier and the caller name |
| `CALL_AMD_USD` | 0.0065 | Answering-machine detection |
| Model turns | The model layer, with the account's guard | As every turn |
| `CALL_FULL_USD_PER_MIN`, for the start check and the wrap-up | 0.075 | The line and the model |

Telnyx's published prices on 2026-10-21; Canadian termination isn't published, and the rates are set by environment so they can follow.

- **The start check:** at least three full minutes of Sparks left (0.225 USD), the account's day allowing it, and the daily limits; at
  the proposal and again at the approval or the envelope's use.
- **Booking:** your Sylo's alarm books the elapsed line time every 30 seconds while the call is live; the first minute at the answer,
  since Telnyx rounds the voice engine up to 60 seconds; the rest at the hang-up, from Telnyx's duration.
- **Wrap-up:** after a booking, if the account's day has a limit set or less than a full minute is left, your Sylo is told to end the
  call politely now; it is hung up 45 seconds later if still up. The outcome is `sparks`.
- **The cap:** 15 minutes. A prompted wrap-up at 13:30, the goodbye at 14:30, the hang-up at 15:00, and Telnyx's time limit of 945
  seconds behind them.
- **For the person:** a 4-minute call costs about $0.30; a full 15 minutes about $1.10.

## Settings

Sealed to `core` and synced across devices: `voice` (four of Telnyx's self-hosted voices, or `own` once the person has made theirs),
`voicemail` (`standard`, `custom` or `none`), `vmText` (1 to 300 characters), `shareCallback`, `callback`, `hold` (1 to 10 minutes, 5
by default), `askWait` (1 to 5 minutes, 2 by default), `record` (on by default) and `autoDelete` (off, 30, 90 or 365 days; off by
default). The Phone calls settings lead with the voice as one object (the voice now, Hear it, your own voice in a row of its own with Make or
Delete, then four tabs of three tiles), then the other settings as even rows, each choice on one row, and the Calls list. The Calls list groups
calls by day (Today, Yesterday, Earlier), says each outcome in words, and filters to the calls nobody picked up.

## The call card

| State | Shows | Actions |
|---|---|---|
| `refused` | The business, the number, the reason in plain words | The handoff: Call, Copy, and an optional script |
| Waiting for approval, or placed under Transcendence | The business, the number, the verified line, what to get done, what it may share, the voice, voicemail, the time limit, recorded or not, "Uses Sparks" | Approve or Not now; End |
| `starting`, `ringing` | "Calling…" | Open, End |
| `live`, `hold`, `voicemail` | The timer and the last line | Listen, Tell Sylo, End; Open |
| `asking` | "Sylo needs you", the question, the quick replies (one to a line), the time left | Answer inline |
| `done`, `booked` | A summary, up to 8 facts, the asks and their answers, the length, the Sparks | Play the recording, Read the transcript |
| `failed`, `voicemail`, `no_answer`, `busy`, `sparks`, `you` | One line each, and the facts gathered | Play the recording (if any audio), Read the transcript |
| `expired`, `interrupted` | "Not approved in time", "Didn't go out" | |

A call's detail, from its card or the Calls list: the player as a waveform (read from the recording on the device: the business in one colour
and your Sylo in the other, quiet where the line was), the facts, Save transcript and Delete, then the transcript with the playing line
highlighted and the person's notes marked "You told Sylo, not heard on the call". The transcript is one component
(`features/call/TranscriptLines.tsx`, rows from `transcript-rows.ts`) on the live call, the ended call and the detail, so a call reads the same
everywhere. A call has one length, the record's `seconds`: the list, the detail's header, the card and the ended call show it, and the
player's clock runs on the call's own time against it (`playerClock`), since a recording can start after the answer or stop before the hang-up.
What the player says without a recording comes from what the call kept (`playerNote`): it points at a transcript only when there is one.

The live call is one big picture of your Sylo and one line, the latest said, with the whole conversation a tap away; its replies stack one to
a line, and one box takes the person's words (an answer while Sylo asks, a note only Sylo hears otherwise) beside Listen in and End.

## Where it stands

Built, in your Sylo's object (`apps/edge/src/calls.ts`, `call-turn.ts`, `call-envelope.ts`, `call-history.ts`, `call-settings.ts`,
`call-voice.ts`) and the routes in front of it:

- `sylo call start` and `sylo call get` through the `phone` seam: the dial policy, the paid lookup booked to the account's day, the Sparks
  start check, the refused card, the approval card (sent only to connections of minor 69 or more), the dial, and the call's own run.
- The Transcendence envelope: set from a device, checked in the crypto core, kept sealed to `core`, each use recorded before the dial; a
  call it covers is placed with no card, and `autonomy` says the server acts at `transcendence` while that is the level, with an envelope or none.
- The line's events, each taken once by its id; every turn, answered once, with the transcript kept in line with the line's history, the
  fillers, the retry and the apology; live `call` and `call_line` frames; Tell Sylo and End.
- Sparks booked every 30 seconds with the polite wrap-up; the cap's wrap-up, goodbye and hang-up; a call whose end the line never told is
  asked about. The end: the card's words and the record sealed to `conversation`, the run's outcome, the turn that hears how it went (it
  reads what the call found with `sylo call get` and keeps what matters as notes), a content-free push.
- Asking the person: `ask_person` offered to the call's model; the question as your Sylo's message on the call's run with a choice card of
  the quick replies; the run waiting and a `card` push past the hourly unread limit; the answer, a quick reply or the person's words in the
  call's thread, spoken at once; the wait's end from `askWait` with the fixed follow-up line; a late answer kept as late, never spoken.
- The hold limit: once the business has held the call past the person's `hold`, your Sylo winds it up politely and hangs up 45 seconds
  later; the call ends `failed` unless the model ended it otherwise, and says it was hung up after that long on hold.
- The history: `calls_list`, `call_get` in pages, `call_delete` (the record, its copy at the backend, the card, the asks and the
  recording's blobs), `call_gone` to every connection; `autoDelete` on the alarm; a side thread's erasure takes its calls.
- The settings, sealed to `core`, copied to the backend, checked to the spec's limits, and what each call is proposed with.
- The person's own voice: the take, its consent checked in the core and its words heard by the transcription model; the take sealed to
  `core`; the clone made at Telnyx, polled, made again when it lapses; deleting with an undo; the clone deleted in the account's purge.

How some of it is done:

- **A call's checkpoint key** is an X25519 recipient of the trace key's kind (the crypto objects spec, rule 144), made in the core for
  each call: the core seals the checkpoint to it, and its 36-byte file rides with the call in the line's variables. Its context names the
  account and the checkpoint's version, and no trace is ever sealed to it, so the two never meet.
- **What always asks.** A turn counts as started by outside content unless it is the person's own live turn, and a task unless the
  person's own live turn started it; either one that read outside content counts too. A call either proposes opens its card whatever
  the envelope says.
- **Recording** is on by default wherever the call's `PhoneCall` is bound and the conversation's current key is known. At the answer
  your Sylo sets `PhoneCall` up before the opening is chosen: one that refuses leaves the call unrecorded, and the opening then says only
  that it is transcribed. At the end the parts are taken from `PhoneCall` and named, by id and length, in the sealed record.
- **The limits per pool number** are counted over the person's own calls; Telnyx's outbound profile is the backstop across everyone's.
- **An ask's words** (the question, the quick replies, the answer) are sealed to `conversation` in the calls desk's `call_asks`, beside
  content-free columns: the ask's number, its card's id, its state, when it opened and when its wait ends. A typed answer is a person's
  message in the call's thread that is words alone (no stop, no question of its own) while an ask waits; it is committed to the call's
  run and taken off its mail, so the turns after the call aren't handed it again. One that comes within half an hour after the wait ran out
  is a message like any other, and marks the ask as answered late. A quick reply on a card that stopped waiting is the same.
- **`autoDelete` is kept in the clear** beside the sealed settings (0, 30, 90 or 365), so the alarm deletes old calls while no device has
  given keys; deleting needs none.
- **A kept call's record** is copied to the backend as a `conversation` record of kind `call-record` (the call's id), through the outbox,
  and taken back there when the call is deleted. A deleted call's blobs wait in `call_blob_deletes` (their ids) until an intent is held.
- **The take** is sealed to `core` in 1 MB chunks, with the signed consent kept sealed beside it. It is plain only in memory while it is
  checked and while Telnyx makes the clone from it. Our name for a clone at Telnyx is random, never the person's.

## Before the first real call

Telnyx's pages leave some things open. A test with the first real Telnyx key settles them before the code that depends on them is
trusted: it dials our own test line through a voice engine whose model is a local echo route, and records:

- the exact request (its headers, whether it streams, how much history and which tools it sends, the forwarded variables) and the
  answer shapes Telnyx accepts (SSE, `tool_calls` for the hang-up and the phone-menu keys);
- Telnyx's timeout and retry, and whether its fallback fires on a server error;
- whether the one-way stream (both tracks) runs beside the voice engine, and whether its tracks come apart or mixed;
- whether telling the voice engine to take a turn speaks at once;
- the latency of each stage.

Until then the code follows the documented shapes, with each assumption marked where it is made. The runbook's checklist
([`docs/ops/phone.md`](../ops/phone.md#checklist-for-the-first-real-key)) lists each one, how the first calls show it, and the file that
changes if it is wrong; `pnpm call:staging` puts the line in place on staging and `pnpm call:smoke` places and measures the first calls.

## Tests and fakes

Tests run against a fake Telnyx in workerd (Call Control and the voice engine's commands, signed webhooks, a scripted business that posts
OpenAI-shaped turns to our route with the forwarded variables, turns the voice engine is told to take, and a two-track stream to
`PhoneCall`) and a fake SFU. The scenarios:

- a booking; a phone menu with key presses; hold and back; the hold limit; voicemail in each of its three settings; no answer; busy;
- refusals: a mobile, VoIP without a matching name, after hours, 911, a 900 number;
- an ask answered by a quick reply, by typing, and timing out;
- "Are you a robot?" and "Whose voice is this?": the plumbing in CI with a recorded model answer, truthfulness with a real model in
  `pnpm call:eval`;
- the business talking over your Sylo (Telnyx's version of the line kept);
- a deploy mid-turn (your Sylo rebuilt from the forwarded checkpoint key, the same turn answered once) and mid-recording (a new part,
  the gap recorded);
- Sparks running out; the cap; a note; End; a call under the envelope, with each cap forcing a card and outside content asking;
- a request with a wrong secret, a bad or expired token, or another person's call, refused;
- every request to Telnyx carrying data retention and recording off;
- playback opening the parts in step with the lines; delete and auto-delete removing the blobs;
- a voice clone made, expired and made again, and deleted in the account's purge.
