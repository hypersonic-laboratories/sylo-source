// The backend as the People steps reach it, in memory and on one clock, for the harness's own tests: invites, contact rows, cards, photos, blocks, reports and the
// person's `core` records, kept as the backend API spec's rules 38, 178, 186 to 188 and 229 to 235 say. A token names its account. It checks nothing a real backend
// checks beyond what these flows lean on: a chain that opens, a line that verifies, and that every write carries a proof.
import { createHash } from "node:crypto";
import type { SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { Files } from "./sign-in.ts";

const DAY_MS = 86_400_000;
const LOOKUP_TAG = "sylo/v1/invite-lookup-hash";

type Json = Record<string, unknown>;

interface Invite {
  readonly id: string;
  readonly inviter: string;
  readonly lookup: string;
  readonly card: string;
  readonly made: number;
  readonly expires: number;
  cancelled?: number;
  used?: number;
  usedBy?: string;
  proof?: string;
  first?: string;
  undone?: number;
}

interface Change {
  readonly op: "put" | "delete";
  readonly scope: string;
  readonly kind: string;
  readonly id: string;
  readonly version: number;
  readonly envelope?: string;
}

interface KeptRecord {
  readonly version: number;
  /** None once it was deleted. */
  readonly envelope?: string;
}

export class FakePeopleBackend {
  now: number;
  readonly #crypto: SyloCrypto;
  readonly #tokens = new Map<string, string>();
  readonly #heads = new Map<string, Uint8Array[]>();
  readonly lines = new Map<string, Uint8Array[]>();
  readonly peerCards = new Map<string, Uint8Array>();
  readonly #terms = new Map<string, string>();
  readonly invites = new Map<string, Invite>();
  /** `owner|contact` → made. */
  readonly rows = new Map<string, number>();
  /** `writer|reader` → the box kept. */
  readonly cards = new Map<string, { rev: number; card: string; seq: number; stored: number }>();
  /** `writer|reader` → the photo box kept. */
  readonly photos = new Map<string, { rev: number; photo: string; seq: number; stored: number }>();
  /** A backend from before photos, which has no route for them. */
  noPhotos: boolean = false;
  /** `blocker|blocked` → when. */
  readonly blocks = new Map<string, number>();
  /** `account/scope/kind/id` → its newest version. */
  readonly records = new Map<string, KeptRecord>();
  /** Each person report, with the account that made it. */
  readonly reports: { readonly by: string; readonly body: Json }[] = [];
  #seq = 0;
  /** How many reads of a person record to answer 503 before answering again. */
  failPersonReads = 0;
  failUndos = 0;
  /** How many changesets to take and then answer 503, as a connection that dropped before the answer. */
  loseChangesets = 0;
  /** Every write that came without a request proof. */
  readonly unproven: string[] = [];

  constructor(crypto: SyloCrypto, now: number) {
    this.#crypto = crypto;
    this.now = now;
  }

  enroll(token: string, genesis: Uint8Array): string {
    const opened = this.#crypto.openChain({ heads: [genesis], pinned: null });
    if (!opened.ok) {
      throw new Error(`a genesis that doesn't open: ${opened.code}`);
    }
    const account = encodeBase64url(opened.account);
    this.#tokens.set(token, account);
    this.#heads.set(account, [genesis]);
    return account;
  }

  /** The records of `account` that stand, each its address and version. */
  recordsOf(account: string): { readonly kind: string; readonly id: string; readonly version: number; readonly envelope: string }[] {
    return [...this.records].flatMap(([key, { version, envelope }]) => {
      const [by, , kind = "", id = ""] = key.split("/");
      return by === account && envelope !== undefined ? [{ kind, id, version, envelope }] : [];
    });
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string | undefined>;
    const token = (headers.authorization ?? "").replace("Bearer ", "");
    const user = this.#tokens.get(token);
    const method = init?.method ?? "GET";
    // A head is signed itself and a look takes no proof (rule 229): every other write carries one.
    const unproven = method !== "GET" && url.pathname !== "/v1/bundle" && !url.pathname.endsWith("/peek");
    if (unproven && headers["sylo-proof"] === undefined) {
      this.unproven.push(`${method} ${url.pathname}`);
    }
    const body = init?.body === undefined ? {} : (JSON.parse(String(init.body)) as Json);
    const [status, json] = user === undefined ? [401, { error: "unauthenticated" }] : this.#answer(user, method, url, body);
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  };

  #lookupOf(lookupKey: string): string {
    const encoded = this.#crypto.encodeCbor([LOOKUP_TAG, decodeBase64url(lookupKey) ?? new Uint8Array()]);
    if (!encoded.ok) {
      throw new Error("the tagged input didn't encode");
    }
    return encodeBase64url(new Uint8Array(createHash("sha256").update(encoded.bytes).digest()));
  }

  #related(a: string, b: string): boolean {
    return a === b || this.rows.has(`${a}|${b}`) || this.rows.has(`${b}|${a}`);
  }

  #blocked(a: string, b: string): boolean {
    return this.blocks.has(`${a}|${b}`) || this.blocks.has(`${b}|${a}`);
  }

  /** The invite a look or a redemption names, by its rules' checks; one refusal for every reason (rule 19). */
  #open(user: string, id: string, lookupKey: string): Invite | undefined {
    const invite = this.invites.get(id);
    if (
      invite === undefined ||
      invite.lookup !== this.#lookupOf(lookupKey) ||
      this.now > invite.expires ||
      invite.cancelled !== undefined ||
      invite.undone !== undefined ||
      (invite.usedBy !== undefined && invite.usedBy !== user) ||
      this.#blocked(user, invite.inviter)
    ) {
      return undefined;
    }
    return invite;
  }

  /** The next head, stored if the chain still opens with it, and a card after it if it passes (rule 22). */
  #postHead(user: string, body: Json): readonly [number, unknown] {
    const head = decodeBase64url(String(body.head)) ?? new Uint8Array();
    const heads = [...(this.#heads.get(user) ?? []), head];
    const opened = this.#crypto.openChain({ heads, pinned: null });
    if (!opened.ok) {
      return [400, { error: "bundle_refused", detail: opened.code }];
    }
    this.#heads.set(user, heads);
    const card = body.card === undefined ? undefined : decodeBase64url(String(body.card));
    if (card === undefined) {
      return [200, { seq: heads.length - 1, id: encodeBase64url(opened.head) }];
    }
    // As the backend does (rule 203, step 2): a card with a head is refused while the account has no line.
    if ((this.lines.get(user) ?? []).length === 0) {
      return [200, { seq: heads.length - 1, id: encodeBase64url(opened.head), card: "no_line" }];
    }
    const checked = opened.chain.verifyOwnCard(card);
    if (checked.ok) {
      this.peerCards.set(user, card);
    }
    return [200, { seq: heads.length - 1, id: encodeBase64url(opened.head), card: checked.ok ? "stored" : checked.code }];
  }

  #record(account: string, n: number): Json {
    const card = this.peerCards.get(account);
    return { account, line: (this.lines.get(account) ?? []).slice(n).map(encodeBase64url), ...(card === undefined ? {} : { card: encodeBase64url(card) }) };
  }

  #answer(user: string, method: string, url: URL, body: Json): readonly [number, unknown] {
    const path = url.pathname;
    const route = `${method} ${path.replace(/\/v1\/(invites|contacts|blocks|people)\/[A-Za-z0-9_-]{16,}/, "/v1/$1/:id")}`;
    const id = path.split("/")[3] ?? "";
    const invalid = [404, { error: "invite_invalid" }] as const;
    const handlers: Readonly<Record<string, () => readonly [number, unknown]>> = {
      "GET /v1/bundle": () => {
        return [200, { heads: (this.#heads.get(user) ?? []).slice(Number(url.searchParams.get("from") ?? 0)).map(encodeBase64url) }];
      },
      "POST /v1/bundle": () => this.#postHead(user, body),
      "PUT /v1/people/card": () => {
        if ((this.lines.get(user) ?? []).length === 0) {
          return [400, { error: "card_refused", detail: "no_line" }];
        }
        this.peerCards.set(user, decodeBase64url(String(body.card)) ?? new Uint8Array());
        return [200, { epoch: 1, at: this.now }];
      },
      "PUT /v1/people/line": () => {
        // Checked against the account's chain as the real backend's `takeFirst` does (rule 209), then stored.
        const statement = decodeBase64url(String(body.statement)) ?? new Uint8Array();
        const chain = this.#crypto.openChain({ heads: this.#heads.get(user) ?? [], pinned: null });
        const verified = chain.ok ? chain.chain.verifyOwnLine({ held: [], statements: [statement], now: this.now }) : chain;
        if (chain.ok) {
          chain.chain.drop();
        }
        if (!verified.ok) {
          return [400, { error: "line_refused", detail: verified.code }];
        }
        this.lines.set(user, [statement]);
        const decoded = this.#crypto.decodeObject("peer-line", statement);
        return [200, { n: 0, line: encodeBase64url(decoded.ok ? decoded.id : new Uint8Array(32)) }];
      },
      "GET /v1/people/:id": () => {
        if (this.failPersonReads > 0) {
          this.failPersonReads -= 1;
          return [503, { error: "unavailable" }];
        }
        return this.#related(user, id) ? [200, this.#record(id, Number(url.searchParams.get("n") ?? 0))] : [404, { error: "person_unknown" }];
      },
      "GET /v1/standing": () => {
        const terms = this.#terms.get(user);
        return [200, { restricted: false, required: "2026-12-01", ...(terms === undefined ? {} : { terms: { version: terms, at: this.now } }) }];
      },
      "PUT /v1/terms": () => {
        this.#terms.set(user, String(body.version));
        return [200, { version: body.version, at: this.now }];
      },
      "POST /v1/invites": () => {
        if ((this.lines.get(user) ?? []).length === 0) {
          return [409, { error: "line_required" }];
        }
        const invite: Invite = {
          id: String(body.id),
          inviter: user,
          lookup: String(body.lookup),
          card: String(body.card),
          made: this.now,
          expires: this.now + 7 * DAY_MS,
        };
        this.invites.set(invite.id, invite);
        return [200, { id: invite.id, kind: "person", made: invite.made, expires: invite.expires }];
      },
      "DELETE /v1/invites/:id": () => {
        const invite = this.invites.get(id);
        if (invite?.inviter === user && invite.used === undefined) {
          invite.cancelled ??= this.now;
        }
        return [200, {}];
      },
      "GET /v1/invites": () => {
        return [
          200,
          {
            invites: [...this.invites.values()]
              .filter((each) => each.inviter === user)
              .reverse()
              .map((each) => ({
                id: each.id,
                kind: "person",
                made: each.made,
                expires: each.expires,
                cancelled: each.cancelled,
                used: each.used,
                used_by: each.usedBy,
                proof: each.proof,
                first: each.first,
                undone: each.undone,
              })),
          },
        ];
      },
      "POST /v1/invites/:id/peek": () => {
        const invite = this.#open(user, id, String(body.lookup_key));
        if (invite === undefined || invite.inviter === user) {
          return invalid;
        }
        const { account: _account, ...person } = this.#record(invite.inviter, Number(body.n ?? 0));
        return [
          200,
          {
            id,
            kind: "person",
            inviter: invite.inviter,
            expires: invite.expires,
            card: invite.card,
            ...(invite.used === undefined ? {} : { used: invite.used }),
            person,
          },
        ];
      },
      "POST /v1/invites/:id/redemption": () => {
        const invite = this.#open(user, id, String(body.lookup_key));
        if (invite === undefined || invite.inviter === user) {
          return invalid;
        }
        if (invite.used === undefined) {
          Object.assign(invite, { used: this.now, usedBy: user, proof: String(body.proof), first: String(body.first) });
          this.rows.set(`${user}|${invite.inviter}`, this.now);
          this.rows.set(`${invite.inviter}|${user}`, this.now);
          this.#seq += 1;
          this.cards.set(`${user}|${invite.inviter}`, { rev: 1, card: String(body.card), seq: this.#seq, stored: this.now });
        }
        return [200, { id, kind: "person", inviter: invite.inviter, used: invite.used }];
      },
      "POST /v1/invites/:id/undo": () => {
        if (this.failUndos > 0) {
          this.failUndos -= 1;
          return [503, { error: "unavailable" }];
        }
        const invite = this.invites.get(id);
        if (invite?.inviter !== user || invite.usedBy === undefined || this.now > (invite.used ?? 0) + 30 * DAY_MS) {
          return invalid;
        }
        invite.undone ??= this.now;
        for (const key of [`${user}|${invite.usedBy}`, `${invite.usedBy}|${user}`]) {
          this.rows.delete(key);
          this.cards.delete(key);
          this.photos.delete(key);
        }
        return [200, { id, undone: invite.undone }];
      },
      "GET /v1/invites/redeemed": () => {
        return [
          200,
          {
            redemptions: [...this.invites.values()]
              .filter((each) => each.usedBy === user)
              .map((each) => ({ id: each.id, inviter: each.inviter, used: each.used, undone: each.undone })),
          },
        ];
      },
      "GET /v1/contacts": () => {
        return [200, { contacts: [...this.rows].filter(([key]) => key.startsWith(`${user}|`)).map(([key, made]) => ({ account: key.split("|")[1], made })) }];
      },
      "DELETE /v1/contacts/:id": () => {
        // the remover's own row alone: its last card stays where the other side goes on reading it (rules 57 and 58)
        this.rows.delete(`${user}|${id}`);
        return [200, {}];
      },
      "PUT /v1/contact-cards": () => {
        const answers = (body.cards as { to: string; rev: number; card: string }[]).map((each) => {
          if (!this.rows.has(`${user}|${each.to}`)) {
            return { to: each.to, code: "not_a_contact" };
          }
          const held = this.cards.get(`${user}|${each.to}`);
          if (held === undefined || each.rev > held.rev) {
            this.#seq += 1;
            this.cards.set(`${user}|${each.to}`, { rev: each.rev, card: each.card, seq: this.#seq, stored: this.now });
          }
          return { to: each.to, rev: Math.max(each.rev, held?.rev ?? 0) };
        });
        return [200, { cards: answers }];
      },
      "GET /v1/contact-cards": () => {
        const after = Number(url.searchParams.get("after") ?? 0);
        const cards = [...this.cards]
          .map(([key, box]) => ({ from: key.split("|")[0] ?? "", to: key.split("|")[1] ?? "", ...box }))
          .filter((box) => box.to === user && this.rows.has(`${user}|${box.from}`) && box.seq > after)
          .sort((a, b) => a.seq - b.seq)
          .map(({ from, rev, card, seq, stored }) => ({ from, rev, card, seq, stored }));
        return [200, { cards }];
      },
      "PUT /v1/contact-photos": () => {
        const answers = (body.photos as { to: string; rev: number; photo: string }[]).map((each) => {
          if (!this.rows.has(`${user}|${each.to}`)) {
            return { to: each.to, code: "not_a_contact" };
          }
          const held = this.photos.get(`${user}|${each.to}`);
          if (held === undefined || each.rev >= held.rev) {
            this.#seq += 1;
            this.photos.set(`${user}|${each.to}`, { rev: each.rev, photo: each.photo, seq: this.#seq, stored: this.now });
          }
          return { to: each.to, rev: Math.max(each.rev, held?.rev ?? 0) };
        });
        return this.noPhotos ? [404, { error: "not_found" }] : [200, { photos: answers }];
      },
      "GET /v1/contact-photos": () => {
        const after = Number(url.searchParams.get("after") ?? 0);
        const photos = [...this.photos]
          .map(([key, box]) => ({ from: key.split("|")[0] ?? "", to: key.split("|")[1] ?? "", ...box }))
          .filter((box) => box.to === user && this.rows.has(`${user}|${box.from}`) && box.seq > after)
          .map(({ from, rev, photo, seq, stored }) => ({ from, rev, photo, seq, stored }));
        return this.noPhotos ? [404, { error: "not_found" }] : [200, { photos }];
      },
      "PUT /v1/blocks/:id": () => {
        this.blocks.set(`${user}|${id}`, this.now);
        this.rows.delete(`${user}|${id}`);
        return [200, { account: id, at: this.now }];
      },
      "DELETE /v1/blocks/:id": () => {
        this.blocks.delete(`${user}|${id}`);
        return [200, {}];
      },
      "GET /v1/blocks": () => {
        return [200, { blocks: [...this.blocks].filter(([key]) => key.startsWith(`${user}|`)).map(([key, at]) => ({ account: key.split("|")[1], at })) }];
      },
      "POST /v1/changesets": () => this.#changeset(user, body.changes as Change[]),
      "POST /v1/feedback": () => {
        this.reports.push({ by: user, body });
        return [200, { id: `report-${this.reports.length}`, at: this.now, ...(body.evidence === undefined ? {} : { evidence: "kept" }) }];
      },
    };
    return handlers[route]?.() ?? [404, { error: "not_found" }];
  }

  /** All of it or nothing (rules 38 to 40): each change's version is the record's newest plus one, and a delete needs an envelope to delete. */
  #changeset(user: string, changes: readonly Change[]): readonly [number, unknown] {
    const keyOf = (change: Change): string => `${user}/${change.scope}/${change.kind}/${change.id}`;
    const conflicts = changes.flatMap((change, index) => {
      const held = this.records.get(keyOf(change));
      const follows = change.version === (held?.version ?? 0) + 1 && (change.op === "put" || held?.envelope !== undefined);
      return follows ? [] : [{ index, version: held?.version ?? 0 }];
    });
    if (conflicts.length > 0) {
      return [409, { error: "version_conflict", conflicts }];
    }
    for (const change of changes) {
      this.records.set(keyOf(change), { version: change.version, ...(change.envelope === undefined ? {} : { envelope: change.envelope }) });
    }
    if (this.loseChangesets > 0) {
      this.loseChangesets -= 1;
      return [503, { error: "unavailable" }];
    }
    this.#seq += 1;
    return [200, { cursor: this.#seq, at: this.now }];
  }
}

/** Files in memory: the state file and the link files of one run. */
export function memoryFiles(): Files & { readonly texts: Map<string, string> } {
  const texts = new Map<string, string>();
  return {
    texts,
    readText: (path) => {
      const text = texts.get(path);
      if (text === undefined) {
        throw Object.assign(new Error("no such file"), { code: "ENOENT" });
      }
      return text;
    },
    writeText: (path, text) => {
      texts.set(path, text);
    },
  };
}
