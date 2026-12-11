/**
 * The names the provider's model lists gave, kept on this device between launches, so a connected model reads the same after a reload as in the picker
 * that chose it ("DeepSeek: DeepSeek V4 Flash Vision Exp", not its id turned into words). Display names only (id to name, public); never a key or anything
 * of the person's. Storage that is off reads as no names, which only means the row falls back to the id's words until a list is shown again.
 */
import { kv } from "../../state/storage";

const NAMES = "sylo.model.names";
/** The most names kept: a provider lists tens, the person connects a few. */
const KEPT = 300;
/** The longest name kept: the protocol bounds a model's name to this, so a longer stored one is not a name this reads back. */
const LONGEST = 80;

export type ModelNames = Readonly<Record<string, string>>;

export function readModelNames(): ModelNames {
  try {
    const parsed: unknown = JSON.parse(kv.getString(NAMES) ?? "{}");
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "" && entry[1].length <= LONGEST),
    );
  } catch {
    return {};
  }
}

/**
 * Keeps `names` (the last heard at the end), the most recent KEPT of them; the names of the models connected now (`connected`, their ids) are always among them,
 * however many were heard since, so a kept model never falls back to its id's words.
 */
export function rememberModelNames(names: ModelNames, connected: readonly string[] = []): void {
  try {
    const entries = Object.entries(names);
    const mine = entries.filter(([id]) => connected.includes(id));
    const rest = entries.filter(([id]) => !connected.includes(id));
    const kept = [...rest.slice(Math.max(0, rest.length - Math.max(0, KEPT - mine.length))), ...mine];
    kv.set(NAMES, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // nowhere to remember them
  }
}

/** Sign-out: the names this device kept are let go with the person's other local things. */
export function forgetModelNames(): void {
  try {
    kv.remove(NAMES);
  } catch {
    // nothing kept to let go
  }
}
