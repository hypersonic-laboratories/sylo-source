/**
 * Calls: the sample call a dev build plays (./sample.ts), behind dev routes alone. Facts only: who your Sylo calls, what the call is about,
 * the words on both sides, the one thing it asks you mid-call, and what came of it. The screens own the look.
 *
 * Your Sylo always says first who it is, that it is an AI, who it calls for and how the call is captured (it never passes as a person). It
 * stays inside what you approved: here it may book the every-other-week plan if a visit is under $150, and nothing is paid on the call.
 */

export type Speaker = "sylo" | "them" | "you";

/**
 * One step of the sample, in order. `pause`: ms of quiet before it starts. A line is said word by word; a filler is one of your Sylo's fixed
 * lines; an ask waits on you (rule 704), with the line your Sylo says once you answer, or the one it says when no answer comes in time.
 */
export type ScriptLine =
  | { readonly speaker: "sylo" | "them"; readonly text: string; readonly pause: number; readonly filler?: true }
  | {
      readonly ask: string;
      readonly options: readonly string[];
      readonly pause: number;
      /** What your Sylo says with the answer: `{answer}` stands for it. */
      readonly answered: string;
      readonly noAnswer: string;
    };

export type CallScript = {
  readonly id: string;
  /** The business, as the call names it. */
  readonly name: string;
  readonly number: string;
  /** What the call is about, in your words: the screen's title. */
  readonly topic: string;
  /** The person on the other end, for the sample's words alone. */
  readonly person: string;
  readonly lines: readonly ScriptLine[];
  readonly outcome: { readonly summary: string; readonly facts: readonly string[] };
};

/**
 * How long the booked pool call ran, one number for every place the sample shows it: the chat's done card, the ended call screen and the kept
 * call in Calls (whose recording runs to it). The spoken lines end well inside it.
 */
export const POOL_CALL_SECONDS = 106;

export const POOL_CALL: CallScript = {
  id: "pool",
  name: "BlueWave Pool Service",
  number: "+14165550187",
  topic: "Pool cleaning",
  person: "Dana",
  lines: [
    { speaker: "them", pause: 600, text: "BlueWave Pool Service, this is Dana." },
    {
      speaker: "sylo",
      pause: 700,
      text: "Hi Dana, this is Sylo, an AI calling for Carla Mendes. This call is recorded and transcribed. She asked you for a quote on pool maintenance last week and would like to get scheduled.",
    },
    { speaker: "them", pause: 900, text: "Oh, great, I have Carla’s quote right here. Did she want weekly, or every other week?" },
    { speaker: "sylo", pause: 600, text: "Every other week, please. When could you start?" },
    { speaker: "them", pause: 1400, text: "Let me look… I can do Thursday the 15th at 9 AM, or Friday the 16th at 2." },
    { speaker: "sylo", pause: 500, text: "One moment, let me check.", filler: true },
    {
      ask: "BlueWave can start Thursday the 15th at 9 AM or Friday the 16th at 2 PM. Which works?",
      options: ["Thursday 9 AM", "Friday 2 PM", "Either works"],
      pause: 400,
      answered: "Thanks for waiting. {answer}, please. What’s the price per visit?",
      noAnswer: "Thanks for waiting. Carla will confirm the day with you. What’s the price per visit?",
    },
    { speaker: "them", pause: 800, text: "It’s $140 a visit, chemicals included. You pay after each visit, nothing up front." },
    { speaker: "sylo", pause: 700, text: "Perfect, please book it. Could you text the confirmation to the number on Carla’s quote?" },
    { speaker: "them", pause: 1100, text: "Done. She’ll get a text in a minute. Anything else?" },
    { speaker: "sylo", pause: 600, text: "That’s everything. Thanks for your help, Dana." },
    { speaker: "them", pause: 500, text: "You’re welcome, have a good one!" },
  ],
  outcome: {
    summary: "Booked every-other-week pool cleaning with BlueWave.",
    facts: [
      "First visit as you picked",
      "Repeats every other week",
      "$140 a visit, chemicals included",
      "Paid after each visit, nothing up front",
      "Confirmation by text",
    ],
  },
};

export const CALL_SCRIPTS: Record<string, CallScript> = { pool: POOL_CALL };
