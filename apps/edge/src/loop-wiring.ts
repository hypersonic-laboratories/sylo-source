// The one loop every Sylo runs: how the object's turns and tasks are built from it, and how its skills, hints and gates are put in front of a turn or a task.
import type { CommandGate, GateCall } from "@sylo/cli/autonomy";
import type { PodBundles } from "@sylo/cli/pod-bundles";
import type { Skills } from "@sylo/cli/skills";
import { type ChatView, Turns } from "@sylo/loop/chats";
import { LOOP_TURNS_OPTIONS, loopModel, loopRunsOptions, loopTool, withoutSpeculation } from "@sylo/loop/loop-ways";
import {
  guideFor,
  HUB_ASK_LINE,
  type InstalledSkill,
  installedMatched,
  installedSkillsOf,
  isAboutAsk,
  isAppAsk,
  isHubAsk,
  LAB_SKILLS,
  type ModeSkills,
  modeSkillHint,
  modeSkills,
  nameResolved,
  type ResolvedSkill,
  resolveSkills,
  type SkillView,
} from "@sylo/loop/mode-skills";
import { asksDraftOnly } from "@sylo/loop/reply-facts";
import { Runs, type RunsHost, type RunsOptions } from "@sylo/loop/runs";
import type { SyloTool } from "@sylo/loop/sylo-tool";
import type { TurnsHost } from "@sylo/loop/turns";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { readDeployment } from "./env.ts";
import type { HubSkill } from "./skills/hub.ts";
import { matchFor } from "./skills/search.ts";
import { parseSyloName } from "./sylo-name.ts";

/** An account's id, from its object's name `<account>.main`; a dev user's id. */
export function loopModeAccount(name: string | undefined): string | undefined {
  const parsed = name === undefined ? undefined : parseSyloName(name);
  if (parsed === undefined) {
    return undefined;
  }
  return parsed.kind === "account" ? encodeBase64url(parsed.account) : parsed.user;
}

/** The keys older builds kept for the mode in effect, removed from an object's storage when it loads. */
const LEFT_KEYS = ["loop_mode.setting", "loop_mode.work"] as const;

export function forgetLeftModeKeys(kv: SyncKvStorage): void {
  for (const key of LEFT_KEYS) {
    kv.delete(key);
  }
}

/** The skills installed on the person's Sylo right now and the built-in ones they turned off, or none where the mode offers no pod bundles: the hint after a message matches them by their own words. */
export type InstalledNow = () => Promise<{ readonly skills: readonly InstalledSkill[]; readonly off: readonly string[] }>;

const viewNow = async (installed: InstalledNow): Promise<SkillView> => {
  const { skills, off } = await installed();
  return { installed: skills, off };
};

/**
 * The line that names the person's installed pod apps after a message or a brief, apart from the skill line: the skill hint keeps only the skills of the Hub's line,
 * so a line about apps would be dropped by it, and a Hub match must not hide it. Both lines go to the model, the skill line first.
 */
export interface TurnsAppsHint {
  appsHint?(words: string, input: readonly number[]): Promise<string | undefined>;
}
export interface RunsAppsHint {
  appsHint?(runId: string, brief: string): Promise<string | undefined>;
}

/** The first-message line of a task the person asked an app of: the guide and the bundle commands, said as the job and not as advice. */
export const APP_ASK_LINE = "They asked for an app: read sylo skill read --name create-an-app, make it with sylo bundle and install it.";

/**
 * The shape of a reply, said after the person's message or a task's brief . The opening answer and the question heads make a long reply easy to scan;
 * the line says nothing of links, as the pages the work read are named under the reply by code. Not in the prompt prefix, which is at its limit.
 */
export const REPLY_SHAPE_LINE =
  'Shape of this reply: if the answer fits in one or two lines, write just that, with no formatting. Otherwise open with the answer itself in one or two sentences, then short paragraphs: three sentences at most, a blank line between them. From about 150 words or three paragraphs, split it into two to four parts, each under a short bold line of its own worded as the question it answers (**Whose law is it?**). Anything asked as how to do something (reset, set up, fix, clean, install, cook, change) is the opener sentence and then a numbered list, one action each, the number and its words on one line ("1. Fill the tank"), never the steps run together in a paragraph, even when there are only three. No other headings, and bullets only for a list they asked for.';

/** The shape line for the words it follows: none for a draft asked for alone (a draft is the whole reply, words alone). */
const shapeLineFor = (words: string): string | undefined => (asksDraftOnly(words) ? undefined : REPLY_SHAPE_LINE);

/** The skill line, the apps line and the shape line, each on its own line; none when none is there. */
const bothLines = (skills: string | undefined, apps: string | undefined, shape?: string): string | undefined => {
  const lines = [skills, apps, shape].filter((line): line is string => line !== undefined);
  return lines.length === 0 ? undefined : lines.join("\n");
};

/**
 * Whether a chat turn's first call is asked ahead of its intake plan: a local deployment with `SPECULATE_FIRST=off` (the edge tests, whose
 * scripted models count every call, so one let go would use up a reply) does not.
 */
export function speculatesFirst(env: { readonly SYLO_ENV?: string | undefined; readonly SPECULATE_FIRST?: string | undefined }): boolean {
  return !(readDeployment(env.SYLO_ENV) === "local" && env.SPECULATE_FIRST === "off");
}

/** The object's turns; the host is one for every chat or one made for each chat's view. */
export function loopTurns<C>(
  installed: InstalledNow,
  host: (TurnsHost<C> & TurnsAppsHint) | ((chat: ChatView) => TurnsHost<C> & TurnsAppsHint),
  speculates: boolean,
): Turns<C> {
  const hostFor = typeof host === "function" ? host : () => host;
  return new Turns<C>((chat) => chatHost(installed, hostFor(chat)), speculates ? LOOP_TURNS_OPTIONS : withoutSpeculation(LOOP_TURNS_OPTIONS));
}

/** One chat's host: the object's own, with the loop's model, tools and hints over it. */
function chatHost<C>(installed: InstalledNow, host: TurnsHost<C> & TurnsAppsHint): TurnsHost<C> {
  return {
    ...host,
    // The chat and the messages pick the model (an Uncensored chat is fixed to its own), so they pass through whole.
    model: (thread, input) => {
      const stream = host.model(thread, input);
      return stream === undefined ? undefined : loopModel(stream);
    },
    tool: (turnId, kind, resumed, store) => {
      const tool = host.tool(turnId, kind, resumed, store);
      return tool === undefined ? undefined : withSkills(loopTool(tool));
    },
    skillHint: async (words, input) => {
      const view = await viewNow(installed);
      return bothLines(skillHintFor(words, false, await host.skillHint?.(words, input), view), await host.appsHint?.(words, input), shapeLineFor(words));
    },
  };
}

/** A skill as the Hub's matcher reads a skill: its title, line, example asks and words (as its description); nothing else of a Hub skill's matters to it. */
const matchable = (each: ResolvedSkill, rank: number): HubSkill => ({
  by: "Sylo",
  review: "sylo",
  id: each.id,
  version: 1,
  title: each.title,
  subtitle: each.line,
  description: each.words.join(" "),
  reviewed: "",
  rank,
  asks: each.asks,
  uses: [],
  sites: [],
  needs: [],
  hash: each.hash ?? "",
  body: "",
  past: [],
  files: [],
});

/** The skills `text` is about, at most two each, by the Hub's own matcher (a task's brief strictly): the installed ones first, then the guides, as the one resolved list has them. */
export function packMatched(set: ModeSkills, text: string, brief: boolean, view: SkillView): string[] {
  const all = resolveSkills(set, view.installed, view.off);
  const own = matchFor(all.filter((each) => each.source !== "builtin").map(matchable), [], text, brief).map((skill) => skill.id);
  const guides = matchFor(all.filter((each) => each.source === "builtin").map(matchable), [], text, brief).map((skill) => skill.id);
  return [
    ...new Set([
      ...own,
      ...guides,
      ...installedMatched(view.installed, text),
      ...(isAppAsk(text) && guideFor(set, "create-an-app") !== undefined ? ["create-an-app"] : []),
      ...(isAboutAsk(text) && guideFor(set, "about-your-sylo") !== undefined ? ["about-your-sylo"] : []),
    ]),
  ];
}

const ABOUT_GUIDE = "about-your-sylo";
const ABOUT_LEAD =
  "They are asking about you. What you are and what makes you different, from the guide that answers it (it is already here: read nothing for it). Answer in your own voice; where the shape of the answer is at the end of their message, follow it:";

/** The line after a message or a brief: the installed skills and the pack skills its words match, then the Hub's own line mapped to what the loop offers. */
export function skillHintFor(text: string, brief: boolean, line: string | undefined, view: SkillView = { installed: [], off: [] }): string | undefined {
  const packed = packMatched(LAB_SKILLS, text, brief, view);
  // An ask about itself is given the guide's text in the turn, never left to the model's choice to read it (it did not, on the person's own words for it): a task's brief keeps the hint.
  const about = brief || !packed.includes(ABOUT_GUIDE) ? undefined : guideFor(LAB_SKILLS, ABOUT_GUIDE)?.body;
  const skill = modeSkillHint(LAB_SKILLS, line, about === undefined ? packed : packed.filter((id) => id !== ABOUT_GUIDE), view);
  // A Hub ask is steered to the Hub's commands (the model went to the browser first, where the Hub's pages do not open).
  const hint = isHubAsk(text) ? [skill, HUB_ASK_LINE].filter((part) => part !== undefined).join("\n") : skill;
  return about === undefined ? hint : [hint, `${ABOUT_LEAD}\n\n${about}`].filter((part) => part !== undefined).join("\n\n");
}

/**
 * A tool whose context reads the loop's own skills in place of the Hub's whole index: the same tool where the work has no skills. The context is the object's
 * `SyloContext`, a plain record, so a copy with its `skills` swapped is the same context otherwise.
 */
export function withSkills<C>(tool: SyloTool<C>): SyloTool<C> {
  const ctx = tool.ctx as {
    readonly skills?: Skills;
    readonly bundles?: PodBundles;
    readonly outsideRead?: () => void;
    readonly skillUsed?: (id: string) => void;
  };
  if (ctx.skills === undefined) {
    return tool;
  }
  // Installed skills are the registry's; one from outside marks the run as a Hub skill read does.
  const sources = {
    ...(ctx.bundles === undefined ? {} : { installed: installedSkillsOf(ctx.bundles) }),
    ...(ctx.outsideRead === undefined ? {} : { outside: ctx.outsideRead }),
    ...(ctx.skillUsed === undefined ? {} : { used: ctx.skillUsed }),
  };
  const skills = modeSkills(LAB_SKILLS, ctx.skills, sources);
  return {
    ...tool,
    ctx: { ...ctx, skills } as C,
  };
}

/**
 * The gate of a turn or task, which a skill holds to no command (rule 184): `inner`, with a read of the build's own guide passing it by. A guide is this build's text,
 * like the prompt, so it marks no outside read and asks no one; a Hub skill is followed as anywhere, and what reads `following()` (outside content) is unchanged.
 */
export function guideGate(installed: InstalledNow, inner: CommandGate | undefined): CommandGate {
  return async (call, signal, asking) => ((await readsGuide(LAB_SKILLS, installed, call)) ? undefined : inner?.(call, signal, asking));
}

/** Whether the call reads the build's own guide as this person has it: an off guide and one an installed skill replaces go through `inner` (the read itself answers or marks the run). */
async function readsGuide(set: ModeSkills, installed: InstalledNow, call: GateCall): Promise<boolean> {
  const { name } = call.flags;
  if (call.namespace !== "skill" || call.action !== "read" || typeof name !== "string" || guideFor(set, name) === undefined) {
    return false;
  }
  return nameResolved(set, await viewNow(installed), name)?.kind === "guide";
}

/** The object's tasks. */
export function loopRuns<C>(installed: InstalledNow, host: RunsHost<C> & RunsAppsHint, options: RunsOptions): Runs<C> {
  return new Runs<C>(
    {
      ...host,
      model: (each) => {
        const stream = host.model(each);
        return stream === undefined ? undefined : loopModel(stream);
      },
      tool: (runs, run, resumed) => {
        const tool = host.tool(runs, run, resumed);
        return tool === undefined ? undefined : withSkills(loopTool(tool));
      },
      skillHint: async (runId, brief, asked) => {
        const view = await viewNow(installed);
        // An app ask the Runs decided at the start is told firmly, not as advice; any other brief gets the advisory line its words match.
        const firm = asked === true && nameResolved(LAB_SKILLS, view, "create-an-app")?.kind === "guide" ? APP_ASK_LINE : undefined;
        const skills = firm ?? skillHintFor(brief, true, await host.skillHint?.(runId, brief), view);
        return bothLines(skills, await host.appsHint?.(runId, brief), shapeLineFor(brief));
      },
    },
    { ...loopRunsOptions(options), appAsk: isAppAsk },
  );
}
