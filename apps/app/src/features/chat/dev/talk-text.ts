/**
 * The words of the dev conversations (./long-history.ts, and Remote's `?same=1` thread, apps/code/fixture.ts): seeded, so the main chat and a Remote thread can be
 * given the same texts and their cost read side by side. Short and long, lists, a heading, a code block.
 */

export function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

const WORDS =
  "the a flight hotel dentist Tuesday train booking reminder invoice passport Lisbon coffee meeting report budget plan call visa mom sister keys parcel".split(
    " ",
  );
export const words = (random: () => number, n: number) => Array.from({ length: n }, () => WORDS[Math.floor(random() * WORDS.length)]).join(" ");

export function personText(random: () => number): string {
  const r = random();
  if (r < 0.7) return words(random, 4 + Math.floor(random() * 14));
  if (r < 0.95) return words(random, 30 + Math.floor(random() * 60));
  return words(random, 200 + Math.floor(random() * 150));
}

export function syloText(random: () => number): string {
  const r = random();
  if (r < 0.3) return `${words(random, 10 + Math.floor(random() * 20))}.`;
  if (r < 0.7) return `${words(random, 60 + Math.floor(random() * 80))}.\n\n- ${words(random, 10)}\n- ${words(random, 10)}\n- ${words(random, 10)}`;
  if (r < 0.85) return `**${words(random, 3)}**\n\n${words(random, 40)}.\n\n\`\`\`\n${words(random, 8)}\n${words(random, 8)}\n\`\`\``;
  return `## ${words(random, 4)}\n\n${words(random, 200 + Math.floor(random() * 250))}.\n\n${words(random, 150)}.`;
}

/** Message `index` (from 0, you first) of the shared conversation: the same words wherever it is drawn. */
export function sameLine(index: number): { from: "person" | "sylo"; text: string } {
  const random = rng(1000 + index);
  return index % 2 === 0 ? { from: "person", text: personText(random) } : { from: "sylo", text: syloText(random) };
}

/** The words of the `seq`th arrival while a thread is open: one short sentence. */
export const arrivalText = (seq: number): string => `${words(rng(seq), 12 + (seq % 40))}.`;
