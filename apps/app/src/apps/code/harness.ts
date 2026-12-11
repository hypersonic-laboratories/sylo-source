/**
 * The coding programs Remote can drive, one entry each. A harness says what it is called, which models it takes at the start of a run, and how
 * the host's short lines about it are read (the device-host spec, rule 45): everything else in Remote is the same for every program. Claude Code is the
 * one the Mac host runs today; Codex follows with the same lines, so its entry reads them the same way until the host says otherwise.
 *
 *   harnessOf(session.harness).label        // "Claude Code"
 *   harnessOf("claude").parse("uses Bash: npm test")   // { kind: "tool", name: "Bash", detail: "npm test" }
 */

import { MODEL_VALUE } from "@sylo/protocol/client/remote-models";
import { withoutNote } from "@sylo/protocol/client/remote-said";

export type HarnessId = "claude" | "codex";

/**
 * The model a session runs on: a name the computer's program lists (client protocol, rule 1044), such as `opus[1m]`, or one of the fixed three the wire
 * always takes (`codeModels`). Never `default`: the program's own pick is no model named ("" where a pick is shown).
 */
export type Model = string;

/** What a line of a run says, once read. A host line holds one or more blocks, one to a line feed. */
export type Piece =
  | { readonly kind: "started"; readonly model: string }
  /** What the run is set to from here on, once its program has said it applied a change (device-host spec, rule 45): a model (a permission line is read as nothing). */
  | { readonly kind: "now"; readonly model?: string }
  /** `files` only on a line that was no words but the lead the edge gives a send of pictures alone (`ATTACHED_ALONE`): `text` is `""` and this is how many files its note named. */
  | { readonly kind: "you"; readonly text: string; readonly files?: number }
  | { readonly kind: "says"; readonly text: string }
  /**
   * A picture the record just before it carried (device-host spec, rule 45, `picture: <line> <n> <media type> <name>`): `line` is the transcript's own line number and
   * `n` the picture's place in that line, what the Mac is asked for it by (`code_session_picture`). The bytes are never in the line.
   */
  | { readonly kind: "picture"; readonly line: number; readonly n: number; readonly mime: string; readonly name: string }
  /**
   * The files a `SendUserFile` call handed over (a block the host writes with a record's picture blocks, before them): the pictures `n` to `n + count - 1` of the
   * line are that call's, and `caption` the words that went with them (`""` for none). The pictures are the ones the `picture:` blocks that follow name.
   */
  | { readonly kind: "sent"; readonly n: number; readonly count: number; readonly caption: string }
  | { readonly kind: "tool"; readonly name: string; readonly detail: string }
  | { readonly kind: "result"; readonly failed: boolean; readonly text: string }
  | {
      readonly kind: "finished";
      readonly ok: boolean;
      readonly text: string;
      readonly turns: number;
      readonly seconds: number;
    }
  | { readonly kind: "stopped"; readonly text: string };

export interface Choice<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly line?: string;
  /** Another id this choice answers to: the model picker's one row for a model that both Default and an explicit pick name (./models.ts `modelChoices`). */
  readonly also?: string;
  /** The row says a family or the program's own pick and not which model (`Default`, `Opus`): offered where nothing is running, never in a running session's sheet (./models.ts `modelChoices`). */
  readonly generic?: true;
  /** The model's exact name where the label adds words to it ("Default (Opus 5.5)" stands for Opus 5.5): what the standing model is matched to and named by. */
  readonly exact?: string;
}

export interface Harness {
  readonly id: HarnessId;
  /** What the person reads: the program's plain name. */
  readonly label: string;
  /** The `model` a run starts with, or none for the program's own default: the fixed models (the wire's `codeModels`) offered while a computer has told none (./models.ts). */
  readonly models: readonly Choice<string>[];
  /** Whether the host has this program ready; Remote offers only the ones a host lists. */
  readonly parse: (block: string) => Piece | undefined;
}

const FINISHED = /^finished \(([^)]*)\): (.*?); (\d+) turns?, (\d+)s(?:; not allowed without someone to ask: .*)?$/s;
const PICTURE = /^picture: (\d+) (1[0-2]|[1-9]) (image\/(?:png|jpeg|gif|webp)) (.+)$/;
const SENT = /^sent: (1[0-2]|[1-9]) (1[0-2]|[1-9])(?: (.*))?$/s;
const STARTED = /^started: model (.*?), session (.*?), permissions .*$/;

/**
 * The line break the host writes in the words of the program and of the person (rule 45): a block never holds a line feed, so each break of what the
 * program said or the person typed is U+2028 in a `says:` or `you said:` block. It is turned back here, in that text only and after the block is read
 * (`splitBlocks` split the line before), so nothing the program wrote can end a block or start another.
 */
const BREAK = "\u2028";

/** One block of the host's words (rule 45), or undefined for words that are not one of its kinds. */
export function parseHostBlock(block: string): Piece | undefined {
  const text = block.trim();
  if (text.startsWith("says: ")) return { kind: "says", text: text.slice(6).replaceAll(BREAK, "\n") };
  // the person's words only: the host's note about the files they carried (and the paths in it) is never drawn, here or on a reopened session
  if (text.startsWith("you said: ")) {
    const said = withoutNote(text.slice(10));
    return said.words === "" ? { kind: "you", text: "", files: said.files } : { kind: "you", text: said.words.replaceAll(BREAK, "\n") };
  }
  const picture = PICTURE.exec(text);
  if (picture) {
    const line = Number(picture[1]);
    // the Mac numbers lines from 1 to a million (`code_session_picture`); a number it could not have written is no picture
    return line >= 1 && line <= 1_000_000 ? { kind: "picture", line, n: Number(picture[2]), mime: picture[3] ?? "", name: picture[4] ?? "" } : undefined;
  }
  const sent = SENT.exec(text);
  // pictures `n` to `n + count - 1` of a line, and the host lists at most 12
  if (sent && Number(sent[1]) + Number(sent[2]) - 1 <= 12)
    return { kind: "sent", n: Number(sent[1]), count: Number(sent[2]), caption: (sent[3] ?? "").replaceAll(BREAK, "\n").trim() };
  if (text.startsWith("uses ")) {
    const colon = text.indexOf(":");
    if (colon < 0) return { kind: "tool", name: text.slice(5).trim(), detail: "" };
    return { kind: "tool", name: text.slice(5, colon).trim(), detail: text.slice(colon + 1).trim() };
  }
  if (text.startsWith("tool returned:")) return { kind: "result", failed: false, text: text.slice(14).trim() };
  if (text.startsWith("tool failed:")) return { kind: "result", failed: true, text: text.slice(12).trim() };
  if (text.startsWith("stopped: ")) return { kind: "stopped", text: text.slice(9) };
  const started = STARTED.exec(text);
  if (started) return { kind: "started", model: started[1] ?? "" };
  if (text.startsWith("now: model ")) return { kind: "now", model: text.slice(11).trim() };
  const done = FINISHED.exec(text);
  if (done) {
    const [, head = "", result = "", turns = "0", seconds = "0"] = done;
    return {
      kind: "finished",
      ok: !head.includes("error"),
      text: result,
      turns: Number(turns),
      seconds: Number(seconds),
    };
  }
  return undefined;
}

/** The fixed models, offered while a computer has told none of its own (./models.ts). */
const MODELS: readonly Choice<Model>[] = [
  { id: "opus", label: "Opus" },
  { id: "sonnet", label: "Sonnet" },
  { id: "haiku", label: "Haiku" },
];

export const HARNESSES: Readonly<Record<HarnessId, Harness>> = {
  claude: { id: "claude", label: "Claude Code", models: MODELS, parse: parseHostBlock },
  // Codex arrives with the host's Codex support; its lines are the host's own short words as well, so the same reader serves until the host says otherwise.
  codex: { id: "codex", label: "Codex", models: [], parse: parseHostBlock },
};

/**
 * What a session's model chip says and what its next words carry (the device-host spec, rules 45 and 57). The host is the one that knows how a session runs: its
 * `started` line, and a `now:` line each time its program applies a change. So the chip says what the host said and nothing else. A pick is the next change only:
 * it shows as such, and goes with the next words when it differs from what the host said. A session that has ended is a different case: the words start a run
 * that carries it on, on whatever the chip says, so they always go with it. There is no permission to pick: a Remote session always runs without asking.
 *
 *   closed     the chip is not offered: the session takes no words, or a live session of a program that takes no model
 *   fixed      a live session of the person's own, started at the computer: the model chip says the model the host reported (none yet: "Model") and lists the
 *              computer's, read-only, and nothing goes with its words. Where the connection speaks `remote_fork_live` (`forks`) the model is pickable: a
 *              model that differs goes with the next words, which carry the conversation on as a new session on it while the one at the computer keeps going
 *   live       a run: what it is on and what is picked for next
 *   carry-on   an ended session of the person's: what it will run on
 */
export interface SessionSettings {
  readonly kind: "closed" | "fixed" | "live" | "carry-on";
  /** The model the session is on (live), or will run on (carry-on, "" for the program's own pick). Undefined until the host has said. */
  readonly model: Model | undefined;
  /** A model picked and not yet applied, or none. */
  readonly nextModel: Model | undefined;
  /** What the next words carry: nothing where the session is already as picked. */
  readonly change: { readonly model?: Model } | undefined;
  /** A `fixed` session whose model can be picked: a pick carries the conversation on as a new session (capability `remote_fork_live`). Absent everywhere else. */
  readonly forks?: true;
}

/** The line under a read-only model list: where a session started at the computer has its model changed. */
export const fixedModelWords = (computer: string): string => `Claude Code on ${computer} keeps the model it started with. Change it there with /model.`;

/** The line over the composer when a model is picked for a live session started at the computer: the next words carry the conversation on as a new session (capability `remote_fork_live`). */
export const forkModelWords = (model: string, computer: string): string =>
  `Your next message continues this on ${model} as a new session. The one on ${computer} keeps going.`;

export function settingsOf(input: {
  readonly harness: Harness;
  readonly state: "live" | "ended" | "closed";
  /** A run the person's Sylo started: only its program takes a change while it runs. */
  readonly run: boolean;
  /** What the host said of the session: the latest `started` and `now:` lines. */
  readonly reported: { readonly model?: Model };
  readonly picked: { readonly model?: Model } | undefined;
  /** The connection speaks `remote_fork_live` and the computer can carry a live session of the person's own on as a new one: its model is pickable. */
  readonly forks?: boolean;
}): SessionSettings {
  const { harness, reported, picked } = input;
  const none = { nextModel: undefined, change: undefined } as const;
  if (input.state === "closed" || (input.state === "live" && harness.id !== "claude")) return { kind: "closed", ...none, model: undefined };
  // a live session started at the computer keeps the model it started with (rule 57): it is shown, never changed, and its words go to it as they are.
  // Where the connection can carry it on as a new session (`remote_fork_live`) a different model is the one change that goes with the next words:
  // the words to its own inbox never name one.
  if (input.state === "live" && !input.run) {
    const fixed = { kind: "fixed", ...none, model: reported.model } as const;
    if (input.forks !== true) return fixed;
    const next = picked?.model !== undefined && picked.model !== reported.model ? picked.model : undefined;
    return { ...fixed, nextModel: next, change: next === undefined ? undefined : { model: next }, forks: true };
  }
  if (input.state === "ended") {
    const model = picked?.model ?? "";
    return { kind: "carry-on", model, nextModel: undefined, change: model === "" ? undefined : { model } };
  }
  // the model is picked from anywhere, and goes with the words when it differs from what the host said (nothing said: it goes)
  const nextModel = picked?.model !== undefined && picked.model !== reported.model ? picked.model : undefined;
  // a run the host has not yet said a model of runs on the program's own pick ("", the row that is its model is marked): it never shows as on none
  return { kind: "live", model: reported.model ?? "", nextModel, change: nextModel === undefined ? undefined : { model: nextModel } };
}

export function harnessOf(id: HarnessId | undefined): Harness {
  return HARNESSES[id ?? "claude"];
}

/** Whether `value` may stand as a kept pick: "" (the program's own) or a model name in the wire's form, never `default` (rule 1044). */
export function isModelPick(value: unknown): value is Model | "" {
  return typeof value === "string" && (value === "" || (value !== "default" && value.length <= 64 && MODEL_VALUE.test(value)));
}
