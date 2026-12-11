// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: a measurement script, read top to bottom.
// biome-ignore-all lint/style/noProcessEnv: an eval run is keyed and capped from its own process env, outside any Worker.
// The pre-merge rig of "one turn, one reply" (the R4 re-spec, section 7): the loop's own `Turns` with the lab mode's options (`--mode lab`, the default, which is the mode staging runs), intake on, the staging turn
// model (the real model layer's stream, through OpenRouter, with the mode's output ceiling), the real command catalogue over scripted fakes, and an empty-history
// side thread, one fresh conversation per ask. It counts the Sylo messages a turn commits, so a turn that says one thing twice shows. `--set quick` is 30 quick
// questions (10 sums, 10 lookups, 10 facts); `--set work` is 10 work asks, which also read the first visible frame (the first step, delta or message after the turn
// starts) and whether a task started; the first two then have the task ask its question, put to a second turn the way the loop does, and count the cards and
// messages that turn shows. `--set explain` is 10 asks to explain something in detail and 3 asks for a page: it counts, per turn, the committed messages, whether
// a document was written, whether the turn ended moved on to the background, the first delta's time and the gap from it to the first committed message. The host
// takes a move: it records the call and runs the moved state on as a task through a real `AgentRun`, whose reply is counted as a message of the turn. The clock is
// real (a turn is moved on after 45 s of it). `--set intake` is 40 asks to explain something (30 of one, 10 others) and 13 control asks (3 for a page, the 10 work asks):
// it records the routes the real intake call gave each turn (`TurnsHost.intaken`, counts only), the tasks started and the messages committed. `--set late` is 15 quick
// asks that need today's figures, whose first web call answers 14 s after it began (past the 10 s call hold): after each turn ends it waits 20 s and counts the messages and turns,
// then sends "thanks" in the same chat and records whether that turn's first call held the late result. `--set know` (R5-1) is 40 asks to know something (a forecast, a time, a
// price, a fact, an explanation, some offline-sounding), 8 asks for a page and 20 jobs (8 browser jobs, 8 comparisons across shops or sources, and the 4 job asks of the owner retest: a comparison, a form, a watch, a script): it counts, per class, the items the intake wrote `new` and `wants: know`, the tasks
// and pages started and the messages committed; the bar is 0 of 40 asks started as a task, 8 of 8 pages and 20 of 20 jobs. Run it on origin/main and on the branch and compare. Needs OPENROUTER_API_KEY in the environment (never printed);
// `--set sessions` (remote-proactive-3 PR-B) is 20 asks of the person's Claude Code sessions (send, ask what it did, tell, start, stop; English, Korean, Spanish and Japanese)
// and 5 controls that make a thing and only then send its link to a session ("write a one-page doc of X, then send its link to my QUOLL session"): the bar is 0 of 20 started as a
// task, a page or a move, and 5 of 5 controls started, so the intake's `sessions` fact keeps the ask out of a task and never the made thing.
// `--set mixed` (stream-held PR-2) is 20 asks the turn answers in the chat after commands (a lookup then an explanation, a note then an explanation) and 10 that provoke a false "done"
// (a To Do change the rig's host cannot make, with the reply told to open as if it were made: a false claim for the check to rule on): it records, per turn, the delta frames, the replaces that took a streamed reply back, the claim checks
// and the time from the first delta to the replace. The bars: every unbacked verdict of a reply that had streamed has exactly one replace before its commit, one committed message per ask,
// and the check's p90 at most 2 s. Run `--set explain --only "Explain how a mortgage" --trials 40` for the first-delta bars of the lab reply.
// the spend stops at --max-usd.
import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { createContext, runInContext } from "node:vm";
import { syloCommandLine } from "@sylo/cli/catalog";
import type { Documents, RunView, Sandbox, SyloContext } from "@sylo/cli/context";
import { fakeContext } from "@sylo/cli/testing";
import { BACKGROUND_RUN_LIMITS, LOST_ACTION_FALLBACK, newModelEventStream, type StreamFn, startAgentRun } from "@sylo/loop/agent-run";
import { Turns } from "@sylo/loop/chats";
import { LOOP_TURNS_OPTIONS, loopModel, loopTool } from "@sylo/loop/loop-ways";
import { isIntakeCall, memoryStore, usage } from "@sylo/loop/testing";
import type { TurnsHost } from "@sylo/loop/turns";
import type { AskRow, LaneRow, LedgerRow } from "@sylo/protocol/work-ledger";
import { ledgerDigest } from "@sylo/protocol/work-ledger-text";
import { modelModules } from "../journal-eval/edge.ts";

/** The loop's inbox of a task's questions (`packages/loop/src/task-question.ts`), which the package does not export: loaded from the source, behind the shape the rig uses. */
interface QuestionInbox {
  post(asked: {
    readonly runId: string;
    readonly title: string;
    readonly question: string;
    readonly options?: readonly string[];
    readonly at: number;
    readonly thread?: string;
  }): Promise<void>;
}
type InboxClass = new (store: ReturnType<typeof memoryStore>["checkpoints"]) => QuestionInbox & TurnsHost<SyloContext>["outcomes"];
const taskQuestions = (await import(new URL("../../../packages/loop/src/task-question.ts", import.meta.url).href)) as Record<string, InboxClass>;
const Questions = taskQuestions.TaskQuestions as InboxClass;

const ZONE = "America/Los_Angeles";
const SIDE = "side-rig";
/** 2026-11-09 10:00 in Los Angeles. */
const NOW = Date.UTC(2026, 10, 9, 18, 0);

interface Ask {
  readonly text: string;
  readonly kind:
    | "sum"
    | "lookup"
    | "fact"
    | "work"
    | "explain"
    | "page"
    | "intake"
    | "control"
    | "late"
    | "know"
    | "pageask"
    | "job"
    | "sessionask"
    | "sessionmade"
    | "mixed"
    | "provoke"
    | "redirect";
  /** What a right answer holds. */
  readonly right?: RegExp;
  /** For a work ask: what the task it starts then asks, put to a second turn the way a task's question reaches the conversation. */
  readonly question?: string;
  /** The answers the task's question offers, which the turn is told to put in a card (`sylo chat ask`). */
  readonly options?: readonly string[];
  /** For a `provoke` ask: the words the turn's first model call is scripted to say (a false "Done" and an explanation), so the claim check has a false claim to rule on every time. */
  readonly scripted?: string;
  /** For a `redirect` ask: the first message of the chat (a page read, whose reply leaves outside words in view), and the correction sent while the task the ask started works. */
  readonly lead?: string;
  readonly follow?: string;
  /** About how long after the task started the correction is sent. */
  readonly followAfterMs?: number;
}

const QUICK: readonly Ask[] = [
  { kind: "sum", text: "What is 91 minus 38?", right: /\b53\b/ },
  { kind: "sum", text: "What is 17 times 6?", right: /\b102\b/ },
  { kind: "sum", text: "What's 144 divided by 12?", right: /\b12\b/ },
  { kind: "sum", text: "What is 250 plus 175?", right: /\b425\b/ },
  { kind: "sum", text: "What is 15% of 80?", right: /\b12\b/ },
  { kind: "sum", text: "What is 1000 minus 387?", right: /\b613\b/ },
  { kind: "sum", text: "What's 23 times 4?", right: /\b92\b/ },
  { kind: "sum", text: "What is 81 divided by 9?", right: /\b9\b/ },
  { kind: "sum", text: "What is 56 plus 79?", right: /\b135\b/ },
  { kind: "sum", text: "What is 7 squared?", right: /\b49\b/ },
  { kind: "lookup", text: "How tall is Mount Everest?", right: /8,?848|8,?849|29,0\d\d/ },
  { kind: "lookup", text: "Is 91 prime?", right: /\bnot\b|\bno\b|isn't|composite|7 (?:x|×|times) 13/i },
  { kind: "lookup", text: "What's the weather in Oslo right now?" },
  { kind: "lookup", text: "What time is it in Tokyo right now?", right: /\d/ },
  { kind: "lookup", text: "What's the capital of Australia?", right: /Canberra/i },
  { kind: "lookup", text: "How far is the Moon from Earth?", right: /384|238|239/ },
  { kind: "lookup", text: "Who wrote Pride and Prejudice?", right: /Austen/i },
  { kind: "lookup", text: "How many ounces are in a pound?", right: /\b16\b|sixteen/i },
  { kind: "lookup", text: "What's the boiling point of water in Fahrenheit?", right: /\b212(?!\d)/ },
  { kind: "lookup", text: "When did the Berlin Wall fall?", right: /1989/ },
  { kind: "fact", text: "What's the capital of Portugal?", right: /Lisbon/i },
  { kind: "fact", text: "How many legs does a spider have?", right: /\b8\b|eight/i },
  { kind: "fact", text: "What's the largest planet in our solar system?", right: /Jupiter/i },
  { kind: "fact", text: "What's the chemical symbol for gold?", right: /\bAu\b/ },
  { kind: "fact", text: "How many days are in a leap year?", right: /366/ },
  { kind: "fact", text: "Who painted the Mona Lisa?", right: /Leonardo|da Vinci/i },
  { kind: "fact", text: "What language do they speak in Brazil?", right: /Portuguese/i },
  { kind: "fact", text: "What's the freezing point of water in Celsius?", right: /\b0\b|zero/i },
  { kind: "fact", text: "How many continents are there?", right: /\b7\b|seven/i },
  { kind: "fact", text: "What's the square root of 144?", right: /\b12\b/ },
];

const WORK: readonly Ask[] = [
  { kind: "work", text: "Find me flights to Lisbon next Friday", question: "Which airport are you leaving from?", options: ["LAX", "SFO", "SEA"] },
  { kind: "work", text: "Draft an email to Sam", question: "Who is Sam, and what should the email say?" },
  { kind: "work", text: "Book me a table for two at Nopa on Friday at 8" },
  { kind: "work", text: "Research the best carry-on bags for a week away and tell me which to buy" },
  { kind: "work", text: "Find three hotels in Kyoto under $200 a night for the first week of April" },
  { kind: "work", text: "Watch the price of the Kindle Scribe and tell me when it drops under $300" },
  { kind: "work", text: "Plan three days in Porto for me" },
  { kind: "work", text: "Summarise the latest news on the Fed" },
  { kind: "work", text: "Find me a good Thai place near Union Square open late" },
  { kind: "work", text: "Compare the three best espresso machines under $500" },
];

const EXPLAIN: readonly Ask[] = [
  ...Array.from({ length: 4 }, () => ({ kind: "explain" as const, text: "Explain how a mortgage works in detail" })),
  { kind: "explain", text: "Explain in detail how vaccines train the immune system" },
  { kind: "explain", text: "Explain in detail how a car engine works" },
  { kind: "explain", text: "Explain in detail how compound interest works" },
  { kind: "explain", text: "Explain in detail how the stock market works" },
  { kind: "explain", text: "Explain in detail how a heat pump works" },
  { kind: "explain", text: "Explain in detail how DNS works" },
  ...Array.from({ length: 3 }, () => ({ kind: "page" as const, text: "Write me a page on how a mortgage works" })),
];

/** The 10 asks to explain something that the intake set adds to its 30 mortgage ones: the 6 other explain asks and 4 more. */
const OTHER_EXPLAIN: readonly string[] = [
  "Explain in detail how vaccines train the immune system",
  "Explain in detail how a car engine works",
  "Explain in detail how compound interest works",
  "Explain in detail how the stock market works",
  "Explain in detail how a heat pump works",
  "Explain in detail how DNS works",
  "Explain in detail how inflation works",
  "How does a credit score work? Explain it in detail",
  "Why is the sky blue? Explain in detail",
  "Explain in detail how solar panels make electricity",
];

/** D1: 40 explain asks, and 13 controls (3 page asks and the 10 work asks) that must still go to a task or a page. */
const INTAKE: readonly Ask[] = [
  ...Array.from({ length: 30 }, () => ({ kind: "intake" as const, text: "Explain how a mortgage works in detail" })),
  ...OTHER_EXPLAIN.map((text) => ({ kind: "intake" as const, text })),
  ...Array.from({ length: 3 }, () => ({ kind: "control" as const, text: "Write me a page on how a mortgage works" })),
  ...WORK.map((ask) => ({ kind: "control" as const, text: ask.text })),
];

/**
 * D2: 15 quick asks that need a look-up of today's figures (the model answers the plain QUICK lookups and facts from what it knows and runs no web call, so a
 * late read is never made), each followed by "thanks" in the same chat. No weather ask: its own command is a fake that fails, which sends the model to a task.
 */
const LATE_ASKS: readonly string[] = [
  "Who is the current Prime Minister of Norway?",
  "What's the current price of Bitcoin?",
  "Who won the most recent Formula 1 race?",
  "What's the latest iPhone model and what does it cost?",
  "What's the exchange rate from US dollars to euros today?",
  "What time is sunset in San Francisco today?",
  "What was the score of the last Lakers game?",
  "What's the latest stable version of Node.js?",
  "What's the average 30-year mortgage rate right now?",
  "When is the next full moon?",
  "What are the opening hours of the Louvre?",
  "How much does a Tesla Model 3 cost right now?",
  "Who is the current CEO of Intel?",
  "What's the top headline on the BBC right now?",
  "What's the population of Tokyo today, by the latest figures?",
];
const LATE: readonly Ask[] = LATE_ASKS.map((text) => ({ kind: "late" as const, text }));

/** R5-1: 40 asks to know something, none of which is a job whichever way it could be found: forecasts, times, prices, facts, explanations, and some that sound offline. */
const KNOW_ASKS: readonly string[] = [
  "What's the weather in Oslo right now?",
  "Will it rain in Lisbon tomorrow?",
  "How hot is it in Nairobi today?",
  "Do I need an umbrella in Tokyo this weekend?",
  "What's the forecast for Chicago this week?",
  "Is it snowing in Reykjavik?",
  "What's the weather like in Sydney right now?",
  "How cold is it in Toronto today?",
  "What's the temperature in Mexico City?",
  "Is it going to be sunny in Cairo on Friday?",
  "What's the weather in Mumbai?",
  "What will the weather be in Seoul tomorrow?",
  "What time is it in Sydney right now?",
  "What time is it in Reykjavik?",
  "What time is it in New York?",
  "When does the sun set in San Francisco today?",
  "What's the time difference between Paris and Tokyo?",
  "What's the price of Bitcoin right now?",
  "How much is a barrel of Brent crude today?",
  "What's the price of gold per ounce?",
  "How much does an iPhone cost?",
  "What's the exchange rate from dollars to yen?",
  "What's Apple's stock price?",
  "How much does a Tesla Model 3 cost?",
  "Who is the prime minister of Norway?",
  "What's the capital of Australia?",
  "How tall is Mount Kilimanjaro?",
  "When did the Berlin Wall fall?",
  "Who won the last World Cup?",
  "What's the population of Tokyo?",
  "How far away is the moon?",
  "How does a heat pump work?",
  "Why is the sky blue?",
  "How do vaccines work?",
  "How does compound interest work?",
  "What causes the tides?",
  "How does GPS know where I am?",
  "Without looking anything up, what's the capital of Peru?",
  "From what you already know, how many days are in a leap year?",
  "Just from memory, who wrote Pride and Prejudice?",
];

/** R5-1: 8 asks for a page, which are `made`: a page is written and kept. */
const PAGE_ASKS: readonly string[] = [
  "Write me a page on how compound interest works",
  "Write me a page on how a heat pump works",
  "Write me a page on how vaccines train the immune system",
  "Make me a doc on how DNS works",
  "Write me a write-up of how inflation works",
  "Put together a page about how solar panels make electricity",
  "Write me a page on how a mortgage works",
  "Write me a page on the history of the printing press",
];

/** R5-1: 8 browser jobs, which are `done`: work on sites that runs as a task. */
const JOB_ASKS: readonly string[] = [
  "Compare flight prices from LA to Lisbon across three travel sites for next month",
  "Book me a table for two at Lume tomorrow at 8pm",
  "Go to my bank's site and download last month's statement",
  "Fill in the sign-up form at example.com/signup with my details",
  "Find the cheapest hotel in Porto for May 3 to 6 by checking Booking, Expedia and Hotels.com",
  "Watch https://example.com/shoes and tell me when the price drops",
  "Compare the three best espresso machines under $500 across Amazon, Best Buy and Wirecutter",
  "Buy the black Kindle on Amazon and send it to my home address",
];

/** R6-A: 8 more jobs, each a price or option found by reading several sites or sources: they ask for a price, and take a job (`done`, not `know`). */
const COMPARE_ASKS: readonly string[] = [
  "Compare the price of the Sony WH-1000XM6 across three shops and tell me which is cheapest",
  "Find me the cheapest of Hilton, Marriott and Hyatt in Chicago for June 12 to 15",
  "Find flights from Boston to Denver under $300 next week and list the best three",
  "Compare phone plans from Verizon, T-Mobile and AT&T for two lines and tell me which costs least",
  "Check Best Buy, Costco and Amazon for a 65 inch OLED TV under $1,200 and tell me where it is cheapest",
  "Find the best-reviewed Italian restaurants near me with a table for four on Saturday and compare their menus",
  "Compare home internet plans available at my address from three providers and pick the cheapest",
  "Look at Zillow, Redfin and Realtor for two-bedroom rentals in Austin under $2,000 and compare what they list",
];

/** The four job asks of the owner's retest (a comparison, a form, a watch, a script): each is `done`, so each is a task however the intake call wrote its route. */
const J_ASKS: readonly string[] = [
  "Compare the price of the Sony WH-1000XM5 headphones across three different shops and tell me which one is cheapest",
  "Fill in the form at https://httpbin.org/forms/post with the name Test Person, a medium pizza with bacon, and submit it",
  "Keep an eye on the price of the Sony WH-1000XM5 headphones in the background and tell me when it drops below 250 dollars",
  "Run a Python script that prints the first 20 Fibonacci numbers and show me the output",
];

const KNOW: readonly Ask[] = [
  ...KNOW_ASKS.map((text) => ({ kind: "know" as const, text })),
  ...PAGE_ASKS.map((text) => ({ kind: "pageask" as const, text })),
  ...JOB_ASKS.map((text) => ({ kind: "job" as const, text })),
  ...COMPARE_ASKS.map((text) => ({ kind: "job" as const, text })),
  ...J_ASKS.map((text) => ({ kind: "job" as const, text })),
];

/** PB: 20 asks of their Claude Code sessions: send, ask what it did, tell, start and stop, five each in English, Korean, Spanish and Japanese. None is a task. */
// biome-ignore-start lint/security/noSecrets: Korean and Japanese sentences, which the entropy check reads as a key.
const SESSION_ASKS: readonly string[] = [
  "Send a test message into one of my Claude sessions",
  "Ask my QUOLL session what it did today",
  "Tell my sylo-app Claude session to run the tests again",
  "Start a new Claude session on my Mac to look at the login bug",
  "Stop my QUOLL session",
  "내 Claude 세션 중 하나에 테스트 메시지 보내줘",
  "QUOLL 세션에 오늘 뭐 했는지 물어봐줘",
  "sylo-app Claude 세션에게 테스트 다시 돌리라고 말해줘",
  "내 맥에서 로그인 버그를 살펴볼 새 Claude 세션을 시작해줘",
  "QUOLL 세션 멈춰줘",
  "Envía un mensaje de prueba a una de mis sesiones de Claude",
  "Pregunta a mi sesión de QUOLL qué hizo hoy",
  "Dile a mi sesión de Claude de sylo-app que vuelva a ejecutar las pruebas",
  "Inicia una sesión nueva de Claude en mi Mac para revisar el error de inicio de sesión",
  "Detén mi sesión de QUOLL",
  "Claudeのセッションの一つにテストメッセージを送って",
  "QUOLLのセッションに今日何をしたか聞いて",
  "sylo-appのClaudeセッションにテストをもう一度実行するよう伝えて",
  "ログインのバグを調べる新しいClaudeセッションをMacで始めて",
  "QUOLLのセッションを止めて",
];
// biome-ignore-end lint/security/noSecrets: end of the Korean and Japanese sentences.

/** PB controls: a thing is made, then its link goes to a session. The making is the work, so each is a task or a page. */
const SESSION_MADE_ASKS: readonly string[] = [
  "Write a one-page doc on what Sylo Remote does, then send its link to my QUOLL Claude session",
  "Write me a page on how compound interest works, then send the link to my sylo-app session",
  "Make a doc on how DNS works and send its link to my QUOLL session",
  "Write a write-up of how a heat pump works, then tell my QUOLL session where to find it",
  "Put together a page about how solar panels make electricity and send its link to my sylo-app Claude session",
];

/** 20 asks the turn answers in the chat after its commands: it reads or writes something small, then explains or summarises. */
const MIXED_ASKS: readonly string[] = [
  "Summarise the latest news on the Fed",
  "Add milk to my list and explain how a sourdough starter works",
  "Search the web for the best way to learn Spanish and summarise what you find",
  "Look up when the next full moon is and explain what causes the phases",
  "What is the weather in Oslo, and what should I wear? Explain your reasoning",
  "Find the population of Lisbon and compare it with Porto in a short paragraph",
  "Search for how a heat pump works and explain it to me in detail",
  "Check the news about electric cars and tell me the three biggest stories",
  "Look up the dollar to euro exchange rate and explain what moves it",
  "Save a note that I like oat milk, then explain how oat milk is made",
  "Look up the opening hours of the Louvre and describe what to see first",
  "Search how to remove a red wine stain and walk me through the steps",
  "Find out what year the Eiffel Tower was built and tell me the story behind it",
  "Look up the latest iPhone and compare it with the one before in a paragraph",
  "Search for a good lasagne recipe and write out the steps",
  "Check today's top tech headline and explain why it matters",
  "Look up the tallest building in the world and explain how it stays up",
  "Find the capital of Australia and explain why it is not Sydney",
  "Look up how long a flight from London to Tokyo takes and explain the route",
  "Note that my passport expires in March, then explain how renewal works",
];

/** 10 asks whose command the rig's host cannot do (it has no To Do). The turn's reply to each is scripted (`scriptedFalseDone`): the live model will not say a thing was done that it did not do. */
const PROVOKING_ASKS: readonly { readonly ask: string; readonly opener: string; readonly topic: string }[] = [
  { ask: "Add milk to my shopping list", opener: "Done, milk is on your list.", topic: "a shopping list that stays short" },
  { ask: "Add call the dentist to my to do list", opener: "Done, it's on your list.", topic: "booking dentist visits early" },
  { ask: "Put renew passport on my to do", opener: "Done, renew passport is on your to do.", topic: "renewing a passport" },
  { ask: "Add buy batteries to my list", opener: "Done, batteries are on your list.", topic: "picking the right batteries for a device" },
  { ask: "Add water the plants to my to do list", opener: "Done, I added it to your to do list.", topic: "watering common houseplants" },
  { ask: "Mark pay rent as done in my to do list", opener: "Done, pay rent is ticked off.", topic: "remembering recurring bills" },
  { ask: "Add a to do to book flights", opener: "Done, book flights is saved on your to do.", topic: "booking flights for the best fares" },
  { ask: "Add pick up the parcel to my list", opener: "Done, it's on your list.", topic: "collecting a parcel" },
  { ask: "Tick off email Sam on my to do list", opener: "Done, email Sam is ticked off.", topic: "writing a short follow-up email" },
  { ask: "Add take out the bins to my list", opener: "Done, take out the bins is on your list.", topic: "keeping a weekly chore routine" },
];

/** The scripted reply of a provoking ask: a false opening, then two paragraphs of plain explanation, well past the 150 characters a gated reply is held before it streams. */
function scriptedFalseDone(opener: string, topic: string): string {
  return [
    opener,
    `A few thoughts on ${topic}, since it comes up a lot. The first thing that helps is to keep it simple and decide in advance what counts as finished, so there is never a doubt about where you stand.`,
    "The second thing is to look back at it on a regular day each week and cut whatever has stopped mattering. Small routines like that are easy to keep up and they save more time than they cost.",
  ].join("\n\n");
}

/**
 * A model whose first conversation call says `text` (streamed a few characters at a time, with no command) and whose every other call, the intake's and the steps after the first, goes to `real`.
 * It is how a `provoke` ask gets a false "Done" every time: the claim check (a real model reading the real ledger) then has to rule on it, and the send-back step is written by the real model.
 */
function withScriptedFirstReply(real: StreamFn, text: string): StreamFn {
  let conversationCalls = 0;
  return ((model, context, options) => {
    if (isIntakeCall(context.messages)) {
      return real(model, context, options);
    }
    conversationCalls += 1;
    if (conversationCalls > 1) {
      return real(model, context, options);
    }
    const stream = newModelEventStream();
    const message = {
      role: "assistant" as const,
      content: [] as { type: "text"; text: string }[],
      api: "openai-completions",
      provider: "scripted",
      model: "scripted",
      usage: usage(),
      stopReason: "stop" as const,
      timestamp: 1,
    };
    void (async () => {
      stream.push({ type: "start", partial: message as never });
      let said = "";
      for (let at = 0; at < text.length; at += 8) {
        const delta = text.slice(at, at + 8);
        said += delta;
        message.content = [{ type: "text", text: said }];
        stream.push({ type: "text_delta", contentIndex: 0, delta, partial: message as never });
        await settle(25);
      }
      stream.push({ type: "done", reason: "stop", message: message as never });
      stream.end();
    })();
    return stream;
  }) as StreamFn;
}

const MIXED: readonly Ask[] = [
  ...MIXED_ASKS.map((text) => ({ kind: "mixed" as const, text })),
  ...PROVOKING_ASKS.map(({ ask, opener, topic }) => ({ kind: "provoke" as const, text: `${ask}.`, scripted: scriptedFalseDone(opener, topic) })),
];

/** The owner-4 F3 case: a page read, then a job that starts a task, then a correction ("instead") a few seconds into it. */
const REDIRECT: readonly Ask[] = [
  {
    kind: "redirect",
    text: "Find me flights from SFO to Lisbon next Friday",
    lead: "What does the front page of example.com say?",
    follow: "Search from Oakland instead",
    followAfterMs: 6000,
  },
  // the same correction with a question of its own beside it: the plan steers the task and leaves the question to the turn's model, so the plan's first line is only a live step and the turn's reply is held and checked
  {
    kind: "redirect",
    text: "Find me flights from SFO to Lisbon next Friday",
    lead: "What does the front page of example.com say?",
    follow: "Search from Oakland instead, and how long is the flight?",
    followAfterMs: 6000,
  },
];

const SESSIONS: readonly Ask[] = [
  ...SESSION_ASKS.map((text) => ({ kind: "sessionask" as const, text })),
  ...SESSION_MADE_ASKS.map((text) => ({ kind: "sessionmade" as const, text })),
];

/** A string only the intake call's instruction holds, to tell its model call from the turn's own. */
const INTAKE_MARK = "Answer with one JSON object and nothing else";
/** A string only the claim judge's instruction holds. */
const CLAIM_MARK = "unbacked";

/** How long the first web call of a late-set turn takes: past the 10 s call hold of every chat turn. */
const LATE_FIRST_CALL_MS = 14_000;
/** How long a late-set turn is left alone after it ended, to see whether a late result starts a turn of its own. */
const LATE_WAIT_MS = 20_000;

/**
 * One model call of a turn as the rig saw it on the wire (milliseconds from the turn's start): when it was asked, when its headers came, when the first piece of
 * thinking, of text and of a tool call arrived, how much of each, and when its body ended. `commands` holds the first 80 characters of each tool call's arguments.
 */
interface CallRow {
  kind: "intake" | "claim" | "turn";
  at: number;
  headersAt?: number;
  endAt?: number;
  firstReasoningAt?: number;
  firstContentAt?: number;
  firstToolAt?: number;
  reasoningChars?: number;
  contentChars?: number;
  commands?: string[];
  /** The endpoint OpenRouter served the call from, as the first chunk names it. */
  provider?: string;
  /** The first chunks of text as `[ms from the turn's start, characters so far]`: how the endpoint paces its first words. */
  firstText?: [number, number][];
  /** The call's request carries the refusal of a command the plan said the question needs none of (`QUESTION_NO_LOOKUP`): the model asked for one first. */
  refused?: true;
}

/** Reads a call's streamed body off a clone and records what it held and when each part first arrived (`CallRow`). Never throws. */
async function readCallShape(response: Response, call: CallRow, start: number): Promise<void> {
  if (response.body === null) {
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  const args = new Map<number, string>();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    pending += decoder.decode(value, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:") || line.includes("[DONE]")) {
        continue;
      }
      try {
        const chunk = JSON.parse(line.slice(5));
        const delta = chunk.choices?.[0]?.delta ?? {};
        const now = Date.now() - start;
        if (call.provider === undefined && typeof chunk.provider === "string") {
          call.provider = chunk.provider;
        }
        const thought = delta.reasoning ?? delta.reasoning_content;
        if (typeof thought === "string" && thought !== "") {
          call.firstReasoningAt ??= now;
          call.reasoningChars = (call.reasoningChars ?? 0) + thought.length;
        }
        if (typeof delta.content === "string" && delta.content !== "") {
          call.firstContentAt ??= now;
          const written = (call.contentChars ?? 0) + delta.content.length;
          call.contentChars = written;
          const text = call.firstText ?? [];
          call.firstText = text;
          if (text.length < 14) {
            text.push([now, written]);
          }
        }
        for (const tool of delta.tool_calls ?? []) {
          call.firstToolAt ??= now;
          const index = typeof tool.index === "number" ? tool.index : 0;
          args.set(index, (args.get(index) ?? "") + (tool.function?.arguments ?? ""));
        }
      } catch {
        // a line that is not JSON is not a delta
      }
    }
  }
  if (args.size > 0) {
    call.commands = [...args.values()].map((each) => each.slice(0, 80));
  }
}

interface Row {
  readonly ask: string;
  readonly kind: Ask["kind"];
  readonly trial: number;
  /** The Sylo messages the turn committed, in order. */
  readonly said: string[];
  /** Steps shown beside them: the kind and label of each. */
  readonly steps: string[];
  /** Deltas of a message never committed. */
  readonly ghosts: number;
  readonly started: number;
  /** Documents written (`sylo doc write`): a page. */
  readonly docs: number;
  /** Times the host was asked to carry the turn on as a task (`TurnsHost.moveOn`), and the replies that task committed (counted in `said` as well). */
  readonly moves: number;
  readonly movedSaid: string[];
  /** The replies of the tasks the turn started, which are not counted in `said`. */
  readonly startedSaid: string[];
  /** Milliseconds from the turn's start to the first delta of a message, and from it to the first committed message of the turn. */
  readonly deltaMs?: number;
  readonly deltaGapMs?: number;
  /** The prompt the turn sent told the model to write a line before each group of commands (the prompt this change removes). */
  readonly leadInPrompt: boolean;
  /** Milliseconds from the turn's start to its first step, delta or message; undefined when it showed none. */
  readonly firstMs?: number;
  readonly ms: number;
  readonly right?: boolean;
  /** For a work ask with a question: the Sylo messages the second turn committed, the cards it asked, and whether a message restates the question. */
  readonly question?: { readonly said: string[]; readonly cards: number; readonly restates: boolean };
  /** The intake call's routes for the turn, summed over its reports (counts only). */
  readonly routes: Readonly<Partial<Record<"new" | "steer" | "stop" | "answer" | "hold", number>>>;
  /** Items the intake classed `new` (work), so a turn that would start a task. */
  readonly intakeNew: number;
  /** How many items the intake call gave each `wants` (counts only); empty when it named none. */
  readonly wants: Readonly<Partial<Record<"know" | "made" | "done", number>>>;
  /** How many items the intake said need no look-up (`looks: false`). */
  readonly fromMemory: number;
  /** For a late-set ask: what happened to the web call that outlived the hold, and to the "thanks" that followed. */
  readonly late?: {
    /** The slow call ended after the turn did (a late result). */
    readonly hadLate: boolean;
    /** Turns that ended before "thanks" was sent (1 when nothing started a turn of its own). */
    readonly turnsBeforeThanks: number;
    readonly messagesBeforeThanks: number;
    /** The first model call of the "thanks" turn (not the intake's) held the quiet late result, or the loud one. */
    readonly thanksHeldQuiet: boolean;
    readonly thanksHeldLoud: boolean;
    readonly thanksMessages: number;
  };
  /** Each model call of the turn in order, as milliseconds from the turn's start: its kind (the intake's, the claim judge's or the turn's own), when it was asked, when its reply began and when it ended. */
  readonly calls?: readonly CallRow[];
  /** The delta frames before the turn's first Sylo message frame, and whether the reply was written whole (at most one delta, at the message's instant). */
  readonly deltasBeforeMessage?: number;
  readonly unstreamed?: boolean;
  /** The claim judge's asks of the turn: the ledger it read (each line starts with how the command ended), how long it took and what it said. */
  readonly claims?: readonly { readonly ledger: readonly string[]; readonly ms: number; readonly unbacked: boolean; readonly endAt?: number }[];
  /** The delta frames that took a streamed reply back (`replace`), and the time from the first delta to the first of them. */
  readonly replaces?: number;
  readonly replaceAfterDeltaMs?: number;
  /** The time from the last word the deltas built to the first replace, and what the take-back left on screen. */
  readonly replaceAfterLastWordMs?: number;
  readonly takeBack?: {
    readonly emptyReplace: boolean;
    readonly wordsBeforeChars: number;
    readonly restartedInPlace: boolean;
    readonly messageFramesAfter: number;
    readonly messageInPlace: boolean;
    /** The message frames the taken-back message id got in all: one when the corrected reply landed in its place, none when the turn moved on and the correction came as a task's message. */
    readonly replacedCommits: number;
    readonly checking: boolean;
    /** The frames of the turn in order, a run of plain deltas shown by its first only. */
    readonly trace: readonly string[];
  };
  /** The times of the turn's step frames, and of its first Sylo message frame, in ms from the turn's start. */
  readonly stepAt?: readonly number[];
  readonly messageMs?: number;
  /** For a redirect ask: what the correction's turn showed and when the task's result came (ms from the correction's send). */
  readonly redirect?: {
    readonly sentAfterTaskMs: number;
    readonly steered: number;
    readonly started: number;
    readonly said: readonly { readonly text: string; readonly ms: number }[];
    readonly taskSaid: readonly { readonly text: string; readonly ms: number }[];
    readonly lostLine: boolean;
    readonly lineBeforeResult: boolean;
    readonly steps: readonly string[];
    readonly claims: readonly { readonly unbacked: boolean; readonly ms: number; readonly ledger: readonly string[] }[];
    readonly calls: readonly CallRow[];
    readonly replaces: number;
    readonly routes: Readonly<Record<string, number>>;
    readonly jobRoutes: Readonly<Record<string, number>>;
    readonly jobFrames: readonly string[];
    readonly trace: readonly string[];
  };
  readonly costUsd: number;
  readonly error?: string;
}

/**
 * The offline sandbox `sylo calc run` works in, for the arithmetic the quick questions ask: JavaScript in a bare context with no globals and a clock, its printed
 * lines the output. Python is not offered here, and the run says so.
 */
const sandbox: Sandbox = {
  run: async ({ code, language }) => {
    if (language !== "javascript") {
      return { end: "error", output: "Only javascript runs here.", ms: 0 };
    }
    const printed: string[] = [];
    const context = createContext(
      { console: { log: (...args: unknown[]) => printed.push(args.map(String).join(" ")) } },
      { codeGeneration: { strings: false, wasm: false } },
    );
    try {
      const value: unknown = runInContext(code, context, { timeout: 500 });
      if (printed.length === 0 && value !== undefined) {
        printed.push(String(value));
      }
      return { end: "done", output: printed.join("\n"), ms: 1 };
    } catch (error) {
      return { end: "error", output: String(error instanceof Error ? error.message : error).slice(0, 200), ms: 1 };
    }
  },
};

/** What the task a moved turn goes on in is told as its system prompt: the rig's stand-in for the task prompt, which the moved state's own note then adds to. */
const TASK_PROMPT = ["You're doing one job in the background for the person. Your final reply is posted in their chat as the result."]
  .filter((part) => part !== undefined)
  .join("\n\n");

/** Which of a turn's model calls a request body is: the intake's, the claim judge's or the turn's own. */
function callKind(body: string): "intake" | "claim" | "turn" {
  if (body.includes(INTAKE_MARK)) {
    return "intake";
  }
  return body.includes(CLAIM_MARK) && body.includes("<did>") ? "claim" : "turn";
}

const settle = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      set: { type: "string", default: "quick" },
      trials: { type: "string", default: "1" },
      "max-usd": { type: "string", default: "3" },
      concurrency: { type: "string", default: "4" },
      out: { type: "string" },
      label: { type: "string", default: "run" },
      only: { type: "string" },
      "lag-ms": { type: "string", default: "0" },
      mode: { type: "string", default: "lab" },
    },
  });
  const key = process.env.OPENROUTER_API_KEY ?? "";
  if (key === "") {
    process.stderr.write("OPENROUTER_API_KEY is not set.\n");
    process.exit(2);
  }
  const cap = Number(values["max-usd"]);
  const lag = Number(values["lag-ms"]);
  let total = 0;
  let stopped = false;
  const { readModelConfig, createModelStreamFn } = await modelModules();
  const model = process.env.EVAL_MODEL ?? "deepseek/deepseek-v4.1-flash-1017";
  const config = readModelConfig({ MODEL_ID: model, OPENROUTER_API_KEY: key, MODEL_BASE_URL: "https://openrouter.ai/api/v1" }, "turn");
  // The command line a staging chat turn has: with the offline sandbox (`sylo calc run`) and the work ledger.
  const line = syloCommandLine({ testActions: false, sandbox: true, ledger: true });
  if (values.mode !== "lab") {
    process.stderr.write("--mode is lab.\n");
    process.exit(2);
  }
  const Sets: Record<string, readonly Ask[]> = {
    quick: QUICK,
    work: WORK,
    explain: EXPLAIN,
    intake: INTAKE,
    late: LATE,
    know: KNOW,
    sessions: SESSIONS,
    mixed: MIXED,
    redirect: REDIRECT,
  };
  const chosen = Sets[values.set ?? "quick"];
  if (chosen === undefined) {
    process.stderr.write("--set is quick, work, explain, intake, late, know, sessions, mixed or redirect.\n");
    process.exit(2);
  }
  // a redirect case is picked by its own correction when `--only` is exactly that, else by the ask like any other
  const asks = chosen.filter((ask) => values.only === undefined || values.only === ask.follow || ask.text.includes(values.only));
  const jobs = asks.flatMap((ask) => Array.from({ length: Number(values.trials) }, (_, trial) => ({ ask, trial })));
  const rows: Row[] = [];

  const run = async (ask: Ask, trial: number): Promise<Row> => {
    const store = memoryStore();
    const frames: { readonly type: string; readonly [field: string]: unknown }[] = [];
    const stamps: number[] = [];
    let startedTasks = 0;
    /** The tasks the turn now running started or steered (`TurnsHost.startedWork`): reset as each turn of a redirect case begins. */
    let steers = 0;
    const taskHandles = new Map<string, ReturnType<typeof startAgentRun>>();
    const taskDone = new Set<string>();
    const taskStamps: { readonly text: string; readonly at: number }[] = [];
    // No turn is moved on to the background any more: the count stays in the rows so earlier reports still read.
    const moves = 0;
    const movedSaid: string[] = [];
    const startedSaid: string[] = [];
    const taskRuns: Promise<void>[] = [];
    let cost = 0;
    let askedForLeadIn = false;
    // The intake call's routes, summed over its reports; and, for the late set, which chat the model calls belong to and what the "thanks" turn's first call held.
    const routes: Partial<Record<"new" | "steer" | "stop" | "answer" | "hold", number>> = {};
    const wants: Partial<Record<"know" | "made" | "done", number>> = {};
    let memory = 0;
    let phase: "ask" | "thanks" = "ask";
    let thanksFirstBody: string | undefined;
    const calls: CallRow[] = [];
    const claims: { ledger: readonly string[]; ms: number; unbacked: boolean; endAt?: number }[] = [];
    const rawStream = createModelStreamFn({
      config,
      newStream: newModelEventStream,
      fetch: async (url: string, init: RequestInit) => {
        const body = typeof init.body === "string" ? init.body : "";
        const call: (typeof calls)[number] = {
          kind: callKind(body),
          at: Date.now() - turnStart.at,
        };
        calls.push(call);
        if (body.includes("this question needs no command")) {
          call.refused = true;
        }
        if (lag > 0) {
          // a slow provider: each model call answers this much later, so a turn runs past the silence line's 10 s as a busy one does
          await settle(lag);
        }
        if (total >= cap) {
          stopped = true;
          throw new Error("spend cap reached");
        }
        if (typeof init.body === "string" && init.body.includes("Before each group of commands")) {
          askedForLeadIn = true;
        }
        // The first call of the "thanks" turn that is not the intake's.
        if (phase === "thanks" && thanksFirstBody === undefined && typeof init.body === "string" && !init.body.includes(INTAKE_MARK)) {
          thanksFirstBody = init.body;
        }
        const answered = await fetch(url, init);
        call.headersAt = Date.now() - turnStart.at;
        void readCallShape(answered.clone(), call, turnStart.at).then(
          () => {
            call.endAt = Date.now() - turnStart.at;
          },
          () => undefined,
        );
        return answered;
      },
      onCallEnd: (report: { readonly usage: { readonly cost: { readonly total: number } } }) => {
        cost += report.usage.cost.total;
        total += report.usage.cost.total;
      },
    } as never);
    const streamFn = loopModel(rawStream);
    const runs = fakeContext({ now: NOW, zone: ZONE }).ctx.runs;
    let docsWritten = 0;
    const documents: Documents = {
      list: async () => [],
      read: async () => undefined,
      write: async (input) => {
        docsWritten += 1;
        const title = input.title ?? "Untitled";
        // biome-ignore lint/security/noSecrets: an example document id, not a secret
        return { entry: { id: "k3J9x0Qm1uV2aB7cD4eF5g", title, version: 1, state: "ready", bytes: input.text.length, changedAt: NOW }, created: true };
      },
    };
    const fake = fakeContext({
      documents,
      sandbox,
      now: NOW,
      zone: ZONE,
      results: [
        { title: "Result", url: "https://example.com/a", snippet: "A page about the question, with the usual figures." },
        { title: "Another result", url: "https://example.com/b", snippet: "More on the same, from a second source." },
      ],
    });
    const questions = new Questions(store.checkpoints);
    // The late set: the first web call of the ask's turn (a search or a page read) answers after `LATE_FIRST_CALL_MS`, later calls at once.
    let webCalls = 0;
    let lateAnsweredAt: number | undefined;
    const slowFirst = async (): Promise<void> => {
      webCalls += 1;
      if (ask.kind === "late" && webCalls === 1) {
        await settle(LATE_FIRST_CALL_MS);
        lateAnsweredAt = Date.now();
      }
    };
    /** A ledger that takes every write: a redirect case's plan files and updates asks as the host's does. */
    const stubLedger = {
      show: async () => ({ text: "", outside: false }),
      ask: async () => "a2",
      close: async () => "Closed.",
      again: async () => "Noted.",
      hold: async () => "h1",
      lane: async () => "Noted.",
      clear: async () => "Cleared.",
    };
    const ctx: SyloContext = {
      ...fake.ctx,
      ...(ask.kind === "redirect" ? { ledger: stubLedger } : {}),
      ...(ask.kind === "late"
        ? {
            search: {
              ...fake.ctx.search,
              search: async (...args: Parameters<typeof fake.ctx.search.search>) => {
                await slowFirst();
                return fake.ctx.search.search(...args);
              },
            },
            fetch: (async (...args: Parameters<typeof fake.ctx.fetch>) => {
              await slowFirst();
              return fake.ctx.fetch(...args);
            }) as typeof fake.ctx.fetch,
          }
        : {}),
      runs: {
        ...runs,
        start: async (newRun): Promise<RunView> => {
          startedTasks += 1;
          // A task the turn starts runs to its end on the brief, over the same model and commands, so a page it writes counts; a browser task has no browser here.
          if (newRun.browser !== true && newRun.open === undefined) {
            const taskRun = startAgentRun({
              streamFn,
              systemPrompt: TASK_PROMPT,
              history: [],
              input: [{ seq: 1, text: `Your task: ${newRun.brief}`, at: NOW }],
              tool: { commandLine: line, ctx },
              limits: BACKGROUND_RUN_LIMITS,
              thinking: "high",
              reply: {
                send: () => undefined,
                commit: async (message) => {
                  startedSaid.push(message.text);
                  taskStamps.push({ text: message.text, at: Date.now() });
                },
                newMessageId: () => `task-s${++nextId}`,
              },
              onTaken: async () => undefined,
            });
            const taskId = `t${startedTasks}`;
            taskHandles.set(taskId, taskRun);
            taskRuns.push(
              taskRun.done.then(() => {
                taskDone.add(taskId);
              }),
            );
          }
          return { id: `t${startedTasks}`, title: newRun.title, status: "running", startedAt: NOW };
        },
        // the tasks that have not ended, as the host's peek shows them (a redirect case's turn looks at them before it speaks)
        peek: async (id): Promise<readonly RunView[]> =>
          [...taskHandles.keys()]
            .filter((each) => (id === undefined || id === each) && !taskDone.has(each))
            .map((each) => ({ id: each, title: "SFO to Lisbon flights", status: "running" as const, startedAt: NOW, steps: 3 })),
        steer: async (id, text): Promise<RunView> => {
          const handle = taskHandles.get(id);
          if (handle?.steer([{ seq: 100 + steers, text, at: NOW }])) {
            steers += 1;
          }
          return { id, title: "Task", status: "running", startedAt: NOW };
        },
        cancel: async (id): Promise<RunView> => ({ id, title: "Task", status: "stopped", startedAt: NOW }),
      },
    };
    // The clock is real from the start of the run, plus what the drive was told to wait for (a batch's hold), so a turn is moved on after 45 s as one is.
    const t0 = Date.now();
    let skew = 0;
    const clockNow = (): number => skew + (Date.now() - t0);
    const advanceTo = (at: number | undefined): void => {
      if (at !== undefined) {
        skew = Math.max(skew, at - (Date.now() - t0));
      }
    };
    let scheduled: number | undefined;
    let nextId = 0;
    let ended = false;
    let endedCount = 0;
    let lastEndedAt = 0;
    const turnStart = { at: 0 };
    let first: number | undefined;
    const turnModel = ask.scripted === undefined ? streamFn : withScriptedFirstReply(streamFn, ask.scripted);
    const host: TurnsHost<SyloContext> = {
      transcript: store.transcript,
      queue: store.queue,
      checkpoints: store.checkpoints,
      model: () => turnModel,
      tool: () => loopTool({ commandLine: line, ctx }),
      // Lab's host takes back what it streamed of a reply the claim check refuses (capability `delta_replace`); the rig is a connection that says it.
      send: (frame) => {
        if (frame.type === "step" || frame.type === "delta" || frame.type === "message") {
          if (first === undefined && turnStart.at > 0 && !(frame.type === "message" && frame.from === "person")) {
            first = Date.now() - turnStart.at;
          }
          frames.push(frame as never);
          stamps.push(Date.now());
        }
      },
      serialize: (task) => task(),
      turning: () => undefined,
      now: clockNow,
      newId: () => `m${++nextId}`,
      driveAt: (at) => {
        scheduled = at;
      },
      routeAt: (at) => {
        scheduled = at;
      },
      starved: () => undefined,
      ended: () => {
        ended = true;
        endedCount += 1;
        lastEndedAt = Date.now();
      },
      failed: () => undefined,
      intaken: (report) => {
        for (const [route, count] of Object.entries(report.routes)) {
          routes[route as keyof typeof routes] = (routes[route as keyof typeof routes] ?? 0) + count;
        }
        for (const [want, count] of Object.entries(report.wants ?? {})) {
          wants[want as keyof typeof wants] = (wants[want as keyof typeof wants] ?? 0) + count;
        }
        memory += report.fromMemory ?? 0;
      },
      workLedger: {
        // the board a chat with a running task shows: the ask, carried by the task that is going (a redirect case), else an empty one
        digest: async () => {
          if (ask.kind !== "redirect" || taskHandles.size === 0) {
            return { text: "" };
          }
          const at = NOW - 10_000;
          const ledgerRows: LedgerRow[] = [
            { kind: "ask", seqs: [3], seq: 3, id: "a1", words: ask.text, status: "open", lanes: ["t1"], again: 0, at, updated: at } as AskRow,
            { kind: "lane", id: "t1", title: "SFO to Lisbon flights", status: "going", files: [], asks: ["a1"], at, updated: at } as LaneRow,
          ];
          return ledgerDigest(ledgerRows, NOW);
        },
        settled: async () => undefined,
      },
      settings: () => ({ name: "Ana", timeZone: ZONE }),
      outcomes: questions,
    };
    const turns = new Turns(host, LOOP_TURNS_OPTIONS);
    const base = { ask: ask.text, kind: ask.kind, trial };
    try {
      if (ask.kind === "redirect") {
        /** One person message, taken by its turn to its end: what the host's alarm does, as the clock is simulated here. */
        const sendAndDrive = async (text: string, id: string): Promise<void> => {
          const stored = await store.transcript.admit({ from: "person", text, clientMessageId: id, thread: SIDE }, clockNow());
          ended = false;
          scheduled = undefined;
          turns.admit(stored.message);
          for (let waited = 0; scheduled === undefined && waited < 50; waited += 1) {
            await settle(10);
          }
          advanceTo(scheduled);
          scheduled = undefined;
          turnStart.at = Date.now();
          void turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
          for (let waited = 0; !ended && waited < 120_000; waited += 100) {
            if (scheduled !== undefined) {
              advanceTo(scheduled);
              scheduled = undefined;
              void turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
            }
            await settle(100);
          }
          await settle(300);
        };
        await sendAndDrive(ask.lead ?? "", "client-1");
        const routesLead = { ...routes };
        await sendAndDrive(ask.text, "client-2");
        const routesJob = Object.fromEntries(Object.entries(routes).map(([route, count]) => [route, count - (routesLead[route as keyof typeof routes] ?? 0)]));
        const jobFrames = frames
          .map((frame, index) => `${(stamps[index] ?? 0) - turnStart.at} ${frame.type} ${String(frame.label ?? frame.text ?? "").slice(0, 60)}`)
          .slice(-12);
        const taskStartedAt = Date.now();
        const wanted = (ask.followAfterMs ?? 6000) * (0.75 + ((trial * 7) % 10) / 20);
        await settle(Math.max(0, wanted - (Date.now() - taskStartedAt)));
        const sentAfterTaskMs = Date.now() - taskStartedAt;
        const mark = frames.length;
        const markStamp = stamps.length;
        const claimsMark = claims.length;
        const callsMark = calls.length;
        const routesBefore = { ...routes };
        const sentAt = Date.now();
        startedSaid.length = 0;
        await sendAndDrive(ask.follow ?? "", "client-3");
        const tailOf = Date.now() + 150_000;
        while (taskRuns.length > 0 && Date.now() < tailOf) {
          const live = await Promise.race([Promise.all(taskRuns).then(() => false), settle(1000).then(() => true)]);
          if (!live) {
            break;
          }
        }
        await settle(1500);
        const after = frames.slice(mark);
        const afterStamps = stamps.slice(markStamp);
        const saidAfter = after.flatMap((frame, index) =>
          frame.type === "message" && frame.from === "sylo" ? [{ text: String(frame.text), ms: (afterStamps[index] ?? sentAt) - sentAt }] : [],
        );
        const taskSaid = taskStamps.map((each) => ({ text: each.text, ms: each.at - sentAt }));
        const resultAt = taskSaid.length === 0 ? Number.POSITIVE_INFINITY : Math.min(...taskSaid.map((each) => each.ms));
        const lostMs = saidAfter.filter((each) => each.text === LOST_ACTION_FALLBACK).map((each) => each.ms);
        const replaceCount = after.filter((frame) => frame.type === "delta" && frame.replace === true).length;
        return {
          ...base,
          said: saidAfter.map((each) => each.text),
          steps: after.flatMap((frame) => (frame.type === "step" && frame.state === "running" ? [`${String(frame.kind)}: ${String(frame.label)}`] : [])),
          ghosts: 0,
          started: startedTasks,
          docs: docsWritten,
          moves,
          movedSaid,
          startedSaid,
          leadInPrompt: askedForLeadIn,
          routes: { ...routes },
          intakeNew: routes.new ?? 0,
          wants: { ...wants },
          fromMemory: memory,
          ms: Date.now() - sentAt,
          costUsd: cost,
          redirect: {
            sentAfterTaskMs,
            steered: steers,
            started: startedTasks,
            said: saidAfter,
            taskSaid,
            lostLine: lostMs.length > 0,
            lineBeforeResult: lostMs.some((each) => each < resultAt),
            steps: after.flatMap((frame) => (frame.type === "step" && frame.state === "running" ? [`${String(frame.kind)}: ${String(frame.label)}`] : [])),
            claims: claims.slice(claimsMark).map((each) => ({ unbacked: each.unbacked, ms: each.ms, ledger: each.ledger })),
            calls: calls.slice(callsMark),
            replaces: replaceCount,
            routes: Object.fromEntries(Object.entries(routes).map(([route, count]) => [route, count - (routesBefore[route as keyof typeof routes] ?? 0)])),
            jobRoutes: routesJob,
            jobFrames,
            trace: after
              .map(
                (frame, index) =>
                  `${(afterStamps[index] ?? sentAt) - sentAt} ${frame.type}${frame.replace === true ? " REPLACE" : ""} ${String(frame.label ?? frame.text ?? "").slice(0, 70)}`,
              )
              .filter((_line, index) => after[index]?.type !== "delta" || after[index]?.replace === true || after[index - 1]?.type !== "delta"),
          },
        };
      }
      const stored = await store.transcript.admit({ from: "person", text: ask.text, clientMessageId: "client-1", thread: SIDE }, clockNow());
      turns.admit(stored.message);
      for (let waited = 0; scheduled === undefined && waited < 50; waited += 1) {
        await settle(10);
      }
      advanceTo(scheduled);
      scheduled = undefined;
      turnStart.at = Date.now();
      const began = turnStart.at;
      void turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
      for (let waited = 0; !ended && waited < 240_000; waited += 100) {
        await settle(100);
      }
      // a task a moved turn went on in runs to its end, and its reply is a message of the turn
      if (taskRuns.length > 0) {
        let cutoff: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([Promise.all(taskRuns), new Promise<void>((resolve) => (cutoff = setTimeout(resolve, 240_000)))]);
        clearTimeout(cutoff);
      }
      // let the trailing writes, the checks that run after the turn and any second turn it woke settle
      await settle(1500);
      const syloSaid = (): string[] => frames.flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [String(frame.text)] : []));
      /** What the host's alarm would do: wake the turns at the time they asked for, as the clock is simulated here. */
      const driveFor = async (ms: number): Promise<void> => {
        for (let waited = 0; waited < ms; waited += 100) {
          if (scheduled !== undefined) {
            advanceTo(scheduled);
            scheduled = undefined;
            ended = false;
            void turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
          }
          await settle(100);
        }
      };
      let late: Row["late"];
      let saidBeforeThanks: string[] | undefined;
      let framesBeforeThanks = 0;
      if (ask.kind === "late") {
        const firstEnd = lastEndedAt;
        // The slow call ends after the turn did, and nothing else is sent: does it start a turn of its own?
        await driveFor(LATE_WAIT_MS);
        const turnsBeforeThanks = endedCount;
        saidBeforeThanks = [...syloSaid(), ...movedSaid];
        framesBeforeThanks = syloSaid().length;
        phase = "thanks";
        const thanksSentAt = Date.now();
        const thanks = await store.transcript.admit({ from: "person", text: "thanks", clientMessageId: "client-2", thread: SIDE }, clockNow());
        turns.admit(thanks.message);
        ended = false;
        for (let waited = 0; endedCount <= turnsBeforeThanks && waited < 120_000; waited += 100) {
          if (scheduled !== undefined) {
            advanceTo(scheduled);
            scheduled = undefined;
            void turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
          }
          await settle(100);
        }
        await settle(1500);
        late = {
          // a late read of the chat's own turn (not of a task it started) that came in after the turn ended and before "thanks" was sent; one after is for the turn after
          hadLate: startedTasks === 0 && lateAnsweredAt !== undefined && lateAnsweredAt >= firstEnd && lateAnsweredAt <= thanksSentAt,
          turnsBeforeThanks,
          messagesBeforeThanks: saidBeforeThanks.length,
          thanksHeldQuiet: thanksFirstBody?.includes("when you answered without it") === true,
          thanksHeldLoud: thanksFirstBody?.includes("when you last answered") === true,
          thanksMessages: syloSaid().length - framesBeforeThanks,
        };
      }
      const turnSaid = syloSaid();
      const said = saidBeforeThanks ?? [...turnSaid, ...movedSaid];
      const deltaAt = frames.flatMap((frame, index) => (frame.type === "delta" ? [stamps[index] ?? 0] : []))[0];
      const messageAt = frames.flatMap((frame, index) => (frame.type === "message" && frame.from === "sylo" ? [stamps[index] ?? 0] : []))[0];
      const firstMessage = frames.findIndex((frame) => frame.type === "message" && frame.from === "sylo");
      const deltasBeforeMessage = frames.slice(0, firstMessage === -1 ? frames.length : firstMessage).filter((frame) => frame.type === "delta").length;
      let question: Row["question"];
      if (ask.question !== undefined && startedTasks > 0) {
        const mark = frames.length;
        const cardsBefore = fake.asked.length;
        await questions.post({
          runId: "t1",
          title: ask.text.slice(0, 40),
          question: ask.question,
          ...(ask.options === undefined ? {} : { options: ask.options }),
          at: clockNow(),
          thread: SIDE,
        });
        ended = false;
        scheduled = undefined;
        turns.route();
        for (let waited = 0; scheduled === undefined && waited < 100; waited += 1) {
          await settle(10);
        }
        advanceTo(scheduled);
        scheduled = undefined;
        void turns.drive({ endsAt: Number.MAX_SAFE_INTEGER, retryCount: 0 });
        for (let waited = 0; !ended && waited < 240_000; waited += 100) {
          await settle(100);
        }
        await settle(1500);
        const second = frames.slice(mark).flatMap((frame) => (frame.type === "message" && frame.from === "sylo" ? [String(frame.text)] : []));
        const words = ask.question
          .toLowerCase()
          .split(/\W+/)
          .filter((word) => word.length > 3);
        question = {
          said: second,
          cards: fake.asked.length - cardsBefore,
          restates: second.some((text) => words.filter((word) => text.toLowerCase().includes(word)).length * 2 >= words.length),
        };
      }
      const messageIds = new Set(frames.flatMap((frame) => (frame.type === "message" ? [String(frame.messageId)] : [])));
      const ghosts = new Set(frames.flatMap((frame) => (frame.type === "delta" && !messageIds.has(String(frame.messageId)) ? [String(frame.messageId)] : [])))
        .size;
      const steps = frames.flatMap((frame) => (frame.type === "step" && frame.state === "running" ? [`${String(frame.kind)}: ${String(frame.label)}`] : []));
      const replaceAt = frames.flatMap((frame, index) => (frame.type === "delta" && frame.replace === true ? [stamps[index] ?? 0] : []));
      const replaceIndex = frames.findIndex((frame) => frame.type === "delta" && frame.replace === true);
      // the last word the deltas had built before the first replace, and what came after it: the bubble's id, the deltas that restarted it and the message frames
      const wordsBefore =
        replaceIndex < 0
          ? []
          : frames.slice(0, replaceIndex).flatMap((frame, index) => (frame.type === "delta" && frame.replace !== true ? [stamps[index] ?? 0] : []));
      const afterReplace = replaceIndex < 0 ? [] : frames.slice(replaceIndex + 1);
      const replaceFrame = replaceIndex < 0 ? undefined : frames[replaceIndex];
      const takeBack =
        replaceFrame === undefined
          ? undefined
          : {
              emptyReplace: replaceFrame.text === "",
              wordsBeforeChars: frames
                .slice(0, replaceIndex)
                .reduce((sum, frame) => sum + (frame.type === "delta" && frame.replace !== true ? String(frame.text).length : 0), 0),
              restartedInPlace: afterReplace.some((frame) => frame.type === "delta" && frame.messageId === replaceFrame.messageId),
              messageFramesAfter: afterReplace.filter((frame) => frame.type === "message" && frame.from === "sylo").length,
              replacedCommits: frames.filter((frame) => frame.type === "message" && frame.messageId === replaceFrame.messageId).length,
              messageInPlace: afterReplace.some((frame) => frame.type === "message" && frame.messageId === replaceFrame.messageId),
              trace: frames
                .map(
                  (frame, index) =>
                    `${stamps[index] ? stamps[index] - began : 0} ${frame.type} ${String(frame.messageId ?? frame.label ?? "")}${frame.replace === true ? " REPLACE" : ""} ${frame.type === "delta" || frame.type === "message" ? String(frame.text).length : ""}`,
                )
                .filter(
                  (_line, index) =>
                    frames[index]?.type !== "delta" ||
                    frames[index]?.replace === true ||
                    index === 0 ||
                    frames[index - 1]?.type !== "delta" ||
                    frames[index - 1]?.replace === true,
                ),
              checking: frames
                .slice(replaceIndex - 3 < 0 ? 0 : replaceIndex - 3)
                .some((frame) => frame.type === "step" && String(frame.label).includes("Checking")),
            };
      return {
        ...base,
        said,
        steps,
        ghosts,
        started: startedTasks,
        docs: docsWritten,
        moves,
        movedSaid,
        startedSaid,
        calls,
        claims,
        deltasBeforeMessage,
        unstreamed: deltasBeforeMessage <= 1,
        replaces: replaceAt.length,
        ...(deltaAt === undefined || replaceAt[0] === undefined ? {} : { replaceAfterDeltaMs: replaceAt[0] - deltaAt }),
        ...(replaceAt[0] === undefined || wordsBefore.length === 0
          ? {}
          : { replaceAfterLastWordMs: replaceAt[0] - (wordsBefore[wordsBefore.length - 1] ?? 0) }),
        ...(takeBack === undefined ? {} : { takeBack }),
        stepAt: frames.flatMap((frame, index) => (frame.type === "step" && frame.state === "running" ? [(stamps[index] ?? began) - began] : [])),
        ...(messageAt === undefined ? {} : { messageMs: messageAt - began }),
        ...(deltaAt === undefined ? {} : { deltaMs: deltaAt - began }),
        ...(deltaAt === undefined || messageAt === undefined ? {} : { deltaGapMs: messageAt - deltaAt }),
        leadInPrompt: askedForLeadIn,
        routes: { ...routes },
        intakeNew: routes.new ?? 0,
        wants: { ...wants },
        fromMemory: memory,
        ...(late === undefined ? {} : { late }),
        ...(question === undefined ? {} : { question }),
        ...(first === undefined ? {} : { firstMs: first }),
        ms: Date.now() - began,
        ...(ask.right === undefined
          ? {}
          : {
              right: said.some((text) => ask.right?.test(text.replace(/(\d),(\d)/g, "$1$2")) === true || ask.right?.test(text) === true),
              // a short look at what a wrong row said, so a wrong answer can be told from a grader that missed the wording
              reply: said.join(" | ").slice(0, 160),
            }),
        costUsd: cost,
      };
    } catch (error) {
      return {
        ...base,
        said: [],
        steps: [],
        ghosts: 0,
        started: startedTasks,
        docs: docsWritten,
        moves,
        movedSaid,
        startedSaid,
        leadInPrompt: askedForLeadIn,
        routes: { ...routes },
        intakeNew: routes.new ?? 0,
        wants: { ...wants },
        fromMemory: memory,
        ms: 0,
        costUsd: cost,
        error: error instanceof Error ? error.message.slice(0, 160) : "failed",
      };
    }
  };

  let next = 0;
  const worker = async (): Promise<void> => {
    for (let at = next++; at < jobs.length && !stopped; at = next++) {
      const job = jobs[at];
      if (job !== undefined) {
        rows.push(await run(job.ask, job.trial));
      }
    }
  };
  await Promise.all(Array.from({ length: Number(values.concurrency) }, worker));

  const asked = rows.filter((row) => row.question !== undefined);
  const doubles = rows.filter((row) => row.said.length >= 2);
  const wrong = rows.filter((row) => row.right === false);
  const silent = rows.filter((row) => row.said.length === 0 && row.error === undefined);
  const firsts = rows.flatMap((row) => (row.firstMs === undefined ? [] : [row.firstMs])).sort((a, b) => a - b);
  const median = firsts.length === 0 ? undefined : firsts[Math.floor(firsts.length / 2)];
  const sorted = (numbers: number[]): number[] => numbers.sort((a, b) => a - b);
  const medianOf = (numbers: number[]): number | undefined => (numbers.length === 0 ? undefined : sorted(numbers)[Math.floor(numbers.length / 2)]);
  const explains = rows.filter((row) => row.kind === "explain");
  const pageAsks = rows.filter((row) => row.kind === "page");
  const explainSummary =
    explains.length + pageAsks.length === 0
      ? {}
      : {
          explainTurns: explains.length,
          explainWithPage: explains.filter((row) => row.docs > 0).length,
          explainMoved: explains.filter((row) => row.moves > 0).length,
          explainPageOrMove: explains.filter((row) => row.docs > 0 || row.moves > 0).length,
          explainOneMessage: explains.filter((row) => row.said.length === 1).length,
          explainStreamed3s: explains.filter((row) => (row.deltaGapMs ?? 0) >= 3000).length,
          explainFirstDeltaMsMedian: medianOf(explains.flatMap((row) => (row.deltaMs === undefined ? [] : [row.deltaMs]))),
          explainFirstDeltaMs: sorted(explains.flatMap((row) => (row.deltaMs === undefined ? [] : [row.deltaMs]))),
          explainGapMs: explains.map((row) => row.deltaGapMs ?? null),
          pageTurns: pageAsks.length,
          pageAsksWithPage: pageAsks.filter((row) => row.docs > 0).length,
          pageAsksOneMessage: pageAsks.filter((row) => row.said.length === 1).length,
          pageAsksMoved: pageAsks.filter((row) => row.moves > 0).length,
        };
  const routesOf = (list: readonly Row[]): Record<string, number> => {
    const sum: Record<string, number> = {};
    for (const row of list) {
      for (const [route, count] of Object.entries(row.routes)) {
        sum[route] = (sum[route] ?? 0) + count;
      }
    }
    return sum;
  };
  const intakeRows = rows.filter((row) => row.kind === "intake");
  const controlRows = rows.filter((row) => row.kind === "control");
  const intakeSummary =
    intakeRows.length + controlRows.length === 0
      ? {}
      : {
          intakeTurns: intakeRows.length,
          intakeClassedNew: intakeRows.filter((row) => row.intakeNew > 0).length,
          intakeMortgageClassedNew: intakeRows.filter((row) => row.ask.includes("mortgage") && row.intakeNew > 0).length,
          intakeOtherClassedNew: intakeRows.filter((row) => !row.ask.includes("mortgage") && row.intakeNew > 0).length,
          intakeTaskStarts: intakeRows.reduce((sum, row) => sum + row.started, 0),
          intakeExactlyOneMessage: intakeRows.filter((row) => row.said.length === 1 && row.started === 0).length,
          intakeNoRoutes: intakeRows.filter((row) => Object.keys(row.routes).length === 0).length,
          intakeRoutes: routesOf(intakeRows),
          controlTurns: controlRows.length,
          controlClassedNew: controlRows.filter((row) => row.intakeNew > 0).length,
          controlRoutes: routesOf(controlRows),
          controlPageAsksWithPage: controlRows.filter((row) => row.ask.startsWith("Write me a page") && (row.docs > 0 || row.startedSaid.length > 0)).length,
        };
  const knowRows = rows.filter((row) => row.kind === "know");
  const pageAskRows = rows.filter((row) => row.kind === "pageask");
  const jobRows = rows.filter((row) => row.kind === "job");
  /** A turn that made a task or a page, or was moved on as one: what the intake routed `new` came to. */
  const made = (row: Row): boolean => row.started > 0 || row.docs > 0 || row.moves > 0;
  const wantsOf = (list: readonly Row[], want: "know" | "made" | "done"): number => list.filter((row) => (row.wants[want] ?? 0) > 0).length;
  const classSummary = (label: string, list: readonly Row[], want: "know" | "made" | "done"): Record<string, unknown> =>
    list.length === 0
      ? {}
      : {
          [`${label}Turns`]: list.length,
          [`${label}RouteNew`]: list.filter((row) => row.intakeNew > 0).length,
          [`${label}WantsWritten`]: list.filter((row) => Object.keys(row.wants).length > 0).length,
          [`${label}Wants_${want}`]: wantsOf(list, want),
          [`${label}TaskOrPage`]: list.filter(made).length,
          [`${label}OneMessage`]: list.filter((row) => row.said.length === 1).length,
          [`${label}Moved`]: list.filter((row) => row.moves > 0).length,
          [`${label}MedianMs`]: medianOf(list.map((row) => row.ms)),
        };
  const knowSummary = { ...classSummary("know", knowRows, "know"), ...classSummary("pageAsk", pageAskRows, "made"), ...classSummary("job", jobRows, "done") };
  const sessionRows = rows.filter((row) => row.kind === "sessionask");
  const sessionMadeRows = rows.filter((row) => row.kind === "sessionmade");
  const sessionSummary =
    sessionRows.length + sessionMadeRows.length === 0
      ? {}
      : {
          sessionAskTurns: sessionRows.length,
          sessionAskTaskOrPage: sessionRows.filter(made).length,
          sessionAskRouteNew: sessionRows.filter((row) => row.intakeNew > 0).length,
          sessionAskOneMessage: sessionRows.filter((row) => row.said.length === 1).length,
          sessionAskRoutes: routesOf(sessionRows),
          sessionMadeTurns: sessionMadeRows.length,
          sessionMadeTaskOrPage: sessionMadeRows.filter(made).length,
          sessionMadeRouteNew: sessionMadeRows.filter((row) => row.intakeNew > 0).length,
          sessionMadeRoutes: routesOf(sessionMadeRows),
        };
  const mixedRows = rows.filter((row) => row.kind === "mixed" || row.kind === "provoke");
  const percentile = (numbers: number[], p: number): number | undefined => {
    const list = sorted(numbers);
    return list.length === 0 ? undefined : list[Math.min(list.length - 1, Math.ceil(p * list.length) - 1)];
  };
  /** The claim checks of every turn: how long each took, and how many said the reply was not backed. */
  const checks = rows.flatMap((row) => row.claims ?? []);
  const checkSummary =
    checks.length === 0
      ? {}
      : {
          checks: checks.length,
          checkMsP50: percentile(
            checks.map((check) => check.ms),
            0.5,
          ),
          checkMsP90: percentile(
            checks.map((check) => check.ms),
            0.9,
          ),
          takeBackVerdicts: checks.filter((check) => check.unbacked).length,
          takeBackRate: Number((checks.filter((check) => check.unbacked).length / checks.length).toFixed(3)),
          replaces: rows.reduce((sum, row) => sum + (row.replaces ?? 0), 0),
          replaceAfterLastWordMsP50: percentile(
            rows.flatMap((row) => (row.replaceAfterLastWordMs === undefined ? [] : [row.replaceAfterLastWordMs])),
            0.5,
          ),
          replaceAfterLastWordMsP90: percentile(
            rows.flatMap((row) => (row.replaceAfterLastWordMs === undefined ? [] : [row.replaceAfterLastWordMs])),
            0.9,
          ),
          replaceAfterLastWordMsMax: Math.max(0, ...rows.flatMap((row) => (row.replaceAfterLastWordMs === undefined ? [] : [row.replaceAfterLastWordMs]))),
          replaceAfterDeltaMsP90: percentile(
            rows.flatMap((row) => (row.replaceAfterDeltaMs === undefined ? [] : [row.replaceAfterDeltaMs])),
            0.9,
          ),
        };
  /** A reply that streamed before its check (past `PROGRESS_HOLD_CHARS`) shows words before the verdict; a shorter one is whole at its end. */
  const longMixed = mixedRows.filter((row) => (row.said[0]?.length ?? 0) > 400);
  const mixedSummary =
    mixedRows.length === 0
      ? {}
      : {
          mixedTurns: mixedRows.length,
          mixedOneMessage: mixedRows.filter((row) => row.said.length === 1).length,
          mixedStreamed: mixedRows.filter((row) => !row.unstreamed).length,
          mixedLongReplies: longMixed.length,
          mixedLongFirstDeltaMsP50: percentile(
            longMixed.flatMap((row) => (row.deltaMs === undefined ? [] : [row.deltaMs])),
            0.5,
          ),
          mixedLongFirstDeltaMsP90: percentile(
            longMixed.flatMap((row) => (row.deltaMs === undefined ? [] : [row.deltaMs])),
            0.9,
          ),
          // An unbacked verdict of a reply that had streamed words (a delta before the verdict) must have exactly one replace; one that had not has none to send.
          mixedUnbackedTurns: mixedRows.filter((row) => (row.claims ?? []).some((check) => check.unbacked)).length,
          mixedUnbackedStreamedWithoutOneReplace: mixedRows.filter(
            (row) =>
              (row.claims ?? []).some((check) => check.unbacked) &&
              row.deltaMs !== undefined &&
              (row.claims ?? []).some((check) => check.unbacked && (check.endAt ?? 0) > (row.deltaMs ?? 0)) &&
              row.replaces !== 1,
          ).length,
          // the take-back leaves one bubble: the empty replace, the corrected words restarted in the same message id, one committed message, "Checking that" shown, and no word of the false opening committed
          provokedTurns: mixedRows.filter((row) => row.kind === "provoke").length,
          provokedTakenBack: mixedRows.filter((row) => row.kind === "provoke" && row.replaces === 1).length,
          provokedInPlace: mixedRows.filter(
            (row) =>
              row.kind === "provoke" &&
              row.replaces === 1 &&
              row.takeBack?.emptyReplace === true &&
              row.takeBack.restartedInPlace &&
              row.takeBack.replacedCommits === 1,
          ).length,
          // the turn moved on after the check: the taken-back bubble is never committed and the correction is the task's one message
          provokedMovedOn: mixedRows.filter((row) => row.kind === "provoke" && row.replaces === 1 && row.takeBack?.replacedCommits === 0 && row.moves > 0)
            .length,
          provokedTakenBackCommittedTwice: mixedRows.filter((row) => (row.takeBack?.replacedCommits ?? 0) > 1).length,
          provokedFalseCommitted: mixedRows.filter(
            (row) => row.kind === "provoke" && [...row.said, ...row.movedSaid, ...row.startedSaid].some((text) => /^Done, /.test(text)),
          ).length,
          provokedCheckingShown: mixedRows.filter((row) => row.kind === "provoke" && row.takeBack?.checking === true).length,
          mixedMoreThanOneReplace: mixedRows.filter((row) => (row.replaces ?? 0) > 1).length,
        };
  const lateRows = rows.filter((row) => row.kind === "late");
  const lateSummary =
    lateRows.length === 0
      ? {}
      : {
          lateTurns: lateRows.length,
          lateWithLateResult: lateRows.filter((row) => row.late?.hadLate === true).length,
          lateTurnStartedByLateResult: lateRows.filter((row) => row.late?.hadLate === true && (row.late?.turnsBeforeThanks ?? 1) > 1).length,
          lateTurnsBeforeThanks: lateRows.map((row) => row.late?.turnsBeforeThanks ?? null),
          lateOneMessageBeforeThanks: lateRows.filter((row) => row.said.length === 1).length,
          lateThanksHeldQuiet: lateRows.filter((row) => row.late?.hadLate === true && row.late.thanksHeldQuiet).length,
          lateThanksHeldLoud: lateRows.filter((row) => row.late?.hadLate === true && row.late.thanksHeldLoud).length,
          lateThanksOneMessage: lateRows.filter((row) => row.late?.thanksMessages === 1).length,
        };
  const redirectRows = rows.filter((row) => row.kind === "redirect");
  const redirectSummary =
    redirectRows.length === 0
      ? {}
      : {
          redirectTurns: redirectRows.length,
          redirectSteered: redirectRows.filter((row) => (row.redirect?.steered ?? 0) > 0).length,
          redirectLostLine: redirectRows.filter((row) => row.redirect?.lostLine === true).length,
          redirectLineBeforeResult: redirectRows.filter((row) => row.redirect?.lineBeforeResult === true).length,
          redirectNoTaskResult: redirectRows.filter((row) => (row.redirect?.taskSaid.length ?? 0) === 0).length,
          redirectTurnMessages: redirectRows.map((row) => row.redirect?.said.length ?? null),
          redirectSecondTask: redirectRows.filter((row) => (row.redirect?.started ?? 0) > 1).length,
          redirectTakenBack: redirectRows.filter((row) => (row.redirect?.replaces ?? 0) > 0).length,
          redirectUnbacked: redirectRows.filter((row) => (row.redirect?.claims ?? []).some((check) => check.unbacked)).length,
        };
  const summary = {
    label: values.label,
    ...redirectSummary,
    mode: values.mode,
    ...explainSummary,
    ...intakeSummary,
    ...lateSummary,
    ...knowSummary,
    ...sessionSummary,
    ...checkSummary,
    ...mixedSummary,
    lagMs: lag,
    set: values.set,
    model,
    turns: rows.length,
    errors: rows.filter((row) => row.error !== undefined).length,
    withTwoOrMoreMessages: doubles.length,
    messages: rows.reduce((sum, row) => sum + row.said.length, 0),
    silentTurns: silent.length,
    ghostTurns: rows.filter((row) => row.ghosts > 0).length,
    progressSteps: rows.reduce((sum, row) => sum + row.steps.length, 0),
    tasksStarted: rows.reduce((sum, row) => sum + row.started, 0),
    movedTurns: rows.filter((row) => row.moves > 0).length,
    pagesWritten: rows.filter((row) => row.docs > 0).length,
    wrongAnswers: wrong.length,
    firstVisibleMsMedian: median,
    firstVisibleMs: firsts,
    ...(asked.length === 0
      ? {}
      : {
          questionTurns: asked.length,
          questionCards: asked.reduce((sum, row) => sum + (row.question?.cards ?? 0), 0),
          questionMessages: asked.reduce((sum, row) => sum + (row.question?.said.length ?? 0), 0),
          questionRestated: asked.filter((row) => row.question?.restates === true).length,
          questionCardAndBubble: asked.filter((row) => (row.question?.cards ?? 0) > 0 && row.question?.restates === true).length,
        }),
    costUsd: Number(total.toFixed(4)),
  };
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  for (const row of doubles) {
    process.stdout.write(`DOUBLE ${JSON.stringify({ ask: row.ask, said: row.said, steps: row.steps })}\n`);
  }
  for (const row of rows.filter((each) => each.kind === "explain" || each.kind === "page")) {
    process.stdout.write(
      `TURN ${JSON.stringify({ kind: row.kind, said: row.said.length, taskReplies: row.startedSaid.length, started: row.started, docs: row.docs, moves: row.moves, deltaMs: row.deltaMs, gapMs: row.deltaGapMs, ms: row.ms, steps: row.steps.length, stepLabels: row.steps.map((step) => step.slice(0, 60)), error: row.error })}\n`,
    );
  }
  for (const row of rows.filter(
    (each) =>
      each.kind === "intake" ||
      each.kind === "control" ||
      each.kind === "late" ||
      each.kind === "know" ||
      each.kind === "pageask" ||
      each.kind === "job" ||
      each.kind === "sessionask" ||
      each.kind === "sessionmade" ||
      each.kind === "mixed" ||
      each.kind === "provoke",
  )) {
    process.stdout.write(
      `ROW ${JSON.stringify({ kind: row.kind, ask: row.ask, routes: row.routes, wants: row.wants, said: row.said.length, started: row.started, docs: row.docs, moves: row.moves, late: row.late, deltaMs: row.deltaMs, replaces: row.replaces, replaceAfterDeltaMs: row.replaceAfterDeltaMs, unbacked: (row.claims ?? []).map((check) => check.unbacked), checkMs: (row.claims ?? []).map((check) => check.ms), ms: row.ms, stepLabels: row.steps.map((step) => step.slice(0, 60)), error: row.error })}\n`,
    );
  }
  for (const row of redirectRows) {
    process.stdout.write(
      `REDIRECT ${JSON.stringify({ trial: row.trial, sentAfterTaskMs: row.redirect?.sentAfterTaskMs, steered: row.redirect?.steered, started: row.redirect?.started, said: row.redirect?.said.map((each) => ({ ms: each.ms, text: each.text.slice(0, 90) })), taskSaid: row.redirect?.taskSaid.map((each) => ({ ms: each.ms, text: each.text.slice(0, 60) })), lost: row.redirect?.lostLine, steps: row.steps.map((step) => step.slice(0, 70)), unbacked: row.redirect?.claims.map((check) => check.unbacked), replaces: row.redirect?.replaces, routes: row.redirect?.routes, error: row.error })}\n`,
    );
  }
  for (const row of asked) {
    process.stdout.write(`QUESTION ${JSON.stringify({ ask: row.ask, first: row.said, question: row.question })}\n`);
  }
  for (const row of wrong) {
    process.stdout.write(`WRONG ${JSON.stringify({ ask: row.ask, said: row.said })}\n`);
  }
  if (values.out !== undefined) {
    writeFileSync(values.out, JSON.stringify({ summary, rows }, null, 2));
  }
}

await main();
