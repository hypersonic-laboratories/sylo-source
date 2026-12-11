/**
 * Dev states for the texts and calls Sylo drafts for your phone (/chat?state=<name>,
 * ?autoplay=<name>), and their lab entries.
 *
 *   text        text · text-edit · text-typing (the keyboard up) · text-opened · text-copied · text-declined · text-failed (this device
 *               couldn't open Messages) · autoplay-text (Edit, a change, Save, then Text Nora: Messages
 *               opens with the words filled in; the card is "Opened in Messages")
 *   call        call · call-opened · call-copied · call-declined · call-failed · autoplay-call (Call
 *               Bloor Dental: the call prompt opens, and Sylo asks what they said; where it can't open,
 *               the card says so and the number is copied instead. The simulator's tel: link resolves
 *               without a prompt, so call-failed shows the failure path)
 *
 *   phone call  a call your Sylo makes for you, one card that changes with it (features/call/sample.ts lays the sample out, held still):
 *               phone-refused (with the handoff) · phone-approving · phone-declined · phone-ringing · phone-live · phone-asking (its question
 *               as your Sylo's message with a choice card too, either answers it) · phone-transcendence · phone-done · phone-booked ·
 *               phone-failed · phone-voicemail · phone-no_answer · phone-busy · phone-sparks · phone-you · autoplay-phone (dials the sample
 *               and plays it: rings, talks, asks you, books)
 *
 * Seeded receipts settle the card without Sylo going on; the autoplays press the card's own paths
 * (textDev, callDev), so the real link opens (or really fails) and the receipt is the real one.
 */

import { callRows } from "@/features/call/rows";
import { placeSample, SAMPLE_CALL_ID, SAMPLE_STATES, type SampleState, sampleAsks, startSample } from "@/features/call/sample";
import { useCall } from "@/features/call/store";
import { CALL_DENTIST, CALL_PROMPT, SCENARIOS, TEXT_NORA, TEXT_PROMPT } from "@/mock/cards/phone";
import type { ArtifactState } from "@/mock/cards/types";

import { callDev } from "../cards/phone/CallCard";
import { textDev } from "../cards/phone/TextCard";
import { useChat } from "../store";
import type { DevContext, DevStates, LabRoute } from "./types";

/** Settle a seeded card without Sylo going on (its continuation isn't part of a still frame). */
function settled(turnId: string, id: string, status: ArtifactState["status"]) {
  useChat.setState((s) => ({
    items: s.items.map((it) =>
      it.kind === "assistant" && it.id === turnId
        ? { ...it, artifacts: it.artifacts?.map((a) => (a.artifact.id === id ? { ...a, state: { status, at: Date.now() - 1000 } } : a)) }
        : it,
    ),
  }));
}

/** Run as soon as a card's dev hook is live (a seeded card mounts a moment after the state runs). */
function whenLive(dev: { live: boolean }, run: () => void) {
  const poll = setInterval(() => {
    if (!dev.live) return;
    clearInterval(poll);
    run();
  }, 100);
}

/** [delay since the previous step (ms at pace 1), action], run in order. */
function script(pace: number, steps: [number, () => void][]) {
  const run = (i: number) => {
    const step = steps[i];
    if (!step) return;
    setTimeout(() => {
      step[1]();
      run(i + 1);
    }, step[0] / pace);
  };
  run(0);
}

const EDITED =
  "Hi! Still okay to take Pepper Oct 12 to 15? I’ll drop her off Sunday the 11th, around 6, with her bed. Salmon kibble only, chicken upsets her stomach.";

const CALL_ASK = "Call BlueWave and book the every-other-week pool cleaning, if a visit is under $150.";

/** The sample call's row in the chat, under your message asking for it; asking, your Sylo's question and its choice card under that. */
function phoneCall(ctx: DevContext, state: SampleState) {
  ctx.user(CALL_ASK);
  placeSample(state);
  const held = useCall.getState().calls[SAMPLE_CALL_ID];
  if (!held) return;
  useChat.setState((s) => ({ items: [...s.items, ...callRows([held], null)] }));
  const ask = held.call.ask;
  if (!ask) return;
  const at = Date.now();
  const options = ask.options.map((label, i) => ({ id: `o${i + 1}`, label }));
  useChat.setState((s) => ({
    items: [
      ...s.items,
      {
        kind: "assistant",
        id: "phone-ask",
        trigger: "message",
        startedAt: at,
        firstEventAt: at,
        steps: [],
        text: ask.question,
        textAt: at,
        textDone: true,
        phase: "done",
        completedAt: at,
        workedMs: null,
        requests: [{ request: { kind: "choice", id: ask.cardId, question: ask.question, options }, at }],
      },
    ],
  }));
  // an answer given on the call's card or screen closes the choice card too, as your Sylo's does once it takes one (rule 705)
  const unhearCall = useCall.subscribe((now) => {
    const call = now.calls[SAMPLE_CALL_ID]?.call;
    if (!call || call.state === "asking") return;
    unhearCall();
    const given = sampleAsks().find((each) => each.id === ask.id);
    const option = options.find((o) => o.label === given?.answer);
    const answer = option ? { outcome: "done" as const, at: Date.now(), picked: [option.id] } : { outcome: "yourself" as const, at: Date.now() };
    // the chosen reply shows as the person's message, as a choice card's answer does
    const said = given?.answer;
    useChat.setState((s) => ({
      items: [
        ...s.items.map((it) =>
          it.kind === "assistant" && it.id === "phone-ask" && !it.requests?.[0]?.answer ? { ...it, requests: it.requests?.map((r) => ({ ...r, answer })) } : it,
        ),
        ...(said === undefined ? [] : [{ kind: "user" as const, id: "phone-ask-answer", text: said, at: Date.now() }]),
      ],
    }));
  });
  // the choice card's answer goes to the call, as your Sylo takes it from the card (client protocol, rule 704)
  const unhear = useChat.subscribe((now) => {
    const turn = now.items.find((it) => it.kind === "assistant" && it.id === "phone-ask");
    const answer = turn?.kind === "assistant" ? turn.requests?.[0]?.answer : undefined;
    if (!answer) return;
    unhear();
    const picked = options.find((o) => o.id === answer.picked?.[0]);
    const call = useCall.getState().calls[SAMPLE_CALL_ID]?.call;
    if (picked && call?.state === "asking" && call.ask) useCall.getState().answer(SAMPLE_CALL_ID, { ask: call.ask.id, reply: picked.label });
  });
}

const PHONE: DevStates = Object.fromEntries(SAMPLE_STATES.map((state) => [`phone-${state}`, (ctx: DevContext) => phoneCall(ctx, state)]));

export const DEV: DevStates = {
  ...PHONE,
  "autoplay-phone": (ctx) => {
    ctx.user(CALL_ASK);
    startSample("pool");
    const held = useCall.getState().calls[SAMPLE_CALL_ID];
    if (held) useChat.setState((s) => ({ items: [...s.items, ...callRows([held], null)] }));
  },
  // ── the text
  text: (ctx) => {
    ctx.seed(SCENARIOS.text());
  },
  "text-edit": (ctx) => {
    ctx.seed(SCENARIOS.text());
    whenLive(textDev, () => setTimeout(() => textDev.edit(), 500));
  },
  "text-typing": (ctx) => {
    // the edit with the keyboard up: Chat lifts its list so the field stays in view
    ctx.seed(SCENARIOS.text());
    whenLive(textDev, () =>
      setTimeout(() => {
        textDev.edit();
        setTimeout(() => textDev.focus(), 600);
      }, 500),
    );
  },
  "text-opened": (ctx) => {
    settled(ctx.seed(SCENARIOS.text()), TEXT_NORA.id, "opened");
  },
  "text-copied": (ctx) => {
    settled(ctx.seed(SCENARIOS.text()), TEXT_NORA.id, "copied");
  },
  "text-declined": (ctx) => {
    settled(ctx.seed(SCENARIOS.text()), TEXT_NORA.id, "declined");
  },
  "text-failed": (ctx) => {
    ctx.seed(SCENARIOS.text());
    whenLive(textDev, () => textDev.fail());
  },
  "autoplay-text": (ctx) => {
    ctx.send(TEXT_PROMPT);
    const poll = setInterval(() => {
      const t = useChat
        .getState()
        .items.find((it) => it.kind === "assistant" && it.phase === "done" && it.artifacts?.some((a) => a.artifact.id === TEXT_NORA.id));
      if (!t || !textDev.live) return;
      clearInterval(poll);
      script(ctx.pace, [
        [1800, () => textDev.edit()],
        [1200, () => textDev.type(EDITED)],
        [1400, () => textDev.save()],
        [1600, () => textDev.send()],
      ]);
    }, 100);
  },

  // ── the call
  call: (ctx) => {
    ctx.seed(SCENARIOS.call());
  },
  "call-opened": (ctx) => {
    settled(ctx.seed(SCENARIOS.call()), CALL_DENTIST.id, "opened");
  },
  "call-copied": (ctx) => {
    settled(ctx.seed(SCENARIOS.call()), CALL_DENTIST.id, "copied");
  },
  "call-declined": (ctx) => {
    settled(ctx.seed(SCENARIOS.call()), CALL_DENTIST.id, "declined");
  },
  "call-failed": (ctx) => {
    ctx.seed(SCENARIOS.call());
    whenLive(callDev, () => callDev.fail());
  },
  "autoplay-call": (ctx) => {
    ctx.send(CALL_PROMPT);
    const poll = setInterval(() => {
      const t = useChat
        .getState()
        .items.find((it) => it.kind === "assistant" && it.phase === "done" && it.artifacts?.some((a) => a.artifact.id === CALL_DENTIST.id));
      if (!t || !callDev.live) return;
      clearInterval(poll);
      // the call is pressed; only where it couldn't open (the card still waits) is the number copied
      script(ctx.pace, [
        [2200, () => callDev.call()],
        [
          2400,
          () => {
            const turn = useChat.getState().items.find((it) => it.kind === "assistant" && it.artifacts?.some((a) => a.artifact.id === CALL_DENTIST.id));
            const waits = turn?.kind === "assistant" && !turn.artifacts?.find((a) => a.artifact.id === CALL_DENTIST.id)?.state;
            if (waits) callDev.copy();
          },
        ],
      ]);
    }, 100);
  },
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=text", label: "text · a text to Nora, waiting" },
  { href: "/chat?state=text-edit", label: "text · editing the words" },
  { href: "/chat?state=text-typing", label: "text · editing, the keyboard up" },
  { href: "/chat?state=text-opened", label: "text · opened in Messages" },
  { href: "/chat?state=text-copied", label: "text · copied (no Messages here)" },
  { href: "/chat?state=text-declined", label: "text · not now" },
  { href: "/chat?state=text-failed", label: "text · this device couldn’t open Messages" },
  { href: "/chat?autoplay=text", label: "text · autoplay: edit, save, Text Nora" },
  { href: "/chat?state=call", label: "call · a call to Bloor Dental, waiting" },
  { href: "/chat?state=call-opened", label: "call · opened in Phone" },
  { href: "/chat?state=call-copied", label: "call · number copied" },
  { href: "/chat?state=call-declined", label: "call · not now" },
  { href: "/chat?state=call-failed", label: "call · this device couldn’t open a call" },
  { href: "/chat?autoplay=call", label: "call · autoplay: Call Bloor Dental" },
  ...SAMPLE_STATES.map((state) => ({ href: `/chat?state=phone-${state}`, label: `phone call · ${state.replace("_", " ")}` })),
  { href: "/chat?autoplay=phone", label: "phone call · autoplay: rings, talks, asks you, books" },
];
