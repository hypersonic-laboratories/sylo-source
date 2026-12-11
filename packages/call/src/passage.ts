// The passage a person reads aloud to make their own voice for calls (client protocol, rule 716): the app shows it, the voice consent names it
// by its SHA-256 (crypto objects spec, rule 164), and the person's Sylo checks that the take, heard, is it. One text for all three, so a take
// read from one build is checked against the same words by the other. About 30 seconds at an easy pace, with the sounds English needs.

/** What the person reads aloud. Changing a word changes what every consent signed after names; one signed before still names its own. */
export const VOICE_PASSAGE =
  "Hi, it’s me. I’m calling about the appointment next Thursday. Could we move it to the morning instead, around nine? If that doesn’t work, Friday afternoon is fine too. Thanks so much for your help, and have a great rest of your day.";
