// A paired Chrome extension's admission (crypto objects spec, rules 116 to 118). The extension holds a `hands` grant a full device signed, which
// names its session key and opens no data; its connection is let in only when a proof that key signed over this connection's challenge verifies
// under that grant against the pinned chain, the cancel records and the clock. The grant's id is the host's id, the name the person gave the
// computer is the host's label, and the host's platform is `chrome`. A grant that ends (a device cancels it, it runs out, or the device that
// signed it is removed) ends the connection at once, and the host is unlinked. On the person's own computer the extension proves its grant
// through its home channel instead (the client protocol, rule 998): the channel's proof stands for the challenge's, and `admitProven` takes
// what that check verified.
//
// What this keeps in storage is public or content-free: each grant a connection proved (its id, who signed it, when it ends and its label, which
// the grant itself carries in the clear) and when it ended. The edge token only routes a connection; it never admits one.

import type { CancelRecord } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type ChromeConfig, readChromeConfig } from "@sylo/protocol/box/chrome-config";
import type { Desired } from "@sylo/protocol/box/desired";
import { readBoxFillOffer } from "@sylo/protocol/box/ops";
import type { Log } from "../log.ts";
import { chromeConfig } from "./chrome-config.ts";

export const WELCOME_TYPE = "box_welcome";
export const END_TYPE = "box_end";
export const CHALLENGE_BYTES = 32;
const ID = /^[A-Za-z0-9_-]{43}$/;

/** The welcome frame: what this edge reads in an admission (see `ChromeGrants.welcome`). */
export function welcomeFrame(activation: string, challenge: string): string {
  return JSON.stringify({
    v: 1,
    type: WELCOME_TYPE,
    activation,
    challenge,
    machine: true,
    views: true,
    sync: true,
    calls: true,
    resumes: true,
    desired: true,
    moves: true,
  });
}

export type EndReason = "ended" | "expired" | "removed";

/** What a verified hands proof gives: the grant's id, the device that signed it, when it ends, and the name the person gave the computer. */
export interface HandsVerified {
  readonly id: Uint8Array;
  readonly device: Uint8Array;
  readonly exp: number;
  readonly label?: string;
}

export type Verification = ({ readonly ok: true } & HandsVerified) | { readonly ok: false; readonly code: string };

/** What the object gives a grant's admission. */
export interface ChromeGrantsHost {
  readonly storage: DurableObjectStorage;
  readonly now: () => number;
  /** The cancel records this Sylo keeps (crypto objects spec, rule 98). */
  readonly cancelled: () => readonly CancelRecord[];
  /** The core's check of a hands proof against the pinned chain, the cancel records and the clock (rule 118). */
  readonly verify: (input: {
    readonly grant: Uint8Array;
    readonly proof: Uint8Array;
    readonly challenge: Uint8Array;
    readonly cancelled: readonly CancelRecord[];
  }) => Promise<Verification>;
  /**
   * The core's check that a grant still verifies against the newest pinned chain, without a proof: its signer's key is still one the head lists
   * (rule 202's first step). `no_chain` when the chain could not be had now, which is no verdict.
   */
  readonly signed: (grant: Uint8Array) => Promise<{ readonly ok: true } | { readonly ok: false; readonly code: string }>;
  /** The activation key's object, which the proof names as its audience. */
  readonly activationKey: () => Uint8Array;
  /** Links the grant's host as a Chrome host, proven and so needing no secret; false when no more can be linked or it was unlinked before. */
  readonly link: (hostId: string) => boolean;
  /** Whether the host was unlinked before (the person forgot this browser, or its grant ended): a refusal that is final. */
  readonly forgotten: (hostId: string) => boolean;
  /** Tells a host's live connection why its grant is over and closes it: before the host is unlinked, whose own close would give no reason. */
  readonly over: (hostId: string, reason: EndReason | "left") => void;
  /** Unlinks a host whose grant is over, or which the person disconnected; `by` is who ended it, for the log (the person in the app is `client`). */
  readonly unlink: (hostId: string, by: "host" | "client") => void;
  readonly randomBytes: (count: number) => Uint8Array;
  readonly log: Log;
}

/** The first frame the edge sends a paired extension: the activation key the proof names and a challenge made for this connection alone. */
export interface Welcome {
  readonly frame: string;
  /** base64url of the 32 challenge bytes: kept with the connection until its proof answers it. */
  readonly challenge: string;
}

/** The refusal for a proof the edge could not check now, because the person's chain could not be had: it is not a verdict, and the connection may try again. */
export const UNAVAILABLE = "unavailable";

export type Admitted =
  | { readonly ok: true; readonly label: string; readonly exp: number }
  | { readonly ok: false; readonly refused: string }
  | { readonly ok: false; readonly ended: EndReason };

/** What the extension answers with (the first frame after the welcome). */
export interface HandsAdmit {
  readonly hostId: string;
  readonly grant: string;
  readonly proof: string;
}

const SCHEMA =
  "CREATE TABLE IF NOT EXISTS chrome_grants (grant_id TEXT PRIMARY KEY, device TEXT NOT NULL, exp INTEGER NOT NULL, label TEXT NOT NULL, " +
  "first_at INTEGER NOT NULL, ended_at INTEGER, reason TEXT, grant BLOB)";

/**
 * Why a grant no longer verifies once a new head is pinned, so that its signer is no longer one of the person's devices as it was: the key that signed it
 * was replaced or taken away (crypto objects spec, rule 264's "until a device ends it"). Any other refusal is no reason to end a link that was proved.
 */
const SIGNER_GONE: readonly string[] = ["unknown_key", "wrong_key_role", "bad_signature", "invalid_key"] as const;

/** What a verification's refusal means for the connection: a grant that was cancelled or ran out has ended; any other refusal is a refusal. */
function endOf(code: string): EndReason | undefined {
  if (code === "cancelled") {
    return "ended";
  }
  return code === "expired" ? "expired" : undefined;
}

export class ChromeGrants {
  readonly #host: ChromeGrantsHost;

  constructor(host: ChromeGrantsHost) {
    this.#host = host;
    host.storage.sql.exec(SCHEMA);
    // A table made before the grant itself was kept: the column is added, and filled the next time its extension proves the grant.
    if (
      !host.storage.sql
        .exec("PRAGMA table_info(chrome_grants)")
        .toArray()
        .some((column) => column.name === "grant")
    ) {
      host.storage.sql.exec("ALTER TABLE chrome_grants ADD COLUMN grant BLOB");
    }
  }

  /**
   * The challenge frame for a new connection. `machine` tells the browser this edge reads a `machine` in its `box_admit`:
   * an older edge refuses one (the client protocol, rule 825). `views` says the same of the list of views the browser holds, and that this edge keeps the
   * views of a link that dropped, paused: a browser that gets neither ends its views when its link drops, as it did. `sync` says this edge also reads the
   * `windows` the browser has (so its record of who works in which window is rebuilt from them) and a `view_gone` note when the browser ends a view itself.
   * `calls` says this edge reads `calls` in the `box_admit` (a browser that keeps the answer to each call by its id and answers a repeated id from it), and asks a
   * call that was out when the link dropped again by its id once the same browser worker is admitted again.
   * `resumes` says this edge reads `resumes` in the `box_admit` (an extension that serves the views the edge lists again after the edge restarted) and then lists
   * the views it holds in the `resumed` of its `box_admitted`. `desired` says it reads `desired` (an extension that applies the desired state) and then tells that one
   * the state of its views and windows in the `desired` of its `box_admitted` and in `box_desired` frames, and asks it to close nothing by call; an extension that
   * does not say it is told no state and is asked to close what ends, as before.
   */
  welcome(): Welcome {
    const challenge = encodeBase64url(this.#host.randomBytes(CHALLENGE_BYTES));
    return { frame: welcomeFrame(encodeBase64url(this.#host.activationKey()), challenge), challenge };
  }

  /**
   * A connection's answer to its welcome: the host id must be the grant's id, and the proof must verify under the grant for this connection's
   * challenge. A grant already ended (a cancel record names it) closes the connection as ended; an ended one is never listed as live again.
   */
  async admit(frame: HandsAdmit, challenge: string): Promise<Admitted> {
    const host = this.#host;
    const grant = decodeBase64url(frame.grant);
    const proof = decodeBase64url(frame.proof);
    const challengeBytes = decodeBase64url(challenge);
    if (grant === undefined || proof === undefined || challengeBytes?.length !== CHALLENGE_BYTES || !ID.test(frame.hostId)) {
      return this.#refused("malformed");
    }
    const verified = await host.verify({ grant, proof, challenge: challengeBytes, cancelled: host.cancelled() });
    if (!verified.ok) {
      const ended = endOf(verified.code);
      if (ended !== undefined) {
        host.log("box.link", { result: "grant_ended", reason: ended });
        return { ok: false, ended };
      }
      return this.#refused(verified.code === "no_chain" ? UNAVAILABLE : verified.code);
    }
    if (encodeBase64url(verified.id) !== frame.hostId) {
      return this.#refused("wrong_host");
    }
    return this.#settle(verified, grant);
  }

  /**
   * A grant the home channel's proof verified (the client protocol, rule 998; crypto objects rule 274), the same check as `admit`'s against the
   * chain, the cancel records and the clock, its channel's hash in the place of a challenge: what follows that check here follows it the same.
   */
  admitProven(verified: HandsVerified, grant: Uint8Array): Admitted {
    return this.#settle(verified, grant);
  }

  /** After a proof verified under the grant: an ended grant stays ended, a forgotten browser is told so, and a live one is linked and kept. */
  #settle(verified: HandsVerified, grant: Uint8Array): Admitted {
    const host = this.#host;
    const id = encodeBase64url(verified.id);
    if (this.#endedAt(id) !== undefined) {
      return { ok: false, ended: this.#reasonOf(id) };
    }
    if (!host.link(id)) {
      // A browser the person forgot is told so, as an ended grant is, and forgets its link at once; a host list that is full is a plain refusal.
      if (host.forgotten(id)) {
        host.log("box.link", { result: "grant_ended", reason: "removed" });
        return { ok: false, ended: "removed" };
      }
      return this.#refused("not_linked");
    }
    const label = verified.label ?? "Chrome";
    host.storage.sql.exec(
      "INSERT INTO chrome_grants (grant_id, device, exp, label, first_at, grant) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (grant_id) DO NOTHING",
      id,
      encodeBase64url(verified.device),
      verified.exp,
      label,
      host.now(),
      grant,
    );
    // The grant is public and signed; it is kept so that a later head can be checked against it (see `signerGone`).
    host.storage.sql.exec("UPDATE chrome_grants SET grant = ? WHERE grant_id = ? AND grant IS NULL", grant, id);
    host.log("box.link", { result: "grant_proved" });
    return { ok: true, label, exp: verified.exp };
  }

  /**
   * The extension says the key that proves this grant is gone from its browser (site data cleared, or dropped when the disk filled): nothing can prove the grant
   * again, so it is over, and recorded as `lost`, which is not an end the person made and not a Chrome that is merely offline (`lostLabel` says so, until a Chrome
   * is paired again). Answers whether it was a live grant of this object's.
   */
  lost(grant: string): boolean {
    return this.end(grant, "lost");
  }

  /**
   * The name of the Chrome whose link was lost, when that is how the person's last Chrome link ended and no other is live: the Chrome the person has is not
   * offline but without its key, and says so. Undefined once a Chrome is paired again, or when the last one ended any other way.
   */
  lostLabel(): string | undefined {
    const sql = this.#host.storage.sql;
    if (sql.exec("SELECT 1 FROM chrome_grants WHERE ended_at IS NULL LIMIT 1").toArray().length > 0) {
      return undefined;
    }
    const [row] = sql.exec("SELECT reason, label FROM chrome_grants WHERE ended_at IS NOT NULL ORDER BY ended_at DESC, first_at DESC LIMIT 1").toArray();
    return row?.reason === "lost" ? String(row.label ?? "Chrome") : undefined;
  }

  /** The grant is over: recorded, its host unlinked. Answers whether it was a live grant of this object's. */
  end(grant: string, reason: EndReason | "left" | "lost", by: "host" | "client" = "host"): boolean {
    const host = this.#host;
    const marked = host.storage.sql.exec(
      "UPDATE chrome_grants SET ended_at = ?, reason = ? WHERE grant_id = ? AND ended_at IS NULL",
      host.now(),
      reason,
      grant,
    );
    if (marked.rowsWritten > 0) {
      // (a lost grant's extension has gone already and is told nothing: it ends as one that left)
      host.over(grant, reason === "lost" ? "left" : reason);
      host.unlink(grant, by);
      host.log("box.link", { result: "grant_over", reason });
      return true;
    }
    return false;
  }

  /** Every live grant, whichever device signed it: all of them end at a rotation (crypto objects spec, rules 52 and 341). */
  liveGrants(): string[] {
    return this.#host.storage.sql
      .exec("SELECT grant_id FROM chrome_grants WHERE ended_at IS NULL")
      .toArray()
      .map((row) => String(row.grant_id));
  }

  /** The devices that signed the live grants, base64url: one the newest head doesn't list was removed, whatever list was kept of the head before. */
  signers(): string[] {
    return this.#host.storage.sql
      .exec("SELECT DISTINCT device FROM chrome_grants WHERE ended_at IS NULL")
      .toArray()
      .map((row) => String(row.device));
  }

  /** Every live grant `devices` signed, which ends because the newest head no longer lists them. */
  grantsSignedBy(devices: readonly string[]): string[] {
    const found: string[] = [];
    for (const device of devices) {
      for (const row of this.#host.storage.sql.exec("SELECT grant_id FROM chrome_grants WHERE device = ? AND ended_at IS NULL", device).toArray()) {
        found.push(String(row.grant_id));
      }
    }
    return found;
  }

  /**
   * Every live grant whose signer no longer verifies against the newest pinned head: the key it was signed with was replaced, though its device is still
   * listed. A head that could not be had is no verdict, and a grant kept before the grant itself was stored waits until its extension next connects.
   */
  async signerGone(): Promise<string[]> {
    const gone: string[] = [];
    for (const row of this.#host.storage.sql.exec("SELECT grant_id, grant FROM chrome_grants WHERE ended_at IS NULL AND grant IS NOT NULL").toArray()) {
      if (!(row.grant instanceof ArrayBuffer)) {
        continue;
      }
      const checked = await this.#host.signed(new Uint8Array(row.grant));
      if (!checked.ok && SIGNER_GONE.includes(checked.code)) {
        gone.push(String(row.grant_id));
      }
    }
    return gone;
  }

  /**
   * The signed bytes of a live grant, as the extension proved them: public and content-free (the label is in the clear), and kept so a viewer can
   * check them against its own chain (client protocol, rule 766). Undefined for a grant that ended, or one kept before the grant itself was stored.
   */
  grantOf(grant: string): Uint8Array | undefined {
    const [row] = this.#host.storage.sql.exec("SELECT grant FROM chrome_grants WHERE grant_id = ? AND ended_at IS NULL", grant).toArray();
    return row?.grant instanceof ArrayBuffer ? new Uint8Array(row.grant) : undefined;
  }

  /** The name the person gave the computer a live grant is for. */
  labelOf(grant: string): string | undefined {
    const [row] = this.#host.storage.sql.exec("SELECT label FROM chrome_grants WHERE grant_id = ? AND ended_at IS NULL", grant).toArray();
    return typeof row?.label === "string" ? row.label : undefined;
  }

  /** The live grants past their `exp` at `now`. */
  expired(now: number): string[] {
    return this.#host.storage.sql
      .exec("SELECT grant_id FROM chrome_grants WHERE ended_at IS NULL AND exp <= ?", now)
      .toArray()
      .map((row) => String(row.grant_id));
  }

  #endedAt(grant: string): number | undefined {
    const [row] = this.#host.storage.sql.exec("SELECT ended_at FROM chrome_grants WHERE grant_id = ?", grant).toArray();
    return row === undefined || row.ended_at === null ? undefined : Number(row.ended_at);
  }

  #reasonOf(grant: string): EndReason {
    const [row] = this.#host.storage.sql.exec("SELECT reason FROM chrome_grants WHERE grant_id = ?", grant).toArray();
    return row?.reason === "expired" || row?.reason === "removed" ? row.reason : "ended";
  }

  #refused(code: string): Admitted {
    this.#host.log("box.link", { result: "refused", reason: code, side: "browser" });
    return { ok: false, refused: code };
  }
}

/** The frame that tells a paired extension why its connection is closing. */
export function endFrame(reason: EndReason): string {
  return JSON.stringify({ v: 1, type: END_TYPE, reason });
}

/**
 * The frame that tells a paired extension its proof held: the link is up, until `exp`, even when no task has opened a box on it yet. It carries the
 * extension's settings (chrome-config.ts); an extension that predates them reads `exp` alone.
 */
export function admittedFrame(exp: number, config: ChromeConfig = chromeConfig(), resumed?: readonly string[], desired?: Desired): string {
  // Through the same reader the extension uses, so a value the extension would drop never leaves the edge.
  return JSON.stringify({
    v: 1,
    type: "box_admitted",
    exp,
    config: readChromeConfig(config),
    ...(resumed === undefined ? {} : { resumed }),
    // (what the Chrome should have, which an extension that resumes applies as written: an older one reads `resumed` and ignores it)
    ...(desired === undefined ? {} : { desired }),
  });
}

/**
 * Whether a sign-in offer the person's own browser answered carries a signed fill key in its own member, with the grant it was signed under, and
 * no plain key: a plain key is not one a login is sealed to, and the edge never falls back to one for a run bound to the person's browser. The
 * edge only checks the object is there; the phone checks the signature, and the edge relays both unread.
 */
export function offersSignedKey(text: string): boolean {
  const offer = readBoxFillOffer(text);
  return offer !== undefined && offer.signed !== undefined && offer.grant !== undefined && offer.key === undefined;
}
