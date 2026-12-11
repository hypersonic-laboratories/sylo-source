import { describe, expect, test } from "vitest";
import { deniesHaving } from "./absence-claim.ts";

describe("a reply that says your Sylo has nothing on what was asked", () => {
  test.each([
    // the replies of the import round (Oct 23): both were wrong, the notes held it
    "No health notes have come up for you at all, Mira. Want me to check the pastes once they've been read in?",
    "Nothing came up on allergies, Mira. Not in your notes and not in what's been read in so far.",
    "I don't have that.",
    "I don't have anything on your sister yet.",
    "I don’t have a note about that.",
    "I haven't got your sister's airline.",
    "Sorry, I can't find anything about your landlord.",
    "I don't see any notes on that.",
    "I don't know anything about your landlord yet.",
    "I have no record of a dentist.",
    "I don't know that about you yet.",
    "I'm not seeing anything about it in your notes.",
    "There's nothing in your notes about a gym.",
    "Nothing saved about it.",
    "No notes on that.",
    "That isn't in your notes.",
    "Hmm, nothing turned up for Tiago's job.",
    "Want me to check? I don't have it yet.",
  ])("is one: %s", (text) => {
    expect(deniesHaving(text)).toBe(true);
  });

  test.each([
    "TAP Air Portugal. Inês is a flight attendant there.",
    "Penicillin and shellfish, and you carry an epinephrine pen.",
    "I don't have access to your email from here.",
    "I can't open your calendar until you connect it.",
    "I don't have a browser open right now.",
    "I don't have time to book that today, but tomorrow works.",
    'You said "I don\'t have a dog" last week.',
    "No problem, I'll do it.",
    "Nothing to worry about, it's booked.",
    "I don't think so.",
    "Got it, noted.",
    "Do you have a dentist?",
    "We don't have to decide today.",
    "I don't see why not!",
    "I don't know what the weather will be like.",
    "I don't have strong opinions on that.",
    "I have no idea, honestly.",
    "I have no plans to remind you.",
    "I don't have a body, but I can set the reminder.",
    "Noted. I didn't know you had a sister!",
    "I can't find a flight under $300.",
    "You told me 'I don't have a dog' last week.",
    "No info on pricing from the site.",
    "I don't know that restaurant.",
    "I don't have that kind of power.",
    "Nothing about it worries me.",
    "There are no notes needed for this.",
    "No entries for the race yet.",
  ])("is not: %s", (text) => {
    expect(deniesHaving(text)).toBe(false);
  });
});
