// The scripted people of the People flows, two and three at a time, against a stand-in for the backend that keeps invites, contact rows and
// cards as the backend API spec's rules 186 to 188 and 229 to 233 say, with the real crypto core on both sides: the release module for the
// devices and the core's test build for what a phone's native core makes, each person's first line statement included (rule 357: a dev
// device's chain has no trusted signer, so statement 0 is the identity key's, `identityLine`), as the staging run makes it.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type CompiledModule, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { beforeAll, describe, expect, it } from "vitest";
import { loadSigningDevice } from "./device.ts";
import { savedDevice } from "./enroll.ts";
import { PeopleError, PeopleStore, type PersonState, ScriptedPerson } from "./people.ts";
import { PeopleBackend } from "./people-backend.ts";
import { linkFile, parsePeopleArgs, peopleFile, runPeople } from "./people-cli.ts";
import { identityLine, loadTestBuild, PeopleDevice } from "./people-device.ts";
import type { Files } from "./sign-in.ts";

const START = Date.UTC(2026, 11, 18, 9, 0, 0);
const DAY_MS = 86_400_000;
const LOOKUP_TAG = "sylo/v1/invite-lookup-hash";
const HOME = "/tmp/people-test";
/** A real encoder's picture: the spec's own case `clean-colour`. */
const PICTURE = pictureOf("clean-colour");

function pictureOf(id: string): Uint8Array {
  const spec = readFileSync(new URL("../../../docs/specs/people/v1.vectors.json", import.meta.url), "utf8");
  // JSON's own text: the case's first bytes are its picture
  const [, after = ""] = spec.split(`"id": "${id}"`);
  const [, picture = ""] = after.split('"hex": "');
  const [hex = ""] = picture.split('"');
  return new Uint8Array(Buffer.from(hex, "hex"));
}

let release: CompiledModule;
let testBuild: CompiledModule;

beforeAll(async () => {
  [release, testBuild] = await Promise.all([loadModule(), loadTestBuild()]);
});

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

/** The backend as the People steps reach it, in memory, on one clock. Accounts are the chains' own; a token names its account. */
class Backend {
  now = START;
  readonly #crypto: SyloCrypto;
  readonly #tokens = new Map<string, string>();
  readonly #heads = new Map<string, Uint8Array[]>();
  readonly #lines = new Map<string, Uint8Array[]>();
  readonly #peerCards = new Map<string, Uint8Array>();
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
  readonly #blocks = new Map<string, number>();
  #seq = 0;
  /** How many reads of a person record to answer 503 before answering again. */
  failPersonReads = 0;
  failUndos = 0;
  /** Every write that came without a request proof. */
  readonly unproven: string[] = [];

  constructor() {
    this.#crypto = SyloCrypto.instantiate(release, { environment: "staging" });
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
    return this.#blocks.has(`${a}|${b}`) || this.#blocks.has(`${b}|${a}`);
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
    if ((this.#lines.get(user) ?? []).length === 0) {
      return [200, { seq: heads.length - 1, id: encodeBase64url(opened.head), card: "no_line" }];
    }
    const checked = opened.chain.verifyOwnCard(card);
    if (checked.ok) {
      this.#peerCards.set(user, card);
    }
    return [200, { seq: heads.length - 1, id: encodeBase64url(opened.head), card: checked.ok ? "stored" : checked.code }];
  }

  #record(account: string, n: number): Json {
    const card = this.#peerCards.get(account);
    return { account, line: (this.#lines.get(account) ?? []).slice(n).map(encodeBase64url), ...(card === undefined ? {} : { card: encodeBase64url(card) }) };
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
        if ((this.#lines.get(user) ?? []).length === 0) {
          return [400, { error: "card_refused", detail: "no_line" }];
        }
        this.#peerCards.set(user, decodeBase64url(String(body.card)) ?? new Uint8Array());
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
        this.#lines.set(user, [statement]);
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
        if ((this.#lines.get(user) ?? []).length === 0) {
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
        this.#blocks.set(`${user}|${id}`, this.now);
        this.rows.delete(`${user}|${id}`);
        return [200, { account: id, at: this.now }];
      },
      "GET /v1/blocks": () => {
        return [200, { blocks: [...this.#blocks].filter(([key]) => key.startsWith(`${user}|`)).map(([key, at]) => ({ account: key.split("|")[1], at })) }];
      },
    };
    return handlers[route]?.() ?? [404, { error: "not_found" }];
  }
}

/** Files in memory: the state file and the link files of one run. */
function memoryFiles(): Files & { readonly texts: Map<string, string> } {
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

interface Run {
  readonly backend: Backend;
  readonly files: ReturnType<typeof memoryFiles>;
  readonly output: string[];
  person(name: string): ScriptedPerson;
  /** Runs one step and keeps what it said. */
  step(name: string, run: (person: ScriptedPerson) => Promise<readonly string[]> | readonly string[]): Promise<string[]>;
}

/** A run of people named `names`, each a dev device with its own genesis and cores, signed in at `backend`. */
function newRun(names: readonly string[]): Run {
  const backend = new Backend();
  const files = memoryFiles();
  const output: string[] = [];
  const store = new PeopleStore(files, peopleFile(HOME, "staging"));
  const people = new Map<string, ScriptedPerson>();
  for (const name of names) {
    const core = SyloCrypto.instantiate(release, { environment: "staging" });
    const test = SyloCrypto.instantiate(testBuild, { environment: "staging", allowTestInputs: true });
    const dev = core.createDevDevice();
    const genesis = dev.genesis({
      at: START - DAY_MS,
      epochs: ["conversation", "core", "workspace"].map((scope) => ({ scope, epoch: 1, from: START - DAY_MS })),
    });
    if (!genesis.ok) {
      throw new Error("no genesis");
    }
    backend.enroll(`token-${name}`, genesis.head);
    let device: PeopleDevice | undefined;
    const routes = new PeopleBackend(
      { api: "https://api.example.invalid", backendToken: () => Promise.resolve(`token-${name}`), fetch: backend.fetch },
      (request) => {
        if (device === undefined) {
          throw new Error("no device");
        }
        return device.prove(request, backend.now);
      },
    );
    const opened = PeopleDevice.open({ crypto: core, test, device: dev, heads: [genesis.head] });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    device = opened.device;
    people.set(
      name,
      new ScriptedPerson({ user: name, device, backend: routes, store, linkHost: STAGING_LINK_HOST, lineMaker: identityLine, now: () => backend.now }),
    );
  }
  const person = (name: string): ScriptedPerson => {
    const found = people.get(name);
    if (found === undefined) {
      throw new Error(`no ${name}`);
    }
    return found;
  };
  return {
    backend,
    files,
    output,
    person,
    async step(name, run) {
      const said = [...(await run(person(name)))];
      output.push(...said);
      return said;
    },
  };
}

/** Sam and Alex set up, Sam's invite made and its link at hand. */
async function invited(names: readonly string[] = ["sam", "alex"]): Promise<{ readonly run: Run; readonly link: string; readonly id: string }> {
  const run = newRun(names);
  for (const name of names) {
    await run.step(name, (person) => person.setup({ name: `${name.charAt(0).toUpperCase()}${name.slice(1)}`, creature: "fox" }));
  }
  const made = await run.person("sam").invite();
  return { run, link: made.link, id: made.id };
}

describe("two scripted people link and unlink as the phase-1 flows say", () => {
  it("sets each person up: a peers head, a first statement, then the peer card (refused before the line), and their own card", async () => {
    const run = newRun(["sam"]);
    const said = await run.step("sam", (person) => person.setup({ name: "Sam", creature: "fox" }));
    expect(said).toEqual([
      "standing: not restricted, terms accepted none, deployment asks 2026-12-01",
      "chain: head 1 adds peers epoch 1",
      "line: statement 0 stored",
      "card: epoch 1 stored",
      "my card: Sam (fox), rev 1",
    ]);
    expect(await run.step("sam", (person) => person.setup({ name: "Other", creature: "owl" }))).toEqual([
      "standing: not restricted, terms accepted none, deployment asks 2026-12-01",
      "chain: lists a peers epoch already",
      "line: statement 0 as kept",
      "my card: Sam (fox), rev 1",
    ]);
    expect(await run.step("sam", (person) => person.acceptTerms("2026-12-01"))).toEqual(["terms: 2026-12-01 recorded"]);
    expect(run.backend.unproven).toEqual([]);
  });

  it("invites, peeks, joins, completes, and each side reads the other's card", async () => {
    const { run, link } = await invited();
    expect(await run.step("alex", (person) => person.peek(link))).toEqual([expect.stringMatching(/^Sam \(fox\) invited you: runs out 2026-12-25 09:00$/u)]);
    // a look changes nothing
    expect(run.backend.rows.size).toBe(0);
    expect(await run.step("alex", (person) => person.join(link))).toEqual([expect.stringMatching(/^joined: you and Sam are connected/u)]);
    expect(await run.step("sam", (person) => person.sync())).toEqual([
      expect.stringMatching(/^Alex accepted \(.+\): linked, "Not them" open until 2027-01-17 09:00; card rev 1 put to 1 of 1$/u),
    ]);
    expect(await run.step("alex", (person) => person.sync())).toEqual([expect.stringMatching(/^card: Sam \(fox\) at rev 1 from /u)]);
    expect(await run.step("sam", (person) => person.sync())).toEqual([]);
    const sam = run.person("sam").state.contacts[run.person("alex").account];
    expect(sam).toMatchObject({ side: "inviter", label: "friends", card: { name: "Alex", creature: "fox" }, rev: 1, shown: 1 });
    expect(run.person("alex").state.contacts[run.person("sam").account]).toMatchObject({ side: "redeemer", card: { name: "Sam" }, rev: 1, shown: 1 });
    expect(run.backend.unproven).toEqual([]);
  });

  it("finishes a join whose inviter's record wasn't read by joining again, which the backend answers as the first", async () => {
    const { run, link } = await invited();
    run.backend.failPersonReads = 1;
    await expect(run.person("alex").join(link)).rejects.toThrow(/^joined, but the inviter's record wasn't read \(HTTP 503 \(unavailable\)\): run join again/u);
    expect(run.backend.rows.size).toBe(2);
    expect(await run.step("alex", (person) => person.join(link))).toEqual([expect.stringMatching(/^joined: you and Sam are connected/u)]);
    expect(await run.step("sam", (person) => person.sync())).toEqual([expect.stringMatching(/^Alex accepted/u)]);
  });

  it("labels a contact privately and puts a new card to every contact, which the other side reads at its next sync", async () => {
    const { run, link } = await invited();
    await run.step("alex", (person) => person.join(link));
    await run.step("sam", (person) => person.sync());
    await run.step("alex", (person) => person.sync());
    const calls = run.backend.cards.size;
    expect(await run.step("sam", (person) => person.label("Alex", "family"))).toEqual(["label: Alex is family"]);
    expect(run.backend.cards.size).toBe(calls);
    expect(() => run.person("sam").label("Alex", "cousins")).toThrow(PeopleError);
    expect(await run.step("sam", (person) => person.updateCard({ name: "Samantha", creature: "owl", birthday: "03-14" }))).toEqual([
      "my card: Samantha (owl), rev 2; card rev 2 put to 1 of 1",
    ]);
    expect(await run.step("alex", (person) => person.sync())).toEqual([expect.stringMatching(/^card: Samantha \(owl\) at rev 2 from /u)]);
    expect(run.person("alex").state.contacts[run.person("sam").account]?.card).toEqual({ name: "Samantha", creature: "owl", birthday: "03-14" });
  });

  it("puts a photo once the inviter said OK, a newer one and none after it, which the other side reads at its next sync", async () => {
    const { run, link } = await invited();
    await run.step("alex", (person) => person.join(link));
    // the one who joined said yes by joining
    expect(await run.step("alex", (person) => person.updatePhoto(PICTURE))).toEqual([
      expect.stringMatching(/^my photo: \d+ bytes, rev 1$/u),
      "photo: rev 1 put to 1 of 1",
    ]);
    await run.step("sam", (person) => person.sync());
    expect(run.person("sam").state.contacts[run.person("alex").account]?.photo).toBeUndefined();
    expect(await run.step("sam", (person) => person.updatePhoto(PICTURE))).toContain("photo: rev 1 put to 0 of 0; 1 waits for this person's OK");
    expect(await run.step("sam", (person) => person.accept("Alex"))).toEqual([
      "accepted Alex",
      expect.stringMatching(/^photo: Alex's, \d+ bytes, at rev 1$/u),
      "photo: rev 1 put to 1 of 1",
    ]);
    expect(await run.step("alex", (person) => person.sync())).toContainEqual(expect.stringMatching(/^photo: Sam's, \d+ bytes, at rev 1$/u));
    expect(await run.step("sam", (person) => person.updatePhoto(undefined))).toEqual(["my photo: none, rev 2", "photo: rev 2 put to 1 of 1"]);
    expect(await run.step("alex", (person) => person.sync())).toEqual(["photo: Sam's, taken away, at rev 2"]);
    expect(await run.step("alex", (person) => person.sync())).toEqual([]);
    // with none to take away, nothing is sent
    expect(await run.step("sam", (person) => person.updatePhoto(undefined))).toEqual(["my photo: none"]);
    expect(run.backend.unproven).toEqual([]);
    await expect(run.person("sam").updatePhoto(new Uint8Array([1, 2, 3]))).rejects.toThrow(PeopleError);
  });

  it("goes on without photos at a backend from before them", async () => {
    const { run, link } = await invited();
    run.backend.noPhotos = true;
    await run.step("alex", (person) => person.join(link));
    expect(await run.step("alex", (person) => person.updatePhoto(PICTURE))).toContain("photo: rev 1 not put: HTTP 404 (not_found)");
    expect((await run.person("alex").seen()).some((line) => line.startsWith("photo"))).toBe(false);
  });

  it("removes silently: the other side sees exactly what it saw before", async () => {
    const { run, link } = await invited();
    await run.step("alex", (person) => person.join(link));
    await run.step("sam", (person) => person.sync());
    await run.step("alex", (person) => person.sync());
    await run.step("alex", (person) => person.snapshot("before"));
    expect(await run.step("sam", (person) => person.remove("Alex"))).toEqual(["removed Alex silently"]);
    expect(await run.person("alex").unchanged("before")).toEqual({ same: true, lines: ["unchanged since before"] });
    expect(await run.step("alex", (person) => person.sync())).toEqual([]);
    expect(Object.keys(run.person("sam").state.contacts)).toEqual([]);
    const seen = await run.person("sam").seen();
    expect(seen.filter((line) => line.startsWith("row:") || line.startsWith("card from"))).toEqual([]);
  });

  it("blocks: the blocker's row goes, the other side sees nothing, and an invite between them is refused either way", async () => {
    const { run, link } = await invited();
    await run.step("alex", (person) => person.join(link));
    await run.step("sam", (person) => person.sync());
    await run.step("sam", (person) => person.snapshot("before"));
    expect(await run.step("alex", (person) => person.block("Sam"))).toEqual(["blocked Sam"]);
    expect(await run.person("sam").unchanged("before")).toMatchObject({ same: true });
    expect((await run.person("alex").show()).filter((line) => line.startsWith("blocked:") || line.startsWith("block:"))).toEqual([
      "blocked: Sam",
      expect.stringMatching(/^block: /u),
    ]);
    const again = await run.person("sam").invite();
    await expect(run.person("alex").peek(again.link)).rejects.toThrow(/no longer valid: the look was refused, HTTP 404 \(invite_invalid\)/u);
  });

  it("answers Not them: the join is undone both ways, and the redeemer's next sync removes the inviter", async () => {
    const { run, link } = await invited();
    await run.step("alex", (person) => person.join(link));
    await run.step("sam", (person) => person.sync());
    await expect(run.person("alex").notThem("Sam")).rejects.toThrow(/only the person who made the invite/u);
    expect(await run.step("sam", (person) => person.notThem("Alex"))).toEqual(["not them: Alex's join undone"]);
    expect(run.backend.rows.size).toBe(0);
    expect(await run.step("alex", (person) => person.sync())).toEqual(["Sam's invite is no longer valid: removed"]);
    expect(Object.keys(run.person("alex").state.contacts)).toEqual([]);
    await expect(run.person("alex").peek(link)).rejects.toThrow(/invite_invalid/u);
  });

  it("answers Not them by itself when a join proof doesn't check, naming no one", async () => {
    const { run, link, id } = await invited();
    await run.step("alex", (person) => person.join(link));
    const used = run.backend.invites.get(id);
    if (used === undefined) {
      throw new Error("no invite");
    }
    used.proof = encodeBase64url(new Uint8Array(32).fill(9));
    expect(await run.step("sam", (person) => person.sync())).toEqual([
      `invite ${id.slice(0, 8)}…: someone used it, but it couldn't be checked (bad_join_proof); it's been cancelled`,
    ]);
    expect(run.backend.rows.size).toBe(0);
    expect(await run.step("alex", (person) => person.sync())).toEqual(["Sam's invite is no longer valid: removed"]);
  });

  it("keeps a redemption it couldn't cancel, and cancels it on the next sync", async () => {
    const { run, link, id } = await invited();
    await run.step("alex", (person) => person.join(link));
    const used = run.backend.invites.get(id);
    if (used === undefined) {
      throw new Error("no invite");
    }
    used.proof = encodeBase64url(new Uint8Array(32).fill(9));
    run.backend.failUndos = 1;
    expect(await run.step("sam", (person) => person.sync())).toEqual([
      `invite ${id.slice(0, 8)}…: someone used it, but it couldn't be checked (bad_join_proof); cancelling it was refused (HTTP 503 (unavailable)), the next sync tries again`,
    ]);
    expect(run.backend.rows.size).toBeGreaterThan(0);
    expect(await run.step("sam", (person) => person.sync())).toEqual([
      `invite ${id.slice(0, 8)}…: someone used it, but it couldn't be checked (bad_join_proof); it's been cancelled`,
    ]);
    expect(run.backend.rows.size).toBe(0);
  });

  it("follows a forwarded link: whoever joins first is shown to the inviter with Not them, and the person meant gets no longer valid", async () => {
    const { run, link } = await invited(["sam", "alex", "cy"]);
    expect(await run.step("cy", (person) => person.join(link))).toEqual([expect.stringMatching(/^joined: you and Sam are connected/u)]);
    await expect(run.person("alex").peek(link)).rejects.toThrow(/no longer valid/u);
    await expect(run.person("alex").join(link)).rejects.toThrow(/no longer valid/u);
    expect(await run.step("sam", (person) => person.sync())).toEqual([expect.stringMatching(/^Cy accepted/u)]);
    await run.step("sam", (person) => person.notThem("Cy"));
    expect(await run.step("cy", (person) => person.sync())).toEqual(["Sam's invite is no longer valid: removed"]);
  });

  it("lets an invite run out after 7 days: a look and a join are refused, and it lists as run out", async () => {
    const { run, link, id } = await invited();
    run.backend.now += 7 * DAY_MS + 1;
    await expect(run.person("alex").peek(link)).rejects.toThrow(/invite_invalid/u);
    await expect(run.person("alex").join(link)).rejects.toThrow(/invite_invalid/u);
    expect(await run.person("sam").seen()).toContain(`invite ${id.slice(0, 8)}…: ran out`);
  });

  it("stops all sharing: open invites cancelled and every contact removed, the other side told nothing", async () => {
    const { run, link } = await invited();
    await run.step("alex", (person) => person.join(link));
    await run.step("sam", (person) => person.sync());
    await run.person("sam").invite();
    await run.step("alex", (person) => person.snapshot("before"));
    expect(await run.step("sam", (person) => person.stopSharing())).toEqual(["stopped sharing: 1 contact removed, 1 invite cancelled"]);
    expect(await run.person("alex").unchanged("before")).toMatchObject({ same: true });
    expect((await run.person("sam").seen()).filter((line) => line.endsWith(": open") || line.startsWith("row:"))).toEqual([]);
  });

  it("says what changed when the other side did see something", async () => {
    const { run, link } = await invited();
    await run.step("alex", (person) => person.snapshot("before"));
    await run.step("alex", (person) => person.join(link));
    const compared = await run.person("alex").unchanged("before");
    expect(compared.same).toBe(false);
    expect(compared.lines[0]).toBe("changed since before:");
    expect(compared.lines.some((line) => line.startsWith("+ row: "))).toBe(true);
  });

  it("checks the inviter's line against the link's first id: a link whose first id was edited shows no name", async () => {
    const { run, link } = await invited();
    const [head, fragment = ""] = link.split("#");
    const parts = fragment.split(".");
    parts[4] = encodeBase64url(new Uint8Array(32).fill(7));
    await expect(run.person("alex").peek(`${head}#${parts.join(".")}`)).rejects.toThrow(
      /^unchecked: the inviter's line didn't pass its check against the link \(contact_mismatch\)$/u,
    );
  });

  it("never says a secret: no invite secret, contact key, pin, token or link in anything a step printed", async () => {
    const { run, link } = await invited();
    await run.step("alex", (person) => person.join(link));
    await run.step("sam", (person) => person.sync());
    await run.step("alex", (person) => person.sync());
    await run.step("sam", (person) => person.show());
    await run.step("alex", (person) => person.show());
    const state: PersonState = run.person("sam").state;
    const secrets = [
      link,
      link.split("#")[1] ?? "",
      ...Object.values(state.invites).map((each) => each.secret),
      ...Object.values(state.contacts).flatMap((each) => [each.key, each.pin]),
      "token-sam",
      "token-alex",
    ];
    const printed = run.output.join("\n");
    for (const secret of secrets) {
      expect(secret.length).toBeGreaterThan(8);
      expect(printed.includes(secret), "a secret in the output").toBe(false);
    }
  });
});

describe("a dev device's first line statement", () => {
  it("is signed with the identity key in the test build, and only there, and says so in one plain sentence where it can't be", async () => {
    const run = newRun(["sam"]);
    const people = new PeopleStore(run.files, peopleFile(HOME, "staging"));
    const core = SyloCrypto.instantiate(release, { environment: "staging" });
    const test = SyloCrypto.instantiate(testBuild, { environment: "staging", allowTestInputs: true });
    const dev = core.createDevDevice();
    const genesis = dev.genesis({ at: START, epochs: [{ scope: "core", epoch: 1, from: START }] });
    if (!genesis.ok) {
      throw new Error("no genesis");
    }
    run.backend.enroll("token-dev", genesis.head);
    const opened = PeopleDevice.open({ crypto: core, test, device: dev, heads: [genesis.head] });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    const device = opened.device;
    expect(await identityLine(device, START)).toMatchObject({ ok: true });
    // A terminal whose test build is older than the line calls: the release module stands in for it, and has none.
    const old = PeopleDevice.open({ crypto: core, test: core, device: dev, heads: [genesis.head] });
    if (!old.ok) {
      throw new Error(old.code);
    }
    expect(await identityLine(old.device, START)).toEqual({ ok: false, code: "line_unavailable_here" });
    const routes = new PeopleBackend(
      { api: "https://api.example.invalid", backendToken: () => Promise.resolve("token-dev"), fetch: run.backend.fetch },
      (request) => device.prove(request, START),
    );
    const person = new ScriptedPerson({
      user: "dev",
      device,
      backend: routes,
      store: people,
      linkHost: STAGING_LINK_HOST,
      lineMaker: (_device, at) => identityLine(old.device, at),
      now: () => START,
    });
    await expect(person.setup({ name: "Dev", creature: "owl" })).rejects.toThrow(
      /can't sign its first statement: the crypto core's test build here has no line statement calls/u,
    );
  });
});

describe("the chat client after setup gave its dev user a peers head", () => {
  it("still signs sessions and request proofs from its saved genesis that a verifier holding the whole chain takes", async () => {
    const files = memoryFiles();
    const input = { home: HOME, env: "staging" as const, user: "bench-25", files, now: () => START + 1000 };
    // The dev device and its genesis as the chat client keeps them (./enroll.ts), then the head setup posts after it.
    const core = SyloCrypto.instantiate(release, { environment: "staging" });
    const { device: dev, genesis } = savedDevice(core, input);
    const test = SyloCrypto.instantiate(testBuild, { environment: "staging", allowTestInputs: true });
    const opened = PeopleDevice.open({ crypto: core, test, device: dev, heads: [genesis] });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    const peers = opened.device.peersHead(START, START - 60_000);
    if (!peers.ok) {
      throw new Error(peers.code);
    }
    // The chat client's own load, which opens the saved genesis alone.
    const signing = await loadSigningDevice(input);
    const sylo = SyloCrypto.instantiate(release, { environment: "staging" });
    const whole = sylo.openChain({ heads: [genesis, peers.head], pinned: null });
    if (!whole.ok) {
      throw new Error(whole.code);
    }
    expect(whole.chain.last().seq).toBe(1);
    const activation = sylo.createActivation();
    const frame = signing.session(encodeBase64url(activation.keyObject));
    if (frame === undefined) {
      throw new Error("no session");
    }
    const intent = decodeBase64url(frame.intent) ?? new Uint8Array();
    const sealed = decodeBase64url(frame.sealedKeys) ?? new Uint8Array();
    expect(activation.openIntentKeys({ chain: whole.chain, intent, now: START + 2000, sealed })).toMatchObject({
      ok: true,
      kind: "session",
      released: [
        { scope: "conversation", epoch: 1 },
        { scope: "core", epoch: 1 },
      ],
    });
    const body = new TextEncoder().encode("{}");
    const proof = signing.requestProof("/v1/unlock-log", body);
    if (proof === undefined) {
      throw new Error("no proof");
    }
    const request = sylo.requestDigest({ method: "POST", target: "/v1/unlock-log", body });
    expect(whole.chain.verifyRequestProof({ proof, request, presence: false, now: START + 2000 })).toMatchObject({ ok: true, role: "background" });
  });
});

describe("pnpm chat people", () => {
  it("reads each step and its arguments, staging by default", () => {
    expect(parsePeopleArgs(["join", "--from", "bench-25", "--user", "bench-26"], {})).toMatchObject({
      step: "join",
      env: "staging",
      user: "bench-26",
      from: "bench-25",
    });
    expect(parsePeopleArgs(["label", "Sam", "family", "--env", "dev"], {})).toMatchObject({ step: "label", args: ["Sam", "family"], env: "dev" });
    expect(parsePeopleArgs(["--help"], {})).toBe("help");
    expect(parsePeopleArgs([], {})).toBe("help");
    expect(() => parsePeopleArgs(["join"], {})).toThrow(/--from <user> or --link-file <file>/u);
    expect(() => parsePeopleArgs(["remove"], {})).toThrow(/remove takes 1 argument/u);
    expect(() => parsePeopleArgs(["setup", "--creature", "dragon"], {})).toThrow(/--creature is one of/u);
    expect(() => parsePeopleArgs(["photo"], {})).toThrow(/photo takes 1 argument/u);
    expect(() => parsePeopleArgs(["card"], {})).toThrow(/card takes --name/u);
    expect(() => parsePeopleArgs(["terms", "soon"], {})).toThrow(/YYYY-MM-DD/u);
    expect(() => parsePeopleArgs(["setup", "--env", "production"], {})).toThrow(/--env is one of local, staging, dev/u);
    expect(() => parsePeopleArgs(["fly"], {})).toThrow(/no step fly/u);
  });

  it("prints its help without signing in, and keeps a link where the other dev user's steps read it", async () => {
    const output: string[] = [];
    expect(await runPeople(["--help"], { home: HOME, environ: {}, output: { write: (text: string) => output.push(text) } })).toBe(0);
    expect(output.join("")).toMatch(/^Usage: pnpm chat people <step>/u);
    expect(linkFile(HOME, "staging", "bench-25")).toBe("/tmp/people-test/.sylo/people-link-staging-bench-25.txt");
  });
});
