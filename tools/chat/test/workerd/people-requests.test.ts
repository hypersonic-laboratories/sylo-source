// The harness's steps with requests and questions, each against two real Sylos and on a connection of its own, as a command runs it (./people-rig.ts). A dev user's
// words in chat reach a scripted model, which runs the command they ask for.
import { afterEach, describe, expect, it, vi } from "vitest";
import { releaseClock } from "../../../../apps/edge/src/test-clock.ts";
import { testBuild } from "../../../../apps/edge/src/test-peers.ts";
import { PAGE } from "../../src/people-requests.ts";
import { model } from "./people-mocks.ts";
import { linkedPair, obeys, type Pair, runs, type Side } from "./people-rig.ts";

vi.mock("../../../../apps/edge/src/turn-host.ts", () => import("./people-mocks.ts"));

afterEach(() => {
  model.streamFn = undefined;
  releaseClock();
  vi.restoreAllMocks();
});

/** The short id a line of `requests` prints for the card whose words it shows. */
function idIn(lines: readonly string[], words: string): string {
  const [, id = ""] = lines.find((line) => line.includes(words))?.split(" ") ?? [];
  return id;
}

async function linked(): Promise<Pair> {
  model.streamFn = obeys();
  return await linkedPair();
}

const alertsOf = async (side: Side): Promise<number> => (await side.requests.facts(0)).filter(({ event }) => event === "peers.alert").length;

describe.skipIf(testBuild() === undefined)("the steps of requests between two people", { timeout: 60_000 }, () => {
  it("hands a Sylo each contact's pin and record once, and nothing the second time", async () => {
    const { a, b, close } = await linkedPair();
    expect(await a.requests.list("contacts")).toMatchObject([{ account: b.person.account, state: "ok" }]);
    expect(await b.requests.list("contacts")).toMatchObject([{ account: a.person.account, state: "ok" }]);
    expect(await a.requests.handOver()).toEqual([]);
    close();
  });

  it("sends a request by words said in chat, lists it on both sides, and accepts it onto the to-do list", async () => {
    const { a, b, close } = await linked();
    expect(await runs(a, "tell", ["Ben", "Could you hold my key?"])).toEqual([
      expect.stringMatching(/^sent \S{8}… request to Ben, \d{4}-\d\d-\d\d \d\d:\d\d: sent; "Could you hold my key\?"$/u),
    ]);
    const came = await runs(b, "requests");
    expect(came).toEqual([
      "opened 1 item that waited sealed",
      "1 card came, 0 cards sent",
      expect.stringMatching(/^came \S{8}… request from Ana, .*: open; "Could you hold my key\?"$/u),
    ]);
    const id = idIn(came, "hold my key");
    expect(await runs(b, "take", [id])).toEqual([expect.stringMatching(/: answered \(on it; the answer is sent\), made a to-do; /u)]);
    expect((await runs(b, "request", [id])).at(-1)).toMatch(/^on the to-do list as /u);
    expect((await runs(a, "requests")).at(-1)).toMatch(/^sent \S+ request to Ben, .*: answered \(on it\); "Could you hold my key\?"$/u);
    close();
  });

  it("answers a question in words, declines one, and takes one back", async () => {
    const { a, b, close } = await linked();
    await runs(a, "ask", ["Ben", "Is the gym open?"]);
    await runs(a, "ask", ["Ben", "Did the post come?"]);
    const sent = await runs(a, "tell", ["Ben", "Could you call the plumber?"]);
    const came = await runs(b, "requests");
    await runs(b, "answer", [idIn(came, "gym"), "It is open"]);
    expect(await runs(b, "decline", [idIn(came, "post")])).toEqual([expect.stringMatching(/: answered \(seen; the answer is sent\); "Did the post come\?"$/u)]);
    expect(await runs(a, "withdraw", [idIn(sent, "plumber")])).toEqual([expect.stringMatching(/: withdrawn; /u)]);
    const told = await runs(a, "requests");
    expect(told.find((line) => line.includes("gym"))).toMatch(/: answered \(in words, "It is open"\); /u);
    expect(told.find((line) => line.includes("post"))).toMatch(/: answered \(seen\); /u);
    expect((await runs(b, "requests")).find((line) => line.includes("withdrawn"))).toMatch(/: withdrawn; no words$/u);
    close();
  });

  it("mutes, unmutes, blocks and unblocks, and tells the Sylo each time", async () => {
    const { a, b, close } = await linked();
    const entry = [{ account: a.person.account }];
    expect(await runs(b, "mute", ["Ana"])).toEqual(["muted Ana: what they send comes and alerts nobody"]);
    expect(await b.requests.list("muted")).toMatchObject(entry);
    expect(await runs(b, "unmute", ["Ana"])).toEqual(["unmuted Ana"]);
    expect(await b.requests.list("muted")).toEqual([]);
    await b.person.block("Ana");
    expect(await b.requests.handOver()).toEqual(["contact records: 1 deleted", "told your Sylo: 1 gone, 1 blocked"]);
    expect(await b.requests.list("blocked")).toMatchObject(entry);
    // A phone's account, which no step sends to, is unblocked all the same
    vi.spyOn(b.person, "isTest").mockReturnValue(false);
    expect((await runs(b, "unblock", ["Ana"])).at(-1)).toBe("told your Sylo: 1 unblocked");
    expect([await b.requests.list("blocked"), await b.requests.list("contacts")]).toEqual([[], []]);
    close();
  });

  it("reports what came with its signed item, and prints none of the words it didn't write", async () => {
    const { a, b, people, close } = await linked();
    const words = "Only the two of us know";
    await a.requests.says(`please tell my contact Ben this, word for word: "${words}"`, { thread: "side-1", marker: words });
    await a.requests.gone();
    const lines = await runs(b, "requests");
    expect(lines.at(-1)).toMatch(/; 23 characters, none of this script's own test texts$/u);
    const id = idIn(lines, "23 characters");
    lines.push(...(await runs(b, "request", [id])), ...(await runs(b, "report", [id], "spam")));
    expect(lines.at(-1)).toBe("reported Ana (request, spam): 1 signed item sent, kept by the backend");
    expect(people.reports).toHaveLength(1);
    expect(lines.join("\n")).not.toContain(words);
    close();
  });

  it("says that a card asks first where the Sylo read a page before it sent", async () => {
    const made = await linked();
    model.streamFn = obeys((_text, does) => [{ commands: [`sylo web read --url ${PAGE}`] }, ...does]);
    const lines = await runs(made.a, "tell", ["Ben", "Could you lend me a tent?"]);
    expect(lines).toEqual([
      'a card asks first: "Could you lend me a tent?"',
      expect.stringMatching(/^answer it as bench-ana with pnpm chat --approve --card \S+, or --decline$/u),
    ]);
    expect(await alertsOf(made.b)).toBe(0);
    made.close();
  });

  it("refuses a card it doesn't hold, an answer it didn't get, and a contact it doesn't have", async () => {
    const { a, b, close } = await linked();
    await expect(runs(b, "take", ["nothing"])).rejects.toThrow("bench-ben holds no card nothing…");
    await expect(runs(a, "tell", ["Cy", "Hello"])).rejects.toThrow(/Cy/u);
    model.streamFn = obeys(() => [{ text: ["I would rather not."] }]);
    await expect(runs(a, "tell", ["Ben", "Hello"])).rejects.toThrow("bench-ana's Sylo answered in the chat with 19 characters and sent nothing");
    close();
  });
});
