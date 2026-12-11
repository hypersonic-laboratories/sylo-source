/**
 * A reply to Muse's own prompt (features/mepedia/assistants `MUSE_PROMPT`), as Muse writes it: its curated MEMORY.md first, then its dated daily notes
 * newest first, each starting at a `=== <path> ===` line, and every line of text of a daily note beginning with that note's date. Every person, place
 * and order here is made up. It is made to the shape of a real reply (measured 2026-10-20), not copied from one.
 */

export const MUSE_REPLY = `=== ~/MEMORY.md ===

MEMORY.md
Facts
Name: Priya Raman (goes by Pri)
Phone: Pixel 9 Pro, paired as "Pri's Pixel".
Lives in Austin, Texas since March 2025; moved from Chicago.
Works as a product designer at Lumen Labs; her manager is Tom Okafor.
Partner: Dev Mehta. They adopted a greyhound named Biscuit.
Gym: climbing at Summit Austin on Tuesdays and Thursdays.
Preferences
Prefers window seats and morning flights.
Vegetarian, and allergic to shellfish.
Likes K-indie playlists while she works.
Commitments
Her sister Anika's wedding is on 14 November 2026 in Pune; Pri is booking the flights.
Wants a weekly Sunday summary of the week's plans.

=== ~/memory/2026-10-19.md ===
2026-10-19: - [fact|high] Pri booked a TAP flight to Lisbon for 12 November, seat 14C.
2026-10-19: - [event|medium] Biscuit had his annual vet check at Barton Springs Animal Clinic; all clear.
2026-10-19: ## Demoted from MEMORY.md
2026-10-19: - Old gym: Pri used to climb at Austin Bouldering Project until 2026-08.
2026-10-19: Dev will pick up Pri's sister Anika from the airport on 13 November.

=== ~/memory/2026-10-18.md ===
2026-10-18: - [event|medium] Pri adopted a greyhound named Biscuit from the shelter on Burnet Road.
2026-10-18: - [preference|medium] Pri asked for vegetarian restaurants only when a booking is for the team.
2026-10-18: Tom Okafor moved the design review to Thursday at 3pm.
`;

/** What the notes say with a date in front of them, as the reading is to keep: each date with the words after it. */
export const MUSE_DATED = [
  ["2026-10-19", "- [fact|high] Pri booked a TAP flight to Lisbon for 12 November, seat 14C."],
  ["2026-10-19", "- [event|medium] Biscuit had his annual vet check at Barton Springs Animal Clinic; all clear."],
  ["2026-10-19", "Dev will pick up Pri's sister Anika from the airport on 13 November."],
  ["2026-10-18", "- [event|medium] Pri adopted a greyhound named Biscuit from the shelter on Burnet Road."],
  ["2026-10-18", "Tom Okafor moved the design review to Thursday at 3pm."],
] as const;
