// biome-ignore-all lint/security/noSecrets: synthetic phone numbers and ids
import { describe, expect, test } from "vitest";
import { messageCheck } from "./message-nudge.ts";

/** The note alone. */
const messageNudge = (...args: Parameters<typeof messageCheck>): string | undefined => messageCheck(...args)?.note;

const none: ReadonlySet<string> = new Set();

describe("a turn's reply that says a fact was saved", () => {
  test("is sent back once when no note add or edit succeeded in the turn, even if other commands ran", () => {
    expect(messageNudge("Saved Tom too, so I've got Maya and Tom in Porto.", 0, 0, none)).toContain("nothing was saved");
    // A search ran, and a task was started: neither writes a note.
    expect(messageNudge("Got it, Tom's noted.", 2, 1, new Set(["task start"]))).toContain("nothing was saved");
  });

  test("a plain Saved. stands after any command that did something, such as a draft", () => {
    expect(messageNudge("Saved.", 1, 1, new Set(["mail draft"]))).toBeUndefined();
    expect(messageNudge("Saved.", 1, 0, none)).toContain("nothing was saved");
  });

  test("stands when a note add or a note edit succeeded", () => {
    expect(messageNudge("Saved Tom too.", 1, 1, new Set(["note add"]))).toBeUndefined();
    expect(messageNudge("Updated that, so you're not at Acme anymore. Added Lumen to the notes.", 2, 2, new Set(["note edit", "note add"]))).toBeUndefined();
  });

  test("stands when the note went to their vault or Apple Notes on their Mac, and is never sent back to memory for it", () => {
    // Owner check 3 of Obsidian vaults: a write to the vault is a note written, so "Added it to your notes" after one is true.
    expect(messageNudge("Added it to your notes in Harbor Notes.", 3, 1, new Set(["mac obsidian-write"]))).toBeUndefined();
    expect(messageNudge("Added it to your Kyoto trip note.", 3, 1, new Set(["mac obsidian-write"]))).toBeUndefined();
    expect(messageNudge("Put that in your notes.", 1, 1, new Set(["mac notes-add"]))).toBeUndefined();
  });

  test("is sent back for a vault claim after only a read or a look, which wrote nothing", () => {
    // The long chat's history says "It's in your vault"; a read, a search or a listing of the vault is no write, and the claim is nudged.
    for (const acted of [new Set(["mac obsidian-read"]), new Set(["mac obsidian-search"]), new Set(["mac obsidian-vaults"])]) {
      expect(messageNudge("It's in your Harbor Notes vault as Groceries.", 1, 1, acted), [...acted].join()).toContain("nothing was saved");
      expect(messageNudge("Done, added it to your Obsidian as Travel/Kyoto restaurant ideas.", 1, 1, acted), [...acted].join()).toContain("nothing was saved");
      expect(messageNudge("Added it to your Harbor Notes vault.", 1, 1, acted), [...acted].join()).toContain("nothing was saved");
    }
    // ...and stands once the write ran
    expect(messageNudge("It's in your Harbor Notes vault as Groceries.", 1, 1, new Set(["mac obsidian-write"]))).toBeUndefined();
  });

  test("a note written in Apple Notes backs the claim, and only the commands that write a note do", () => {
    // Each of the five commands that write a note stands alone for a claim of the notes; one of them dropped from the check would send a true claim back.
    for (const action of ["note add", "note edit", "mac obsidian-write", "mac notes-add", "mac notes-append"]) {
      expect(messageNudge("Added it to your Kyoto trip note.", 1, 1, new Set([action])), action).toBeUndefined();
    }
    // A vault read, a listing, a search or a note read is a look, never a save, though each is an action that ran.
    for (const action of ["mac obsidian-read", "mac obsidian-vaults", "mac obsidian-search", "note search", "mac notes-delete"]) {
      expect(messageNudge("Added it to your Kyoto trip note.", 1, 1, new Set([action])), action).toContain("nothing was saved");
    }
  });

  test("is sent back for a note named in a few words that no command wrote, with a note that names no one command", () => {
    // A long chat's replies that said "It's in your vault" with no command shown taught the model to say "Added" and run nothing.
    const note = messageNudge('Added "buy a rail pass" to your Kyoto trip note.', 0, 0, none);
    expect(note).toContain("nothing was saved");
    // Naming `sylo note add` here sent a note they asked for to memory, where a vault was linked.
    expect(note).not.toContain("note add");
    expect(messageNudge("Saved as groceries: milk, eggs, limes.", 0, 0, none)).not.toContain("note add");
  });

  test("leaves an acknowledgement alone", () => {
    expect(messageNudge("Noted, Tom.", 0, 0, none)).toBeUndefined();
    expect(messageNudge("Got it. Do they live in Porto too?", 0, 0, none)).toBeUndefined();
  });
});

describe("a turn's reply that promises to come back to them", () => {
  test("is sent back once when the turn ran no command, whatever it promised to find", () => {
    for (const text of [
      "Checking Best Buy for the Bose QuietComfort Ultra now, I'll text you the price.",
      "Searching Google Flights for Denver to Madrid, Dec 1 to 9, and I'll text you the cheapest round trip.",
    ]) {
      expect(messageNudge(text, 0, 0, none), text).toContain("but nothing started");
    }
  });

  test("sends a promise made with no command back to say so plainly, with no word of a running task", () => {
    const promise = "on it, checking Best Buy for the Switch 2 now. i'll text you the price when i've got it.";
    const note = messageNudge(promise, 0, 0, none);
    expect(note).toContain("say so plainly, promising nothing later");
    expect(note).not.toContain("running task");
  });

  test("stands once a command ran in the turn, such as the task start that does it", () => {
    expect(messageNudge("Checking Best Buy for the Bose now, I'll text you the price.", 1, 1, new Set(["task start"]))).toBeUndefined();
  });

  test("leaves an honest can't and a question alone", () => {
    expect(messageNudge("I can't reach Best Buy from here, sorry. I'll tell you if that changes.", 0, 0, none)).toBeUndefined();
    expect(messageNudge("Want me to check Best Buy and text you the price?", 0, 0, none)).toBeUndefined();
  });
});

describe("a turn's reply that says work is under way after a card, or after a card's outcome", () => {
  const said = "Now getting you the direct links for the four cars.";

  test("is sent back once when no command did the work: nothing ran, a read, a card, or the card's outcome", () => {
    // The turn a signed card began: the outcome counts as an action done, and started nothing.
    expect(messageNudge(said, 0, 1, none, {}, { started: 0 })).toContain("but nothing started");
    // The routine's card: one call, acted, and it started nothing the reply names.
    expect(messageNudge(said, 1, 1, new Set(["schedule create"]), {}, { started: 0 })).toContain("but nothing started");
    // A read for the routine's id first, then its card.
    expect(messageNudge(said, 2, 1, new Set(["schedule create"]), {}, { started: 0 })).toContain("but nothing started");
    expect(messageNudge(said, 1, 0, none, {}, { started: 0 })).toContain("but nothing started");
  });

  test("stands once a command did the work, and offers no 'reply with nothing'", () => {
    expect(messageNudge(said, 2, 2, new Set(["task start", "schedule create"]), {}, { started: 1 })).toBeUndefined();
    expect(messageNudge(said, 1, 1, new Set(["task steer"]), {}, { started: 1 })).toBeUndefined();
    expect(messageNudge(said, 0, 1, none, {}, { started: 0 })).not.toContain("reply with nothing");
  });

  test("a promise, work said to be under way and a page are each sent back with the person's own message to act on", () => {
    const person = { said: "get me the direct links for the four cars" };
    for (const [reply, started] of [
      ["I'll look into trains for you.", undefined],
      [said, { started: 0 }],
      ["Here's the short version, then a page.", { started: 0 }],
    ] as const) {
      const note = messageNudge(reply, 0, 0, none, person, started);
      expect(note, reply).toContain('They wrote "get me the direct links for the four cars".');
      expect(note, reply).toContain("If that asks for nothing undone,");
    }
  });

  test("leaves what a card's outcome says about a routine alone", () => {
    expect(messageNudge("Routine's signed, so from tomorrow the list comes with links.", 0, 1, none, {}, { started: 0 })).toBeUndefined();
  });
});

describe("a turn's reply that says there is nothing on what was asked", () => {
  const said = "No health notes have come up for you at all, Mira.";

  test("is sent back once when no note search backed it, also after other note commands", () => {
    expect(messageNudge(said, 0, 0, none, undefined, { started: 0, ran: new Set() })).toContain("without searching their notes");
    expect(messageNudge("I don't have that.", 1, 0, none, undefined, { started: 0, ran: new Set(["note list"]) })).toContain("sylo note search");
  });

  test("stands once the turn searched their notes", () => {
    expect(messageNudge(said, 1, 0, none, undefined, { started: 0, ran: new Set(["note search"]) })).toBeUndefined();
  });

  test("stands when the turn looked elsewhere, which the nothing is about", () => {
    expect(
      messageNudge("Nothing came up in your inbox for the receipt.", 1, 0, none, undefined, { started: 0, ran: new Set(["mail search"]) }),
    ).toBeUndefined();
  });

  test("a turn that did nothing that looks (a reaction, the time) is no search, and a note it wrote means it is not asked again", () => {
    expect(messageNudge(said, 1, 0, none, undefined, { started: 0, ran: new Set(["chat react", "time now"]) })).toContain("without searching their notes");
    expect(
      messageNudge("Noted. I don't have anything else on your sister yet.", 1, 1, new Set(["note add"]), undefined, { started: 1, ran: new Set(["note add"]) }),
    ).toBeUndefined();
  });

  test("stands when the turn looked at their schedule or tasks, which the nothing is about, and says the promised work first", () => {
    expect(messageNudge("I don't see anything on your schedule.", 1, 0, none, undefined, { started: 0, ran: new Set(["schedule list"]) })).toBeUndefined();
    expect(messageNudge("I don't have the price yet, getting it for you now.", 1, 0, none, undefined, { started: 0, ran: new Set(["about show"]) })).toContain(
      "sylo task start",
    );
  });

  test("leaves an answer and a power it lacks alone", () => {
    expect(messageNudge("Penicillin and shellfish.", 0, 0, none, undefined, { started: 0, ran: new Set() })).toBeUndefined();
    expect(messageNudge("I don't have access to your calendar.", 0, 0, none, undefined, { started: 0, ran: new Set() })).toBeUndefined();
  });
});

describe("a turn that answers a message holding something shaped like an email or a number", () => {
  const ran = (...actions: string[]) => ({ started: 0, ran: new Set(actions) });
  const nudge = (said: string, reply: string, actions: string[] = []) =>
    messageNudge(reply, actions.length, actions.length, new Set(actions), { said }, ran(...actions));

  test("waits for the detail to be kept, in any language, whatever the reply says", () => {
    for (const said of [
      "Mon email perso : ana.fr@example.fr",
      "Meine Handynummer ist +49 151 23456789",
      "My NHS number is 943 476 59",
      "私の誕生日は1990-05-03です",
    ]) {
      expect(nudge(said, "Guardado 🦔")).toContain("sylo details add");
    }
  });

  test("lets a turn through that kept it, or a message that holds no such shape, or a long paste", () => {
    expect(nudge("My email is ana@example.com", "Saved.", ["details add"])).toBeUndefined();
    expect(nudge("What time is it in Madrid?", "Noon.")).toBeUndefined();
    expect(nudge("my cat is 12 and 3 months", "Cute.")).toBeUndefined();
    expect(nudge(`${"order 1234567 ".repeat(100)}`, "Noted.")).toBeUndefined();
  });

  test("a turn with no details command is sent back", () => {
    expect(nudge("My email is ana@example.com", "Saved.", ["details list"])).toBeUndefined();
    expect(nudge("My email is ana@example.com", "Saved.", ["time now"])).toContain("sylo details add");
  });

  test("leaves a turn that ran a details command, such as a remove, alone", () => {
    expect(nudge("Remove my old number +44 7700 900123", "Removed.", ["details remove"])).toBeUndefined();
  });

  test("leaves a turn alone whose details write a check refused: the reply that leaves out what they took out is right", () => {
    const said = "Cc my old one, j@old.example, on the invoice emails";
    const refused = (actions: string[]) =>
      messageNudge("Done, I will cc it.", 1, 0, new Set(), { said }, { started: 0, ran: new Set(), refused: new Set(actions) });
    expect(refused(["details add"])).toBeUndefined();
    // a refusal of anything else is no reason to skip the detail
    expect(refused(["mail send"])).toContain("sylo details add");
    expect(nudge(said, "Done, I will cc it.", ["time now"])).toContain("sylo details add");
  });

  test("a promise or a false claim in the reply is put right first, and a saved-note claim gives way to the detail", () => {
    expect(nudge("Remind me to call 020 7946 0123 tomorrow", "I'll text you tomorrow.")).toContain("nothing started");
    expect(nudge("email bob@acme.com that I'm late", "Done, I sent it.")).toContain("didn't happen");
    expect(nudge("My email is ana@example.com", "Noted your email.")).toContain("sylo details add");
  });
});

describe("which checks leave the reply they check standing", () => {
  test("a claim the turn didn't back does, a promise of work to come does not", () => {
    expect(messageCheck("Got it, Tom's noted.", 0, 0, none)).toMatchObject({ stands: true });
    expect(messageCheck("Let me look that up.", 0, 0, none)).toMatchObject({ stands: false });
    // "Sent it", with nothing run: the command may only open a card for a tap, so the claim does not stand on its results.
    expect(messageCheck("Sent it to Tom.", 0, 0, none)).toMatchObject({ stands: false });
  });
});

describe("a reply that says a page follows", () => {
  test("is sent back when no page was written and no task started", () => {
    const note = messageNudge("Here's the short version, then a page.", 0, 0, none);
    expect(note).toContain("no page is on its way");
    expect(note).toContain("never of commands, steps, jobs or formatting");
  });

  test("is let stand once a page was written or a task started for it", () => {
    expect(messageNudge("Here's the short version, then a page.", 2, 1, new Set(["doc write"]), {}, { started: 1 })).toBeUndefined();
    expect(messageNudge("Here's the short version, then a page.", 1, 1, new Set(["task start"]), {}, { started: 1 })).toBeUndefined();
  });

  test("is sent back when the page was tried and refused, since nothing was written", () => {
    expect(messageNudge("Here's the short version, then a page.", 3, 0, none, {}, { started: 0 })).toContain("no page is on its way");
  });
});

describe("lab's recall checks (recallChecks)", () => {
  const checks = { said: "what is my locker code?", recallChecks: true } as const;
  const note = (text: string, acted: readonly string[], ran = acted, context: Parameters<typeof messageCheck>[4] = checks): string | undefined =>
    messageCheck(text, ran.length, acted.length, new Set(acted), context, {
      started: acted.filter((action) => action.startsWith("remind") || action.startsWith("schedule")).length,
      ran: new Set(ran),
    })?.note;

  test("a reply that says it has nothing saved, in a turn that read no note, is sent back to search with the question's words", () => {
    for (const text of ["I don't have that.", "Nothing on file about it.", "You haven't told me your locker code.", "I don't know your locker code yet."]) {
      expect(note(text, []), text).toContain("--query");
      // A search, a profile or a list of the notes is the look the reply needed.
      for (const read of ["note search", "note profile", "note list"]) {
        expect(note(text, [read]), `${text} after ${read}`).toBeUndefined();
      }
    }
    // Reading mail is no look at their notes here, where the unflagged check lets it pass.
    expect(note("I don't have that.", ["mail search"])).toContain("--query");
    expect(note("I don't have that.", ["mail search"], ["mail search"], { said: "x" })).toBeUndefined();
    expect(note("You haven't told me your locker code.", [], [], { said: "x" })).toBeUndefined();
  });

  test("I'll remember, I'll keep that in mind and noted for next time are save claims that need a note written", () => {
    for (const text of ["Sure, I'll remember that.", "I'll keep that in mind.", "Noted for next time."]) {
      expect(note(text, ["task start"]), text).toContain("nothing was saved");
      expect(note(text, ["note add"]), text).toBeUndefined();
      expect(messageCheck(text, 1, 1, new Set(["task start"]), { said: "x" }, { started: 0, ran: new Set(["task start"]) }), text).toBeUndefined();
    }
  });

  test("a promise to come back with no reminder or routine written in the turn is sent back to set one", () => {
    for (const text of ["I'll check with you next week.", "I'll get back to you.", "I'll follow up on Friday."]) {
      expect(note(text, ["note add"]), text).toContain("sylo remind add");
      expect(note(text, ["remind add"]), text).toBeUndefined();
      expect(note(text, ["schedule create"]), text).toBeUndefined();
    }
    expect(note("I'll check with you next week.", ["note add"], ["note add"], { said: "x" })).toBeUndefined();
  });
});
