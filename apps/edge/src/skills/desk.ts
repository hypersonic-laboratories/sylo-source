// The person's Sylo and the Hub's skills (the commands spec, rules 180 to 189; the hub spec, rules 20 to 23): the index it holds, read once per activation
// from the seed this build carries, and the `Skills` each turn and run gets. A skill is signed content from outside the person's words: it is read by
// hash, checked, and only ever narrows the run that read it (`@sylo/cli/skills` holds the restriction).
import { CommandError } from "@sylo/cli/command";
import type { FollowedSkill, SkillFile, SkillHit, SkillInspection, SkillRead, SkillSearch, Skills } from "@sylo/cli/skills";
import type { HubCatalogueEntry } from "@sylo/loop/hub-item";
import { matchHint, tryHint } from "./follow.ts";
import {
  freshness,
  type HubCore,
  type HubMaterial,
  type HubOther,
  type HubSeed,
  type HubSkill,
  type HubSkills,
  type HubStanding,
  materialOfSeed,
  readHubSkills,
} from "./hub.ts";
import { browseOthers, kindOnlyOf, listFor, listHub, MAX_LISTED, matchFor } from "./search.ts";

/** The most skills the person can have saved (the client protocol, rule 839). */
const MAX_SAVED = 100;

/** How long a read that left a file out for want of its bytes stands before it is made again. */
const RETRY_LEFT_OUT_MS = 60_000;

export interface SkillsDeskHost {
  /** The Hub as this person's Sylo reads it now: the live signed head when one is held, else the seed this build carries; undefined where there is none (`HubLive.material`). A seed stands for itself. */
  readonly seed: HubSeed | (() => Promise<HubMaterial | undefined>) | undefined;
  readonly env: "production" | "staging";
  readonly core: () => HubCore;
  readonly now: () => number;
  /** The skills the person saved, newest first. */
  readonly saved: () => readonly string[];
  /** Replaces the saved skills (the person's record, sealed); false when the record cannot be written now. */
  readonly setSaved: (saved: readonly string[]) => Promise<boolean>;
  /** Whether a command is in the catalogue of the turn, a task or a browser task: a skill that uses one that is in none is not read (hub spec, rule 12). */
  readonly has: (command: string) => boolean;
  /** Content-free: counts and codes. */
  readonly log: (event: "skills.index" | "skills.search" | "skills.read" | "skills.matched", fields: Record<string, string | number | boolean>) => void;
  readonly failed: (error: unknown) => void;
}

/** What kind of work is reading, as the commands spec says who may read and save (rules 182 and 183). */
export interface SkillWork {
  /** The person started this work: their own turn, or a task such a turn started. */
  readonly persons: () => boolean;
  /** This is a turn answering a message of the person's own: the only work that saves (rule 183). */
  readonly saves: () => boolean;
  /** A routine's run: the hashes of the bodies its intent keeps, the only ones it reads (rule 185). */
  readonly kept?: readonly string[];
  /** A task a restricted run started: it follows this skill, by id and body hash, from its first step (rule 184). */
  readonly followed?: { readonly id: string; readonly hash: string };
  /** False for the person's own turn: a skill it follows holds it to no command, since what the person asked for decides what runs (rule 184). */
  readonly restricts?: boolean;
  /** The Hub browse is on (rule 246): a search looks at souls and apps too, a search with no words lists the Hub, and an inspection says who published and how it was checked. */
  readonly browse?: boolean;
  /** Called with the skill's id and body hash as soon as it is read, before the read returns: kept so a restart finds the run held to it (rule 184). */
  readonly remember?: (followed: { readonly id: string; readonly hash: string }) => void;
}

const notFound = (): CommandError =>
  new CommandError({ code: "not_found", message: "No skill has that id.", hint: "sylo skill search lists the skills there are." });
const unavailable = (): CommandError =>
  new CommandError({ code: "unavailable", message: "That skill can't be read just now.", hint: "Do the job without it, and say so only if it matters." });

export class SkillsDesk {
  readonly #host: SkillsDeskHost;
  /** The skills read from the head last looked at, by that head: a newer head is read again, and the same one is not. */
  #index: { readonly key: string; readonly at: number; readonly read: Promise<HubSkills | undefined> } | undefined;

  constructor(host: SkillsDeskHost) {
    this.#host = host;
  }

  /**
   * The skills that checked out, read again when the Hub's head moves; undefined where the build has no Hub or the head or index fails a check. A read that left a file out for
   * want of its bytes is made again after a minute, as that may have been a fetch that failed.
   */
  async index(): Promise<HubSkills | undefined> {
    const { seed } = this.#host;
    if (seed === undefined) {
      return undefined;
    }
    let material: HubMaterial | undefined;
    try {
      material = typeof seed === "function" ? await seed() : materialOfSeed(seed);
    } catch (error) {
      this.#host.failed(error);
      return undefined;
    }
    if (material === undefined) {
      return undefined;
    }
    const key = `${material.head}`;
    const now = this.#host.now();
    if (
      this.#index === undefined ||
      this.#index.key !== key ||
      (now - this.#index.at >= RETRY_LEFT_OUT_MS && (await this.#index.read)?.skipped.some((each) => each.code === "hash_mismatch"))
    ) {
      this.#index = { key, at: now, read: this.#read(material) };
    }
    return this.#index.read;
  }

  async #read(material: HubMaterial): Promise<HubSkills | undefined> {
    try {
      const read = await readHubSkills(this.#host.core(), material, this.#host.now(), this.#host.env);
      if ("ok" in read) {
        this.#host.log("skills.index", { ok: false, code: read.code });
        return undefined;
      }
      this.#host.log("skills.index", { ok: true, skills: read.skills.length, skipped: read.skipped.length });
      return read;
    } catch (error) {
      this.#host.failed(error);
      return undefined;
    }
  }

  /**
   * The skills for one turn or run. `restored` is the skill (its id and the body's hash) a turn or run resumed after a restart had read: it is held to
   * that skill's own restriction as soon as the body its hash names is found, and to no command at all until then, so a restart never loosens it.
   */
  forWork(work: SkillWork, restored?: { readonly id: string; readonly hash: string }): Skills {
    return new RunSkills(this, this.#host, work, restored);
  }

  /** A skill by id and body hash, as a task that was started following it finds it at launch; undefined when it cannot be read now. */
  async resolve(id: string, hash: string): Promise<SkillRead | undefined> {
    const index = await this.index();
    const skill = index?.skills.find((each) => each.id === id);
    if (index === undefined || skill === undefined || freshness(index.head, this.#host.now()) === "none") {
      return undefined;
    }
    const body = skill.hash === hash ? skill.body : skill.past.find((each) => each.hash === hash)?.body;
    return body === undefined ? undefined : readOf(skill, hash, body);
  }

  /**
   * The Hub's own entry for `id`, a skill, a soul or an app, from a head that stands; undefined where there is none or the head has run out. Only the
   * catalogue answers: a turn that is told about an item (`@sylo/loop/hub-item`) learns it from here and never from the words of a message.
   */
  async entryOf(id: string): Promise<HubCatalogueEntry | undefined> {
    const index = await this.index();
    if (index === undefined || freshness(index.head, this.#host.now()) !== "fresh") {
      return undefined;
    }
    const skill = index.skills.find((each) => each.id === id);
    if (skill !== undefined) {
      return { id: skill.id, kind: "skill", title: skill.title };
    }
    const other = index.others.find((each) => each.id === id);
    return other === undefined
      ? undefined
      : { id: other.id, kind: other.kind, title: other.title, ...(other.isolate === undefined ? {} : { runtime: "isolate" as const }) };
  }

  /**
   * The skill whose example ask is exactly `words`, which is what the Hub's Try puts in the composer: the turn that answers it is told to read that
   * skill, as a line after the person's message and never in the prompt prefix (rule 200). Undefined where the words are anything else.
   */
  async askedFor(words: string): Promise<HubSkill | undefined> {
    const index = await this.index();
    if (index === undefined || freshness(index.head, this.#host.now()) !== "fresh") {
      return undefined;
    }
    const asked = normal(words);
    // Only a skill this work could read: the hint never names one that would answer `unavailable`.
    return asked === ""
      ? undefined
      : index.skills.find((skill) => skill.asks.some((ask) => normal(ask) === asked) && skill.uses.every((command) => this.#host.has(command)));
  }

  /**
   * The skills a person's words (or a task's `brief`, matched more strictly) are about, best first (at most two): what the edge puts in front of the model so it reads the one that fits, where it
   * would otherwise have to remember to search. The same skills a search would list for this work: all while the head stands, the saved ones after it
   * ran out; only those this work could read, so the line never names one that would answer `unavailable`. Saved skills count a little more, never
   * more than a clearly better match. Empty for chatter and for what no skill is for.
   */
  async matchedFor(words: string, brief = false): Promise<readonly HubSkill[]> {
    const index = await this.index();
    if (index === undefined) {
      return [];
    }
    const state = freshness(index.head, this.#host.now());
    if (state === "none") {
      return [];
    }
    const saved = this.#host.saved();
    const reachable = (state === "fresh" ? index.skills : index.skills.filter((skill) => saved.includes(skill.id))).filter((skill) =>
      skill.uses.every((command) => this.#host.has(command)),
    );
    const matched = matchFor(reachable, saved, words, brief);
    this.#host.log("skills.matched", { hits: matched.length });
    return matched;
  }

  /**
   * The line to put after a message, or at the start of a task, that is about a skill: the Try line for an example ask, else the skills the words are
   * about (a task's brief is matched more strictly); undefined when there is none. Ours, never in the prompt prefix, and it reads nothing for the model.
   */
  async hintFor(words: string, brief = false): Promise<string | undefined> {
    const asked = brief ? undefined : await this.askedFor(words);
    if (asked !== undefined) {
      return tryHint(asked.id);
    }
    const saved = this.#host.saved();
    const matched = await this.matchedFor(words, brief);
    return matchHint(matched.map((skill) => ({ id: skill.id, saved: saved.includes(skill.id) })));
  }
}

const normal = (text: string): string => text.normalize("NFC").replace(/\s+/gu, " ").trim();

function readOf(skill: HubSkill, hash: string, body: string): SkillRead {
  return {
    id: skill.id,
    hash,
    title: skill.title,
    uses: skill.uses,
    sites: skill.sites,
    reviewed: skill.reviewed,
    files: skill.files.map((file) => ({ name: file.name, about: file.about })),
    body,
  };
}

const otherHitOf = (other: HubOther): SkillHit => ({ id: other.id, kind: other.kind, title: other.title, subtitle: other.subtitle, uses: [], needs: [] });

const hitOf = (skill: HubSkill): SkillHit => ({ id: skill.id, title: skill.title, subtitle: skill.subtitle, uses: skill.uses, needs: skill.needs });

class RunSkills implements Skills {
  readonly #desk: SkillsDesk;
  readonly #host: SkillsDeskHost;
  readonly #work: SkillWork;
  #followed: FollowedSkill | undefined;
  /** The skill this work started or came back following, and the body it must read again. */
  readonly #pinned: { readonly id: string; readonly hash: string } | undefined;
  readonly #ready: Promise<void>;

  constructor(desk: SkillsDesk, host: SkillsDeskHost, work: SkillWork, restored?: { readonly id: string; readonly hash: string }) {
    this.#desk = desk;
    this.#host = host;
    this.#work = work;
    // A task a restricted run started, or a turn or run that came back after a restart having read a skill: held to no command beyond those every
    // restricted run may call until the body the hash names is found, which a gate waits for (`ready`).
    const pinned = work.followed ?? restored;
    this.#pinned = pinned;
    this.#ready = Promise.resolve();
    if (pinned !== undefined) {
      const { id, hash } = pinned;
      this.#followed = { id, hash, title: id, uses: [], sites: [], pending: true };
      this.#ready = desk
        .resolve(id, hash)
        .then((read) => {
          if (read !== undefined && this.#followed?.hash === hash) {
            this.#followed = { id: read.id, hash, title: read.title, uses: read.uses, sites: read.sites };
          }
        })
        .catch((error: unknown) => host.failed(error));
    }
  }

  ready(): Promise<void> {
    return this.#ready;
  }

  following(): FollowedSkill | undefined {
    return this.#followed;
  }

  restricts(): boolean {
    return this.#work.restricts !== false;
  }

  /** The skills this work may meet now: all while the head stands, the saved ones after it ran out, none a week later; a routine's run, the kept ones. */
  async #available(): Promise<readonly HubSkill[]> {
    const index = await this.#desk.index();
    if (index === undefined) {
      return [];
    }
    const state = freshness(index.head, this.#host.now());
    if (state === "none") {
      return [];
    }
    const kept = this.#work.kept;
    if (kept !== undefined) {
      return index.skills.filter((skill) => kept.includes(skill.hash) || skill.past.some((each) => kept.includes(each.hash)));
    }
    const saved = this.#host.saved();
    return state === "fresh" ? index.skills : index.skills.filter((skill) => saved.includes(skill.id));
  }

  async search(query: string, signal: AbortSignal): Promise<SkillSearch> {
    signal.throwIfAborted();
    const skills = await this.#available();
    // The Hub browse (rule 246) is for the person's own work, on a head that stands; anywhere else a search is the skill search it always was.
    const index = this.#work.browse === true && this.#work.kept === undefined && this.#work.persons() ? await this.#desk.index() : undefined;
    const fresh = index !== undefined && freshness(index.head, this.#host.now()) === "fresh" ? index : undefined;
    if (fresh === undefined) {
      const listed = listFor(skills, this.#host.saved(), query);
      this.#host.log("skills.search", { hits: listed.skills.length, matched: listed.matched });
      return { hits: listed.skills.map(hitOf), matched: listed.matched };
    }
    return this.#searchHub(fresh, skills, query);
  }

  /** A search of the Hub's three kinds (rule 246), on a head that stands. */
  #searchHub(fresh: HubSkills, skills: readonly HubSkill[], query: string): SkillSearch {
    const counts = {
      skill: fresh.skills.length,
      soul: fresh.others.filter((each) => each.listed && each.kind === "soul").length,
      app: fresh.others.filter((each) => each.listed && each.kind === "app").length,
    };
    const only = kindOnlyOf(query);
    const saved = this.#host.saved();
    if (only !== undefined) {
      // A browse: the apps and souls first (there are few), then the skills the person's job search would list. A query of kind names alone lists the
      // Hub (rule 246), so none of those words is matched against an entry.
      const kind = only === "all" ? "all" : only;
      const others = kind === "skill" ? [] : browseOthers(fresh.others, kind);
      const forSkills = kind === "app" || kind === "soul" ? [] : listFor(skills, saved, "").skills;
      const room = kind === "all" ? MAX_LISTED - 2 : MAX_LISTED;
      const hits = [...others.slice(0, room).map(otherHitOf), ...forSkills.map(hitOf)];
      this.#host.log("skills.search", { hits: hits.length, matched: false, browse: true });
      return { hits, matched: true, counts, browse: true, ...(kind === "all" ? {} : { kind }) };
    }
    const { found, matched } = listHub(skills, saved, fresh.others, query);
    this.#host.log("skills.search", { hits: found.length, matched });
    if (!matched) {
      // With nothing matched anywhere a skill search lists the first skills after its fixed line, as before.
      return { hits: listFor(skills, saved, query).skills.map(hitOf), matched: false, counts };
    }
    const hits = found.map((each): SkillHit => ({ ...(each.kind === "skill" ? hitOf(each.skill) : otherHitOf(each.other)), score: each.score }));
    return { hits, matched, counts };
  }

  async read(id: string, signal: AbortSignal): Promise<SkillRead> {
    signal.throwIfAborted();
    return await this.#take(id);
  }

  async #take(id: string): Promise<SkillRead> {
    const skill = (await this.#available()).find((each) => each.id === id);
    if (skill === undefined) {
      throw await this.#missing(id);
    }
    if (!skill.uses.every((command) => this.#host.has(command))) {
      this.#host.log("skills.read", { ok: false, code: "unavailable" });
      throw unavailable();
    }
    const { hash, body } = this.#bodyOf(skill);
    const read = readOf(skill, hash, body);
    this.#followed = { id: read.id, hash: read.hash, title: read.title, uses: read.uses, sites: read.sites };
    this.#work.remember?.({ id: read.id, hash: read.hash });
    this.#host.log("skills.read", { ok: true, bytes: body.length });
    return read;
  }

  /** Why this work meets no skill by `id`: one the index holds that it may not meet (a head past its day, a routine that keeps another) is told apart from one it never held. */
  async #missing(id: string): Promise<CommandError> {
    const index = await this.#desk.index();
    const held = index?.skills.some((each) => each.id === id) === true;
    if (held && this.#work.kept !== undefined && index !== undefined && freshness(index.head, this.#host.now()) !== "none") {
      return new CommandError({ code: "not_allowed", message: "This routine keeps no skill by that name. The person can add one by changing the routine." });
    }
    return held || index?.skipped.some((each) => each.id === id) === true ? unavailable() : notFound();
  }

  /** The body this work reads: the newest; for a routine the one its intent keeps; for a task started following a skill, the one it was started with and no other. */
  #bodyOf(skill: HubSkill): { readonly hash: string; readonly body: string } {
    const pinned = this.#pinned;
    if (pinned?.id === skill.id) {
      const body = pinned.hash === skill.hash ? skill.body : skill.past.find((each) => each.hash === pinned.hash)?.body;
      if (body === undefined) {
        throw unavailable();
      }
      return { hash: pinned.hash, body };
    }
    const kept = this.#work.kept;
    const past = kept === undefined || kept.includes(skill.hash) ? undefined : skill.past.find((each) => kept.includes(each.hash));
    return past === undefined ? { hash: skill.hash, body: skill.body } : past;
  }

  async readFile(id: string, name: string, signal: AbortSignal): Promise<SkillFile> {
    signal.throwIfAborted();
    if (this.#work.kept !== undefined) {
      throw new CommandError({ code: "not_allowed", message: "A routine follows a skill's own instructions only." });
    }
    if (this.#followed?.id !== id) {
      throw new CommandError({ code: "not_allowed", message: "Read the skill first." });
    }
    const skill = (await this.#desk.index())?.skills.find((each) => each.id === id);
    const file = skill?.files.find((each) => each.name === name);
    if (file === undefined) {
      throw new CommandError({ code: "not_found", message: "That skill lists no such file.", hint: "sylo skill read prints the files it lists." });
    }
    return { id, name, about: file.about, text: file.text };
  }

  /** Who published an item and how it was checked, for an inspection where the Hub browse is on (rule 246). */
  #standing(entry: HubStanding): Pick<SkillInspection, "standing"> | Record<string, never> {
    return this.#work.browse === true
      ? {
          standing: {
            by: entry.by,
            ...(entry.author === undefined ? {} : { author: entry.author }),
            review: entry.review,
            ...(entry.report === undefined ? {} : { report: entry.report }),
          },
        }
      : {};
  }

  /** Any item of the Hub as data (rule 190): for the person's own work only, from a head that stands, and never a change of the skill this run follows. */
  async inspect(id: string, signal: AbortSignal): Promise<SkillInspection> {
    signal.throwIfAborted();
    const index = await this.#desk.index();
    const fresh = index !== undefined && freshness(index.head, this.#host.now()) === "fresh";
    const skill = fresh ? index.skills.find((each) => each.id === id) : undefined;
    if (skill !== undefined) {
      this.#host.log("skills.read", { ok: true, inspected: true, bytes: skill.body.length });
      return {
        id: skill.id,
        kind: "skill",
        version: skill.version,
        title: skill.title,
        subtitle: skill.subtitle,
        description: skill.description,
        reviewed: skill.reviewed,
        ...this.#standing(skill),
        body: skill.body,
        hash: skill.hash,
        uses: skill.uses,
        sites: skill.sites,
        needs: skill.needs,
        files: skill.files,
        abilities: [],
        reaches: [],
        never: [],
        works: [],
      };
    }
    const other = fresh ? index.others.find((each) => each.id === id) : undefined;
    if (other === undefined) {
      throw index === undefined || !fresh || index.skipped.some((each) => each.id === id) ? unavailable() : notFound();
    }
    this.#host.log("skills.read", { ok: true, inspected: true, bytes: other.body?.length ?? 0 });
    return {
      id: other.id,
      kind: other.kind,
      version: other.version,
      title: other.title,
      subtitle: other.subtitle,
      description: other.description,
      reviewed: other.reviewed,
      ...this.#standing(other),
      ...(other.body === undefined || other.hash === undefined ? {} : { body: other.body, hash: other.hash }),
      uses: [],
      sites: [],
      needs: [],
      // The Hub holds an app that runs from a bundle whole, so a copy of it can be made (the protocol's `isEditableHubItem`).
      ...(other.isolate === undefined ? {} : { runtime: "isolate" as const }),
      ...(other.pod === undefined ? {} : { pod: true as const }),
      files:
        other.isolate === undefined
          ? []
          : [
              { name: "manifest.json", about: "What the app gives and what it asks for", hash: other.isolate.manifest.hash, text: other.isolate.manifest.text },
              { name: "app.js", about: "The code that runs", hash: other.isolate.bundle.hash, text: other.isolate.bundle.text },
            ],
      abilities: other.abilities,
      reaches: other.reaches,
      never: other.never,
      works: other.works,
    };
  }

  async save(id: string, off: boolean, signal: AbortSignal): Promise<{ readonly saved: boolean }> {
    signal.throwIfAborted();
    const index = await this.#desk.index();
    if (!off && index?.skills.some((each) => each.id === id) !== true) {
      throw notFound();
    }
    const kept = this.#host.saved().filter((each) => each !== id);
    const next = off ? kept : [id, ...kept];
    if (next.length > MAX_SAVED) {
      throw new CommandError({ code: "limit_reached", message: "Their saved skills are full.", hint: "They can remove one in the Hub." });
    }
    if (!(await this.#host.setSaved(next))) {
      throw new CommandError({ code: "unavailable", message: "Their saved skills can't be changed just now.", hint: "Try again in a moment." });
    }
    return { saved: !off };
  }
}
