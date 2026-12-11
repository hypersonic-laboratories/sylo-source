/**
 * Chat's dev states: what `/chat?state=…` (and `autoplay`, `paste`) seeds, played over the real chat store for headless verification. Only
 * the chat route's dev entry loads this file, behind `__DEV__`, so a production build carries none of it.
 */
import { router } from "expo-router";
import { MOCK } from "@/api";
import { approvalDev } from "@/features/chat/approval/ApprovalCard";
import { composerDev } from "@/features/chat/Composer";
import { CARD_DEV } from "@/features/chat/dev";
import { homeDev } from "@/features/chat/dev/home";
import { setDraft } from "@/features/chat/draft";
import { type Starter, starters } from "@/features/chat/EmptyState";
import { standInDelete } from "@/features/chat/live-chat";
import { reactDev } from "@/features/chat/reactions";
import { type ReferenceKind, referenceQuote } from "@/features/chat/reference";
import { setReference } from "@/features/chat/reference-actions";
import { quoteOf, withReply } from "@/features/chat/reply";
import { type AssistantItem, type ChatItem, playScenario, seedExchange, useChat } from "@/features/chat/store";
import { ledgerDev } from "@/features/chat/WorkLedger";
import { useMemoryPrefs } from "@/features/mepedia/memory";
import { openYourSylo } from "@/features/sylo/open";
import { BOOK_PROMPT, FLIGHT_PICK, FLIGHT_PROMPT, REMEMBER_PROMPT, scenarioLength, scenarios, WAY_PROMPT } from "@/mock/scenarios";
import { slideDev } from "@/ui/SlideToApprove";

/** Dev: a message long enough to fill the composer's six lines and scroll inside it (`multiline`). */
const MULTILINE_DRAFT =
  "Before you book anything: I’d rather fly out on the Monday morning, even if it costs a little more. Aisle both ways, nothing that lands after 10 PM, and no basic fares, because I’ll bring a carry-on. If TAP is still the best, go ahead and hold it, then show me the total before you pay.";

/** Dev-only states and scripts (headless verification). */
export function runDevState(state: string, name: string, pace: number, starter: (s: Starter) => void) {
  const user = (text: string) => useChat.setState((s) => ({ items: [...s.items, { kind: "user", id: `u-dev-${s.items.length}`, text, at: 0 }] }));
  switch (state) {
    case "empty":
      return;
    case "signed-out":
      // this device signed out at your Sylo's end, with no chat to show: the page that says so, and the way back in
      useChat.setState({ signedOut: true });
      return;
    case "signed-out-messages":
      // the same with a chat on the screen, and a message written since, which can't go
      useChat.setState({ signedOut: true });
      seedExchange(scenarios.plain("What can you do for me this week?"));
      useChat.setState((s) => ({ items: [...s.items, { kind: "user", id: "u-dev-signed-out", text: "Are you there?", at: 0, delivery: "sending" }] }));
      return;
    case "not-sent":
      // a message your Sylo refused, which stays as Not sent with Retry and Delete
      seedExchange(scenarios.plain("What can you do for me this week?"));
      useChat.setState((s) => ({
        items: [...s.items, { kind: "user", id: "u-dev-not-sent", text: "Move my dentist to Thursday.", at: Date.now(), delivery: "not_sent" }],
      }));
      return;
    case "doubt":
      // a Remote message whose delivery is not known: Checking, then Not sent with Retry and Delete once it has gone unconfirmed for five seconds
      seedExchange(scenarios.plain("What can you do for me this week?"));
      useChat.setState((s) => ({
        items: [
          ...s.items,
          { kind: "user", id: "u-dev-doubt", text: "Run the tests again.", at: Date.now(), delivery: "sending", doubt: { how: "checking", host: "Studio" } },
        ],
      }));
      return;
    case "draft":
    case "composing":
      // a starter's words waiting in the composer (send in the chat theme’s colour, ready); `composing` also raises the keyboard
      setDraft(FLIGHT_PROMPT);
      return;
    case "multiline":
      // a long message: the field grows to six lines, then scrolls inside itself
      setDraft(MULTILINE_DRAFT);
      return;
    case "working-draft":
      // typing while Sylo works: the follow-up waits in the composer, and the stop has given way to send
      user(FLIGHT_PROMPT);
      playScenario(scenarios.flight(), { seek: 10600, freeze: true });
      setDraft("Make it an aisle on the way back too.");
      return;
    case "stopped":
      // you pressed stop mid-errand: what ran, the step cut short, and the line that says nothing else happened
      user(FLIGHT_PROMPT);
      playScenario(scenarios.flight(), { seek: 10600, freeze: true });
      useChat.getState().stop();
      return;
    case "failed":
    case "failed-slow":
    case "failed-snag":
    case "model-too-long":
      // a turn that couldn't finish: the failed step, and the failure's own line. `model-too-long`: the conversation was too long for the person's own model's
      // window, which is no trouble of the connection (no kind, no banner, no fallback), so the turn ends as any turn that could not finish does
      seedExchange(scenarios.failed(state === "failed" ? "unavailable" : state === "failed-slow" ? "tookTooLong" : "general"));
      return;
    case "model-fell-back":
    case "model-fell-back-overloaded":
      // the line your Sylo writes when a provider's model can't be reached and Sylo's own steps in, then the answer it gave (features/chat/model-notice.ts)
      seedExchange(
        scenarios.line(
          "Can you move my dentist appointment to Thursday afternoon?",
          "Having trouble reaching Claude (out of credits). Falling back to Sylo for now.",
        ),
      );
      seedExchange(scenarios.line(undefined, "Done. Your dentist visit is now Thursday at 3:30 PM."));
      return;
    case "model-trouble":
      // the person's own model said no and Fallback is off, so Sylo's model did not step in: the server's line for a key that was turned down (NOTICES.model_refused)
      // and the way to Model settings
      seedExchange(
        scenarios.line(
          "And remind me to bring the insurance card.",
          "Having trouble reaching your model (wrong key). Check the key in Settings, or switch back to Sylo.",
        ),
      );
      return;
    case "mac-steps":
      // work done in the person's Mac apps: each step with its app's disc, one you said no to, and "on your Mac" in the receipt
      seedExchange(scenarios.mac());
      return;
    case "reactions":
    case "react-bar": {
      // your like on Sylo's answer, and Sylo's heart on your thanks (its whole reply to it)
      seedExchange(scenarios.flight());
      const answer = useChat.getState().items.find((it) => it.kind === "assistant" && it.cards?.length);
      if (answer) useChat.getState().react(answer.id, "like");
      useChat.setState((s) => ({
        items: [...s.items, { kind: "user", id: `u-thanks-${Date.now()}`, text: "Thanks, that’s perfect.", at: Date.now(), reaction: "love" }],
      }));
      // the bar raised over the newest words (headless: no long press)
      if (state === "react-bar") setTimeout(() => reactDev.open(), 2000);
      return;
    }
    case "delete-menu":
    case "delete-menu-open": {
      // two messages with a place in the record, so their menus offer Delete; the sample chat takes the deletion itself
      seedExchange(scenarios.plain("Remember that my dentist is on Elm Street."));
      useChat.setState((s) => {
        let n = 0;
        return { items: s.items.map((it) => (it.kind === "user" || it.kind === "assistant" ? { ...it, seq: ++n } : it)) };
      });
      standInDelete((seq) => useChat.setState((s) => ({ items: s.items.filter((it) => !("seq" in it) || it.seq !== seq) })));
      if (state === "delete-menu-open") setTimeout(() => reactDev.open(), 2000);
      return;
    }
    case "react-back": {
      // Sylo's reaction to your words lands with its reply already under them, changes, then goes: its room opens and closes in one move
      seedExchange(scenarios.flight());
      seedExchange(scenarios.plain("Thanks, that’s perfect."));
      const thanks = useChat.getState().items.findLast((it) => it.kind === "user")?.id;
      const reactAs = (reaction: string | undefined) =>
        useChat.setState((s) => ({ items: s.items.map((it) => (it.id === thanks && it.kind === "user" ? { ...it, reaction } : it)) }));
      setTimeout(() => reactAs("❤️"), 2600 / pace);
      setTimeout(() => reactAs("🎉"), 4600 / pace);
      setTimeout(() => reactAs(undefined), 6600 / pace);
      return;
    }
    case "references": {
      // a message about each kind of thing, as it is sent (the line over the bubble), and one about a reply
      seedExchange(scenarios.plain("Can you find a dentist near the office?"));
      const answer = useChat.getState().items.findLast((it) => it.kind === "assistant");
      const about = (id: string, kind: Exclude<ReferenceKind, "reply">, label: string, text: string): ChatItem => ({
        kind: "user",
        id,
        text: withReply(text, referenceQuote({ kind, label })),
        at: Date.now() - 60_000,
      });
      useChat.setState((s) => ({
        items: [
          ...s.items,
          {
            kind: "user",
            id: "u-r-reply",
            text: withReply("That one, thanks", answer?.kind === "assistant" ? quoteOf(answer.text) : "ok"),
            at: Date.now() - 90_000,
          },
          about("u-r-fact", "fact", "Maya turns 12 on November 3", "Edit this fact: she turns 13"),
          about("u-r-routine", "routine", "Weekly review", "Edit this routine: make it Tuesdays"),
          about("u-r-post", "post", "Night trains are back on three routes", "I'd like to talk about this post."),
          about("u-r-idea", "idea", "I can draft your reply to Kunwar tonight", "Yes, do it"),
          about("u-r-task", "task", "Dinner for 4, Friday", "Move it to Saturday"),
          about("u-r-doc", "document", "Letter to your landlord about the faucet", "Make it firmer"),
        ],
      }));
      return;
    }
    case "reference-reply":
    case "reference-fact":
    case "reference-routine":
    case "reference-idea":
    case "reference-post":
    case "reference-task":
    case "reference-document":
    case "reference-hub":
    case "reference-long": {
      // the line over the composer, for each kind; `long` is a label far past one line, to see it cut with an ellipsis
      seedExchange(scenarios.plain("Can you find a dentist near the office?"));
      const kind = state === "reference-long" ? "fact" : (state.slice("reference-".length) as ReferenceKind);
      const LABELS: Record<ReferenceKind, string> = {
        reply: "Two places have room on Tuesday after four, and one has parking out back.",
        fact: "Maya turns 12 on November 3",
        routine: "Weekly review",
        idea: "I can draft your reply to Kunwar tonight",
        post: "Night trains are back on three routes",
        task: "Dinner for 4, Friday",
        document: "Letter to your landlord about the faucet",
        hub: "Remind me",
      };
      const PREFIX: Record<ReferenceKind, string | undefined> = {
        reply: undefined,
        fact: "Edit this fact: ",
        routine: "Edit this routine: ",
        idea: "Do this idea: ",
        post: "I'd like to talk about this post.",
        task: "About this task: ",
        document: "About this document: ",
        hub: "Audit the Remind me skill",
      };
      const label =
        state === "reference-long"
          ? `${LABELS.fact}, and what she wants for it, and who is coming, and where the party is, and what to bring, and when to start`
          : LABELS[kind];
      setTimeout(() => {
        setReference({
          kind,
          label,
          ...(PREFIX[kind] ? { prefix: PREFIX[kind] } : null),
          ...(kind === "reply" ? { messageId: "dev", who: "sylo" as const } : null),
        });
        if (PREFIX[kind]) setDraft(PREFIX[kind] ?? "");
      }, 1200);
      return;
    }
    case "react-cases": {
      // a chip on each kind of bubble. Drawn over the row above where that row ends clear of it (a narrower bubble in a run); with room
      // opened for it under a time, under Sylo's wide words, under a wider bubble of yours, and under the words a reply answers
      const now = Date.now();
      useChat.setState({ items: [{ kind: "user", id: "u-first", text: "Morning!", at: now - 3 * 60 * 60 * 1000, reaction: "❤️" }] });
      seedExchange(scenarios.plain("Can you find a dentist near the office?"));
      const answer = useChat.getState().items.findLast((it) => it.kind === "assistant");
      if (answer) useChat.getState().react(answer.id, "like");
      // a minute old: they stand there, they weren't just sent
      const yours = (id: string, text: string, reaction?: string): ChatItem => ({
        kind: "user",
        id,
        text,
        at: now - 60_000,
        ...(reaction ? { reaction } : null),
      });
      const long = "That works. Tuesday after four is best, or any morning before nine, and somewhere I can park would be even better.";
      const quote = answer?.kind === "assistant" ? quoteOf(answer.text) : "";
      useChat.setState((s) => ({
        items: [
          ...s.items,
          yours("u-word", "ok", "👍"),
          yours("u-long", long, "❤️"),
          yours("u-run-1", "One more thing"),
          yours("u-run-2", "haha never mind, it can wait", "😂"),
          yours("u-run-3", "ok"),
          yours("u-run-4", "Thanks", "🎉"),
          yours("u-wide", "Could you also check whether they take my insurance"),
          yours("u-under", "haha", "😂"),
          yours("u-reply", withReply("That one, thanks", quote), "🙏"),
        ],
      }));
      return;
    }
    case "ledger-open":
      // the pill pressed: the record opens again under it
      seedExchange(scenarios.flight());
      setTimeout(() => ledgerDev.toggle(), 1100);
      return;
    case "jump":
    case "new-chat":
      // a conversation long enough to scroll (the entry effect scrolls to the top, or starts a new chat)
      seedExchange(scenarios.flight());
      seedExchange(scenarios.long());
      return;
    case "first":
      playScenario(scenarios.first(name), { pace });
      return;
    case "ledger-running":
      user(FLIGHT_PROMPT);
      // why 10.6 s: two steps done, the aircanada.com step mid-way with two sub-actions ticked
      playScenario(scenarios.flight(), { seek: 10600, freeze: true });
      return;
    case "ledger-fold": {
      // the last 3 s of the flight turn, live: the reply finishes streaming, then the ledger folds
      user(FLIGHT_PROMPT);
      const flight = scenarios.flight();
      playScenario(flight, { seek: scenarioLength(flight) - 9000, pace });
      return;
    }
    case "ledger-done":
      seedExchange(scenarios.flight());
      return;
    case "long":
      seedExchange(scenarios.flight());
      seedExchange(scenarios.long());
      return;
    case "autoplay-1": {
      // the end of the onboarding walk: Sylo's first message, then the whole flight errand from it
      const first = scenarios.first(name);
      playScenario(first, { pace });
      const after = (scenarioLength(first) + 2600) / pace;
      setTimeout(() => starter(starters()[0]), after);
      setTimeout(() => composerDev.press(), after + 1400 / pace);
      chain(pace, "success");
      return;
    }
    case "autoplay-flight": {
      // empty → tap "Find a flight" (fills the composer) → send → ledger → reply → the deal →
      // choose the pick → the booking turn → the approval → slide → Face ID (mocked) → the receipt
      const flight = starters()[0];
      setTimeout(() => starter(flight), 1600 / pace);
      setTimeout(() => composerDev.press(), 3000 / pace);
      chain(pace, "success");
      return;
    }
    case "cards":
      // the strip at rest: Sylo's pick lit, nothing chosen
      seedExchange(scenarios.flight());
      return;
    case "autoplay-deal": {
      // the reply has just finished: the ledger folds, then the four flights are dealt
      user(FLIGHT_PROMPT);
      const flight = scenarios.flight();
      playScenario(flight, { seek: eventTime(flight, "cards") - 1400, pace });
      return;
    }
    case "picked": {
      const t = seedExchange(scenarios.flight());
      useChat.getState().choose(t, FLIGHT_PICK, { send: false });
      return;
    }
    case "autoplay-pick": {
      // the strip at rest, then the pick chosen as a tap does: the words swap, the others step back,
      // and your reply goes out (the booking turn follows)
      const t = seedExchange(scenarios.flight());
      setTimeout(() => useChat.getState().choose(t, FLIGHT_PICK), 2400 / pace);
      return;
    }
    case "approval":
    case "booked":
    case "declined":
    case "autoplay-slide":
    case "autoplay-slide-fail":
    case "autoplay-slide-short":
    case "autoplay-decline": {
      const t = seedExchange(scenarios.flight());
      useChat.getState().choose(t, FLIGHT_PICK, { send: false });
      const b = seedExchange({ ...scenarios.book(), prompt: BOOK_PROMPT });
      if (state === "booked" || state === "declined") useChat.getState().decide(b, state === "booked" ? "approved" : "declined");
      // why 1.6 s: the card has settled and the beam has lapped once before the hand arrives
      if (state === "autoplay-slide") setTimeout(() => slideDev.run("success"), 1600 / pace);
      if (state === "autoplay-slide-fail") setTimeout(() => slideDev.run("fail"), 1600 / pace);
      if (state === "autoplay-slide-short") setTimeout(() => slideDev.run("short"), 1600 / pace);
      if (state === "autoplay-decline") setTimeout(() => approvalDev.decline(), 1600 / pace);
      return;
    }
    case "remember":
    case "remember-quiet":
    case "remember-off":
    case "remember-leave":
    case "remember-undone":
    case "autoplay-remember": {
      // "Remember that …" by the sample choices the scripted chat follows (features/mepedia/memory.ts). They are the sample-data
      // build's alone: a build with a backend has the person's own setting, kept by their Sylo, and nothing here writes one
      if (MOCK) {
        const prefs = useMemoryPrefs.getState();
        prefs.set({ rememberNew: state !== "remember-off", showWhenRemembered: state !== "remember-quiet" });
        if (state === "remember-leave") prefs.leaveOut("my health");
      }
      const prompt = state === "remember-leave" ? "Remember that my health check is in May." : REMEMBER_PROMPT;
      if (state !== "autoplay-remember") {
        const kept = seedExchange(scenarios.remember(prompt));
        // Undo on the receipt: it comes off your page, and the receipt says so
        if (state === "remember-undone") useChat.getState().unkeep(kept);
        return;
      }
      // typed, sent, kept; then Mepedia, where the line is the newest under "Recently learned"
      setTimeout(() => setDraft(prompt), 1200 / pace);
      setTimeout(() => composerDev.press(), 2600 / pace);
      setTimeout(() => router.navigate("/mepedia"), (2600 + scenarioLength(scenarios.remember(prompt)) + 3400) / pace);
      return;
    }
    case "ways":
    case "autoplay-ways": {
      // a preference: into Your ways, with its receipt (autoplay: typed, sent, then Your Sylo there)
      if (state === "ways") {
        seedExchange(scenarios.ways(WAY_PROMPT));
        return;
      }
      setTimeout(() => setDraft(WAY_PROMPT), 1200 / pace);
      setTimeout(() => composerDev.press(), 2600 / pace);
      setTimeout(() => openYourSylo({ section: "ways" }), (2600 + scenarioLength(scenarios.ways(WAY_PROMPT)) + 3400) / pace);
      return;
    }
    default:
      // a Sylo on the person's computer, in each of its states (./home.ts)
      if (homeDev(state)) return;
      // the cards' own states (features/chat/dev: browser, artifacts, requests)
      CARD_DEV[state]?.({ name, pace, user, seed: seedExchange, play: playScenario, send: (t) => useChat.getState().send(t) });
  }
}

function eventTime(s: ReturnType<typeof scenarios.flight>, type: string) {
  return s.events.find((e) => e.event.type === type)?.at ?? 0;
}

/** Dev: follow the live errand: choose the pick once it's dealt, slide once the approval is in view. */
function chain(pace: number, kind: "success" | "fail") {
  let chose = false;
  let slid = false;
  const unsub = useChat.subscribe((s) => {
    const turns = s.items.filter((it): it is AssistantItem => it.kind === "assistant");
    const dealt = turns.find((t) => t.cards?.length && !t.chosenCardId);
    if (!chose && dealt && dealt.phase === "done") {
      chose = true;
      // why 3.2 s: the fold lands, the deal plays, and the pick's light laps once before you choose
      setTimeout(() => useChat.getState().choose(dealt.id, dealt.pickCardId ?? FLIGHT_PICK), 3200 / pace);
    }
    const asking = turns.find((t) => t.approval && !t.decision && t.phase === "done");
    if (!slid && asking) {
      slid = true;
      setTimeout(() => {
        slideDev.run(kind);
        unsub();
      }, 2600 / pace);
    }
  });
}
