// Guest logins (capability `guest_view`, docs/specs/client-protocol/changes/guest_view.md): a browser login its owner's full device marked as a guest's. The edge treats it as any
// full browser login (the owner's explicit decision: a guest is the owner's own access with a narrower page); the mark only makes `welcome` name `guest_view`, which the app reads
// to show Code alone with the sessions the guest started. Lab, staging, dev and local only: production refuses it in code.
import { offersGuests, readDeployment } from "./env.ts";

/** A guest's connection carries this tag beside the clients' and the companions'. */
export const GUEST_TAG = "guest";

/** The route a full device marks a grant by. */
export const GUEST_DEV_PATH = "/dev/guest";

export interface GuestEnv {
  readonly SYLO_ENV?: string;
  /** "on" only on the dev deployment (set by its derived config): the one place a person's full device may mark a browser's grant a guest's. Never read as a list of grants. */
  readonly GUEST_MARKS?: string;
}

const LABEL = /^[A-Za-z0-9 -]{1,24}$/u;
const GRANT = /^[A-Za-z0-9_-]{16,128}$/u;

/** Whether this deployment takes a mark: where it offers guests and names itself as the one that marks (dev), never staging or production. */
export function guestsMarkable(env: GuestEnv): boolean {
  return offersGuests(readDeployment(env.SYLO_ENV)) && env.GUEST_MARKS === "on";
}

/** What a mark asks: the grant's id (base64url) and the label its sessions carry; undefined for anything else. */
export function readGuestMark(body: string): { readonly grant: string; readonly label: string } | undefined {
  try {
    const read: unknown = JSON.parse(body);
    if (typeof read !== "object" || read === null) {
      return undefined;
    }
    const { grant, label } = read as Record<string, unknown>;
    return typeof grant === "string" && GRANT.test(grant) && typeof label === "string" && LABEL.test(label) ? { grant, label } : undefined;
  } catch {
    return undefined;
  }
}

/** The grants a person's full device marked as a guest's, as ids and labels only (`guestgrant:<grant>`), written before the grant is released to the browser. */
export class GuestMarks {
  readonly #kv: { get(key: string): unknown; put(key: string, value: unknown): void };

  constructor(kv: { get(key: string): unknown; put(key: string, value: unknown): void }) {
    this.#kv = kv;
  }

  labelOf(grant: string): string | undefined {
    const label = this.#kv.get(`guestgrant:${grant}`);
    return typeof label === "string" && LABEL.test(label) ? label : undefined;
  }

  /** Marks a grant. A mark is an id and a label, so a retried approval's earlier mark is harmless: the grant it names was never released. */
  mark(grant: string, label: string): void {
    this.#kv.put(`guestgrant:${grant}`, label);
  }
}

/** The label the person's own mark gives the browser login under `grant` (its id, base64url); undefined where it has none, and always where marks are not taken (staging, production). */
export function guestLabelOf(env: GuestEnv, marks: GuestMarks, grant: string | undefined): string | undefined {
  return grant === undefined || !guestsMarkable(env) ? undefined : marks.labelOf(grant);
}
