// A browser's companion reaching a Sylo that lives on the person's computer (client protocol, rules 967 and 968; crypto objects spec, rules
// 284 and 285). The browser holds no key of the person's and no chain at the backend: its transfer gave it the account's head as its pin, and
// at each connection to a relay it reads the account's heads from that server and checks every one itself, with the crypto core, against
// that pin. From the chain it verified it knows where the Sylo lives and checks the home's tickets; it proves its channel with its session
// key under its grant, the core making the proof's body and checking the signature WebCrypto made; and it leaves nothing in the mailbox.
import type { BundleChain, Result, SyloCrypto, VerifiedIntent } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { HeadsRead, HeadsServer, HomeDevice } from "../home/device.ts";
import type { CompanionLogin, CompanionPin } from "./login.ts";
import type { SessionKey } from "./session-key.ts";

/** The most `heads` frames a chain is read in: 64 heads each, more than any account's chain holds. */
const MAX_HEADS_PAGES = 256;

/** The pin a transfer's head gives (crypto objects rule 285): its `seq` and id, and the home its `!home` names, or none. */
export function pinOfHead(crypto: SyloCrypto, head: Uint8Array, pin: { readonly seq: number; readonly head: Uint8Array }): CompanionPin | undefined {
  const decoded = crypto.decodeObject("bundle", head);
  if (!decoded.ok) {
    return undefined;
  }
  const ext = decoded.object.ext;
  const named = typeof ext === "object" && ext !== null && !Array.isArray(ext) && !(ext instanceof Uint8Array) ? Reflect.get(ext, "!home") : undefined;
  const device = typeof named === "object" && named !== null ? Reflect.get(named, "device") : undefined;
  return { seq: pin.seq, head: encodeBase64url(pin.head), home: device instanceof Uint8Array ? encodeBase64url(device) : null };
}

/** The account's heads from the genesis, as the server gives them a page at a time, or none when it gave none or one that isn't base64url. */
async function chainFrom(server: HeadsServer): Promise<Uint8Array[] | undefined> {
  const heads: Uint8Array[] = [];
  for (let page = 0; page < MAX_HEADS_PAGES; page += 1) {
    const answer = await server(heads.length);
    const read = answer?.heads.map((text) => decodeBase64url(text));
    if (answer === undefined || read === undefined || read.some((head) => head === undefined)) {
      return undefined;
    }
    heads.push(...(read as Uint8Array[]));
    if (!answer.more || answer.heads.length === 0) {
      return heads;
    }
  }
  return heads;
}

export interface CompanionHomeInput {
  readonly crypto: SyloCrypto;
  readonly login: CompanionLogin;
  readonly key: SessionKey;
  /** Keeps a pin that moved forward with the login. */
  readonly keepPin: (pin: CompanionPin) => Promise<void>;
  readonly now?: () => number;
}

/** What a companion's chain gives besides where the person's Sylo lives: a check of a grant against the chain it verified from its pin. */
export interface CompanionHome extends HomeDevice {
  /**
   * Checks a `hands` grant as rule 70 checks an intent in the reader role, against the chain this browser verified (crypto objects rule 285): the chain
   * it has, and when that doesn't list the signer, the newer heads your Sylo has, read once. This browser keeps no cancel records. A check that can't be
   * made answers a refusal.
   */
  verifyHands(grant: Uint8Array, now: number): Promise<Result<VerifiedIntent>>;
  /**
   * The account's chain as this browser verified it from its pin, and the heads it was opened from, for a web device's chats (the chats spec, rule 55): read
   * once from the open connection where none was read yet; undefined while none can be.
   */
  ownChain(): Promise<{ readonly chain: BundleChain; readonly heads: readonly Uint8Array[] } | undefined>;
}

/** The companion's part in reaching a Sylo on the person's computer, for a login whose transfer carried the head. */
export function companionHome(input: CompanionHomeInput): CompanionHome | undefined {
  const account = decodeBase64url(input.login.account);
  const grant = decodeBase64url(input.login.id);
  if (input.login.pin === undefined || account === undefined || grant === undefined) {
    return undefined;
  }
  let pin: CompanionPin = input.login.pin;
  let chain: BundleChain | undefined;
  /** The heads `chain` was opened from. */
  let read: readonly Uint8Array[] = [];
  /** The way to ask the open connection for heads, handed over by the socket (client protocol, rule 967). */
  let asking: HeadsServer | undefined;
  const now = input.now ?? Date.now;
  const crypto = input.crypto;
  const pinnedHead = () => decodeBase64url(pin.head) ?? new Uint8Array(32);

  const readHeads = async (server?: HeadsServer): Promise<HeadsRead> => {
    if (server === undefined) {
      return "failed";
    }
    const heads = await chainFrom(server);
    if (heads === undefined) {
      return "failed";
    }
    // every head checked from the genesis against the pin: a server can't hand back an older chain or a fork (crypto objects rule 66)
    const opened = crypto.openChain({ heads, pinned: { account, seq: pin.seq, head: pinnedHead() } });
    if (!opened.ok) {
      return "failed";
    }
    chain?.drop();
    chain = opened.chain;
    read = heads;
    const last = chain.last();
    const home = chain.home();
    const next: CompanionPin = { seq: last.seq, head: encodeBase64url(last.head), home: home === null ? null : encodeBase64url(home) };
    if (next.head === pin.head && next.home === pin.home) {
      return "same";
    }
    pin = next;
    await input.keepPin(next).catch(() => undefined);
    return "changed";
  };

  const verifyHands = async (hands: Uint8Array, at: number): Promise<Result<VerifiedIntent>> => {
    const check = (): Result<VerifiedIntent> | undefined => chain?.verifyIntent({ intent: hands, now: at, cancelled: [], as: "reader" });
    const first = check();
    if (first?.ok) {
      return first;
    }
    // the chain may be behind the head that lists the grant's signer (a device joined since the pin): the newer heads are read once
    if (asking !== undefined && (await readHeads(asking)) !== "failed") {
      const again = check();
      if (again !== undefined) {
        return again;
      }
    }
    return first ?? { ok: false, code: "unavailable" };
  };

  const ownChain = async (): Promise<{ readonly chain: BundleChain; readonly heads: readonly Uint8Array[] } | undefined> => {
    if (chain === undefined && asking !== undefined) {
      await readHeads(asking);
    }
    return chain === undefined ? undefined : { chain, heads: read };
  };

  return {
    kind: "companion",
    ownChain,
    serveHeads: (server) => {
      asking = server;
    },
    verifyHands,
    account: () => account,
    pinnedHome: () => (pin.home === null ? null : (decodeBase64url(pin.home) ?? null)),
    pinnedHead,
    readHeads,
    checkTicket: (ticket, last) =>
      chain === undefined ? { ok: false, code: "unknown_bundle_head" } : chain.verifyHomeTicket({ ticket, now: now(), last: last ?? null }),
    startChannel: (ticket) => {
      const started = crypto.initiateHomeChannel({ account, ticket: ticket.id, key: ticket.key });
      return started.ok ? { ok: true, start: started.initiator, message: started.message } : started;
    },
    channelProof: async (hash) => {
      const prepared = crypto.prepareChannelProof({ account, bundle: pinnedHead(), hash, grant, browser: input.key.publicKey });
      if (!prepared.ok) {
        return undefined;
      }
      const signature = await input.key.sign(prepared.message).catch(() => undefined);
      const finished = signature === undefined ? undefined : crypto.finishChannelProof({ body: prepared.body, browser: input.key.publicKey, signature });
      return finished?.ok === true ? finished.proof : undefined;
    },
    // the computer checks the channel proof with the grant itself, which the channel's inner hello carries (client protocol, rule 979)
    channelGrant: input.login.grant,
    // a companion signs no intent: its messages wait in the page's memory for the next channel (client protocol, rule 968)
    mailboxPut: () => undefined,
  };
}
