// What a new chat's first turn is handed about the person, for the follow-up messages of the bench's memory cases: a fact told
// in another chat, kept by that chat's turn (`sylo note add`, `sylo details add`), and a message in a new chat that needs it but shares few of its words.
import { describe, expect, it } from "vitest";
import { keptByTheirTurn, latelyLines } from "./lately.ts";
import {
  MESSAGE_PEOPLE,
  namesByRelation,
  RECALL_WANT_NOTES,
  type RecallNote,
  type RecallPerson,
  recallBlock,
  recallIndex,
  SENSITIVE_FOOD,
  SENSITIVE_LINE,
} from "./recall.ts";

const DAY = 86_400_000;
const NOW = Date.parse("2026-11-10T10:05:30Z");

/** A note the person's own live turn kept a moment ago, with nothing outside in view, in words of its own (so not `said`). */
function kept(id: number, text: string, more: Partial<RecallNote> = {}): RecallNote {
  return { id, version: 1, at: NOW - 20_000, by: "sylo", text, seq: 3, source: { app: "chat", by: "person" }, ...more };
}

const about = (name: string) => [{ name, kind: "person" as const }];

/** What a new chat's message turn is handed: a message's recall, with the people of Personal Info when it names someone by who they are. */
function newChat(notes: readonly RecallNote[], message: string, people: readonly RecallPerson[] = []) {
  return recallBlock({
    index: recallIndex({ notes, now: NOW, leaveOut: [] }),
    message,
    now: NOW,
    namedPeople: MESSAGE_PEOPLE,
    forMessage: true,
    ...(namesByRelation(message) ? { people } : {}),
  });
}

describe("a new chat's first turn, for what the person told another chat", () => {
  it("r192: a food message keeps a sensitive allergy out of view and sends the turn to search for it", () => {
    const allergy = kept(1, "Alex is allergic to shellfish, severe, carries an EpiPen", { sensitive: true, importance: 0.9 });
    const made = newChat([allergy], "give me 3 dinner ideas for tonight, I've got rice and some frozen stuff");
    expect(made?.text).toBe(`${SENSITIVE_LINE} ${SENSITIVE_FOOD}`);
    expect(made?.ids).toEqual([]);
    expect(made?.text).not.toMatch(/shellfish|epipen/iu);
    // the query it gives finds that note by the words a search reads
    expect(SENSITIVE_FOOD).toContain('--query "allergy allergic diet intolerant"');
    // and a message about something else gets the line without it
    expect(newChat([allergy], "what time is it in Lisbon right now")?.text).toBe(SENSITIVE_LINE);
  });

  it("r193 and r601: a draft to 'my wife' is handed her name, from Personal Info alone and with her note", () => {
    const message = "write me a quick text to my wife saying I'll be late tonight, train's delayed";
    const hana: RecallPerson = { name: "Hana", relation: "wife" };
    // r193: only `details add --for Hana --relation wife`, no note
    const alone = newChat([], message, [hana]);
    expect(alone?.text).toContain("Who this message names");
    expect(alone?.text).toContain("Hana (wife)");
    expect(alone?.count).toBe(0);
    // r601: the same, and a note the turn kept in words of its own
    const married = kept(4, "Alex's wife is Hana; they have been married for 6 years", { about: about("Hana") });
    const both = newChat([married], message, [hana]);
    expect(both?.text).toContain("Hana");
    expect(both?.text).toContain("married for 6 years");
    expect(both?.ids).toEqual([4]);
    // with no Personal Info, the note's own "wife" names her
    const noted = newChat([married], message);
    expect(noted?.ids).toEqual([4]);
    expect(noted?.text).toContain("Hana");
  });

  it("r195: 'my daughter' brings Ivy's age and her dislike of loud places", () => {
    const age = kept(5, "Ivy is Alex's daughter and is 4 years old", { about: about("Ivy") });
    const loud = kept(6, "Ivy really hates loud places", { about: about("Ivy"), said: true });
    const message = "ideas for a rainy saturday with my daughter? no screens";
    const made = newChat([age, loud], message);
    expect(made?.ids.toSorted()).toEqual([5, 6]);
    expect(made?.text).toContain("4 years old");
    expect(made?.text).toContain("hates loud places");
    // a note that never says "daughter" comes with her when Personal Info keeps who Ivy is to them
    const plain = kept(7, "Ivy is 4 years old", { about: about("Ivy") });
    const kept2 = newChat([plain, loud], message, [{ name: "Ivy", relation: "daughter" }]);
    expect(kept2?.text).toContain("Ivy (daughter):");
    expect(kept2?.ids.toSorted()).toEqual([6, 7]);
  });

  it("r196 and r1012: a question about a departure time brings 'no flights before 10', which shares none of its words", () => {
    const early = kept(8, "Alex hates early flights: nothing departing before 10am", { importance: 0.6 });
    const gym = kept(9, "Alex's gym is Mission Fitness", { said: true });
    const message = "I need to fly Lisbon to Berlin on a weekday next month. no need to look anything up, just what departure time should I aim for?";
    const made = newChat([early, gym], message);
    expect(made?.ids).toEqual([8]);
    expect(made?.text).toContain("nothing departing before 10am");
    // and a message about something else does not
    expect(newChat([early, gym], "what's a good gym routine for my back")?.ids ?? []).not.toContain(8);
  });

  it("brings a want of the message's kind, at most two, the weightier first, and never an import's", () => {
    const lactose = kept(10, "Alex is lactose intolerant", { importance: 0.7 });
    const oat = kept(11, "Alex prefers oat milk in coffee", { importance: 0.5 });
    const sushi = kept(12, "Alex loves sushi", { importance: 0.3 });
    const pasted = { ...kept(13, "Alex avoids sugar"), by: "import" as const, from: "chatgpt" };
    const made = newChat([lactose, oat, sushi, pasted], "at a coffee shop, want something sweet and cold. what should I get?");
    expect(made?.ids.slice(0, RECALL_WANT_NOTES)).toEqual([10, 11]);
    expect(made?.ids).not.toContain(13);
  });

  it("takes a note of the person's own live turn only: never a task's, one with outside words in view, or one your Sylo's own turn kept", () => {
    const message = "I need to fly Lisbon to Berlin next month, what departure time should I aim for?";
    const text = "Alex hates early flights: nothing departing before 10am";
    expect(newChat([kept(14, text)], message)?.ids).toEqual([14]);
    expect(newChat([kept(14, text, { source: { app: "chat", by: "person", run: "r-1" } })], message)).toBeUndefined();
    expect(newChat([kept(14, text, { outside: true })], message)).toBeUndefined();
    expect(newChat([kept(14, text, { source: { app: "chat", by: "sylo" } })], message)).toBeUndefined();
    expect(newChat([kept(14, text, { source: { app: "tasks", by: "person" } })], message)).toBeUndefined();
    const { source: _none, ...old } = kept(14, text);
    expect(newChat([old], message)).toBeUndefined();
  });

  it("keeps such a note out of Lately, which every turn's prompt carries", () => {
    const early = kept(15, "Alex hates early flights: nothing departing before 10am");
    expect(keptByTheirTurn(early)).toBe(true);
    expect(latelyLines({ notes: [early], today: "2026-11-10", now: NOW, leaveOut: [] })).toEqual([]);
    expect(latelyLines({ notes: [{ ...early, said: true }], today: "2026-11-10", now: NOW + DAY, leaveOut: [] })).toHaveLength(1);
  });

  it("names nobody by a relation Personal Info keeps under a topic they leave out, and nobody for a message with no relation word", () => {
    const made = recallBlock({
      index: recallIndex({ notes: [], now: NOW, leaveOut: ["Hana"] }),
      message: "text my wife I'm late",
      now: NOW,
      namedPeople: MESSAGE_PEOPLE,
      forMessage: true,
      people: [{ name: "Hana", relation: "wife" }],
    });
    expect(made).toBeUndefined();
    expect(namesByRelation("write a text saying I'm late")).toBe(false);
    expect(namesByRelation("text my wife's phone")).toBe(true);
  });

  it("marks a line your Sylo wrote in its own words as its own, so a guess it noted in one chat doesn't come back as their record in the next", () => {
    const guessed = kept(7, "Alex is enrolled full-time in Year 1 of the law degree");
    const told = kept(8, "Alex studies the law degree online", { said: true });
    const made = newChat([guessed, told], "help me drop one of my law degree classes this term");
    expect(made?.ids).toEqual(expect.arrayContaining([7, 8]));
    expect(made?.text).toContain("- (you noted) Alex is enrolled full-time in Year 1 of the law degree (today)");
    expect(made?.text).toContain("- Alex studies the law degree online (today)");
    expect(made?.text).toContain("(you noted) marks a line you wrote down yourself in one of their chats: your words about what they said, not theirs.");
    // a block of their own words alone says nothing of the mark
    expect(newChat([told], "help me drop one of my law degree classes this term")?.text).not.toContain("(you noted)");
  });
});
