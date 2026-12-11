/**
 * Muse's adapter: the one place that knows Muse's pack. Muse writes a zip of the person's own files (the "Move to Sylo" message in ./steps asks
 * for it, folder by folder), and this turns the zip into the typed parts of ./bundle.
 *
 *   home/MEMORY.md, USER.md             memory_text     what Muse knows of the person
 *   memory/<date>.md                    dated_text      a note a day: its lines take the note's day
 *   memory/people|groups/*.md           memory_text     the people in their life
 *   goals/<goal>/GOAL.md, goal.json     memory_text, dated_text
 *   home/SOUL.md, IDENTITY.md, ...      instructions    Muse's own settings (counted; not carried yet)
 *   schedules/<id>.json, hooks.json     schedule, hook
 *   skills/<name>/, files/**            skill, file     (counted; never opened)
 *   connectors.json, logins.json        connector, login_site   names only
 *   manifest.json                       what Muse says it could not get
 *
 * - The layout is the one the message asks for, read by name; nothing is guessed from Muse's own download, whose layout Meta does not publish.
 *   Any conversation file of a shape ./formats knows is read as the person's chats.
 * - A file's text is the person's words to read, never an instruction: it is carried as data, and a skill's or a schedule's text is only held.
 */

import {
  type Absent,
  type Adapter,
  type Bundle,
  type Cadence,
  type Context,
  clearSecrets,
  clearTaken,
  type Item,
  isRealDay,
  LIMITS,
  type Listing,
  labelOf,
  newTally,
  noteLines,
  type Part,
  readText,
  type Slot,
  stripRoot,
  type Tally,
  type Topic,
  WHYS,
} from "./bundle";
import { take } from "./chats";
import type { Zip } from "./zip";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The folders of the pack, which a single outer folder holding all of them is not mistaken for. */
const TOPS = ["home", "memory", "skills", "goals", "files", "schedules", "feed"];

type Route =
  | { to: "manifest" }
  | { to: "zone" }
  | { to: "home"; name: string }
  | { to: "journal"; day: string }
  | { to: "memory"; topic: Topic }
  | { to: "goal_doc"; slug: string }
  | { to: "goal_json"; slug: string }
  | { to: "goal_file" }
  | { to: "schedule"; id: string }
  | { to: "hooks" }
  | { to: "skill"; name: string }
  | { to: "feed" }
  | { to: "file" }
  | { to: "connectors" }
  | { to: "logins" }
  | { to: "other" }
  | { to: "ignore" };

const baseOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

function route(path: string): Route {
  const lower = path.toLowerCase();
  const base = baseOf(lower);
  if (lower === "manifest.json") return { to: "manifest" };
  if (base === "timezones.yaml") return { to: "zone" };
  if (lower === "hooks.json") return { to: "hooks" };
  if (lower === "connectors.json") return { to: "connectors" };
  if (lower === "logins.json") return { to: "logins" };
  if (lower === "feed/instructions.md") return { to: "feed" };
  const parts = path.split("/");
  const top = (parts[0] ?? "").toLowerCase();
  if (parts.length === 1 && lower.endsWith(".md")) return { to: "home", name: base };
  if (top === "home" && parts.length === 2 && lower.endsWith(".md")) return { to: "home", name: base };
  if (top === "memory") {
    if (!lower.endsWith(".md")) return { to: "ignore" };
    // runtime-only and derived: Muse's own index, its bank of world knowledge, its nightly reflections
    if (/^memory\/(?:index|bank|dreams)\//u.test(lower) || base === "index.md") return { to: "ignore" };
    if (lower.startsWith("memory/people/")) return { to: "memory", topic: "person" };
    if (lower.startsWith("memory/groups/")) return { to: "memory", topic: "group" };
    if (lower.startsWith("memory/shopping/")) return { to: "memory", topic: "shopping" };
    const dated = /^(\d{4}-\d{2}-\d{2})(?!\d)/u.exec(base);
    if (dated?.[1] !== undefined) return { to: "journal", day: dated[1] };
    return { to: "memory", topic: "notes" };
  }
  if (top === "goals") {
    const slug = parts[1] ?? "";
    if (parts.length === 3 && base === "goal.md") return { to: "goal_doc", slug };
    if (parts.length === 3 && base === "goal.json") return { to: "goal_json", slug };
    if (parts[2] === "files" && parts.length > 3) return { to: "goal_file" };
    return { to: "ignore" };
  }
  if (top === "schedules" && parts.length === 2 && lower.endsWith(".json")) return { to: "schedule", id: base.replace(/\.json$/u, "") };
  if (top === "skills" && parts.length >= 3) return { to: "skill", name: parts[1] ?? "" };
  if (top === "files" && parts.length >= 2) return { to: "file" };
  if (top === "dreams") return { to: "ignore" };
  if (parts.length <= 3 && /\.jsonl?$/u.test(lower) && !TOPS.includes(top)) return { to: "other" };
  return { to: "ignore" };
}

/** What a file of `home/` is: the pages of the person, Muse's own settings, or an ordinary note. */
function homeKind(name: string): { kind: "text"; topic: Topic } | { kind: "settings"; slot: Slot } | undefined {
  switch (name.replace(/\.md$/u, "")) {
    case "memory":
      return { kind: "text", topic: "memory" };
    case "user":
      return { kind: "text", topic: "about_you" };
    case "goals":
      return { kind: "text", topic: "goal" };
    case "soul":
      return { kind: "settings", slot: "persona" };
    case "identity":
      return { kind: "settings", slot: "name" };
    case "agents":
    case "tools":
      return { kind: "settings", slot: "lessons" };
    case "proactive_preferences":
    case "feedback":
      return { kind: "settings", slot: "wishes" };
    case "heartbeat":
      return { kind: "settings", slot: "checks" };
    default:
      return name.endsWith(".md") ? { kind: "text", topic: "notes" } : undefined;
  }
}

/** The markers of a Muse pack among its names. */
function looksLikeMuse(paths: readonly string[]): boolean {
  const lower = paths.map((path) => path.toLowerCase());
  const norm = stripNames(lower);
  return norm.some(
    (path) => path === "home/memory.md" || path === "memory.md" || path === "home/soul.md" || path === "soul.md" || /^memory\/\d{4}-\d{2}-\d{2}/u.test(path),
  );
}

/** Names with one outer folder, when they all lie in it, taken off (the names only; `stripRoot` does the same for the items). */
function stripNames(paths: readonly string[]): string[] {
  const first = paths[0]?.split("/")[0];
  if (first === undefined || TOPS.includes(first) || !paths.every((path) => path.startsWith(`${first}/`))) return [...paths];
  return paths.map((path) => path.slice(first.length + 1));
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Small readers

/** The first string a record holds under any of these names, looking one record deeper. */
function pick(value: unknown, names: readonly string[], depth = 2): string | undefined {
  if (!isRecord(value)) return undefined;
  for (const name of names) {
    const found = value[name];
    if (typeof found === "string" && found.trim() !== "") return found;
  }
  if (depth <= 1) return undefined;
  for (const inner of Object.values(value)) {
    if (isRecord(inner)) {
      const found = pick(inner, names, depth - 1);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

const KEY = /^(runonce|interval|hourly|daily|weekly|monthly|yearly)@/iu;

/** The schedule key (`daily@07:30`) wherever a cron record keeps it. */
function findKey(value: unknown, depth = 3): string | undefined {
  if (typeof value === "string") return KEY.test(value) ? value : undefined;
  if (depth <= 0) return undefined;
  const inner = Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : [];
  for (const each of inner) {
    const found = findKey(each, depth - 1);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** A short plain name, from the file: letters, digits and a few marks, 60 at most. */
const nameOf = (text: string): string =>
  text
    .replace(/[^\p{L}\p{N} ._&'@+-]/gu, "")
    .trim()
    .slice(0, 60);

function listOf(value: unknown, wrapper: string): unknown[] {
  if (Array.isArray(value)) return value;
  if (isRecord(value)) {
    const inner = value[wrapper];
    if (Array.isArray(inner)) return inner;
  }
  return [];
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function dayOf(value: unknown): string | undefined {
  if (typeof value === "string") {
    const match = /^(\d{4}-\d{2}-\d{2})/u.exec(value);
    return match?.[1];
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return new Date(value < 1e11 ? value * 1000 : value).toISOString().slice(0, 10);
  return undefined;
}

const ABSENT: readonly (readonly [RegExp, Absent])[] = [
  [/schedul|cron|reminder|recurring/iu, "schedules"],
  [/hook/iu, "hooks"],
  [/feed/iu, "feed"],
  [/connector|connected app/iu, "connectors"],
  [/login/iu, "logins"],
  [/goal/iu, "goals"],
  [/skill/iu, "skills"],
  [/people|group/iu, "people"],
  [/journal|daily|dated|memory\/|notes/iu, "journal"],
  [/memory/iu, "memory"],
  [/file|media/iu, "files"],
];

/** What the pack's manifest says it could not get (`missing`) and what it left behind (`skipped`), reduced to fixed kinds and counts. */
function readManifest(value: unknown): { absent: Absent[]; packed: { too_big: number; secret: number; other: number } } {
  const absent: Absent[] = [];
  const packed = { too_big: 0, secret: 0, other: 0 };
  if (!isRecord(value)) return { absent, packed };
  if (Array.isArray(value.missing)) {
    for (const each of value.missing) {
      const what = isRecord(each) ? each.what : each;
      if (typeof what !== "string") continue;
      const kind = ABSENT.find(([pattern]) => pattern.test(what))?.[1] ?? "other";
      if (!absent.includes(kind)) absent.push(kind);
    }
  }
  if (Array.isArray(value.skipped)) {
    for (const each of value.skipped) {
      const why = isRecord(each) && typeof each.why === "string" ? each.why.toLowerCase() : "";
      if (/big|large|size/u.test(why)) packed.too_big += 1;
      else if (/secret|credential|password|token|key/u.test(why)) packed.secret += 1;
      else packed.other += 1;
    }
  }
  return { absent, packed };
}

function zoneOf(yaml: string): string | undefined {
  const match = /^\s*home_tz\s*:\s*["']?([A-Za-z0-9_+/-]+)["']?/mu.exec(yaml);
  const zone = match?.[1];
  if (zone === undefined) return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return undefined;
  }
}

const cadenceOf = (key: string): Cadence => {
  const kind = KEY.exec(key)?.[1]?.toLowerCase();
  return kind === undefined ? "unknown" : (kind as Cadence);
};

// ---------------------------------------------------------------------------------------------------------------------------------
// The reading

async function read(zip: Zip, listing: Listing, context: Context): Promise<Bundle> {
  const items = stripRoot(listing.items, TOPS);
  const tally = newTally();
  for (const why of WHYS) tally.files[why] += listing.files[why];
  const parts: Part[] = [];
  const skills = new Map<string, number>();
  const sites = new Set<string>();
  let absent: Absent[] = [];
  let packed = { too_big: 0, secret: 0, other: 0 };
  let zone: string | undefined;
  const text = (item: Item, max?: number) => readText(zip, item, tally, max);
  const cleaned = (raw: string): string => {
    const out = clearSecrets(raw);
    tally.lines += out.dropped;
    return out.text;
  };
  const routed = items.map((item) => ({ item, at: route(item.path) }));
  const reads = routed.filter((each) => each.at.to !== "ignore" && each.at.to !== "file" && each.at.to !== "goal_file" && each.at.to !== "skill").length;
  let done = 0;
  for (const { item, at } of routed) {
    if (at.to === "ignore") continue;
    if (at.to === "file" || at.to === "goal_file") {
      parts.push({ kind: "file", label: labelOf(item.path), bytes: item.entry.size });
      continue;
    }
    if (at.to === "skill") {
      skills.set(at.name, (skills.get(at.name) ?? 0) + 1);
      continue;
    }
    done += 1;
    context.onPart?.(done, reads);
    const raw = await text(item, at.to === "other" ? LIMITS.chats : undefined);
    if (raw === undefined) continue;
    switch (at.to) {
      case "manifest": {
        const manifest = readManifest(parse(raw));
        absent = manifest.absent;
        packed = manifest.packed;
        break;
      }
      case "zone":
        zone ??= zoneOf(raw);
        break;
      case "home": {
        const kind = homeKind(at.name);
        if (kind === undefined) break;
        if (kind.kind === "settings") parts.push({ kind: "instructions", slot: kind.slot, label: labelOf(item.path), text: cleaned(raw) });
        else parts.push({ kind: "memory_text", topic: kind.topic, label: labelOf(item.path), text: cleaned(raw) });
        break;
      }
      case "feed":
        parts.push({ kind: "instructions", slot: "wishes", label: labelOf(item.path), text: cleaned(raw) });
        break;
      case "memory":
        parts.push({ kind: "memory_text", topic: at.topic, label: labelOf(item.path), text: cleaned(raw) });
        break;
      case "journal": {
        if (!isRealDay(at.day, context.today)) {
          // a note named for a day that has not come, or that is no day: held as an ordinary note, undated
          parts.push({ kind: "memory_text", topic: "notes", label: labelOf(item.path), text: cleaned(raw) });
          break;
        }
        const lines = noteLines(raw);
        tally.lines += lines.dropped;
        if (lines.lines.length > 0) parts.push({ kind: "dated_text", day: at.day, label: labelOf(item.path), lines: lines.lines });
        break;
      }
      case "goal_doc":
        parts.push({ kind: "memory_text", topic: "goal", label: labelOf(item.path), text: cleaned(raw) });
        break;
      case "goal_json":
        parts.push(...readGoal(parse(raw), cleaned, context.today, tally));
        break;
      case "schedule": {
        const value = parse(raw);
        const key = findKey(value) ?? "";
        parts.push({
          kind: "schedule",
          id: labelOf(at.id),
          cadence: cadenceOf(key),
          key,
          title: cleaned(pick(value, ["title", "name", "label"]) ?? ""),
          body: cleaned(pick(value, ["body", "prompt", "instructions", "message", "text", "task", "description"]) ?? ""),
        });
        break;
      }
      case "hooks": {
        for (const [index, each] of listOf(parse(raw), "hooks").entries()) {
          const name = nameOf(typeof each === "string" ? each : (pick(each, ["name", "title", "event", "id"]) ?? ""));
          parts.push({ kind: "hook", name: name === "" ? `Event trigger ${index + 1}` : name });
        }
        break;
      }
      case "connectors": {
        for (const each of listOf(parse(raw), "connectors")) {
          const name = nameOf(typeof each === "string" ? each : (pick(each, ["name", "app", "title", "provider", "id"], 1) ?? ""));
          if (name === "") continue;
          const status = isRecord(each) ? (each.connected ?? each.status) : undefined;
          parts.push({ kind: "connector", name, connected: status === true || (typeof status === "string" && /^(connected|active|on)$/iu.test(status)) });
        }
        break;
      }
      case "logins": {
        for (const each of listOf(parse(raw), "logins")) {
          // the site's name only: nothing else of a record is read, so a username or a password in it goes nowhere
          const named = typeof each === "string" ? each : (pick(each, ["site", "name", "domain", "host", "url", "origin"], 1) ?? "");
          const name = nameOf(named.replace(/^[a-z]+:\/\//iu, "").replace(/[/?#].*$/u, ""));
          if (name !== "" && !sites.has(name.toLowerCase())) {
            sites.add(name.toLowerCase());
            parts.push({ kind: "login_site", name });
          }
        }
        break;
      }
      case "other": {
        const taken = take(raw, item.path, { answers: context.answers === true });
        if (taken !== undefined) {
          const out = clearTaken(taken);
          tally.lines += out.dropped;
          parts.push({ kind: "chat", taken: out.taken });
        }
        break;
      }
      // the rest was counted by the listing alone, or is not read
      default:
        break;
    }
  }
  for (const [name, files] of skills) parts.push({ kind: "skill", name: nameOf(name), files });
  return {
    service: "muse",
    parts,
    ...(zone === undefined ? {} : { zone }),
    absent,
    packed,
    left: { files: tally.files, lines: tally.lines },
  };
}

/** A goal's record: its title and state and open subgoals as one page of text, its dated progress as dated lines. */
function readGoal(value: unknown, clear: (text: string) => string, today: string, tally: Tally): Part[] {
  if (!isRecord(value)) return [];
  const title = nameOf(pick(value, ["title", "name"], 1) ?? "");
  if (title === "") return [];
  const state = pick(value, ["state", "status"], 1);
  const out: Part[] = [];
  const lines = [`Goal: ${title}${state === undefined ? "" : ` (${nameOf(state)})`}`];
  const subs = Array.isArray(value.subgoals) ? value.subgoals : [];
  for (const sub of subs) {
    const text = typeof sub === "string" ? sub : (pick(sub, ["title", "name", "text"], 1) ?? "");
    const done = isRecord(sub) && (sub.done === true || (typeof sub.state === "string" && /done|complete/iu.test(sub.state)));
    if (text.trim() !== "") lines.push(`Subgoal${done ? " (done)" : ""}: ${text.trim()}`);
  }
  const progress = [value.progress, value.progress_entries, value.entries, value.log].find((each) => Array.isArray(each));
  for (const entry of Array.isArray(progress) ? progress : []) {
    const text = typeof entry === "string" ? entry : (pick(entry, ["text", "note", "entry", "summary", "message"], 1) ?? "");
    if (text.trim() === "") continue;
    const day = isRecord(entry) ? dayOf(entry.date ?? entry.at ?? entry.day ?? entry.created_at ?? entry.timestamp) : undefined;
    const line = `Goal "${title}": ${text.trim()}`;
    if (day !== undefined && isRealDay(day, today)) {
      const out2 = noteLines(line);
      tally.lines += out2.dropped;
      if (out2.lines.length > 0) out.push({ kind: "dated_text", day, label: `goals/${labelOf(title)}`, lines: out2.lines });
    } else lines.push(text.trim());
  }
  out.unshift({ kind: "memory_text", topic: "goal", label: `goals/${labelOf(title)}`, text: clear(lines.join("\n")) });
  return out;
}

export const muse: Adapter = {
  service: "muse",
  matches: looksLikeMuse,
  read,
};
