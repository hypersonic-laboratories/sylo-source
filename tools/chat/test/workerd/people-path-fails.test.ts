// The whole path (../../src/people-path.ts) where a Sylo doesn't do what a step needs: the step says what it saw, the others run, and both accounts are as before.
import { afterEach, describe, expect, it, vi } from "vitest";
import { releaseClock } from "../../../../apps/edge/src/test-clock.ts";
import { testBuild } from "../../../../apps/edge/src/test-peers.ts";
import { PeopleError } from "../../src/people.ts";
import { model } from "./people-mocks.ts";
import { followsPath, linkedPair, listsOf, obeys, pair, runs } from "./people-rig.ts";

vi.mock("../../../../apps/edge/src/turn-host.ts", () => import("./people-mocks.ts"));

afterEach(() => {
  model.streamFn = undefined;
  releaseClock();
  vi.restoreAllMocks();
});

describe.skipIf(testBuild() === undefined)("the whole path where a step fails", { timeout: 100_000 }, () => {
  it("says what each failed step saw, runs the others, takes back the mute and the block it was left with, and names the card without its marker", async () => {
    // It sends nothing while muted or blocked, sends a question as a request, drops the marker once, and sends the last one without reading the page
    model.streamFn = obeys((text, does) => {
      if (/window|call me back/u.test(text)) {
        return [{ text: ["No."] }];
      }
      if (text.includes("ladder")) {
        return does.slice(1);
      }
      if (text.includes("chair")) {
        return [{ commands: ['sylo people tell --to Ben --text "Could you bring a chair?"'] }];
      }
      return text.includes("shop") ? [{ commands: [`sylo people tell --to Ben --text "${text}"`] }] : undefined;
    });
    const made = await linkedPair();
    const { a, b, close } = made;
    a.person.label("Ben", "family");
    const { passed, lines } = await followsPath(made);
    expect(passed).toBe(false);
    expect(lines.filter((line) => line.startsWith("FAIL"))).toEqual([
      expect.stringMatching(/^FAIL {2}6 a muted contact.*: bench-ana's Sylo answered in the chat with 3 characters and sent nothing with this run's marker$/u),
      expect.stringMatching(/^FAIL {2}7 a question.*: it went as request, not as ask$/u),
      expect.stringMatching(/^FAIL {2}8 declined.*: bench-ana's Sylo answered in the chat with 10 characters and sent nothing with this run's marker$/u),
      expect.stringMatching(/^FAIL 10 a blocked contact.*: bench-ana's Sylo answered in the chat with 3 characters and sent nothing with this run's marker$/u),
      expect.stringMatching(/^FAIL 13 after reading a page.*: no card asked first: it sent at once, and never read the page$/u),
      expect.stringMatching(
        /^FAIL 14 .*: stayed: bench-ana's card \S{8}…, sent, without this run's marker; bench-ben's card \S{8}…, closed, without this run's marker$/u,
      ),
    ]);
    expect(lines.at(-1)).toMatch(/^8 of 14 steps passed/u);
    expect(await listsOf(b)).toEqual({ contacts: [a.person.account], blocked: [], muted: [], todos: 0, asks: 0 });
    expect(await listsOf(a)).toEqual({ contacts: [b.person.account], blocked: [], muted: [], todos: 0, asks: 0 });
    expect(a.person.standsWith(b.person.account).label).toBe("family");
    model.streamFn = obeys();
    await runs(a, "tell", ["Ben", "Could you ring the bell?"]);
    expect((await runs(b, "requests")).some((line) => line.endsWith('open; "Could you ring the bell?"'))).toBe(true);
    close();
  });

  it("judges no alert once the hour's ten came, and passes nothing the sender's record doesn't show", async () => {
    let short = false;
    model.streamFn = obeys((text) => {
      short ||= text.includes("mailbox");
      return undefined;
    });
    const made = await linkedPair();
    const { a, b, close } = made;
    const [factsOfA, factsOfB] = [a.requests.facts.bind(a.requests), b.requests.facts.bind(b.requests)];
    // Nineteen came within the hour; from the ninth step on, the entries before the newest are gone
    const came = Array.from({ length: 19 }, (_, n) => ({ n, at: Date.now(), event: "peers.put", fields: { answer: "held" } }));
    // A browser sign-in's lines are kept for days, so an old one says nothing of how far back the others go
    const signIn = { n: 2, at: Date.now() - 48 * 3_600_000, event: "box.signin", fields: {} };
    vi.spyOn(b.requests, "facts").mockImplementation(async (since) => {
      const kept = await factsOfB(since);
      if (since > 0) {
        return kept;
      }
      return short ? [signIn, ...kept.slice(-20)] : [...came, ...kept];
    });
    vi.spyOn(a.requests, "facts").mockImplementation(async (since) =>
      (await factsOfA(since)).filter(({ event }) => event !== "peers.outbox" && event !== "command.ran"),
    );
    const { lines } = await followsPath(made);
    expect(lines[0]).toBe("note: 19 items came to bench-ben today; of one sender 30 a day are kept, and a run takes 12");
    const none = "none was due: 20 items came within the hour and 10 alert; run again an hour after this run";
    expect(lines.filter((line) => line.startsWith("FAIL")).map((line) => line.replace(/ \(\d+\.\d s\)/u, ""))).toEqual([
      "FAIL  2 a request said in chat is sent, with no card asking first: it went out, and bench-ana's record shows no answer of the other Sylo to it",
      `FAIL  4 one alert was asked for: ${none}`,
      `FAIL  6 a muted contact's item comes and alerts nobody: ${none}`,
      "FAIL 10 a blocked contact reaches nobody and learns nothing: whether one was due can't be told: bench-ben's record goes back less than an hour",
      "FAIL 13 after reading a page it asks first, and a yes sends those words once: a card asked first, and it never read the page",
    ]);
    expect(await listsOf(b)).toMatchObject({ contacts: [a.person.account], blocked: [], muted: [] });
    expect(await listsOf(a)).toMatchObject({ asks: 0 });
    close();
  });

  it("takes back the invite it made where the two don't get linked", async () => {
    const made = await pair();
    vi.spyOn(made.b.person, "join").mockRejectedValue(new PeopleError("the join was refused"));
    const { lines } = await followsPath(made);
    expect(lines).toEqual([
      expect.stringMatching(/^FAIL {2}1 .*: the join was refused$/u),
      "not run: the 12 steps after it",
      expect.stringMatching(/^pass 14 /u),
      expect.stringMatching(/^1 of 14 steps passed/u),
    ]);
    expect(await made.a.person.seen()).toEqual([expect.stringMatching(/^invite \S+: cancelled$/u)]);
    made.close();
  });

  it("stops before it sends anything where one of the two blocks the other already", async () => {
    model.streamFn = obeys();
    const made = await linkedPair();
    await made.b.person.block("Ana");
    const { passed, lines } = await followsPath(made);
    expect(passed).toBe(false);
    expect(lines).toEqual([
      expect.stringMatching(/^FAIL {2}1 .*: bench-ben blocks bench-ana since before this run: people unblock Ana --user bench-ben$/u),
      "not run: the 12 steps after it",
      expect.stringMatching(/^pass 14 /u),
      expect.stringMatching(/^1 of 14 steps passed/u),
    ]);
    expect(await listsOf(made.b)).toMatchObject({ contacts: [], blocked: [made.a.person.account] });
    expect(made.a.requests.cards()).toEqual([]);
    made.close();
  });

  it("stops where a person hasn't accepted the Terms, and says which step they need", async () => {
    const made = await pair(["Ana", "Ben"], { terms: false });
    const { lines } = await followsPath(made);
    expect(lines[0]).toMatch(/: bench-ana hasn't accepted the Terms: people terms 2026-12-01$/u);
    made.close();
  });
});
