// What the list of made skills adds to a message, measured as the prompt prefix is (`pnpm prompt:measure`): at 0, 5 and 30 skills. It comes after the
// history, on the person's message, so it is outside the cached prefix and the prefix limit; its own cap is `MADE_SKILLS_MAX_TOKENS`.
import { estimateTokens } from "@sylo/protocol/tokens";
import { MADE_SKILLS_MAX_TOKENS, MADE_SKILLS_MOST, madeSkillsBlock } from "./learned-skills.ts";

/** A made skill as long as its title and line may be shown (40 and 80 characters), so the largest list is measured. */
const measured = (k: number) => ({
  id: `made-skill-number-${String(k).padStart(2, "0")}`,
  title: `A skill title of forty characters, no ${String(k).padStart(2, "0")}`,
  subtitle: `What this skill is for, said in one line as long as a line may be shown: ${String(k).padStart(2, "0")}`,
});

/** The list's size, in estimated tokens with the blank line before it, for `count` skills and `waiting` rewrites: 0 where nothing is added. */
export function measureMadeSkills(count: number, waiting: number): number {
  const block = madeSkillsBlock(
    Array.from({ length: count }, (_, k) => measured(k)),
    waiting,
  );
  return block === undefined ? 0 : estimateTokens(`\n\n${block}`);
}

/** The list's size at 0, 5 and 30 skills, with rewrites waiting at the largest, as the prefix measure writes its own. */
export function formatMadeSkillsMeasures(): string[] {
  const counts = [0, 5, 30];
  return [
    `Made skills after a message, estimated tokens (after the history, outside the cached prefix; at most ${MADE_SKILLS_MOST} skills and ${MADE_SKILLS_MAX_TOKENS} tokens)`,
    `${"skills".padEnd(14)}${counts.map((count) => String(count).padStart(8)).join("")}`,
    `${"list".padEnd(14)}${counts.map((count) => String(measureMadeSkills(count, count === 30 ? 3 : 0)).padStart(8)).join("")}`,
  ];
}
