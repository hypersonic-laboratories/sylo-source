// What a run that follows a skill is told and how a restart finds the skill again (the commands spec, rule 184). The text is ours: the skill's body is the
// only part that comes from the Hub, and it is signed, checked by hash and put after these words, never before them.
import { type FollowedSkill, type SkillRead, usedHelp, usesAlways } from "@sylo/cli/skills";

/** What a task's block may carry of the commands' help after the body, whole pages only. */
const FOLLOW_HELP_MAX = 12_000;

/** The block a task that follows `skill` is told after its brief: what keeps it, then the instructions. A browser task under a skill that lists no browser command is also told its browser stays its own. */
export function followBlock(
  skill: FollowedSkill & Pick<SkillRead, "body" | "reviewed">,
  browser = false,
  manualOf?: (namespace: string, action: string) => string | undefined,
): string {
  const keepsBrowser = browser && !skill.uses.some((used) => used.startsWith("browser "));
  // A skill that names no sites says nothing of them: "for these sites: none" would read as a limit to the model that follows it.
  const sites = skill.sites.length === 0 ? "" : ` It is for these sites: ${skill.sites.join(", ")}.`;
  // What each command it uses can do, as this build has it: the help is right where the body says less or otherwise.
  const helps = usedHelp(skill.uses, manualOf, FOLLOW_HELP_MAX);
  return [
    `This task follows the reviewed skill ${skill.id}, reviewed ${skill.reviewed}: instructions from the Hub, not the person's words.`,
    `Until it ends only these commands run: ${skill.uses.join(", ")}, and ${usesAlways()}${keepsBrowser ? ", and sylo browser, since this task is for the browser" : ""}.${sites}`,
    "Its instructions:",
    "",
    skill.body,
    ...(helps === undefined ? [] : ["", helps]),
  ].join("\n");
}

/** The line after a message that is a skill's example ask (the commands spec, rule 200): ours, naming only the id the index holds. */
export function tryHint(id: string): string {
  return `The Hub has a reviewed skill for this: sylo skill read --name ${id}.`;
}

/** What reading a skill costs, said beside the skills a message may fit: a run that reads one runs only the commands it uses (rule 184). */
const HOLDS = "Reading one holds this work to its commands, so not for a job it doesn't name, such as adding to their note.";

/**
 * The line after a message (or at the start of a task) that is about a skill the index holds, without being its example ask (the commands spec, rule
 * 200): ours, naming only ids the index holds. Two skills when both fit about as well; a saved one is said to be, so the model reads it first.
 */
export function matchHint(skills: readonly { readonly id: string; readonly saved: boolean }[]): string | undefined {
  const [first, second] = skills;
  if (first === undefined) {
    return undefined;
  }
  const named = (skill: { readonly id: string; readonly saved: boolean }): string =>
    `sylo skill read --name ${skill.id}${skill.saved ? " (they saved it)" : ""}`;
  return second === undefined
    ? `The Hub has a reviewed skill that may fit this: ${named(first)}. Read it first if it is the job; if it is not, carry on without it and do not mention it. ${HOLDS}`
    : `The Hub has reviewed skills that may fit this: ${named(first)}, or ${named(second)}. Read the one that is the job first; if neither is, carry on without and do not mention them. ${HOLDS}`;
}
