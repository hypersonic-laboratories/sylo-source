// biome-ignore-all lint/security/noSecrets: the Korean words below are made-up asks for the tests, not secrets.
// Lab's `namesTasks`: every start of the person's own work is named for the work before it starts (`RunsHost.nameTask`), so no task starts titled with their message,
// without an emoji or with their message as its brief, whichever path started it: the conversation's own start, intake's, a turn moved to the background, a routine's.

import { syloCommandLine } from "@sylo/cli/catalog";
import type { NewRun, SyloContext } from "@sylo/cli/context";
import { fakeContext } from "@sylo/cli/testing";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, test } from "vitest";
import { type RunFrame, Runs, type RunsHost } from "./runs.ts";
import type { NamingAsk, WrittenName } from "./task-naming.ts";
import { memoryStore, scriptedModel } from "./testing.ts";

const SIGNAL = new AbortController().signal;
const NOW = Date.UTC(2026, 10, 12, 2, 3);
const PERSON = { ownersTurn: () => true, answering: () => 1, source: () => LEGACY_SOURCE };
const ROUTINE = { source: () => ({ app: "chat", by: "routine", routine: "r1" }) as unknown as typeof LEGACY_SOURCE };

type Namer = (ask: NamingAsk) => WrittenName | undefined;

function rig(namer: Namer | undefined) {
  const store = memoryStore();
  const frames: RunFrame[] = [];
  const asks: NamingAsk[] = [];
  const named: string[] = [];
  let ids = 0;
  const model = scriptedModel([{ text: ["Done."] }]);
  const host: RunsHost<SyloContext> = {
    transcript: store.transcript,
    runs: store.runs,
    mail: store.mail,
    checkpoints: store.checkpoints,
    reactions: store.reactions,
    model: () => model.streamFn,
    tool: (access) => ({ commandLine: syloCommandLine({ testActions: true }), ctx: fakeContext({ now: NOW, runs: access }).ctx }),
    send: (frame) => frames.push(frame),
    serialize: (task) => task(),
    changed: () => {},
    requeued: () => {},
    now: () => NOW,
    newId: () => `id${++ids}`,
    driveAt: () => {},
    ended: () => {},
    failed: () => {},
    ...(namer === undefined
      ? {}
      : {
          nameTask: async (ask: NamingAsk) => {
            asks.push(ask);
            return namer(ask);
          },
          taskNamed: (report: { readonly how: string }) => named.push(report.how),
        }),
  };
  return { runs: new Runs(host, {}), store, frames, asks, named };
}

let clients = 0;
async function chat(sylo: ReturnType<typeof rig>, lines: readonly (readonly ["person" | "sylo", string])[]): Promise<void> {
  for (const [from, text] of lines) {
    clients += 1;
    if (from === "person") {
      await sylo.store.transcript.admit({ from: "person", text, clientMessageId: `client-${clients}` }, NOW, undefined);
    } else {
      await sylo.store.transcript.commit({ from: "sylo", text, messageId: `m-${clients}` }, NOW);
    }
  }
}

/** Starts `request` from a turn of the person's whose words are `words`, and reads back what the task started as. */
async function started(sylo: ReturnType<typeof rig>, request: NewRun, words: readonly string[], starter: object = PERSON) {
  const view = await sylo.runs
    .conversation({ ...starter, said: async () => words } as Parameters<Runs<SyloContext>["conversation"]>[0])
    .start(request, SIGNAL, undefined);
  const record = await sylo.store.runs.get(view.id);
  const start = sylo.frames.find((frame) => frame.type === "run_start" && frame.runId === view.id) as
    | { readonly emoji?: string; readonly title: string }
    | undefined;
  return { id: view.id, title: record?.title, brief: record?.brief, emoji: start?.emoji, frameTitle: start?.title, already: view.already === true };
}

const FIXY_CHAT = [
  ["person", "Fixy, make a pricing table for the billing page"],
  ["sylo", "Fixy made the pricing table for the billing page: Starter $9, Pro $29, Team $79 a month."],
  ["person", "actually, make it euros instead of dollars."],
] as const;

const EUROS = "actually, make it euros instead of dollars.";

describe("a task the person's own turn starts is named for the work", () => {
  test("a correction during a coding session's work, started as a task, is titled for the work with a fitting emoji and a brief of its own", async () => {
    const sylo = rig((ask) =>
      ask.chat.some((line) => line.text.includes("pricing table"))
        ? { title: "Convert Fixy's pricing table to euros", emoji: "💶", brief: "Change the billing page's pricing table Fixy made from dollars to euros." }
        : undefined,
    );
    await chat(sylo, FIXY_CHAT);
    const moved = await started(sylo, { title: "actually, make it euros instead of dollars.", brief: EUROS }, [EUROS]);
    expect(moved.title).toBe("Convert Fixy's pricing table to euros");
    expect(moved.frameTitle).toBe("Convert Fixy's pricing table to euros");
    expect(moved.emoji).toBe("💶");
    expect(moved.brief).toBe("Change the billing page's pricing table Fixy made from dollars to euros.");
    // The namer read the chat, the session's work among it.
    expect(sylo.asks[0]?.chat.map((line) => line.from)).toEqual(["person", "sylo", "person"]);
    expect(sylo.asks[0]?.words).toEqual([EUROS]);
  });

  test("a bare Ok after a proposal is named from the proposal", async () => {
    const sylo = rig(() => ({
      title: "Bike tune-up shops in Oakland",
      emoji: "🚲",
      brief: "Find bike repair shops in Oakland open this weekend for a tune-up, with prices.",
    }));
    await chat(sylo, [
      ["sylo", "Want me to find bike shops in Oakland open this weekend for a tune-up?"],
      ["person", "Ok"],
    ]);
    const ok = await started(sylo, { title: "Ok", brief: "Ok" }, ["Ok"]);
    expect(ok).toMatchObject({ title: "Bike tune-up shops in Oakland", emoji: "🚲" });
    expect(ok.brief).not.toBe("Ok");
  });

  test("a Korean confirmation and a Korean ask are named in Korean, never with their message", async () => {
    const sylo = rig((ask) =>
      ask.words[0] === "응"
        ? { title: "런던 리스본 항공권 감시", emoji: "✈️", brief: "런던에서 리스본 가는 왕복 항공권이 200유로 아래로 내려가면 알려준다." }
        : { title: "SFO 서울 직항 가격", emoji: "✈️", brief: "내일 오전 샌프란시스코에서 서울 가는 직항 항공권 가격을 찾아 비교한다." },
    );
    await chat(sylo, [
      ["sylo", "런던-리스본 항공권을 지켜보다가 200유로 아래로 떨어지면 알려드릴까요?"],
      ["person", "응"],
    ]);
    const yes = await started(sylo, { title: "응", brief: "응" }, ["응"]);
    expect(yes).toMatchObject({ title: "런던 리스본 항공권 감시", emoji: "✈️" });
    const korean = "내일 오전에 샌프란시스코에서 서울 가는 직항 항공권 가격 알아봐줘";
    const flights = await started(sylo, { title: korean, brief: korean, emoji: "✈️" }, [korean], { ...PERSON, answering: () => 2 });
    expect(flights.title).toBe("SFO 서울 직항 가격");
    expect(flights.brief).not.toBe(korean);
  });

  test("a namer that answers nothing, or copies the message, leaves a fallback that is never their message and always has an emoji", async () => {
    for (const namer of [() => undefined, () => ({ title: "Actually, make it euros instead of dollars", emoji: "", brief: EUROS })] satisfies Namer[]) {
      const sylo = rig(namer);
      await chat(sylo, FIXY_CHAT);
      const task = await started(sylo, { title: "Actually, make it euros instead of dollars", brief: EUROS }, [EUROS]);
      expect(task.title).not.toMatch(/euros instead of dollars/iu);
      expect(task.emoji).toBeTruthy();
      expect(task.brief).not.toBe(EUROS);
      expect(task.brief).toContain(EUROS);
      expect(sylo.named).toEqual(["fallback"]);
    }
  });

  test("what the start gave that names its work stands where the namer gives no better", async () => {
    const sylo = rig(() => ({ emoji: "🎧" }));
    await chat(sylo, [["person", "Compare noise-cancelling headphones under $300 and tell me the best three"]]);
    const task = await started(
      sylo,
      { title: "Best headphones under $300", brief: "Compare noise-cancelling headphones under $300 across reviews and pick three." },
      ["Compare noise-cancelling headphones under $300 and tell me the best three"],
    );
    expect(task).toMatchObject({
      title: "Best headphones under $300",
      emoji: "🎧",
      brief: "Compare noise-cancelling headphones under $300 across reviews and pick three.",
    });
  });

  test("a start of the same message again is found by what it gave, though the first was renamed", async () => {
    const sylo = rig(() => ({ title: "Convert Fixy's pricing table to euros", emoji: "💶", brief: "Change Fixy's pricing table from dollars to euros." }));
    await chat(sylo, FIXY_CHAT);
    const first = await started(sylo, { title: "Euros instead of dollars", brief: EUROS }, [EUROS]);
    const second = await started(sylo, { title: "Euros instead of dollars", brief: EUROS }, [EUROS]);
    expect(second.already).toBe(true);
    expect(second.id).toBe(first.id);
  });

  test("a start's page line stays at the end of the brief the namer wrote", async () => {
    const sylo = rig(() => ({ title: "Book Lume table for Friday", emoji: "🍽️", brief: "Book a table for 2 at Lume on Friday at 8pm on their site." }));
    await chat(sylo, [["person", "Ok"]]);
    const task = await started(sylo, { title: "Ok", brief: "Ok\n\nStart on this page: https://lume.example.com/book", browser: true }, ["Ok"]);
    expect(task.brief).toBe("Book a table for 2 at Lume on Friday at 8pm on their site.\n\nStart on this page: https://lume.example.com/book");
  });

  test("a steer of a running task names nothing and starts nothing", async () => {
    const sylo = rig(() => ({ title: "Convert Fixy's pricing table to euros", emoji: "💶", brief: "Change Fixy's pricing table from dollars to euros." }));
    await chat(sylo, FIXY_CHAT);
    const task = await started(sylo, { title: "Euros instead of dollars", brief: EUROS }, [EUROS]);
    const asked = sylo.asks.length;
    await sylo.runs.conversation({ ...PERSON, said: async () => ["use GBP too"] }).steer(task.id, "use GBP too", SIGNAL);
    expect(sylo.asks.length).toBe(asked);
    expect((await sylo.store.runs.get(task.id))?.title).toBe("Convert Fixy's pricing table to euros");
    expect(sylo.frames.filter((frame) => frame.type === "run_start")).toHaveLength(1);
  });

  test("a routine's start keeps its own title and brief and gets an emoji that fits it, read from the start alone", async () => {
    const sylo = rig((ask) =>
      ask.chat.length === 0 && ask.words.length === 0 ? { title: "Ignored", emoji: "📰", brief: "Ignored brief for the routine." } : undefined,
    );
    const task = await started(sylo, { title: "Morning news", brief: "Read the morning's top stories and tell me the three that matter." }, [], ROUTINE);
    expect(task).toMatchObject({ title: "Morning news", emoji: "📰", brief: "Read the morning's top stories and tell me the three that matter." });
  });

  test("a Hub app's start is the app's: named by it and never here, so no call is booked to the person for it", async () => {
    const sylo = rig(() => ({ title: "Ignored", emoji: "📰", brief: "Ignored brief for the app." }));
    const app = { source: () => ({ app: "a-weather1", by: "app" }) as unknown as typeof LEGACY_SOURCE };
    const task = await started(sylo, { title: "Weather check", brief: "Check the weather for the week." }, [], app);
    expect(task).toMatchObject({ title: "Weather check", brief: "Check the weather for the week." });
    expect(sylo.asks).toEqual([]);
  });

  test("a mode that names no tasks starts as it did", async () => {
    const sylo = rig(undefined);
    await chat(sylo, FIXY_CHAT);
    const task = await started(sylo, { title: "Actually, make it euros instead of dollars", brief: EUROS }, [EUROS]);
    expect(task.title).toBe("Actually, make it euros instead of dollars");
    expect(task.emoji).toBeUndefined();
  });
});

describe("a start the turn's own model made keeps the brief it wrote", () => {
  const Resume = "I accidentally stopped that. You can resume";
  const Own = "Resume the stopped task: trace the Anthropic charge in Jack's Wise account in his Chrome, total what was charged, and cancel the plan.";
  const french = () => ({
    title: "Resume Anthropic charge trace",
    emoji: "💳",
    brief: "Reprendre la tâche interrompue : retrouver dans le compte Wise l'origine du prélèvement Anthropic, puis annuler l'abonnement.",
  });

  test("an English thread's task starts with the model's English brief, whatever the namer wrote for it; the namer still titles it", async () => {
    const sylo = rig(french);
    await chat(sylo, [
      ["person", "Find where we're being charged for this and stop it, you can use my wise logged into chrome"],
      ["sylo", 'Stopped "Trace and cancel Anthropic charge", as you asked.'],
      ["person", Resume],
    ]);
    const task = await started(sylo, { title: "Resume Wise charge trace", brief: Own, emoji: "💳", browser: true }, [Resume]);
    expect(task.brief).toBe(Own);
    expect(task.title).toBe("Resume Anthropic charge trace");
  });

  test("their words as the brief are still named by the namer", async () => {
    const sylo = rig(() => ({
      title: "Resume Anthropic charge trace",
      emoji: "💳",
      brief: "Resume tracing the Anthropic charge in Wise and cancel the plan.",
    }));
    await chat(sylo, [["person", Resume]]);
    const task = await started(sylo, { title: Resume, brief: Resume }, [Resume]);
    expect(task.brief).toBe("Resume tracing the Anthropic charge in Wise and cancel the plan.");
  });
});
