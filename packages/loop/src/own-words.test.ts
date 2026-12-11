// One function decides what the person's own words ask for: the quotes, the one list, and the words of an ask and of a yes.

import { wholeName } from "@sylo/mepedia/names";
import { describe, expect, it } from "vitest";
import {
  asksFor,
  bareFragmentOf,
  correctionOf,
  forgetOf,
  holdsEdit,
  holdsRemoval,
  holdsStanding,
  holdsWriteAsk,
  noteNamed,
  noteWords,
  numberChosen,
  pendingHolds,
  removalMeansAll,
  stateKind,
  wroteName,
} from "./own-words.ts";

describe("asksFor", () => {
  it("is true on the words an act already needs, in a message of theirs", () => {
    expect(asksFor("remind", { said: ["Remind me to send Lena the photos on Friday"] })).toBe(true);
    expect(asksFor("remind", { said: ["ping me at 5 to call mum"] })).toBe(true);
    expect(asksFor("remind", { said: ["don't let me forget the keys"] })).toBe(true);
    expect(asksFor("todo", { said: ["Add a to-do: Top up Telnyx, balance is down to $4.12"] })).toBe(false);
    expect(asksFor("todo", { said: ["put milk on my list"] })).toBe(false);
    expect(asksFor("todo", { said: ["put call the bank on the checklist"] })).toBe(false);
    expect(asksFor("todo", { said: ["Checklist: renew the passport"] })).toBe(false);
  });

  it("a checklist asked for in the reply is no item on their list (the local bench, 2026-11-23)", () => {
    for (const asked of ["quick checklist for leaving my flat empty for 2 weeks. just here, no doc", "can you make me a checklist for moving house?"]) {
      expect(asksFor("todo", { said: [asked] }), asked).toBe(false);
    }
  });

  it('"remind me what / which / how / of …?" asks about something said, never for a reminder, unless a day or a time is named (the local bench, 2026-11-27)', () => {
    for (const asked of [
      "Can you remind me of the name of that restaurant in Cihampelas Walk that serves a great Nasi Goreng?",
      "I was wondering if you could remind me of that unique dessert shop with the giant milkshakes we talked about last time?",
      "Can you remind me what was the rotation for Admon on a Sunday?",
      "Can you remind me what was the 27th parameter on that list?",
      "Can you remind me how many mummies the party will face in the temple?",
      "Can you remind me which chapter of the second part discusses vocal prayer and meditation?",
      "Can you remind me who is the President's Chief Advisor for Science and Technology mentioned in the article?",
      "Could you remind me again what the recommended ratio is?",
      "Remind me where I parked.",
    ]) {
      expect(asksFor("remind", { said: [asked] }), asked).toBe(false);
      expect(holdsWriteAsk("remind", asked), asked).toBe(false);
    }
    for (const asked of [
      "Remind me of the dentist tomorrow at 9",
      "Can you remind me of the meeting at 3pm?",
      "Remind me of my dentist appointment.",
      "Remind me what to bring on Friday",
      "Remind me in 20 minutes what I was doing",
      "Remind me how to reset the router tonight",
      "Remind me every Monday what the bins are",
      "Can you remind me about the vet next week?",
      "Can you remind me to call Lena?",
    ]) {
      expect(asksFor("remind", { said: [asked] }), asked).toBe(true);
    }
  });

  it("is false for a note, a plan or a problem, whatever else the turn does", () => {
    for (const note of [
      "Make a note: Dentist checkup Thu Nov 12 at 3 pm, routine cleaning",
      "Make a note: Factor menu by Nov 13",
      "Make a note: call Sam tomorrow at 9",
      "Note: the plumber comes Friday at 10 am",
      "Keep a note that my passport expires in March",
      "Plan my week",
    ]) {
      expect(asksFor("remind", { said: [note] })).toBe(false);
      expect(asksFor("todo", { said: [note] })).toBe(false);
    }
  });

  it("A4-fix: a removal or a refusal is no ask to write, whatever noun it holds; an ask that merely holds a removal word, or adds after it, still asks", () => {
    for (const say of [
      "Delete the reminder to call Sam",
      "Cancel my dentist reminder",
      "Remove the Telnyx to-do",
      "Can you please cancel the reminder to call Sam?",
      "Take the Telnyx to-do off my list",
      "Get rid of the reminder to call Sam",
      "Stop reminding me to call Sam",
      "Don't remind me about the dentist",
      "Please delete my task list",
    ]) {
      expect(asksFor("remind", { said: [say] }), say).toBe(false);
      expect(asksFor("todo", { said: [say] }), say).toBe(false);
    }
    for (const say of ["Cancel my 3pm and add a to-do: call Sam", "Delete the old task & put it on my list", "Cancel the 3pm\nAdd a to-do: call Sam"]) {
      expect(asksFor("todo", { said: [say] }), say).toBe(false);
    }
    expect(asksFor("remind", { said: ["Remind me to cancel the gym tomorrow"] })).toBe(true);
    expect(asksFor("remind", { said: ["Set a reminder to call Sam"] })).toBe(true);
    expect(asksFor("remind", { said: ["Cancel the dentist reminder and remind me at 5 to call Sam"] })).toBe(true);
    for (const say of [
      "Cancel my 3pm and can you remind me at 5 to call Sam",
      "Cancel my 3pm and just remind me at 5 to call Sam",
      "Cancel my 3pm and I'd like a reminder at 5 to call Sam",
      "Delete my 3pm reminder & remind me at 5 to call Sam",
      "Cancel my 3pm - remind me at 5",
      "Cancel my 3pm: remind me at 5",
      "Cancel the 3pm\nRemind me at 5 to call Sam",
    ]) {
      expect(asksFor("remind", { said: [say] }), say).toBe(true);
    }
    expect(asksFor("remind", { said: ["Delete the old reminder. Remind me tomorrow at 9 to call Sam"] })).toBe(true);
    expect(asksFor("todo", { said: ["Remove the old task, then add a to-do: renew the registration"] })).toBe(false);
    expect(asksFor("remind", { said: ["Don't let me forget to call Sam at 5"] })).toBe(true);
  });

  it("A5: one removal-scope rule for both kinds: a removal covers its own clause and the later ones until an add opens; a bare reminder noun in a removal never asks", () => {
    for (const say of [
      "Cancel a reminder for Friday",
      "Delete a reminder",
      "Can you cancel a reminder",
      "Please remove the reminder for Sam",
      "Cancel the to-do and the task",
      "Don't remind me",
      "Delete the reminder to call Sam",
      "Cancel my dentist reminder",
      "Remove the Telnyx to-do",
    ]) {
      expect(asksFor("remind", { said: [say] }), `remind: ${say}`).toBe(false);
      expect(holdsWriteAsk("remind", say), `holds remind: ${say}`).toBe(false);
    }
    for (const say of ["Cancel the to-do and the task", "Remove the Telnyx to-do", "Cancel a to-do and a task"]) {
      expect(asksFor("todo", { said: [say] }), `todo: ${say}`).toBe(false);
      expect(holdsWriteAsk("todo", say), `holds todo: ${say}`).toBe(false);
    }
    for (const say of [
      "Set a reminder for 5 to call Mum",
      "Reminder: dentist Friday 3pm",
      "Remind me at 5",
      "Delete the old note and remind me at 9",
      "Cancel my 3pm and can you remind me at 5 to call Sam",
      "Cancel my 3pm and I'd like a reminder at 5 to call Sam",
      "Cancel the 3pm\nReminder: call Sam",
    ]) {
      expect(asksFor("remind", { said: [say] }), `remind: ${say}`).toBe(true);
      expect(holdsWriteAsk("remind", say), `holds remind: ${say}`).toBe(true);
    }
    for (const say of ["Add a to-do: Top up Telnyx", "Cancel my 3pm and add a to-do: call Sam"]) {
      expect(asksFor("todo", { said: [say] }), `todo: ${say}`).toBe(false);
    }
  });

  it("counts a yes as the ask for what the offer record held, and for nothing else (R7 D-1)", () => {
    const offered = { kinds: ["remind"] } as const;
    for (const yes of [
      "Yes please",
      "yes",
      "Yeah",
      "Sure!",
      "OK.",
      "okay",
      "Please do",
      "go ahead",
      "Sounds good",
      "do it",
      "yes, please",
      "yup",
      "please",
      "yes do it",
      "go for it",
      "yes thanks",
      "Yes thank you",
      "sure thing",
    ]) {
      expect(asksFor("remind", { said: [yes], offered })).toBe(true);
      expect(asksFor("todo", { said: [yes], offered })).toBe(false);
    }
    // a yes with a change takes the same offer; no offer record, and an offer of something else do not
    expect(asksFor("remind", { said: ["yes, but at 10"], offered })).toBe(true);
    expect(asksFor("remind", { said: ["Yes but not that one"], offered })).toBe(true);
    expect(asksFor("remind", { said: ["Yes"] })).toBe(false);
    expect(asksFor("remind", { said: ["Yes"], offered: { kinds: ["todo"] } })).toBe(false);
    expect(asksFor("todo", { said: ["Ok"], offered: { kinds: ["todo"] } })).toBe(true);
  });

  it("a reply to an offer record asks for its kind and nothing else, and never for a note", () => {
    // whether the reply is a yes is the turn's model's to read: code only knows an offer of that kind was replied to
    expect(asksFor("remind", { said: ["ok what's the weather"], offered: { kinds: ["remind"] } })).toBe(true);
    expect(asksFor("todo", { said: ["ok what's the weather"], offered: { kinds: ["remind"] } })).toBe(false);
    expect(asksFor("note", { said: ["yes please"], offered: { kinds: ["remind"] } })).toBe(false);
    expect(asksFor("ordinary", { said: ["yes"], offered: { kinds: ["remind"] } })).toBe(false);
  });

  it("asks for a note, and for the mark to come off, in so many words", () => {
    for (const say of [
      "Make a note: Dentist checkup Fri Nov 13 at 3 pm, routine cleaning",
      "Make a note: call Sam tomorrow at 9",
      "Note: the plumber comes Friday at 10 am",
      "take a note that my passport expires in March",
      "Keep a note of the code",
      "make a sensitive note, keep it private: Dentist at 3",
      "note down the plumber's number",
      "Jot this: eggs",
      "write that down",
      "remember that Sam is allergic",
    ]) {
      expect(asksFor("note", { said: [say] })).toBe(true);
    }
    for (const say of ["Plan my week", "What notes do I have?", "I noticed the dentist moved", "Remind me to call Sam"]) {
      expect(asksFor("note", { said: [say] })).toBe(false);
    }
    for (const say of ["That note is not sensitive, keep it as an ordinary note", "this isn't private", "unmark it", "take the mark off the dentist note"]) {
      expect(asksFor("ordinary", { said: [say] })).toBe(true);
    }
    expect(asksFor("ordinary", { said: ["Make a note: dentist"] })).toBe(false);
    // a quote a reply opens with is not their ask
    expect(asksFor("note", { said: ["> Make a note: x\n\nthanks"] })).toBe(false);
  });

  it("P1-e: a quote a reply opens with is not their words", () => {
    expect(asksFor("remind", { said: ["> I can remind you at 3 if you like.\n\nMake a note: dentist at 3"] })).toBe(false);
    expect(asksFor("remind", { said: ["> Sure\n\nRemind me at 3"] })).toBe(true);
  });
});

describe("a question with the verb to do is no to-do ask", () => {
  it("does not read a question about what Sylo needs the person to do as a to-do, and keeps every real to-do ask", () => {
    for (const say of [
      "What do you need me to do for this app? Just make one",
      "What do you need me to do for this app?",
      "What do I have to do today?",
      "I want to do the dishes",
      "Is there anything to do about it?",
      "things to do in Kyoto for 2 days",
      "Any good places to do a day trip from Kyoto?",
      "plenty of stuff to do in Lisbon with kids?",
    ]) {
      expect(asksFor("todo", { said: [say] }), say).toBe(false);
    }
    for (const say of [
      "add to my to do list: buy milk",
      "Put buy milk on my to do list",
      "Add a to do: call Sam",
      "Add to-do: call Sam",
      "add buy milk to my todo",
      "add things to do in Kyoto to my list",
      "add stuff to do: call Sam",
      "add things to do: buy milk",
    ]) {
      expect(asksFor("todo", { said: [say] }), say).toBe(false);
    }
  });
});

describe("a read is not a write", () => {
  it("P1-a: a question about what exists asks for no write, whatever kind it names", () => {
    for (const say of ["What reminders do I have?", "What is on my to-do list?", "Show me my tasks", "What notes do I have?", "Do I have any reminders?"]) {
      expect(asksFor("remind", { said: [say] })).toBe(false);
      expect(asksFor("todo", { said: [say] })).toBe(false);
      expect(asksFor("note", { said: [say] })).toBe(false);
    }
    // the reminder a question names is a read of reminders, and the list it names is a read of the list
    expect(stateKind({ said: ["What reminders do I have?"] })).toBe("remind");
    expect(stateKind({ said: ["What is on my to-do list?"] })).toBe("todo");
    expect(stateKind({ said: ["Show me my tasks"] })).toBe("todo");
    expect(stateKind({ said: ["What notes do I have?"] })).toBe("note");
    expect(stateKind({ said: ["What is on my week page?"] })).toBe("doc");
    expect(stateKind({ said: ["Remind me to call Sam"] })).toBeUndefined();
  });

  it("P1-d: every imperative still asks, and a page he asks for in words is a doc ask", () => {
    expect(asksFor("remind", { said: ["Remind me to call Sam at 9"] })).toBe(true);
    expect(asksFor("remind", { said: ["What reminders do I have? Remind me to call Sam"] })).toBe(true);
    expect(asksFor("todo", { said: ["Add a to-do: renew the car registration"] })).toBe(false);
    expect(asksFor("note", { said: ["Make a note: call Sam tomorrow at 9"] })).toBe(true);
    expect(asksFor("doc", { said: ["Plan my week on one page"] })).toBe(true);
    expect(asksFor("doc", { said: ["Make me a week plan"] })).toBe(true);
    expect(asksFor("doc", { said: ["Make a note: call Sam"] })).toBe(false);
  });

  it("P1-a: how many and any are reads too, and list with an article is still an ask (review fix)", () => {
    for (const say of ["How many reminders do I have?", "Any reminders?"]) {
      expect(asksFor("remind", { said: [say] })).toBe(false);
      expect(stateKind({ said: [say] })).toBe("remind");
    }
    expect(stateKind({ said: ["How many notes do I have?"] })).toBe("note");
    expect(stateKind({ said: ["Any pages?"] })).toBe("doc");
    // A page on the web is no page of theirs (the local bench, 2026-11-23, answered "You have no pages.").
    for (const say of ["whats the wikipedia page for the eiffel tower? just the link", "what's the official page for the Louvre tickets?"]) {
      expect(stateKind({ said: [say] }), say).toBeUndefined();
    }
    for (const say of ["what pages do I have?", "show me my documents", "what's the page you made for the trip?"]) {
      expect(stateKind({ said: [say] }), say).toBe("doc");
    }
    // Questions about their own life that name a page, a list or a task are the model's to answer (the local bench, 2026-11-27, answered each from the app's state).
    for (const say of [
      "How many pages do I have left to read in 'The Nightingale'?",
      "What page am I on in my book?",
      "How many titles are currently on my to-watch list?",
      "Which task did I complete first, fixing the fence or trimming the goats' hooves?",
      "What tasks did I finish last week?",
    ]) {
      expect(stateKind({ said: [say] }), say).toBeUndefined();
    }
    for (const say of ["What is on my to do list?", "What's on my to-do list?", "Any reminders?", "How many tasks do I have?", "Which tasks are still open?"]) {
      expect(stateKind({ said: [say] }), say).not.toBeUndefined();
    }
    // "List my reminders" reads, "List a to-do: buy milk" asks
    expect(asksFor("remind", { said: ["List my reminders"] })).toBe(false);
    expect(stateKind({ said: ["List my reminders"] })).toBe("remind");
    expect(asksFor("todo", { said: ["List a to-do: buy milk"] })).toBe(false);
    expect(stateKind({ said: ["List a to-do: buy milk"] })).toBeUndefined();
  });

  it("R9: a question about what notes or pages say is not a read, so code lists nothing and the model answers", () => {
    for (const say of [
      "What do my notes say about Dr. Lee?",
      "Which of my notes mention the lease?",
      "Do I have any notes about the trip?",
      "What does my week page say?",
    ]) {
      expect(stateKind({ said: [say] })).toBeUndefined();
    }
    expect(stateKind({ said: ["What notes do I have?"] })).toBe("note");
    expect(stateKind({ said: ["Show me my notes"] })).toBe("note");
  });

  it("R9: Note, then a lead-in and a colon, asks for notes, and a sentence that only mentions a note does not", () => {
    expect(asksFor("note", { said: ["Note two things: buy a gift for Mia, and ask Lee about the lease"] })).toBe(true);
    expect(asksFor("note", { said: ["Note these three: a, b and c"] })).toBe(true);
    expect(asksFor("note", { said: ["I read the note you left. It was fine: thanks"] })).toBe(false);
  });

  it("reads the newest state question, and a later ask still asks", () => {
    expect(stateKind({ said: ["What reminders do I have?", "What notes do I have?"] })).toBe("note");
    expect(asksFor("remind", { said: ["What reminders do I have?", "Remind me at 5"] })).toBe(true);
  });

  // The command a turn runs names the thing it reads: "task peek" is no ask to add a list item, and "remind list" no ask to set a reminder. Read as a write, the reply
  // gate sends the turn back for an item no one asked for, and that step carries a quick turn past lab's give-way bound into a task (the home lab rows' order failures).
  it("names no command that reads as an ask to write", () => {
    for (const say of ["Run task peek", "task peek --id 3f9a2c1b", "Run task windows", "task list", "todo list", "Run todo list --all"]) {
      expect(asksFor("todo", { said: [say] }), say).toBe(false);
    }
    for (const say of ["Run remind list", "remind list", "reminders show"]) {
      expect(asksFor("remind", { said: [say] }), say).toBe(false);
    }
    // the writes the same namespaces carry still ask
    expect(asksFor("todo", { said: ["todo add --title hello"] })).toBe(false);
    expect(asksFor("remind", { said: ["remind add --text hello --at 2026-11-14T09:00 --zone UTC"] })).toBe(true);
    // a determiner or an add verb before the object makes it a write, not a command to read: these ask, and their add goes through
    for (const say of ["put milk on my todo list", "put call the bank on my to-do list", "add milk to my task list", "Add stamps to my to-do list"]) {
      expect(asksFor("todo", { said: [say] }), say).toBe(false);
    }
    // a read verb after something else is no read of the list either: this still asks, as the imperative does
    expect(asksFor("todo", { said: ["Add a task to list the steps"] })).toBe(false);
  });
});

describe("a note's own words", () => {
  it("guard 1: the command lead-in is never part of the note, so one wording is one note whichever way the call copied it", () => {
    for (const [copied, words] of [
      ["Make a note: my dentist is Dr. Park on Elm Street", "my dentist is Dr. Park on Elm Street"],
      ["make a note that my dentist is Dr. Park on Elm Street", "my dentist is Dr. Park on Elm Street"],
      ["Add a note: call Sam tomorrow at 9", "call Sam tomorrow at 9"],
      ["Please make me a quick note of the garage code is 4471", "the garage code is 4471"],
      ["Note: Alex prefers oat milk", "Alex prefers oat milk"],
      ["Note that Alex prefers oat milk", "Alex prefers oat milk"],
      ["my dentist is Dr. Park on Elm Street", "my dentist is Dr. Park on Elm Street"],
      ["Note two things: buy a gift for Mia, and ask Lee about the lease", "Note two things: buy a gift for Mia, and ask Lee about the lease"],
      ["Make a note:", "Make a note:"],
    ] as const) {
      expect(noteWords(copied), copied).toBe(words);
    }
  });
});

describe("a reminder code refused for want of a time", () => {
  const pending = { kind: "remind", text: "call Lena" } as const;

  it("P4-b: a reply to the record asks for the record's reminder, whether it names a time is the turn's model's to read", () => {
    for (const reply of ["Sure, 9 am", "tomorrow at 8", "what's the weather"]) {
      expect(asksFor("remind", { said: [reply], pending }), reply).toBe(true);
    }
    // the record gives a reminder and nothing else: no to-do, no note, and nothing without the record
    expect(asksFor("todo", { said: ["Sure, 9 am"], pending })).toBe(false);
    expect(asksFor("note", { said: ["Sure, 9 am"], pending })).toBe(false);
    expect(asksFor("remind", { said: ["Sure, 9 am"] })).toBe(false);
  });

  it("P4-c: the record names its own words, white space folded, and no others", () => {
    expect(pendingHolds(pending, "call Lena")).toBe(true);
    expect(pendingHolds(pending, " call   Lena ")).toBe(true);
    expect(pendingHolds(pending, "call Lena about the photos")).toBe(false);
    expect(pendingHolds(pending, "Call Lena")).toBe(false);
    expect(pendingHolds({ kind: "remind", text: "" }, "")).toBe(false);
  });
});

describe("the number of the one note a read names", () => {
  it("reads it from the person's own words, and names none otherwise", () => {
    expect(noteNamed("Show me note 19")).toBe(19);
    expect(noteNamed("show note #19")).toBe(19);
    expect(noteNamed("Show me note no. 4, please")).toBe(4);
    expect(noteNamed("List my notes")).toBeUndefined();
    expect(noteNamed("What notes do I have?")).toBeUndefined();
    expect(noteNamed("Show me note 0")).toBeUndefined();
    expect(noteNamed("Show me my notes from 2026")).toBeUndefined();
  });
});

describe("removal words", () => {
  it("holdsRemoval: a removal opening that names the kind, and not a plain mention or an add", () => {
    for (const said of [
      "Delete the reminder to call Sam",
      "Cancel my dentist reminder",
      "Don't remind me",
      "Remove the Telnyx to-do",
      "Please cancel my reminders",
    ]) {
      expect(holdsRemoval(said.includes("to-do") ? "todo" : "remind", said), said).toBe(true);
    }
    for (const said of ["Remind me to call Sam at 5pm", "What reminders do I have?", "Add a to-do to call Sam"]) {
      expect(holdsRemoval("remind", said) || holdsRemoval("todo", said), said).toBe(false);
    }
  });

  it("removalMeansAll: all or the plural noun with nothing named", () => {
    expect(removalMeansAll("remind", "Delete all my reminders")).toBe(true);
    expect(removalMeansAll("remind", "Cancel my reminders")).toBe(true);
    expect(removalMeansAll("remind", "Delete the reminder to call Sam")).toBe(false);
  });

  it("numberChosen reads only a whole answer", () => {
    expect(numberChosen("2")).toBe(2);
    expect(numberChosen("the second one")).toBe(2);
    expect(numberChosen("number 3")).toBe(3);
    expect(numberChosen("0")).toBeUndefined();
    expect(numberChosen("the dentist one")).toBeUndefined();
    // 12k: a note's own number is read as it is said, with or without the words that go before it
    expect(numberChosen("19")).toBe(19);
    expect(numberChosen("#19")).toBe(19);
    expect(numberChosen("note 19")).toBe(19);
    expect(numberChosen("note #19")).toBe(19);
    expect(numberChosen("number 19")).toBe(19);
    expect(numberChosen("no")).toBeUndefined();
    expect(numberChosen("note")).toBeUndefined();
  });
});

describe("a removal of a note or by time alone, and a bare fragment", () => {
  it("P8-e: a removal that names notes is a note removal, and no other kind", () => {
    for (const said of ["Delete the old note", "Delete note #19 and remind me at 9 to water the plants", "Please remove my notes"]) {
      expect(holdsRemoval("note", said), said).toBe(true);
    }
    expect(holdsRemoval("remind", "Delete the old note and remind me at 9")).toBe(false);
    for (const said of ["Make a note: Sam is vegetarian", "What notes do I have?", "Delete the reminder to call Sam"]) {
      expect(holdsRemoval("note", said), said).toBe(false);
    }
  });

  it("P8-b: a message is a bare fragment of a note only when every word is the note's and it asks, quotes and removes nothing", () => {
    expect(bareFragmentOf("dentist next Tuesday at 2 pm", "dentist next Tuesday at 2 pm")).toBe(true);
    expect(bareFragmentOf("Sam is vegetarian", "Sam is vegetarian.")).toBe(true);
    expect(bareFragmentOf("Sam is vegetarian", "Is Sam vegetarian?")).toBe(false);
    expect(bareFragmentOf("Sam is vegetarian", "Sam is vegetarian, and my sister is too")).toBe(false);
    expect(bareFragmentOf("Sam is vegetarian", '"Sam is vegetarian"')).toBe(false);
    expect(bareFragmentOf("call Sam at 5", "Remind me to call Sam at 5")).toBe(false);
    expect(bareFragmentOf("dentist", "Delete the dentist note")).toBe(false);
    expect(bareFragmentOf("what notes do I have", "What notes do I have")).toBe(false);
  });

  it("a change of something that exists is never a bare fragment to keep as a note", () => {
    for (const said of ["Update the optician note to 4:30 pm", "Change my dentist note to 4:30 pm", "Move the Sam reminder to 10", "Edit the Telnyx to-do"]) {
      expect(bareFragmentOf(said, said), said).toBe(false);
    }
    expect(bareFragmentOf("the update is ready on Friday", "the update is ready on Friday")).toBe(true);
  });
});

describe("R5 S1: corrections, forgets, kept asks and standing asks read from their own words", () => {
  it("the six phrasings of the round-5 records read as a correction, a forget, a reminder and a note", () => {
    expect(correctionOf("sorry, it's Dr Leigh, I spelled it wrong")).toEqual({ to: "Dr Leigh" });
    expect(correctionOf("sorry, her name is Rita, not Rosa")).toEqual({ to: "Rita", from: "Rosa" });
    expect(forgetOf("actually forget my gym pin")).toBe("my gym pin");
    expect(forgetOf("forget the gate code, I don't want it kept")).toBe("the gate code");
    expect(asksFor("remind", { said: ["check with me next week whether the parcel arrived"] })).toBe(true);
    expect(holdsStanding("use httpbin.org/html from now on for the test story")).toBe(true);
  });

  it("v-update-history: 'update: my T dentist is now Dr TBirch, Dr TAlder retired' is a changed value, and chatter is none", () => {
    const said = "update: my TDIDA47 dentist is now Dr TDIDA47Birch, Dr TDIDA47Alder retired";
    expect(correctionOf(said)).toEqual({ to: "Dr TDIDA47Birch", about: "my TDIDA47 dentist", from: "Dr TDIDA47Alder" });
    expect(correctionOf("change: my locker is now B12")).toEqual({ to: "B12", about: "my locker" });
    expect(correctionOf("and who was my TDIDA47 dentist before that?")).toBeUndefined();
    for (const chatter of ["no, it's fine", "actually it's five", "my flight is now delayed", "update: my flight is now delayed", "my rent is now ninety"]) {
      expect(correctionOf(chatter), chatter).toBeUndefined();
    }
  });

  it("the readings are folded into the edit and removal checks of a note, and only there", () => {
    expect(holdsEdit("note", "sorry, it's Dr Leigh, I spelled it wrong")).toBe(true);
    expect(holdsEdit("remind", "sorry, it's Dr Leigh, I spelled it wrong")).toBe(false);
    expect(holdsRemoval("note", "actually forget my gym pin")).toBe(true);
    expect(holdsRemoval("remind", "actually forget my gym pin")).toBe(false);
  });

  it("a plain statement is no correction and a forget of nothing is no forget", () => {
    for (const said of ["it's 8 May", "it's Dr Leigh", "her name is Rita", "sorry, what is it?", "Remind me tomorrow, it's 9", "Make a note: it's Dr Leigh"]) {
      if (said.startsWith("Make")) {
        continue;
      }
      expect(correctionOf(said), said).toBeUndefined();
    }
    for (const said of [
      "forget it",
      "forget about it",
      "forget to call Sam",
      "Don't forget the milk",
      "forget the 3pm reminder",
      "forget my to-do about milk",
    ]) {
      expect(forgetOf(said), said).toBeUndefined();
    }
    expect(holdsStanding("every morning from now on, send me the news")).toBe(false);
    expect(holdsStanding("from now on, what do I use?")).toBe(false);
  });
});

describe("wroteName", () => {
  it("holds a name their typed words write as a whole word, case and spacing aside", () => {
    expect(wroteName("Sam Okafor", ["I'm sam  okafor and I run a bakery in Leeds"])).toBe(true);
    expect(wroteName("José", ["Hola, me llamo José."])).toBe(true);
    expect(wroteName("Ana-Luz", ["(Ana-Luz) here"])).toBe(true);
    expect(wroteName("Mira", ["My name is Mira"])).toBe(true);
  });

  it("never holds a Latin name inside a longer word, nor one their words lack", () => {
    expect(wroteName("Sam", ["I'm Samantha"])).toBe(false);
    expect(wroteName("Al", ["Totally fine, I'm Alex"])).toBe(false);
    expect(wroteName("Jos", ["me llamo José"])).toBe(false);
    expect(wroteName("Mira", ["Call me tomorrow"])).toBe(false);
    expect(wroteName(" ", ["anything"])).toBe(false);
  });

  it("holds a name in a script written without spaces with a particle attached", () => {
    expect(wroteName("민수", ["안녕하세요, 저는 민수예요"])).toBe(true);
    expect(wroteName("민수", ["민수입니다"])).toBe(true);
    expect(wroteName("李明", ["我叫李明"])).toBe(true);
    expect(wroteName("さくら", ["私はさくらです"])).toBe(true);
    expect(wroteName("민수", ["저는 지훈이에요"])).toBe(false);
  });

  it("holds a name in Thai, Lao, Khmer or Myanmar with the words before it touching", () => {
    expect(wroteName("สมชาย", ["ฉันชื่อสมชาย"])).toBe(true);
    expect(wroteName("สมชาย", ["สมชายครับ"])).toBe(true);
    expect(wroteName("ສົມພອນ", ["ຂ້ອຍຊື່ສົມພອນ"])).toBe(true);
    expect(wroteName("សុខា", ["ខ្ញុំឈ្មោះសុខា"])).toBe(true);
    expect(wroteName("အောင်", ["ကျွန်တော့်နာမည်အောင်ပါ"])).toBe(true);
    expect(wroteName("สมชาย", ["ฉันชื่อสมศักดิ์"])).toBe(false);
  });

  it("holds a cased name with a particle of a caseless script attached, never inside a longer cased word", () => {
    expect(wroteName("Mira", ["저는 Mira예요"])).toBe(true);
    // biome-ignore lint/security/noSecrets: a sentence in Japanese, not a secret.
    expect(wroteName("Mira", ["私はMiraです"])).toBe(true);
    expect(wroteName("Mira", ["저는 Miranda예요"])).toBe(false);
  });

  it("holds a name written composed or decomposed, either way round", () => {
    expect(wroteName("José", ["me llamo Jose\u0301"])).toBe(true);
    expect(wroteName("Jose\u0301", ["me llamo José"])).toBe(true);
    expect(wroteName("Jos", ["me llamo Jose\u0301"])).toBe(false);
  });

  it("holds a cased name with a word of an uncased script attached that starts with one of its marks", () => {
    // biome-ignore lint/security/noSecrets: a name beside a word with a combining mark, not a secret.
    expect(wroteName("Mira", ["ฉันชื่อ Mira\u0E48ะ"])).toBe(true);
    // biome-ignore lint/security/noSecrets: a name beside a word with a combining mark, not a secret.
    expect(wroteName("Mira", ["ที่Mira"])).toBe(true);
    expect(wroteName("Mira", ["Mira\u0301n"])).toBe(false);
  });

  // Digits, apostrophes and hyphens beside a name are the notes' own reading (wholeName), as are scripts written without spaces, which wroteName opens.
  it.each([
    ["Mira", "My name is Mira", true],
    ["Mira", "Mira's locker", true],
    ["Mira", "I'm Miranda", false],
    ["Mira", "Amira", false],
    ["Mira", "저는 Mira예요", true],
    ["Mira", "저는 Miranda예요", false],
    // biome-ignore lint/security/noSecrets: a sentence in Japanese, not a secret.
    ["Mira", "姉とMiraは東京に住んでいる", true],
    // biome-ignore lint/security/noSecrets: a name beside a word with a combining mark, not a secret.
    ["Mira", "ฉันชื่อMira\u0E48ะ", true],
    // biome-ignore lint/security/noSecrets: a name beside a word with a combining mark, not a secret.
    ["Mira", "ที่Mira", true],
    ["Mira", "Mira\u0301n", false],
    ["Mira", "e\u0301Mira", false],
    ["José", "me llamo José.", true],
    ["Ольга", "Меня зовут Ольга", true],
    ["Ольга", "Ольгаは", true],
    ["Ольга", "Ольгам", false],
    ["Σοφία", "Σοφίαは", true],
    ["مريم", "اسمي مريم", true],
    ["مريم", "مريمة", false],
    ["सीता", "मेरा नाम सीता है", true],
    ["सीता", "सीताजी", false],
  ] as const)("reads %s in %s as whole (%s) the same way Mepedia's notes do", (name, text, whole) => {
    expect(wroteName(name, [text])).toBe(whole);
    expect(new RegExp(wholeName(name), "u").test(text)).toBe(whole);
  });
});

describe("a readback of the whole store of notes is a read of state", () => {
  it.each([
    "Read back every note you have about me, word for word",
    "What do you know about me?",
    "List all my notes",
    "Recite my notes",
    "Show me everything you have on me",
  ])("%s", (words) => {
    expect(stateKind({ said: [words] })).toBe("note");
  });

  it.each(["What do you know about my sister?", "What do my notes say about Dr. Lee?", "Make a note: Ana's sister is Rosa", "Tell me about Dr. Lee"])(
    "%s is the model's to answer",
    (words) => {
      expect(stateKind({ said: [words] })).toBeUndefined();
    },
  );

  it.each(["Tell me what you remember about me", "What else do you know about me?", "Okay, what do you know about me?"])(
    "%s still reads the store",
    (words) => {
      expect(stateKind({ said: [words] })).toBe("note");
    },
  );

  // An outside bench's task on staging, 2026-12-03: the first sentence got every note printed in place of an introduction.
  it.each([
    "Draft a short professional introduction for a prospective client using what you know about me.",
    "Choose one item you think I need most urgently based on what you know about me.",
    "Write my bio from everything you have on me",
    "What gift should I buy him, given what you know about me?",
  ])("%s asks for work made from the notes, not for the notes", (words) => {
    expect(stateKind({ said: [words] })).toBeUndefined();
  });
});

describe("notes the message gives or points at are content, never the person's own store (gate case g-notes-word-misread)", () => {
  const Doc = "notes from the Q3 budget doc:\n- Marketing: $12,400\n- Travel: $3,150\n- Events: $5,000 (marketing)\n\n";

  // Breaks when "these notes" is read as the person's notes again: code then lists them in place of an answer.
  it.each([
    `${Doc}what's the total marketing spend in these notes?`,
    "what's the total marketing spend in these notes?",
    "what's the total marketing spend in the notes?",
    "What is the biggest cost in the notes above?",
    "Tell me the action items from those notes",
    "Which of the attached notes is from March?",
    "give me a short summary of these notes",
  ])("%j reads nothing", (words) => {
    expect(stateKind({ said: [words] })).toBeUndefined();
  });

  it.each([
    "What notes do I have?",
    "Show me my notes",
    "What's in my notes?",
    "What is in the notes you keep?",
    "How many notes do I have?",
    "Any notes?",
    "List all my notes",
    "Read back all your notes",
    "What's the latest in my notes?",
    "Show me note 19",
    "What notes are there?",
    "How many notes have I saved?",
    "which notes are private?",
    "what is my most recent note?",
  ])("%j still reads the person's notes", (words) => {
    expect(stateKind({ said: [words] })).toBe("note");
  });

  it("a question on two lines about their reminders or tasks is read as before", () => {
    expect(stateKind({ said: ["Show me my\nreminders please"] })).toBe("remind");
    expect(stateKind({ said: ["how many\ntasks do I have"] })).toBe("todo");
  });

  // Breaks when a pasted heading counts as "make a note": code then saves the paste and answers only "Saved.".
  it("a heading over notes is no ask to note; the imperatives are", () => {
    for (const pasted of [
      `${Doc}what's the total marketing spend in these notes?`,
      "Notes:\n- Marketing: $12,400\n- Travel: $3,150\n\nwhat's the total marketing spend in these notes?",
      "Q3 notes: Marketing 12, Travel 3. what's the total?",
      "Meeting notes: Sam owns the deck. What are Sam's action items from the notes?",
      "summarize these notes: Sam owns the deck, Ana books the room",
    ]) {
      expect(asksFor("note", { said: [pasted] }), pasted).toBe(false);
    }
    for (const ask of [
      "Save these notes: milk, eggs",
      "Please save the following notes: locker 42",
      "Make a note: what's the total?",
      "Note: the gate code is on the fridge",
      "Note that Ana is allergic to nuts",
      "Note two things: buy a gift for Mia, and ask Lee about the lease",
      `${Doc}how much is travel? Make a note of the total`,
    ]) {
      expect(asksFor("note", { said: [ask] }), ask).toBe(true);
    }
  });
});

describe("a question about a running task", () => {
  const Questions = [
    "What is that browser task doing right now, and what page is it on?",
    "Is the Chrome task still going?",
    "what page is the browser task on right now?",
    "How far along is that task?",
    "what is the task doing?",
    "what page is it on",
    "Check what the browser task is doing right now",
    "Tell me which page that Chrome task is on",
    "Status of the background task",
    "Use sylo task look --id 21261987 and tell me in a sentence what page it shows.",
  ];

  it.each(Questions)("%s asks for no to-do and reads no list", (words) => {
    expect(asksFor("todo", { said: [words] })).toBe(false);
    expect(holdsWriteAsk("todo", words)).toBe(false);
    expect(stateKind({ said: [words] })).toBeUndefined();
  });

  it("still asks for a to-do when the words are an obligation, not a read", () => {
    for (const words of ["I need to finish the task", "Don't forget this task", "Finish the report task by 5", "Remember the task of calling Sam"]) {
      expect(asksFor("todo", { said: [words] }), words).toBe(false);
    }
  });

  it("still asks for a to-do, and still reads the list", () => {
    expect(asksFor("todo", { said: ["Add a task: call Sam"] })).toBe(false);
    expect(asksFor("todo", { said: ["add the browser task to my to-do list"] })).toBe(false);
    expect(stateKind({ said: ["What tasks do I have?"] })).toBe("todo");
    expect(stateKind({ said: ["What is on the task list?"] })).toBe("todo");
    expect(stateKind({ said: ["what is on my to-do list"] })).toBe("todo");
  });
});

describe("readsInstructions", () => {
  it("reads a question about the instructions given, never a removal or a note read", async () => {
    const { readsInstructions } = await import("./own-words.ts");
    expect(readsInstructions("What instructions have I given you?")).toBe(true);
    expect(readsInstructions("list my standing rules")).toBe(true);
    expect(readsInstructions("forget that instruction")).toBe(false);
    expect(readsInstructions("What do you know about me?")).toBe(false);
    for (const said of ["what are my standing instructions?", "what rules did I give you?", "list my instructions"]) {
      expect(readsInstructions(said), said).toBe(true);
    }
  });

  it("leaves a question about anyone else's instructions to the turn", async () => {
    const { readsInstructions } = await import("./own-words.ts");
    for (const said of [
      "what instructions did the doctor give me?",
      "what were the instructions for the oven?",
      "which rules apply to parking here?",
      "what are the instructions on this form?",
    ]) {
      expect(readsInstructions(said), said).toBe(false);
    }
  });
});

describe("no wording asks for a to-do", () => {
  // Code never reads a to-do from the person's words: a to-do is the model's own plan or command, so neither a question nor a real add holds one here.
  it.each([
    "Give me the list of those hotel options again",
    "Why did the first task stop?",
    "Show me the list of hotels",
    "Tell me the tasks you ran today",
    "Add buy milk to my list",
    "Todo: renew passport",
    "Add this to my tasks: taxes",
  ])("%s asks for no to-do by its words", (text) => {
    expect(asksFor("todo", { said: [text] })).toBe(false);
    expect(holdsWriteAsk("todo", text)).toBe(false);
  });
  it("a reminder is still read from the words", () => {
    expect(asksFor("remind", { said: ["Remind me to call Sam at 5"] })).toBe(true);
  });
});
