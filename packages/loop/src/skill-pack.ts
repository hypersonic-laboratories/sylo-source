// Sylo's built-in skill pack for the lab mode: each skill a bundle folder in prompt/skills/ (SKILL.md, sylo.json, references/), the same format a skill the person
// installs has. Its text is build text, like the prompt: reading one follows nothing, holds the run to nothing and is not outside content. The manifest is the one place
// a skill is named; the layout every body keeps is held by skill-pack.test.ts and by the bundle checker.
import type { Domain } from "./domains.ts";
import { LAB_GUIDE_TEXT, LAB_SKILL_FILES, LAB_SKILL_HASHES, LAB_SKILL_MANIFESTS } from "./prompt-text.ts";

/** What a built-in's `sylo.json` holds that the loop reads. */
interface PackManifest {
  readonly id: string;
  readonly version: number;
  readonly title: string;
  /** The line shown to the person. */
  readonly subtitle: string;
  /** The search line: what it is for, in one clause. */
  readonly description: string;
  readonly skill: {
    /** Example asks, as a Hub skill's `asks`: the hint line matches a message against them. */
    readonly asks: readonly string[];
    /** Words or phrases, lower case, any of which in a search's query finds it. */
    readonly words: readonly string[];
    /** The Hub skills, by id, whose jobs it covers: a read or a hint naming one gives this skill. */
    readonly covers?: readonly string[];
    /** What it needs the person to have connected or the run to have: mail, calendar, browser. */
    readonly needs?: readonly string[];
    /** Names it went by before, which a read or a hint naming one still resolves. */
    readonly aliases?: readonly string[];
    /** The bench's lab tasks that prove it (tools/src/bench/lab-skills.json holds the same map). */
    readonly tasks: readonly string[];
  };
}

/** One skill of the pack, whole: its manifest's facts, its text, its hash and its further files by name. */
export interface PackSkill {
  readonly id: string;
  /** The body's heading. */
  readonly title: string;
  readonly subtitle: string;
  /** The search line: the manifest's description. */
  readonly line: string;
  readonly words: readonly string[];
  readonly asks: readonly string[];
  readonly covers: readonly string[];
  readonly aliases: readonly string[];
  readonly needs: readonly string[];
  readonly version: number;
  readonly tasks: readonly string[];
  readonly body: string;
  /** The SHA-256 of `body`, in hex. */
  readonly hash: string;
  /** Further files by the name `sylo skill read --file` takes: `references/<name>.md`, its own, and the shared ones (`references/rules.md`, `references/checkout.md`) every skill reads. */
  readonly files: Readonly<Record<string, string>>;
}

/** The shared rules' file name, readable from any skill. */
export const RULES_FILE = "references/rules.md";

function filesOf(id: string): Readonly<Record<string, string>> {
  const own = `${id}/`;
  const files: Record<string, string> = {};
  for (const [path, text] of Object.entries(LAB_SKILL_FILES)) {
    if (path.startsWith("references/")) {
      files[path] = text;
    } else if (path.startsWith(own)) {
      files[path.slice(own.length)] = text;
    }
  }
  return Object.freeze(files);
}

/** The order a search lists the pack in when nothing matched, and the order the bench's slices and ties in a hint have always had; the folders alone say nothing of it. */
const ORDER: readonly (keyof typeof LAB_GUIDE_TEXT)[] = [
  "act-on-a-website",
  "research-and-compare",
  "blocked-page-recovery",
  "shopping",
  "groceries",
  "restaurant-booking",
  "flight-booking",
  "hotel-booking",
  "trip-planning",
  "flight-tracking",
  "plan-my-day",
  "scheduling",
  "task-management",
  "weekly-review",
  "keep-watch",
  "email-management",
  "write-like-them",
  "meeting-follow-up",
  "action-items",
  "messaging",
  "prep-a-meeting",
  "correct-or-forget",
];

/** Every skill of the pack, whole. */
export const SKILL_PACK: readonly PackSkill[] = Object.freeze(
  ORDER.map((id): PackSkill => {
    const manifest = (LAB_SKILL_MANIFESTS as Readonly<Record<keyof typeof LAB_GUIDE_TEXT, PackManifest>>)[id];
    const body = LAB_GUIDE_TEXT[id];
    const { skill } = manifest;
    return Object.freeze({
      id: manifest.id,
      title: manifest.title,
      subtitle: manifest.subtitle,
      line: manifest.description,
      words: skill.words,
      asks: skill.asks,
      covers: skill.covers ?? [],
      aliases: skill.aliases ?? [],
      needs: skill.needs ?? [],
      version: manifest.version,
      tasks: skill.tasks,
      body,
      hash: LAB_SKILL_HASHES[id],
      files: filesOf(id),
    });
  }),
);

/** The domains whose profiles a read of a skill pre-loads in the same output (`renderPreload`): what the person saved for this kind of work. Code, not manifest: no bundle reads it. */
const DOMAINS: Readonly<Record<string, readonly Domain[]>> = Object.freeze({
  shopping: ["Shopping"],
  groceries: ["Food", "Shopping"],
  "restaurant-booking": ["Food"],
  "flight-booking": ["Travel"],
  "hotel-booking": ["Travel"],
  "plan-my-day": ["Travel", "Food"],
  scheduling: ["Work"],
  "task-management": ["Work"],
  "weekly-review": ["Work"],
  "email-management": ["Work"],
});

/** The domains a guide pre-loads, by the guide's id; none for a guide that declares none. */
export function guideDomains(id: string): readonly Domain[] {
  return DOMAINS[id] ?? [];
}
