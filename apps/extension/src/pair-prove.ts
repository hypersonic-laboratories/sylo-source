// The proof a paired extension answers its connection's challenge with (crypto objects spec, rule 117): the core makes the bytes WebCrypto signs,
// and finishes the proof; nothing here signs or checks anything itself. The proof has its own type, so it can never pass as a companion's.
import type { SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { SessionKey } from "../../app/src/core/companion/session-key.ts";

/** The edge's first frame on a paired extension's connection: the activation key the proof names, and a challenge made for this connection. */
export interface Welcome {
  readonly activation: string;
  readonly challenge: string;
  /** The edge reads a `machine` in the answer (the client protocol, rule 825); one that does not say so refuses it. */
  readonly machine: boolean;
  /** The edge keeps the views of a link that dropped, paused, and reads the `views` the answer lists to end the ones it no longer has (browser-box spec); an older edge refuses a `views`. */
  readonly views: boolean;
  /** The edge reads the `windows` the answer lists, and a `view_gone` note when this end ends a view itself (browser-box spec); an older edge refuses a member or a frame it does not know. */
  readonly sync: boolean;
  /** The edge asks a call again by its id after the link was away, and reads `calls` in the answer (browser-box spec, rule 149); an older edge refuses a member it does not know. */
  readonly calls: boolean;
  /** The edge keeps the session record of this browser through its own restarts, lists the views it resumed in the admission (`box_admitted.resumed`) and reads `resumes` in the answer; an older edge refuses a member it does not know. */
  readonly resumes: boolean;
  /** The edge tells the desired state of this browser's views and windows (`box_admitted.desired`, `box_desired`) and asks it to close nothing by call; it reads `desired` in the answer. An older edge refuses a member it does not know. */
  readonly desired: boolean;
  /** The edge reads a `page_moved` note when the page of one of this browser's windows moved on by itself (content-free); an older edge refuses a frame it does not know. */
  readonly moves: boolean;
}

export function readWelcome(text: string): Welcome | undefined {
  try {
    const frame: unknown = JSON.parse(text);
    if (typeof frame !== "object" || frame === null) {
      return undefined;
    }
    const { v, type, activation, challenge, machine, views, sync, calls, resumes, desired, moves } = frame as Record<string, unknown>;
    return v === 1 && type === "box_welcome" && typeof activation === "string" && typeof challenge === "string"
      ? {
          activation,
          challenge,
          machine: machine === true,
          views: views === true,
          sync: sync === true,
          calls: calls === true,
          resumes: resumes === true,
          desired: desired === true,
          moves: moves === true,
        }
      : undefined;
  } catch {
    return undefined;
  }
}

export type Proved = { readonly ok: true; readonly proof: string } | { readonly ok: false; readonly code: string };

export async function proveHands(input: {
  readonly crypto: SyloCrypto;
  readonly key: SessionKey;
  readonly account: string;
  /** The grant's id, base64url. */
  readonly grantId: string;
  readonly welcome: Welcome;
}): Promise<Proved> {
  const { crypto, key, welcome } = input;
  const account = decodeBase64url(input.account);
  const grant = decodeBase64url(input.grantId);
  const activationObject = decodeBase64url(welcome.activation);
  const challenge = decodeBase64url(welcome.challenge);
  if (account === undefined || grant === undefined || activationObject === undefined || challenge?.length !== 32) {
    return { ok: false, code: "malformed" };
  }
  const activation = crypto.decodeObject("activation-key", activationObject);
  if (!activation.ok) {
    return { ok: false, code: activation.code };
  }
  const prepared = crypto.prepareHands({ account, grant, browser: key.publicKey, aud: activation.id, challenge });
  if (!prepared.ok) {
    return { ok: false, code: prepared.code };
  }
  const signature = await key.sign(prepared.message);
  const finished = crypto.finishHands({ body: prepared.body, browser: key.publicKey, signature });
  return finished.ok ? { ok: true, proof: encodeBase64url(finished.proof) } : { ok: false, code: finished.code };
}

/** The answer to the welcome: the grant and the proof, and the start that names this connection's box (the browser-box spec). */
export function admitFrame(input: {
  readonly hostId: string;
  readonly grant: string;
  readonly proof: string;
  readonly start: string;
  /** Which computer this is, when the edge's welcome said it reads one and the Sylo app on this computer gave one. */
  readonly machine?: string | undefined;
  /**
   * The views this extension holds (it keeps them through a drop of the link), when the edge's welcome said it reads them: the edge ends the views it has of this
   * browser that are not listed, and closes the listed ones it does not have. Even an empty list says the extension keeps its views; none says it does not.
   */
  readonly views?: readonly string[] | undefined;
  /** The names of the windows this extension has (`w1`, `w2`), when the edge's welcome said it reads them: the edge's record of who works in which is rebuilt from them. An empty list says there are none. */
  readonly windows?: readonly string[] | undefined;
  /** Said when the edge's welcome said it asks a call again by its id (`Welcome.calls`): this extension keeps the answer to each call by its id and answers a repeated id from it. */
  readonly calls?: true | undefined;
  /** Said when the edge's welcome said it reads `resumes` (`Welcome.resumes`): the edge answers with the views it resumed, and this extension lets go of a hold on any view it did not. */
  readonly resumes?: true | undefined;
  /** Said when the edge's welcome said it reads `desired` (`Welcome.desired`): the edge answers with its desired state, which this extension applies as written, and asks it to close nothing by call. */
  readonly desired?: true | undefined;
}): string {
  const machine = input.machine === undefined ? {} : { machine: input.machine };
  const views = input.views === undefined ? {} : { views: input.views };
  const windows = input.windows === undefined ? {} : { windows: input.windows };
  const calls = input.calls === true ? { calls: true } : {};
  const resumes = input.resumes === true ? { resumes: true } : {};
  const desired = input.desired === true ? { desired: true } : {};
  return JSON.stringify({
    v: 1,
    type: "box_admit",
    hostId: input.hostId,
    grant: input.grant,
    proof: input.proof,
    start: input.start,
    ...machine,
    ...views,
    ...windows,
    ...calls,
    ...resumes,
    ...desired,
  });
}
