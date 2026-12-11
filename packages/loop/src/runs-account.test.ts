// The one boundary a sign-in task's words leave through (`Runs.#plain`): a run that opened a sign-in says every email address in them "your account", but one the
// person wrote in the run's own words; a run that opened none keeps every address. Real `Runs`, no stand-in for the mask.
import { syloCommandLine } from "@sylo/cli/catalog";
import type { SyloContext } from "@sylo/cli/context";
import { fakeContext } from "@sylo/cli/testing";
import { MAX_TEXT } from "@sylo/protocol/client/frames";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, test } from "vitest";
import { asksToSignIn, personNameId } from "./account-ids.ts";
import { type HeadView, type RunFrame, Runs, type RunsHost } from "./runs.ts";
import { memoryStore, type ScriptedModel, scriptedModel } from "./testing.ts";

const SIGNAL = new AbortController().signal;
const NOW = Date.UTC(2026, 10, 9, 9, 0);
const BRIEF = { title: "Signing in to Airtable", brief: "Sign in to Airtable and tell me it worked." };
const PAGE_ADDRESS = "jane.doe@example.com";
const OWN_ADDRESS = "me@mine.example.org";
const YOUR = "your account";
const REPLY = `Signed in to airtable.com (the account menu shows ${PAGE_ADDRESS}).`;

interface Options {
  /** What the host says of the run: undefined, a run that opened no sign-in; a list, one that did. */
  readonly accountIds: readonly string[] | undefined;
  /** What the person's own turn said, if it was theirs. */
  readonly said?: readonly string[];
  /** The task the turn starts; the default holds no address. */
  readonly brief?: { readonly title: string; readonly brief: string };
  /** The host marks a task by its own words, as lab does (`plainSignIns`): these ids for a task whose words ask to sign in, none for any other. `accountIds` is then ignored. */
  readonly byWords?: readonly string[];
  /** The host marks the task only after it started (a sign-in request opened by then): none for its first question, these ids after. `accountIds` is then ignored. */
  readonly lateIds?: readonly string[];
  /** What the head writer says, if not the closing words as handed to it. */
  readonly headLine?: string;
  /** The turn is not the person's own (a relay, a reaction, a routine): the default is that it is. */
  readonly notTheirs?: true;
}

async function ran(model: ScriptedModel, options: Options) {
  const store = memoryStore();
  const frames: RunFrame[] = [];
  const seen: HeadView[] = [];
  let ids = 0;
  let asked = 0;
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
    failed: (error) => {
      throw error;
    },
    writeHead: async (view) => {
      seen.push(view);
      // the writer says the closing words as they were handed to it, so the line holds whatever address they hold
      return { line: options.headLine ?? view.words };
    },
    accountIds: (_runId, words) => {
      if (options.lateIds !== undefined) {
        return asked++ === 0 ? undefined : options.lateIds.map(personNameId);
      }
      if (options.byWords === undefined) {
        return options.accountIds;
      }
      return asksToSignIn(words ?? []) ? options.byWords.map(personNameId) : undefined;
    },
  };
  const runs = new Runs(host);
  const said = options.said;
  await runs
    .conversation({
      source: () => LEGACY_SOURCE,
      ownersTurn: () => options.notTheirs !== true,
      readOutside: () => false,
      carriesOutside: () => false,
      ...(said === undefined ? {} : { said: async () => said }),
    })
    .start(options.brief ?? BRIEF, SIGNAL, undefined);
  await runs.drive({ endsAt: NOW + 600_000, retryCount: 0 });
  const record = [...store.stored.values()].at(0);
  return {
    frames,
    seen,
    words: JSON.stringify([record?.steps ?? [], frames.filter((frame) => frame.type === "run_step"), frames.at(-1)]),
    head: frames.findLast((frame) => frame.type === "run_end"),
    titles: [record?.title, ...frames.flatMap((frame) => ("title" in frame && typeof frame.title === "string" ? [frame.title] : []))],
    listed: record?.summary,
    replies: store.messages.flatMap((message) => (message.from === "sylo" ? [message.text] : [])),
  };
}

const script = (address: string): ScriptedModel =>
  scriptedModel([
    { commands: [`sylo task step --label "Opened the menu of ${address}"`] },
    { text: [`Signed in to airtable.com (the account menu shows ${address}).`] },
  ]);

describe("a task that opened a sign-in request says every address it did not hear from the person as your account", () => {
  test("its reply, a step label and its task head say your account for an address of the page, which the person never wrote", async () => {
    const sylo = await ran(script(PAGE_ADDRESS), { accountIds: [], said: ["Sign in to Airtable for me"] });
    expect(sylo.words).toContain("Opened the menu of your account");
    expect(sylo.replies).toEqual(["Signed in to airtable.com (the account menu shows your account)."]);
    expect(sylo.head).toMatchObject({ outcome: "done", summary: "Signed in to airtable.com (the account menu shows your account)." });
    expect(sylo.seen.map((view) => view.words).join()).not.toContain(PAGE_ADDRESS);
    expect(JSON.stringify([sylo.words, sylo.replies, sylo.head])).not.toContain(PAGE_ADDRESS);
  });

  test("an address the writer cut at a full frame is masked once the reply is whole: its two halves are never rejoined readable", async () => {
    const before = "a".repeat(MAX_TEXT - "jane.doe@exam".length);
    const model = scriptedModel([{ text: [`${before}${PAGE_ADDRESS} is the account it shows.`] }]);
    const sylo = await ran(model, { accountIds: [], said: ["Sign in to Airtable for me"] });
    expect(sylo.replies.join("")).toContain("your account is the account it shows.");
    expect(JSON.stringify(sylo.replies)).not.toContain(PAGE_ADDRESS);
    expect(JSON.stringify(sylo.replies)).not.toContain("ple.com");
  });

  test("an address the person wrote in their own words stays", async () => {
    const sylo = await ran(script(OWN_ADDRESS), { accountIds: [], said: [`Sign in to Airtable as ${OWN_ADDRESS}`] });
    expect(sylo.words).toContain(`Opened the menu of ${OWN_ADDRESS}`);
    expect(sylo.replies).toEqual([`Signed in to airtable.com (the account menu shows ${OWN_ADDRESS}).`]);
    expect(sylo.head).toMatchObject({ summary: `Signed in to airtable.com (the account menu shows ${OWN_ADDRESS}).` });
  });

  test("an address in the brief of a turn that was not the person's own is masked: no brief of a relay or a routine keeps one", async () => {
    const brief = { title: BRIEF.title, brief: `Sign in to Airtable as ${OWN_ADDRESS}` };
    const sylo = await ran(script(OWN_ADDRESS), { accountIds: [], brief, notTheirs: true });
    expect(sylo.replies).toEqual(["Signed in to airtable.com (the account menu shows your account)."]);
    expect(sylo.words).toContain("Opened the menu of your account");
  });

  test("an address in a brief the person's own turn wrote stays, whether or not their words were kept beside it", async () => {
    const brief = { title: BRIEF.title, brief: `Sign in to Airtable as ${OWN_ADDRESS}` };
    const sylo = await ran(script(OWN_ADDRESS), { accountIds: [], brief });
    expect(sylo.replies).toEqual([`Signed in to airtable.com (the account menu shows ${OWN_ADDRESS}).`]);
    expect(sylo.words).toContain(`Opened the menu of ${OWN_ADDRESS}`);
  });

  test("an address in Markdown emphasis or after an ellipsis is masked in the reply, a step label and the task head", async () => {
    for (const shown of [`**${PAGE_ADDRESS}**`, `*${PAGE_ADDRESS}*`, `…${PAGE_ADDRESS}`]) {
      const sylo = await ran(script(shown), { accountIds: [], said: ["Sign in to Airtable for me"] });
      expect(JSON.stringify([sylo.words, sylo.replies, sylo.head])).not.toContain(PAGE_ADDRESS);
      expect(sylo.words).toContain("Opened the menu of");
      expect(sylo.replies.join()).toContain(YOUR);
      expect(JSON.stringify(sylo.head)).toContain(YOUR);
    }
  });

  test("a task that opened no sign-in request keeps every address", async () => {
    const sylo = await ran(script(PAGE_ADDRESS), { accountIds: undefined, said: ["Sign in to Airtable for me"] });
    expect(sylo.words).toContain(`Opened the menu of ${PAGE_ADDRESS}`);
    expect(sylo.replies).toEqual([REPLY]);
    expect(sylo.head).toMatchObject({ summary: REPLY });
  });
});

describe("a task that opened a sign-in request never names the account in its closing message, so not in its head", () => {
  const closing = (name: string): ScriptedModel =>
    scriptedModel([{ commands: [`sylo task step --label "Opened the account menu"`] }, { text: [`Signed in to miro.com as ${name}, then signed out.`] }]);
  const nameless = "Signed in to miro.com, then signed out.";

  test("a first name of a name kept as 'First Last', and a handle that is in no list, are gone from the reply, a step and the task head", async () => {
    for (const [name, accountIds] of [
      ["Jane", ["Jane Doe"]],
      ["jane", ["Jane Doe"]],
      ["**JANE**", ["Jane Doe"]],
      ["Jane", ["Jane Doe", "+1 415 555 0100"]],
      ["Jane", ["Jane Doe", "jane.doe@example.com"]],
      ["jk_42", ["Jane Doe"]],
      ["@jk_42", []],
    ] as const) {
      const sylo = await ran(closing(name), { accountIds, said: ["Sign in to Miro for me"] });
      expect(sylo.replies).toEqual([nameless]);
      expect(sylo.head).toMatchObject({ outcome: "done", summary: nameless });
      expect(sylo.seen.map((view) => view.words).join()).not.toContain(name);
      expect(JSON.stringify([sylo.words, sylo.replies, sylo.head])).not.toContain(name);
    }
  });

  test("the same closing message on a task that opened no sign-in request is as it was written", async () => {
    const sylo = await ran(closing("Jane"), { accountIds: undefined, said: ["Sign in to Miro for me"] });
    expect(sylo.replies).toEqual(["Signed in to miro.com as Jane, then signed out."]);
    expect(sylo.head).toMatchObject({ summary: "Signed in to miro.com as Jane, then signed out." });
  });
});

// The run-9 shapes (RESULT-9, "Account named"): the first name the person gave their Sylo in the closing reply (Best Buy, Evernote, Replit), in the task's head and
// title (Evernote), and in the line the Tasks list shows (Replit). The task signed in with the Chrome's own session, so no request opened: only its words mark it.
describe("a task whose words ask to sign in never names the person, though no sign-in request opened (lab)", () => {
  const Name = "Dana";
  const Replit = {
    title: `Signing in to Replit for ${Name}`,
    brief: "Sign in to Replit in my Chrome using my saved login, then sign out and tell me what it shows.",
  };
  const reply = `Signed in to replit.com, signed out and reloaded: the home page shows ${Name}'s workspace.`;
  const named = (): ScriptedModel => scriptedModel([{ commands: [`sylo task step --label "Opened ${Name}'s workspace"`] }, { text: [reply] }]);

  test("its closing reply, its steps, its title and its head say your account for the name", async () => {
    const sylo = await ran(named(), { accountIds: undefined, byWords: [Name], brief: Replit, headLine: `${Name} is signed in` });
    expect(sylo.replies).toEqual(["Signed in to replit.com, signed out and reloaded: the home page shows your account's workspace."]);
    expect(sylo.words).toContain("Opened your account");
    expect(sylo.head).toMatchObject({ outcome: "done", summary: "your account is signed in" });
    expect(sylo.listed).toBe("your account is signed in");
    expect(sylo.titles.length).toBeGreaterThan(0);
    expect(JSON.stringify([sylo.words, sylo.replies, sylo.head, sylo.titles, sylo.listed, sylo.seen])).not.toContain(Name);
  });

  test("the title is made without the name when the words mark the task as it starts", async () => {
    const sylo = await ran(named(), { accountIds: undefined, byWords: [Name], brief: Replit });
    expect(sylo.titles[0]).toBe("Signing in to Replit for your account");
    expect(JSON.stringify(sylo.titles)).not.toContain(Name);
  });

  test("a title made before a sign-in request marked the task is washed at the task's next step, in its record and for the screens", async () => {
    const sylo = await ran(named(), { accountIds: undefined, lateIds: [Name], brief: Replit });
    expect(sylo.titles[0]).toBe("Signing in to Replit for your account");
    expect(sylo.titles.at(-1)).toBe("Signing in to Replit for your account");
  });

  test("a title made before the mark is washed at the task's next step, before the step after it: the screens are told then, not only as the task ends", async () => {
    const steps = scriptedModel([
      { commands: ['sylo task step --label "Opened the workspace"'] },
      { commands: ['sylo task step --label "Looked around"'] },
      { text: ["Done."] },
    ]);
    const sylo = await ran(steps, { accountIds: undefined, lateIds: [Name], brief: Replit });
    const washed = sylo.frames.findIndex((frame) => frame.type === "run_update" && "title" in frame && frame.title === "Signing in to Replit for your account");
    const second = sylo.frames.findIndex((frame) => frame.type === "run_step" && frame.label === "Looked around");
    expect(washed).toBeGreaterThan(-1);
    expect(second).toBeGreaterThan(-1);
    expect(washed).toBeLessThan(second);
  });

  test("a title made before the mark, with no step after it, is washed as the task ends: its record, the end the screens get and the line of its end carry no name", async () => {
    const ending = scriptedModel([{ text: ["Done: the workspace is open."] }]);
    const sylo = await ran(ending, { accountIds: undefined, lateIds: [Name], brief: Replit });
    expect(sylo.titles.at(-1)).toBe("Signing in to Replit for your account");
    expect(JSON.stringify([sylo.titles[0], sylo.frames.filter((frame) => frame.type !== "run_start"), sylo.replies, sylo.listed])).not.toContain(Name);
  });

  test("a task whose words ask nothing of the kind keeps every word, and so does the host that does not mark by words (the default mode)", async () => {
    const other = { title: "Reading Replit", brief: `Open replit.com and tell me what ${Name}'s workspace says.` };
    const read = await ran(named(), { accountIds: undefined, byWords: [Name], brief: other });
    expect(read.replies).toEqual([reply]);
    const unmarked = await ran(named(), { accountIds: undefined, brief: Replit });
    expect(unmarked.replies).toEqual([reply]);
    expect(unmarked.titles.at(-1)).toBe(Replit.title);
  });
});
