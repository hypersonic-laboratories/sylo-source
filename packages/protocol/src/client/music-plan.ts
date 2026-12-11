// The composition plan of a song made from the person's own lyrics: pure, with no dependency, so the edge that sends it and the app that shows its refusals
// before Make is enabled read one function and cannot disagree. The provider answers a plan outside its limits with a 422 after the request has left, which
// counts toward the day, so every plan is split, padded or refused here and mirrored by `checkPlan` before anything is sent.

/** The provider's limits for one chunk of a plan (compose reference, music_v2_5). */
export const PLAN_LIMITS = Object.freeze({
  minChunkMs: 3_000,
  maxChunkMs: 120_000,
  maxLines: 30,
  maxLineChars: 200,
  maxNameChars: 100,
  maxLyricsChars: 3_000,
  maxStyles: 10,
  maxStyleChars: 50,
  /** The first chunk carries at least this many styles ("at least 6-7 styles in early chunks"). */
  minFirstStyles: 6,
});

export interface PlanChunk {
  readonly duration_ms: number;
  /** The lines joined with a newline; a named stanza's first line is `[name]`. */
  readonly text: string;
  readonly positive_styles: readonly string[];
  readonly negative_styles: readonly string[];
}

export interface CompositionPlan {
  readonly chunks: readonly PlanChunk[];
}

export interface PlanRefusal {
  readonly ok: false;
  readonly code: "invalid_flag_value";
  readonly message: string;
}

export type PlanResult = { readonly ok: true; readonly plan: CompositionPlan } | PlanRefusal;

/** Styles added to a first chunk that names too few, by a genre word the person's own styles carry; the last row is the default. */
export const STYLE_FILL: readonly { readonly genre: RegExp | undefined; readonly styles: readonly string[] }[] = Object.freeze([
  { genre: /rock|metal|punk|grunge/iu, styles: ["electric guitar", "driving drums", "bass guitar", "energetic", "live band", "powerful vocals", "anthemic"] },
  {
    genre: /hip.?hop|rap|trap/iu,
    styles: ["punchy drums", "deep 808 bass", "rhythmic vocals", "hi-hats", "modern production", "head-nodding groove", "dark synth"],
  },
  { genre: /folk|country|acoustic|blues/iu, styles: ["acoustic guitar", "warm vocals", "organic", "intimate", "fingerpicked", "harmonica", "storytelling"] },
  { genre: /jazz|soul|r&b|rnb|funk/iu, styles: ["warm bass", "brushed drums", "smooth vocals", "piano chords", "laid back groove", "horns", "rich harmony"] },
  {
    genre: /electronic|edm|house|techno|synth|dance|pop/iu,
    styles: ["synthesizers", "steady beat", "catchy melody", "polished production", "bright", "layered vocals", "bass"],
  },
  { genre: undefined, styles: ["melodic", "clear vocals", "warm production", "steady rhythm", "memorable hook", "balanced mix", "expressive"] },
]);

function chars(text: string): number {
  return Array.from(text).length;
}

function refuse(message: string): PlanRefusal {
  return { ok: false, code: "invalid_flag_value", message };
}

const TAG = /^\[(.*)\]$/u;

interface Stanza {
  readonly name: string | undefined;
  readonly lines: readonly string[];
}

interface Part {
  readonly name: string | undefined;
  readonly lines: readonly string[];
  readonly ms: number;
}

/** Stanzas split at blank lines, a leading `[name]` line as the stanza's section name; stanzas with no lyric line are dropped. */
function stanzasOf(lyrics: string): Stanza[] | PlanRefusal {
  const stanzas: Stanza[] = [];
  let block: string[] = [];
  const flush = (): PlanRefusal | undefined => {
    const tagged = block.length > 0 ? TAG.exec(block[0] ?? "") : null;
    const name = tagged === null ? undefined : (tagged[1] ?? "").trim();
    if (name !== undefined && (chars(name) < 1 || chars(name) > PLAN_LIMITS.maxNameChars)) {
      block = [];
      return refuse("Each line of the lyrics can be at most 200 characters.");
    }
    const lines = name === undefined ? block : block.slice(1);
    block = [];
    if (lines.length > 0) {
      stanzas.push({ name, lines });
    }
    return undefined;
  };
  for (const raw of lyrics.split("\n")) {
    const line = raw.trim();
    if (line === "") {
      const refused = flush();
      if (refused !== undefined) {
        return refused;
      }
    } else {
      block.push(line);
    }
  }
  const refused = flush();
  return refused ?? stanzas;
}

/** `total` shared over `weights` by largest remainder, so the shares are whole and sum to `total`; earlier parts win a tie. */
function share(total: number, weights: readonly number[]): number[] {
  const whole = weights.reduce((sum, weight) => sum + weight, 0);
  const exact = weights.map((weight) => (total * weight) / whole);
  const out = exact.map(Math.floor);
  let left = total - out.reduce((sum, each) => sum + each, 0);
  const order = exact.map((value, index) => ({ index, rest: value - Math.floor(value) })).sort((a, b) => b.rest - a.rest || a.index - b.index);
  for (const { index } of order) {
    if (left <= 0) {
      break;
    }
    out[index] = (out[index] ?? 0) + 1;
    left -= 1;
  }
  return out;
}

/** `n` lines over `count` consecutive groups as evenly as possible, the first groups taking the extra line. */
function evenly(n: number, count: number): number[] {
  return Array.from({ length: count }, (_, index) => Math.floor(n / count) + (index < n % count ? 1 : 0));
}

function cut<T>(items: readonly T[], sizes: readonly number[]): T[][] {
  let at = 0;
  return sizes.map((size) => {
    const part = items.slice(at, at + size);
    at += size;
    return part;
  });
}

/** Step 2: a stanza over its line cap (29 lyric lines with the tag line, 30 without) is split into consecutive parts. */
function capped(stanza: Stanza): { name: string | undefined; lines: readonly string[] }[] {
  const first = stanza.name === undefined ? PLAN_LIMITS.maxLines : PLAN_LIMITS.maxLines - 1;
  const n = stanza.lines.length;
  if (n <= first) {
    return [{ name: stanza.name, lines: stanza.lines }];
  }
  if (stanza.name === undefined) {
    const sizes = evenly(n, Math.ceil(n / PLAN_LIMITS.maxLines));
    return cut(stanza.lines, sizes).map((lines) => ({ name: undefined, lines }));
  }
  // The named part fills its cap, and the rest are shared evenly among the parts that follow.
  const rest = n - first;
  const sizes = [first, ...evenly(rest, Math.ceil(rest / PLAN_LIMITS.maxLines))];
  return cut(stanza.lines, sizes).map((lines, index) => ({ name: index === 0 ? stanza.name : undefined, lines }));
}

/** Step 5: parts under the minimum are raised to it, the milliseconds taken from the longest parts a step at a time, none going below the minimum. */
function padded(ms: number[]): void {
  const min = PLAN_LIMITS.minChunkMs;
  let deficit = 0;
  for (let i = 0; i < ms.length; i += 1) {
    if ((ms[i] ?? 0) < min) {
      deficit += min - (ms[i] ?? 0);
      ms[i] = min;
    }
  }
  while (deficit > 0) {
    const top = Math.max(...ms);
    const tied = ms.flatMap((value, index) => (value === top ? [index] : []));
    const next = Math.max(min, ...ms.filter((value) => value < top));
    const per = Math.min(top - next, Math.floor(deficit / tied.length));
    if (per > 0) {
      for (const index of tied) {
        ms[index] = top - per;
      }
      deficit -= per * tied.length;
    } else {
      // Fewer ms left than tied parts: the earlier ones give one each.
      for (const index of tied.slice(0, deficit)) {
        ms[index] = top - 1;
      }
      deficit = 0;
    }
  }
}

function stylesOf(style: string | undefined): readonly string[] {
  const given = (style ?? "")
    .split(",")
    .map((each) => Array.from(each.trim()).slice(0, PLAN_LIMITS.maxStyleChars).join(""))
    .filter((each) => each !== "")
    .slice(0, PLAN_LIMITS.maxStyles);
  const list =
    given.length >= PLAN_LIMITS.minFirstStyles ? [] : (STYLE_FILL.find((row) => row.genre?.test(given.join(" ")) === true) ?? STYLE_FILL.at(-1))?.styles;
  const out = [...given];
  for (const added of list ?? []) {
    if (out.length >= PLAN_LIMITS.minFirstStyles) {
      break;
    }
    if (!out.some((each) => each.toLowerCase() === added.toLowerCase())) {
      out.push(added);
    }
  }
  return out;
}

const TOO_MANY = "Too many verses for that length: each needs at least 3 seconds.";
const ONE_LINE = "A verse of one line can be sung for at most 2 minutes; add lines or a shorter --length.";
const NO_LYRICS = "The lyrics can be 1 to 3000 characters.";

/** Steps 1 and 2: the lyrics as stanzas (split at blank lines, over-long ones capped), or the refusal. */
function capParts(lyrics: string): PlanRefusal | { name: string | undefined; lines: readonly string[] }[] {
  if (chars(lyrics) < 1 || chars(lyrics) > PLAN_LIMITS.maxLyricsChars) {
    return refuse(NO_LYRICS);
  }
  const stanzas = stanzasOf(lyrics.replaceAll("\r", ""));
  if (!Array.isArray(stanzas)) {
    return stanzas;
  }
  if (stanzas.length === 0) {
    return refuse(NO_LYRICS);
  }
  if (stanzas.some((stanza) => stanza.lines.some((line) => chars(line) > PLAN_LIMITS.maxLineChars))) {
    return refuse("Each line of the lyrics can be at most 200 characters.");
  }
  return stanzas.flatMap(capped);
}

/** Steps 3 and 4: the length shared over the parts by lines, and a part over 2 minutes split with its duration shared evenly. */
function timed(pieces: readonly { name: string | undefined; lines: readonly string[] }[], lengthMs: number): PlanRefusal | Part[] {
  const shares = share(
    lengthMs,
    pieces.map((part) => part.lines.length),
  );
  const parts: Part[] = [];
  for (const [index, part] of pieces.entries()) {
    const ms = shares[index] ?? 0;
    const k = Math.ceil(ms / PLAN_LIMITS.maxChunkMs);
    if (k <= 1) {
      parts.push({ ...part, ms });
    } else if (part.lines.length < k) {
      return refuse(ONE_LINE);
    } else {
      const each = share(ms, new Array<number>(k).fill(1));
      for (const [at, group] of cut(part.lines, evenly(part.lines.length, k)).entries()) {
        parts.push({ name: at === 0 ? part.name : undefined, lines: group, ms: each[at] ?? 0 });
      }
    }
  }
  return parts;
}

/** The plan for `lyrics` sung over `lengthMs`, or the refusal that names why it cannot be (steps 1 to 7 of the spec); never a plan the provider would refuse. */
export function lyricsPlan(lyrics: string, lengthMs: number, style?: string): PlanResult {
  if (!Number.isInteger(lengthMs) || lengthMs < PLAN_LIMITS.minChunkMs) {
    return refuse(TOO_MANY);
  }
  const stanzaParts = capParts(lyrics);
  if (!Array.isArray(stanzaParts)) {
    return stanzaParts;
  }
  const parts = timed(stanzaParts, lengthMs);
  if (!Array.isArray(parts)) {
    return parts;
  }
  if (parts.length * PLAN_LIMITS.minChunkMs > lengthMs) {
    return refuse(TOO_MANY);
  }
  const durations = parts.map((part) => part.ms);
  padded(durations);
  const styles = stylesOf(style);
  const plan: CompositionPlan = {
    chunks: parts.map((part, index) => ({
      duration_ms: durations[index] ?? 0,
      text: (part.name === undefined ? part.lines : [`[${part.name}]`, ...part.lines]).join("\n"),
      positive_styles: styles,
      negative_styles: [],
    })),
  };
  const broken = checkPlan(plan, lengthMs);
  return broken === undefined ? { ok: true, plan } : refuse(broken);
}

/**
 * The provider's rules on a plan as it will be sent, read from the serialized text: each duration whole and 3,000 to 120,000, at most 30 lines of 200 characters with
 * the section tag counted, a tag's name 1 to 100 characters, styles present, and the durations summing to `lengthMs`. Undefined when it passes, else why not.
 */
export function checkPlan(plan: CompositionPlan, lengthMs: number): string | undefined {
  if (plan.chunks.length === 0) {
    return "The plan has no verse.";
  }
  for (const chunk of plan.chunks) {
    const broken = checkChunk(chunk);
    if (broken !== undefined) {
      return broken;
    }
  }
  return plan.chunks.reduce((sum, chunk) => sum + chunk.duration_ms, 0) === lengthMs ? undefined : "The verses do not add up to the length.";
}

function checkChunk(chunk: PlanChunk): string | undefined {
  if (!Number.isInteger(chunk.duration_ms) || chunk.duration_ms < PLAN_LIMITS.minChunkMs || chunk.duration_ms > PLAN_LIMITS.maxChunkMs) {
    return "A verse can be sung for 3 to 120 seconds.";
  }
  const lines = chunk.text.split("\n");
  if (chunk.text === "" || lines.length > PLAN_LIMITS.maxLines || lines.some((line) => chars(line) > PLAN_LIMITS.maxLineChars)) {
    return "A verse holds at most 30 lines of 200 characters.";
  }
  const first = lines[0] ?? "";
  const named = first.startsWith("[") && first.endsWith("]") ? chars(first) - 2 : undefined;
  if (named !== undefined && (named < 1 || named > PLAN_LIMITS.maxNameChars)) {
    return "A section name is 1 to 100 characters.";
  }
  return chunk.positive_styles.length === 0 ? "A verse needs styles." : undefined;
}
