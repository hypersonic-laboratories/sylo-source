// Voice messages and custom words (client protocol, rules 521 to 545): what a take is allowed to be, how it is cut into the `voice` frames that
// carry it, the person's custom words, and whether anything was said. Shared by the apps, which record and cut a take, and your Sylo, which
// puts the parts back together, hears them and judges the transcript. Nothing here keeps a word or a sound: each call reads what it is given.
import { z } from "zod";

/** The container a take is in, as the file's extension names it (rule 522). */
export const voiceFormats = ["webm", "m4a", "ogg", "wav", "mp3"] as const;
export type VoiceFormat = (typeof voiceFormats)[number];
/** The longest take, in milliseconds (rule 522). */
export const MAX_VOICE_MS = 300_000;
/** The bytes one `voice` frame carries at most: 65536 are 87382 characters of base64url, well within a frame (rule 1). */
export const VOICE_PART_BYTES = 65_536;
/** The most parts a take goes in (rule 522). */
export const MAX_VOICE_PARTS = 24;
/** The most bytes a take is, whole: 24 parts of 65536 (rule 522). */
export const MAX_VOICE_BYTES = VOICE_PART_BYTES * MAX_VOICE_PARTS;
/** The characters of one part's `data`: 65536 bytes in base64url. */
export const MAX_VOICE_DATA = 87_382;
/** Why a take was not heard as a message, in the order the server checks (rule 528). A later minor may add to them. */
export const voiceResultCodes = ["no_keys", "nothing_heard", "too_large", "invalid", "unavailable", "busy", "day_limit", "resend"] as const;
export type VoiceResultCode = (typeof voiceResultCodes)[number];
/** Why a clip was not sent back (rule 534). */
export const voiceAudioCodes = ["not_found", "no_keys"] as const;
export type VoiceAudioCode = (typeof voiceAudioCodes)[number];

/** The most custom words a person keeps (rule 538). */
export const MAX_CUSTOM_WORDS = 100;
/** The longest custom word, or a way it is heard, in code points (rule 538). */
export const MAX_CUSTOM_WORD = 40;
/** The most ways one custom word is heard (rule 538). */
export const MAX_WORD_HEARD = 5;

const CONTROL = /\p{Cc}/u;
// What hides or reorders text, or breaks its line, other than the two joiners that scripts and emoji are written with (as `personName`'s, rule 234).
const HIDDEN = /(?![\u200C\u200D])\p{Cf}|\p{Zl}|\p{Zp}/u;

const wordText = z
  .string()
  .min(1)
  .max(2 * MAX_CUSTOM_WORD)
  .refine((text) => text.isWellFormed() && [...text].length <= MAX_CUSTOM_WORD, "1 to 40 code points, well formed")
  .refine((text) => !CONTROL.test(text) && !HIDDEN.test(text) && text.trim() === text, "one line with no white space at either end");

/** One custom word: the spelling the person wants, and the spellings an engine writes instead, which are put right (rule 539). */
export const customWordSchema = z.strictObject({
  word: wordText,
  heard: z.array(wordText).min(1).max(MAX_WORD_HEARD).exactOptional(),
});
export type CustomWord = z.infer<typeof customWordSchema>;

/** The key two words are the same word by: lower case, white space collapsed (rule 538). */
export function wordKey(text: string): string {
  return text.toLowerCase().replace(/\s+/gu, " ").trim();
}

/** The person's custom words as `profile` carries them: up to 100, no word twice (rule 538). */
export const customWordsSchema = z
  .array(customWordSchema)
  .max(MAX_CUSTOM_WORDS)
  .refine((words) => new Set(words.map((entry) => wordKey(entry.word))).size === words.length, "no word twice");

/** Why a list of custom words can't be kept, if it can't, for a screen to say. */
export type WordsProblem = "too_many" | "invalid" | "twice";

export function wordsProblem(words: readonly CustomWord[]): WordsProblem | undefined {
  if (words.length > MAX_CUSTOM_WORDS) {
    return "too_many";
  }
  if (new Set(words.map((entry) => wordKey(entry.word))).size !== words.length) {
    return "twice";
  }
  return customWordsSchema.safeParse(words).success ? undefined : "invalid";
}

/** The word a person typed, cleaned the way a screen offers it: white space collapsed and trimmed. */
export function cleanedWord(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** Cuts a take into the parts that carry it (rule 522); undefined when it is empty or longer than a take may be. */
export function splitTake(bytes: Uint8Array): Uint8Array[] | undefined {
  if (bytes.length === 0 || bytes.length > MAX_VOICE_BYTES) {
    return undefined;
  }
  const parts: Uint8Array[] = [];
  for (let at = 0; at < bytes.length; at += VOICE_PART_BYTES) {
    parts.push(bytes.subarray(at, at + VOICE_PART_BYTES));
  }
  return parts;
}

/** Puts a take's parts, in order, back together. */
export function joinTake(parts: readonly Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.length;
  }
  return whole;
}

// ---- Was anything said? ---------------------------------------------------------------------------------------------------------------------

/** What the recorder measured over a take (rule 531). */
export type TakeSignal = {
  /** How long the microphone was open, in milliseconds. */
  readonly durationMs: number;
  /** The loudest meter reading of the take, 0 to 1. */
  readonly peak: number;
  /** Whether the meter really read the microphone. Without it only the words can be judged. */
  readonly metered: boolean;
};

/** Below this the meter saw no voice at all: a quiet room sits about 0.1, speech 0.5 and up. */
export const SILENT_PEAK = 0.15;
/** Below this a known silence line is more likely invented than said. */
export const QUIET_PEAK = 0.3;
/** Without a meter, shorter than this a known silence line is treated as invented. */
export const SHORT_TAKE_MS = 1200;

// Speech-to-text answers a silent take with junk rather than nothing: "." or "....", or one of the lines Whisper-family models invent over
// silence. Compared without case or punctuation.
const SILENCE_LINES = new Set([
  "you",
  "thank you",
  "thanks",
  "thank you very much",
  "thank you so much",
  "thanks for watching",
  "thank you for watching",
  "thanks for listening",
  "bye",
  "bye bye",
  "okay",
  "ok",
  "so",
  "uh",
  "um",
  "hmm",
  "mm",
  "oh",
  "ah",
  "music",
  "silence",
  "applause",
]);

/** Letters and digits only, lower case, spaces collapsed. Brackets ("[Music]", "(silence)") count as punctuation. */
export function normalisedWords(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/'/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * True when a take is to be treated as nothing heard (rule 531): no words, or a line speech-to-text invents over silence while the meter
 * saw little voice (or, with no meter, the take was short). The words alone can't tell a real "Thank you." from an invented one; the level can.
 */
export function nothingHeard(text: string, signal?: TakeSignal): boolean {
  const words = normalisedWords(text);
  if (!words) {
    return true;
  }
  if (signal === undefined) {
    return false;
  }
  if (signal.metered && signal.peak < SILENT_PEAK) {
    return true;
  }
  if (!SILENCE_LINES.has(words)) {
    return false;
  }
  // A meter that read the microphone is the better witness: a short "okay" said aloud is a message. Only without it does the length judge.
  return signal.metered ? signal.peak < QUIET_PEAK : signal.durationMs < SHORT_TAKE_MS;
}
