// What the lab device keeps in ~/.sylo: one file per environment, `lab-<env>.json`, written whole at mode 0600 in a 0700 folder. It holds the
// device's file (its ARK and keys in the clear, as every dev device's does), the pin of the chain it last verified, and the secret of the session
// pairing gave it. Whoever reads it holds the account, so it is never printed, copied or sent anywhere. A second file, `lab-journal-<env>.jsonl`,
// records what this terminal did, content-free (a verb, a kind, an id, an outcome, a time), because the server's Activity log records only a
// device's vault actions and your Sylo's own edits, not a device's edit of a note or a page.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { MAINTAINER_STATE_FOLDER } from "@sylo/protocol/box/sylo-config";
import type { Environment } from "./options.ts";
import { type Files, SignInError } from "./sign-in.ts";

/** The environments a lab device joins: never production, whose verifiers refuse a dev device's keys anyway (crypto objects spec, rule 63). */
export const LAB_ENVIRONMENTS = ["local", "staging", "dev"] as const;

/** What the person's device list calls the lab device unless `--label` names it: the same name on every tester's phone, with no computer's name in it. */
export const LAB_LABEL = "Debug terminal";

export interface LabRecord {
  readonly v: 1;
  readonly env: Environment;
  /** The backend's origin the device joined at. */
  readonly api: string;
  /** The edge's websocket address it joined with, so later commands need no `--url`. */
  readonly url?: string;
  /** The account id, base64url. */
  readonly account: string;
  /** The device's id, base64url: what the person's device list names. */
  readonly device: string;
  /** The label the person approved it under. */
  readonly label: string;
  /** base64url of the dev device's file: its ARK and keys, in the clear. */
  readonly file: string;
  /** The chain's last verified head: its seq and id (base64url). Never moves back. */
  readonly pin: { readonly seq: number; readonly head: string };
  /** base64url of the 32-byte session secret the pairing gave this device; renews its tokens. */
  readonly session: string;
  /** When it joined, in milliseconds. */
  readonly joined: number;
  /** Set from the moment the device's file is kept until the head that lists it is known to be in the chain: a join that was cut short says so. */
  readonly pending?: true;
}

export function labFile(home: string, env: Environment): string {
  return join(home, MAINTAINER_STATE_FOLDER, `lab-${env}.json`);
}

export function labJournalFile(home: string, env: Environment): string {
  return join(home, MAINTAINER_STATE_FOLDER, `lab-journal-${env}.jsonl`);
}

/** The lab file's record, or undefined when this computer has no lab device for `env`. Anything else refuses without the file's text. */
export function readLab(files: Files, home: string, env: Environment): LabRecord | undefined {
  const path = labFile(home, env);
  let text: string;
  try {
    text = files.readText(path);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    throw new SignInError(`couldn't read ${path}`, { cause: error });
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  const record = value as Partial<Record<keyof LabRecord, unknown>> | undefined;
  const pin = record?.pin as { seq?: unknown; head?: unknown } | undefined;
  const isText = (member: unknown): member is string => typeof member === "string" && decodeBase64url(member) !== undefined;
  if (
    record?.v !== 1 ||
    record.env !== env ||
    typeof record.api !== "string" ||
    (record.url !== undefined && typeof record.url !== "string") ||
    typeof record.label !== "string" ||
    !isText(record.account) ||
    !isText(record.device) ||
    !isText(record.file) ||
    !isText(record.session) ||
    typeof pin?.seq !== "number" ||
    !isText(pin.head) ||
    typeof record.joined !== "number"
  ) {
    throw new SignInError(`${path} isn't a lab device's file; nothing was changed. Delete it and join again with: pnpm chat lab join`);
  }
  return value as LabRecord;
}

export function writeLab(files: Files, home: string, record: LabRecord): void {
  files.writeText(labFile(home, record.env), `${JSON.stringify(record, null, 2)}\n`);
}

/** One line of the journal: what this terminal did to the person's things. No word of content. */
export interface LabJournalEntry {
  readonly at: number;
  readonly verb: string;
  readonly kind?: string;
  readonly item?: string;
  readonly outcome: string;
  readonly code?: string;
}

/** Appends to the journal at mode 0600, in a 0700 folder; never throws, since a journal that can't be written must not undo what was done. */
export function journal(home: string, env: Environment, entry: LabJournalEntry): void {
  const path = labJournalFile(home, env);
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    appendFileSync(path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  } catch {
    // Dropped: the journal records, it never gates.
  }
}
