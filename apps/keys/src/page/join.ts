// The joiner, end to end (DESIGN-3 section 2.5, D4): the key page shows the pairing code in its own frame, runs the handshake, makes the
// passkey and the background key, asks the person's phone, opens the transfer and registers the device, making every relay call itself. Nothing
// of the pairing (the code, the share, the ticket, the boxes, the session) is handed to the app's origin: the only things that leave are the
// final rows for the store, returned to the page that stores them in one transaction. It writes nothing itself, so a join that fails at any
// step leaves the store as it was.

import type { Pairing, RestKey, SyloCrypto } from "@sylo/crypto";
import { PAIRING_APPROVAL_MS, PAIRING_CODE_MS, PAIRING_JOINER_POLL_MS } from "@sylo/protocol/api/pairing";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { writeCode } from "@sylo/protocol/pairing-code";
import { type Background, makeBackground } from "./background.ts";
import { sameBytes, wipe } from "./bytes.ts";
import type { Ceremonies } from "./ceremony.ts";
import type { WebDeviceCore } from "./core.ts";
import { encodeScopes, encodeSession, proveRequest, STORED } from "./device.ts";
import { assertionOptions, type Bytes, creationOptions, readAssertion, readCreation } from "./passkey.ts";
import type { Code } from "./protocol.ts";
import type { Answered, ClaimedSession, Polled, Relay } from "./relay.ts";
import type { Sheet } from "./sheet.ts";
import type { Value } from "./store.ts";

/** An entry lasts 29 days from the join (crypto objects rule 251). */
export const ENTRY_MS = 2_505_600_000;
const TICKET_BYTES = 32;
const CHALLENGE_BYTES = 32;
const HANDLE_BYTES = 16;
/** How long polling goes on through failures to reach the backend before the pairing counts as lapsed. */
const OFFLINE_MS = 60_000;

export interface JoinDeps {
  readonly crypto: SyloCrypto;
  readonly core: WebDeviceCore;
  readonly relay: Relay;
  readonly sheet: Sheet;
  readonly ceremonies: Ceremonies;
  readonly rpId: string;
  readonly random: (length: number) => Bytes;
  readonly now: () => number;
  readonly wait: (ms: number) => Promise<void>;
  /** Makes the background key; the page's own, or a test's. */
  readonly background?: () => Promise<Background>;
}

/** What a finished join gives the page to store: the rows, and the device it names. */
export interface Joined {
  readonly device: Uint8Array;
  readonly account: Uint8Array;
  readonly rows: Readonly<Record<string, Value>>;
}

class Ended extends Error {
  override readonly name = "Ended";
  readonly code: Code;
  constructor(code: Code) {
    super(code);
    this.code = code;
  }
}

/** The relay's refusal as a code the app knows. */
function refusal(code: string): Code {
  switch (code) {
    case "network":
      return "offline";
    case "pairing_not_found":
    case "expired":
      return "expired";
    case "declined":
      return "declined";
    default:
      return "refused";
  }
}

function must<T>(answered: Answered<T>): T {
  if (!answered.ok) {
    throw new Ended(refusal(answered.code));
  }
  return answered.value;
}

function limited(answered: Answered<unknown>): number | undefined {
  return !answered.ok && answered.code === "rate_limited" ? Math.min(Math.max(answered.retryAfter ?? 10_000, 1000), 60_000) : undefined;
}

/** Runs one join. `signal` aborts it (the person closed the panel): the join stops at its next step with `cancelled`. */
export async function runJoin(deps: JoinDeps, label: string, signal: AbortSignal): Promise<Joined | { readonly refused: Code }> {
  const live = (): void => {
    if (signal.aborted) {
      throw new Ended("cancelled");
    }
  };
  const held: { pairing?: Pairing; ticket?: Uint8Array; unlock?: RestKey; vault?: RestKey } = {};
  let webDevice: { drop(): void } | undefined;
  let chain: { drop(): void } | undefined;
  try {
    return await join();
  } catch (error) {
    if (error instanceof Ended) {
      return { refused: error.code };
    }
    if (error instanceof Error && error.name === "NotAllowedError") {
      return { refused: "cancelled" };
    }
    return { refused: "damaged" };
  } finally {
    deps.sheet.clear();
    held.pairing?.drop();
    held.unlock?.drop();
    held.vault?.drop();
    webDevice?.drop();
    chain?.drop();
    wipe(held.ticket);
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the join's steps in order, each ending the join on its refusal.
  async function join(): Promise<Joined> {
    const { crypto, relay, sheet } = deps;
    // The pairing, its code shown until the phone types it; a new one at each expiry.
    const ticket = deps.random(TICKET_BYTES);
    held.ticket = ticket;
    let id: Uint8Array;
    let answeredShare: Uint8Array;
    for (;;) {
      const exp = deps.now() + PAIRING_CODE_MS;
      const made = crypto.createPairing({ kind: "device", me: "joiner", exp });
      held.pairing?.drop();
      held.pairing = made.pairing;
      id = made.id;
      const posted = await relay.postPairing({ id, kind: "device", exp, share: made.share, ticket });
      live();
      const wait = limited(posted);
      if (wait !== undefined) {
        await deps.wait(wait);
        live();
        continue;
      }
      const lookup = must(posted).lookup;
      const written = writeCode(lookup, made.secret);
      if (!written.ok) {
        throw new Ended("damaged");
      }
      sheet.showCode(written.display);
      const polled = await untilAnswered(id, ticket, exp);
      if (polled === "renew") {
        continue;
      }
      if (polled.share === undefined) {
        throw new Ended("refused");
      }
      answeredShare = polled.share;
      break;
    }
    const pairing = held.pairing;
    const finished = pairing.finish({ peer: answeredShare, now: deps.now() });
    if (!finished.ok) {
      throw new Ended(finished.code === "expired" ? "expired" : "refused");
    }
    sheet.showStatus("approve");
    // The passkey, made on the person's click; then the background key and the web join the passkey signs.
    const salt = new Uint8Array(crypto.webPrfSalt("unlock"));
    const create = await sheet.askClick("create");
    live();
    const handle = deps.random(HANDLE_BYTES);
    const credential = await deps.ceremonies.run(
      "create",
      creationOptions({ rpId: deps.rpId, handle, challenge: deps.random(CHALLENGE_BYTES), salt }),
      create,
      { kind: "create", words: "join" },
    );
    live();
    const created = readCreation(credential);
    if ("refused" in created) {
      throw new Ended(created.refused);
    }
    wipe(created.prf);
    const background = await (deps.background ?? makeBackground)();
    live();
    const made = pairing.webJoin({ background: background.pk, passkey: created.pk, scopes: ["vault"], until: deps.now() + ENTRY_MS });
    if (!made.ok) {
      throw new Ended("refused");
    }
    const entryId = made.entry.id;
    if (!(entryId instanceof Uint8Array) || entryId.length !== 16) {
      throw new Ended("damaged");
    }
    const challenge = decodeBase64url(made.challenge);
    if (challenge === undefined) {
      throw new Ended("damaged");
    }
    // One assertion over the join's challenge, with the PRF over the one salt: its output makes both keys at rest.
    sheet.showStatus("approve");
    const confirm = await sheet.askClick("confirm");
    live();
    const assertion = await deps.ceremonies.run(
      "get",
      assertionOptions({ rpId: deps.rpId, challenge: new Uint8Array(challenge), salt, allow: [new Uint8Array(created.credentialId)] }),
      confirm,
      { kind: "get", words: "join" },
    );
    live();
    const asserted = readAssertion(assertion);
    if ("refused" in asserted) {
      throw new Ended(asserted.refused);
    }
    if (!sameBytes(asserted.credentialId, created.credentialId)) {
      wipe(asserted.prf);
      throw new Ended("wrong_passkey");
    }
    const offered = pairing.webOffer({ label, signed: { sig: asserted.sig, ad: asserted.ad, cd: asserted.cd } });
    if (!offered.ok) {
      wipe(asserted.prf);
      throw new Ended("refused");
    }
    const unlock = crypto.restKey({ prf: asserted.prf, id: entryId, purpose: "unlock" });
    const vault = crypto.restKey({ prf: asserted.prf, id: entryId, purpose: "vault" });
    wipe(asserted.prf);
    if (unlock.ok) {
      held.unlock = unlock.restKey;
    }
    if (vault.ok) {
      held.vault = vault.restKey;
    }
    if (!unlock.ok || !vault.ok) {
      throw new Ended("damaged");
    }
    // The offer and the place the edge saw this computer at; then the wait for the phone.
    sheet.showStatus("approve");
    const sent = await outwaiting(deps.now() + PAIRING_APPROVAL_MS, async () => {
      const place = await relay.place();
      live();
      return place.ok ? relay.postOffer(id, { ticket, offer: offered.box, place: place.value }) : place;
    });
    must(sent);
    const claimed = await untilApproved(id, ticket, deps.now() + PAIRING_APPROVAL_MS);
    if (claimed.transfer === undefined || claimed.session === undefined) {
      throw new Ended("refused");
    }
    sheet.showStatus("finishing");
    const session = claimed.session;
    return finishJoin({ transfer: claimed.transfer, session, entryId, background, passkeyPk: created.pk, credentialId: created.credentialId, pairing });
  }

  async function finishJoin(input: {
    readonly transfer: Uint8Array;
    readonly session: ClaimedSession;
    readonly entryId: Uint8Array;
    readonly background: Background;
    readonly passkeyPk: Uint8Array;
    readonly credentialId: Uint8Array;
    readonly pairing: Pairing;
  }): Promise<Joined> {
    const { crypto, core, relay } = deps;
    const heads = must(await relay.getBundle(input.session.backendToken));
    live();
    const opened = input.pairing.openTransfer({ box: input.transfer, heads });
    if (!opened.ok || opened.joined !== "web") {
      throw new Ended("refused");
    }
    webDevice = opened.webDevice;
    chain = opened.chain;
    // The newest head must list this entry with the two keys this page made (rule 253), or the transfer is not ours.
    const last = opened.chain.last();
    const entry = last.devices.find((each) => sameBytes(each.id, input.entryId));
    const lists = (pk: Uint8Array): boolean => entry?.keys.some((key) => sameBytes(key.pk, pk)) === true;
    if (entry === undefined || !lists(input.background.pk) || !lists(input.passkeyPk)) {
      throw new Ended("refused");
    }
    must(await relay.postHead(input.session.backendToken, opened.head));
    live();
    const bundle = last.head;
    must(
      await relay.putDevice(input.session.backendToken, input.entryId, "web", (request) =>
        proveRequest({
          crypto,
          core,
          account: opened.summary.account,
          bundle,
          background: input.background.key,
          backgroundPk: input.background.pk,
          request,
          at: deps.now(),
        }),
      ),
    );
    live();
    const unlock = held.unlock;
    const vault = held.vault;
    if (unlock === undefined || vault === undefined) {
      throw new Ended("damaged");
    }
    const sealed = core.sealRest(opened.webDevice, { unlock, vault });
    const sealedCredential = unlock.seal(input.credentialId);
    const sealedSession = unlock.seal(encodeSession(input.session));
    if (!sealed.ok || !sealedCredential.ok || !sealedSession.ok) {
      throw new Ended("damaged");
    }
    return {
      device: input.entryId,
      account: opened.summary.account,
      rows: {
        [STORED.device]: input.entryId,
        [STORED.account]: opened.summary.account,
        [STORED.background]: input.background.key,
        [STORED.backgroundPk]: input.background.pk,
        [STORED.passkeyPk]: input.passkeyPk,
        [STORED.head]: opened.head,
        [STORED.credential]: sealedCredential.sealed,
        [STORED.recipient]: sealed.recipient,
        [STORED.scopes]: encodeScopes(sealed.scopes),
        [STORED.session]: sealedSession.sealed,
      },
    };
  }

  /** Polls until the phone typed the code (`answered`), or the code ran out (`renew`). */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a poll's outcomes, each handled where it arrives.
  async function untilAnswered(id: Uint8Array, ticket: Uint8Array, exp: number): Promise<Polled | "renew"> {
    let pause = PAIRING_JOINER_POLL_MS;
    let offlineSince: number | undefined;
    for (;;) {
      await deps.wait(pause);
      live();
      const lapsed = deps.now() >= exp;
      const polled = await deps.relay.pollPairing(id, ticket);
      live();
      const wait = limited(polled);
      pause = wait ?? PAIRING_JOINER_POLL_MS;
      if (polled.ok && polled.value.state !== "open") {
        return polled.value.state === "answered" ? polled.value : fail(polled.value.state);
      }
      if (wait !== undefined) {
        continue;
      }
      if (lapsed) {
        return "renew";
      }
      if (!polled.ok) {
        offlineSince = polled.code === "network" ? (offlineSince ?? deps.now()) : undefined;
        if (polled.code !== "network") {
          throw new Ended(refusal(polled.code));
        }
        if (deps.now() - (offlineSince ?? deps.now()) >= OFFLINE_MS) {
          throw new Ended("offline");
        }
      }
    }
  }

  function fail(state: string): never {
    throw new Ended(state === "declined" ? "declined" : "expired");
  }

  /** Polls until the person approved on the phone (the poll that finds it so claims it) or said no. */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a poll's outcomes, each handled where it arrives.
  async function untilApproved(id: Uint8Array, ticket: Uint8Array, until: number): Promise<Polled> {
    let pause = PAIRING_JOINER_POLL_MS;
    let offlineSince: number | undefined;
    for (;;) {
      await deps.wait(pause);
      live();
      const polled = await deps.relay.pollPairing(id, ticket);
      live();
      const wait = limited(polled);
      pause = wait ?? PAIRING_JOINER_POLL_MS;
      if (polled.ok) {
        offlineSince = undefined;
        if (polled.value.state === "claimed") {
          return polled.value;
        }
        if (polled.value.state === "declined") {
          throw new Ended("declined");
        }
      } else if (wait === undefined) {
        if (polled.code !== "network") {
          throw new Ended(refusal(polled.code));
        }
        offlineSince ??= deps.now();
        if (deps.now() - offlineSince >= OFFLINE_MS) {
          throw new Ended("offline");
        }
      }
      if (deps.now() >= until) {
        throw new Ended("expired");
      }
    }
  }

  async function outwaiting<T>(until: number, ask: () => Promise<Answered<T>>): Promise<Answered<T>> {
    for (;;) {
      const answered = await ask();
      live();
      const wait = limited(answered);
      if (wait === undefined || deps.now() + wait >= until) {
        return answered;
      }
      await deps.wait(wait);
      live();
    }
  }
}
