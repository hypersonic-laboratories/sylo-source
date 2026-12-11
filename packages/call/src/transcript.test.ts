import { describe, expect, test } from "vitest";
import { triggerMessage } from "./lines.ts";
import { type CallLine, ClauseSplitter, diffTranscript, type HistoryMessage, historyMessage } from "./transcript.ts";

const OPENING = "Hi, this is Sylo, an AI calling for Carla. This call is recorded and transcribed.";

let id = 0;
function line(speaker: CallLine["speaker"], text: string, kind: CallLine["kind"] = "said", final = true): CallLine {
  id += 1;
  return { id, speaker, kind, text, at: id * 1000, final };
}
const user = (text: string): HistoryMessage => ({ role: "user", text });
const assistant = (text: string): HistoryMessage => ({ role: "assistant", text });
const system = (text: string): HistoryMessage => ({ role: "system", text });

describe("the transcript differ", () => {
  test("adds the callee's new lines after what we hold", () => {
    id = 0;
    const ours = [line("sylo", OPENING), line("them", "Hello, Luigi's.")];
    const history = [system("You are a helpful agent."), assistant(OPENING), user("Hello, Luigi's."), user("How can I help?")];
    const diff = diffTranscript(ours, history, { at: 9000 });
    expect(diff.added).toEqual([{ id: 3, speaker: "them", kind: "said", text: "How can I help?", at: 9000, final: true }]);
    expect(diff.revised).toEqual([]);
    expect(diff.unsaid).toEqual([]);
    expect(diff.lines.map((each) => each.text)).toEqual([OPENING, "Hello, Luigi's.", "How can I help?"]);
  });

  test("changes nothing when both hold the same words, whatever the punctuation and case", () => {
    id = 0;
    const ours = [line("sylo", OPENING), line("them", "hello luigis"), line("sylo", "I'd like a table for two, please.")];
    const history = [assistant(OPENING), user("Hello, Luigi's."), assistant("I'd like a table for two please")];
    const diff = diffTranscript(ours, history, { at: 0 });
    expect(diff).toMatchObject({ added: [], unsaid: [] });
    // The callee's words are the line's: a different spelling of the same words is kept as ours.
    expect(diff.revised).toEqual([]);
  });

  test("keeps the line's version of a line the callee cut short (a barge-in)", () => {
    id = 0;
    const ours = [line("sylo", OPENING), line("them", "Hello?"), line("sylo", "I'd like to book a table for two."), line("sylo", "Is Friday at seven open?")];
    const history = [assistant(OPENING), user("Hello?"), assistant("I'd like to book a"), user("Sorry, we're closed Fridays.")];
    const diff = diffTranscript(ours, history, { at: 12_000 });
    expect(diff.revised).toEqual([{ ...ours[2], text: "I'd like to book a" }]);
    expect(diff.unsaid).toEqual([4]);
    expect(diff.added.map((each) => each.text)).toEqual(["Sorry, we're closed Fridays."]);
    expect(diff.lines.map((each) => each.text)).toEqual([OPENING, "Hello?", "I'd like to book a", "Sorry, we're closed Fridays."]);
  });

  test("keeps a filler said before the model's words as said", () => {
    id = 0;
    const ours = [line("sylo", OPENING), line("them", "Hi."), line("sylo", "Mm-hm, one moment.", "filler"), line("sylo", "Do you have a table?")];
    const history = [assistant(OPENING), user("Hi."), assistant("Mm-hm, one moment. Do you have a table?"), user("Yes.")];
    const diff = diffTranscript(ours, history, { at: 0 });
    expect(diff.revised).toEqual([]);
    expect(diff.unsaid).toEqual([]);
    expect(diff.added.map((each) => each.text)).toEqual(["Yes."]);
  });

  test("takes back an answer the callee talked over before a word of it was heard", () => {
    id = 0;
    const ours = [line("sylo", OPENING), line("them", "Hello"), line("sylo", "Hi, I'm calling about a booking.")];
    const history = [assistant(OPENING), user("Hello"), user("Hello? Anyone there?")];
    const diff = diffTranscript(ours, history, { at: 0 });
    expect(diff.unsaid).toEqual([3]);
    expect(diff.added.map((each) => each.text)).toEqual(["Hello? Anyone there?"]);
    expect(diff.lines.map((each) => each.id)).toEqual([1, 2, 4]);
  });

  test("marks a streamed line said whole as final", () => {
    id = 0;
    const ours = [line("sylo", OPENING), line("them", "Hi."), line("sylo", "Do you deliver?", "said", false)];
    const diff = diffTranscript(ours, [assistant(OPENING), user("Hi."), assistant("Do you deliver?"), user("We do.")], { at: 0 });
    expect(diff.revised).toEqual([{ ...ours[2], final: true }]);
  });

  test("gives the rest to the last line kept when more was said than we held", () => {
    id = 0;
    const ours = [line("sylo", OPENING), line("them", "Hi."), line("sylo", "My number is")];
    const diff = diffTranscript(ours, [assistant(OPENING), user("Hi."), assistant("My number is four one five."), user("Got it.")], { at: 0 });
    expect(diff.revised.map((each) => each.text)).toEqual(["My number is four one five."]);
  });

  test("adds an opening the line said that we hadn't kept", () => {
    id = 0;
    const diff = diffTranscript([], [assistant(OPENING), user("Hello?")], { at: 500 });
    expect(diff.added.map((each) => [each.speaker, each.text, each.id])).toEqual([
      ["sylo", OPENING, 1],
      ["them", "Hello?", 2],
    ]);
  });

  test("leaves notes, key presses and gaps where they were", () => {
    id = 0;
    const ours = [
      line("sylo", OPENING),
      line("them", "Press 1 for bookings."),
      line("sylo", "1", "press"),
      line("you", "Ask for the patio.", "note"),
      line("sylo", "", "gap"),
    ];
    const diff = diffTranscript(ours, [assistant(OPENING), user("Press 1 for bookings."), user("Bookings, hello.")], { at: 0 });
    expect(diff.lines.map((each) => each.kind)).toEqual(["said", "said", "said", "press", "note", "gap"]);
    expect(diff.lines[2]?.text).toBe("Bookings, hello.");
  });

  test("never takes back a line of the callee's the history no longer holds", () => {
    id = 0;
    const ours = [line("sylo", OPENING), line("them", "Hello."), line("them", "Hold on.")];
    const diff = diffTranscript(ours, [assistant(OPENING), user("Hello.")], { at: 0 });
    expect(diff.unsaid).toEqual([]);
    expect(diff.lines).toHaveLength(3);
  });

  test("reads our triggers only from system and developer messages", () => {
    expect(historyMessage("developer", triggerMessage("answer"))).toEqual({ role: "developer", text: triggerMessage("answer"), trigger: "answer" });
    expect(historyMessage("user", triggerMessage("answer"))).toEqual({ role: "user", text: triggerMessage("answer") });
    // A trigger isn't a line said on the call.
    id = 0;
    const diff = diffTranscript([line("sylo", OPENING)], [assistant(OPENING), historyMessage("developer", triggerMessage("answer"))], { at: 0 });
    expect(diff.added).toEqual([]);
  });
});

describe("the clause splitter", () => {
  test("gives each clause as it finishes and the rest at the end", () => {
    const splitter = new ClauseSplitter();
    expect(splitter.push("Hi there. I'd like")).toEqual(["Hi there."]);
    expect(splitter.push(" a table; for two")).toEqual(["I'd like a table;"]);
    expect(splitter.push("? Thanks!")).toEqual(["for two?"]);
    expect(splitter.flush()).toBe("Thanks!");
    expect(splitter.flush()).toBeUndefined();
  });

  test("doesn't cut inside a number or at a stop with no space after it yet", () => {
    const splitter = new ClauseSplitter();
    expect(splitter.push("It's $12.50")).toEqual([]);
    expect(splitter.push(" a head.")).toEqual([]);
    expect(splitter.push("\n")).toEqual(["It's $12.50 a head."]);
  });
});
