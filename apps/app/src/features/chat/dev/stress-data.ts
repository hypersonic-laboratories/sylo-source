// The stress chat's sample data (./stress.ts): a thread of every shape the chat draws, and a long reply cut into model-sized tokens. The same
// every run (seeded), so two runs of the stress chat compare.
import { LEGACY_SPLIT_UNTIL } from "../legacy-split";

/** One message of the stress thread, as long-history.ts writes its lines. */
export type StressLine = {
  seq: number;
  at: number;
  from: "person" | "sylo";
  text: string;
  id: string;
  /** Your Sylo's turn that wrote it: a reply from before one reply became one message is looked at as a part of an old split reply (../legacy-split.ts). */
  turn?: string;
  replyTo?: string;
  image?: { w: number; h: number };
  reaction?: string;
};

export const STRESS_STATE = "long-history-stress";
/** The lump script on a short thread (./lump.ts): a reply after a stall, then the fast reply. */
export const LUMP_STATE = "long-history-lump";
export const LUMP_SIZE = 300;
export const STRESS_SIZE = 2000;
const DAY = 24 * 3600 * 1000;

export function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const WORDS =
  "the a flight hotel dentist Tuesday train booking reminder invoice passport Lisbon coffee meeting report budget plan call visa mom sister keys parcel museum ferry".split(
    " ",
  );
export const words = (random: () => number, n: number) => Array.from({ length: n }, () => WORDS[Math.floor(random() * WORDS.length)]).join(" ");

function table(random: () => number, rows: number, cols: number): string {
  const head = Array.from({ length: cols }, (_, i) => `${words(random, 1)} ${i + 1}`);
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const body = Array.from({ length: rows }, () => line(Array.from({ length: cols }, () => words(random, 1 + Math.floor(random() * 3)))));
  return [line(head), line(head.map(() => "---")), ...body].join("\n");
}

function code(random: () => number, lines: number): string {
  const body = Array.from({ length: lines }, (_, i) => `  const ${words(random, 1)}${i} = plan("${words(random, 3)}", ${Math.floor(random() * 100)});`);
  return ["```ts", "function trip() {", ...body, "}", "```"].join("\n");
}

export function syloText(random: () => number): string {
  const r = random();
  if (r < 0.25) return `${words(random, 10 + Math.floor(random() * 20))}.`;
  if (r < 0.5)
    return `${words(random, 60 + Math.floor(random() * 80))}.\n\n- ${words(random, 10)}\n- **${words(random, 2)}** ${words(random, 8)}\n- ${words(random, 10)}`;
  if (r < 0.65) return `Here is the plan:\n\n${table(random, 4 + Math.floor(random() * 6), 3 + Math.floor(random() * 3))}\n\n${words(random, 30)}.`;
  if (r < 0.8) return `**${words(random, 3)}**\n\n${words(random, 40)}.\n\n${code(random, 4 + Math.floor(random() * 10))}`;
  return `## ${words(random, 4)}\n\n${words(random, 200 + Math.floor(random() * 250))}.\n\n1. ${words(random, 12)}\n2. ${words(random, 12)}\n\n${words(random, 150)}.`;
}

function personText(random: () => number): string {
  const r = random();
  if (r < 0.7) return words(random, 4 + Math.floor(random() * 14));
  if (r < 0.95) return words(random, 30 + Math.floor(random() * 60));
  return words(random, 200 + Math.floor(random() * 150));
}

/** What a reply quotes when it answers an email no message of the thread holds: its row asks whose words it answers on every write, and finds none. */
const EMAIL_QUOTE = "> From: Jo Park\n> The invoice for March is attached, due on the 14th.\n\n";

/**
 * The stress thread: `size` messages in the main chat, oldest first, numbered from 1. Its older half was written in the month before one reply became
 * one message (../legacy-split.ts) and the rest since, whatever day it runs; each reply of your Sylo's has its turn, and one in 25 quotes an email.
 */
export function stressLines(size: number, now: number): StressLine[] {
  const random = rng(11);
  const lines: StressLine[] = [];
  const half = Math.floor(size / 2);
  const since = (Math.max(now, LEGACY_SPLIT_UNTIL + DAY) - LEGACY_SPLIT_UNTIL) / Math.max(1, size - half);
  for (let n = 0; n < size; n++) {
    const from = n % 2 === 0 ? "person" : "sylo";
    const line: StressLine = {
      seq: n + 1,
      // whole milliseconds: a frame's time is an integer, and a pretend Sylo refuses one that is not
      at: Math.round(n < half ? LEGACY_SPLIT_UNTIL - 30 * DAY + n * ((30 * DAY) / half) : LEGACY_SPLIT_UNTIL + (n - half) * since),
      from,
      text: from === "person" ? personText(random) : `${n % 50 === 7 ? EMAIL_QUOTE : ""}${syloText(random)}`,
      id: from === "person" ? `c-${n}` : `m-${n}`,
      ...(from === "sylo" ? { turn: `turn-${n}` } : null),
    };
    if (from === "person" && random() < 0.1 && n > 4) line.replyTo = `m-${n - 1 - 2 * Math.floor(random() * 3)}`;
    if (from === "person" && random() < 0.06) line.image = { w: 800 + Math.floor(random() * 800), h: 600 + Math.floor(random() * 1000) };
    if (random() < 0.08) line.reaction = random() < 0.5 ? "❤️" : "👍";
    lines.push(line);
  }
  return lines;
}

/** A long answer in the shapes that cost the most to draw as they stream: prose, a list, a table that grows row by row, a code block. */
export function stressReply(seed: number, scale = 1): string {
  const random = rng(seed);
  return [
    `## ${words(random, 4)}`,
    `${words(random, Math.round(90 * scale))}.`,
    `- **${words(random, 2)}** ${words(random, 14)}\n- ${words(random, 16)}\n- ${words(random, 12)}`,
    table(random, Math.round(12 * scale), 5),
    `${words(random, Math.round(70 * scale))}.`,
    code(random, Math.round(20 * scale)),
    `${words(random, Math.round(120 * scale))}.`,
  ].join("\n\n");
}

/** Splits text into model-sized tokens (about four characters, spaces kept), as a model's stream brings them. */
export function tokens(text: string): string[] {
  return text.match(/\s*\S{1,4}|\s+/g) ?? [text];
}
