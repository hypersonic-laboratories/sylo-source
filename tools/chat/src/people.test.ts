// The scripted people of the People flows, two and three at a time, against a stand-in for the backend that keeps invites, contact rows and
// cards as the backend API spec's rules 186 to 188 and 229 to 233 say, with the real crypto core on both sides: the release module for the
// devices and the core's test build for what a phone's native core makes, each person's first line statement included (rule 357: a dev
// device's chain has no trusted signer, so statement 0 is the identity key's, `identityLine`), as the staging run makes it.
import { readFileSync } from "node:fs";
import { type CompiledModule, type DevDevice, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { beforeAll, describe, expect, it } from "vitest";
import { loadSigningDevice } from "./device.ts";
import { savedDevice } from "./enroll.ts";
import { FakePeopleBackend, memoryFiles } from "./fake-people-backend.ts";
import { PeopleError, PeopleStore, type PersonState, ScriptedPerson } from "./people.ts";
import { PeopleBackend } from "./people-backend.ts";
import { linkFile, parsePeopleArgs, peopleFile, runPeople } from "./people-cli.ts";
import { devKeys, identityLine, loadTestBuild, PeopleDevice } from "./people-device.ts";

const START = Date.UTC(2026, 11, 18, 9, 0, 0);
const DAY_MS = 86_400_000;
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

interface Run {
  readonly backend: FakePeopleBackend;
  readonly files: ReturnType<typeof memoryFiles>;
  readonly output: string[];
  person(name: string): ScriptedPerson;
  /** The device `name`'s steps sign with, and its chain. */
  device(name: string): Pick<PeopleDevice, "chain"> & { readonly device: DevDevice };
  /** Runs one step and keeps what it said. */
  step(name: string, run: (person: ScriptedPerson) => Promise<readonly string[]> | readonly string[]): Promise<string[]>;
}

/** A run of people named `names`, each a dev device with its own genesis and cores, signed in at `backend`. */
function newRun(names: readonly string[]): Run {
  const backend = new FakePeopleBackend(SyloCrypto.instantiate(release, { environment: "staging" }), START);
  const files = memoryFiles();
  const output: string[] = [];
  const store = new PeopleStore(files, peopleFile(HOME, "staging"));
  const people = new Map<string, ScriptedPerson>();
  const devices = new Map<string, ReturnType<Run["device"]>>();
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
    const opened = PeopleDevice.open({ crypto: core, test, keys: devKeys(dev, test), heads: [genesis.head] });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    device = opened.device;
    devices.set(name, { device: dev, chain: device.chain });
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
    device(name) {
      const found = devices.get(name);
      if (found === undefined) {
        throw new Error(`no ${name}`);
      }
      return found;
    },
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

  it("takes back one invite nobody used, and says of one that was used that it stands", async () => {
    const { run, link, id } = await invited();
    const sam = run.person("sam");
    const unused = await sam.invite();
    await sam.cancelInvite(unused.id);
    expect(await sam.seen()).toEqual([`invite ${unused.id.slice(0, 8)}…: cancelled`, `invite ${id.slice(0, 8)}…: open`]);
    await run.step("alex", (person) => person.join(link));
    await expect(sam.cancelInvite(id)).rejects.toThrow("it was used, and sam's next sync links the two");
    expect(await sam.sync()).toEqual([expect.stringMatching(/^Alex accepted/u)]);
    await sam.cancelInvite(id);
    expect(sam.state.invites[id]?.done).toBe("linked");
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

/** Sam and Alex linked, each side synced, and each known to this computer. */
async function linked(): Promise<Run> {
  const { run, link } = await invited();
  await run.step("alex", (person) => person.join(link));
  await run.step("sam", (person) => person.sync());
  await run.step("alex", (person) => person.sync());
  return run;
}

describe("the person's own records of their contacts", () => {
  it("are written, follow a new label at the next version, and go with the contact", async () => {
    const run = await linked();
    const [sam, alex] = [run.person("sam"), run.person("alex")];
    expect(await sam.keepRecords()).toEqual(["contact records: 1 written"]);
    expect(await sam.keepRecords()).toEqual([]);
    const [first] = run.backend.recordsOf(sam.account);
    expect(first).toMatchObject({ kind: "contact", version: 1 });
    expect(first?.id).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    const read = (version: number, envelope: string): unknown => {
      const ctx = { use: "record", scope: "core", kind: "contact", id: first?.id ?? "", version };
      const { device, chain } = run.device("sam");
      const opened = device.open({ chain, scope: "core", ctx, envelope: decodeBase64url(envelope) ?? new Uint8Array(), authenticated: true });
      return opened.ok ? JSON.parse(new TextDecoder().decode(opened.plaintext)) : opened.code;
    };
    expect(read(1, first?.envelope ?? "")).toMatchObject({
      account: alex.account,
      label: "friends",
      card: { name: "Alex", creature: "fox" },
      side: "inviter",
      rev: 1,
    });
    sam.label("Alex", "trusted");
    expect(await sam.keepRecords()).toEqual(["contact records: 1 written"]);
    const [second] = run.backend.recordsOf(sam.account);
    expect(second).toMatchObject({ id: first?.id, version: 2 });
    expect(read(2, second?.envelope ?? "")).toMatchObject({ label: "trusted" });
    await sam.remove("Alex");
    expect(await sam.keepRecords()).toEqual(["contact records: 1 deleted"]);
    expect(run.backend.recordsOf(sam.account)).toEqual([]);
    expect(run.backend.unproven).toEqual([]);
  });

  it("are followed after an answer that never came: one record for each contact, and none left behind", async () => {
    const run = await linked();
    const sam = run.person("sam");
    run.backend.loseChangesets = 1;
    await expect(sam.keepRecords()).rejects.toThrow(/^a contact's record wasn't written: HTTP 503 \(unavailable\)$/u);
    expect(await sam.keepRecords()).toEqual(["contact records: 1 written"]);
    expect(run.backend.recordsOf(sam.account)).toMatchObject([{ version: 2 }]);
    await sam.remove("Alex");
    run.backend.loseChangesets = 1;
    await expect(sam.keepRecords()).rejects.toThrow(/^a contact's record wasn't deleted/u);
    expect(await sam.keepRecords()).toEqual(["contact records: 1 deleted"]);
    expect(run.backend.recordsOf(sam.account)).toEqual([]);
  });
});

describe("whom a step acts toward, and what it prints", () => {
  it("is a dev user of this computer's, and nobody else", async () => {
    const run = await linked();
    const sam = run.person("sam");
    expect(sam.testContact("Alex")).toEqual({ account: run.person("alex").account, name: "Alex" });
    const stranger = encodeBase64url(new Uint8Array(32).fill(5));
    expect(() => sam.mustBeTest(stranger)).toThrow(/^BQUFBQUF… isn't a test account this computer scripts/u);
    await expect(sam.report(stranger, { target: "ask", reason: "spam", evidence: [] })).rejects.toThrow(PeopleError);
    expect(run.backend.reports).toEqual([]);
  });

  it("is a card's words only where a script wrote them, whichever of its people did", async () => {
    const run = await linked();
    run.person("sam").writes("Could you water the plants (test 1)");
    expect(run.person("alex").shown("Could you water the plants (test 1)")).toBe('"Could you water the plants (test 1)"');
    expect(run.person("alex").shown("a real secret")).toBe("13 characters, none of this script's own test texts");
  });

  it("reports with the signed items a card gave, and says how many went", async () => {
    const run = await linked();
    const [sam, alex] = [run.person("sam"), run.person("alex")];
    expect(await sam.report(alex.account, { target: "ask", reason: "spam", evidence: ["AAAA", "AAAB"] })).toEqual([
      "reported Alex (ask, spam): 2 signed items sent, kept by the backend",
    ]);
    expect(run.backend.reports).toEqual([
      { by: sam.account, body: { kind: "person", account: alex.account, target: "ask", reason: "spam", evidence: ["AAAA", "AAAB"], okay: true } },
    ]);
  });

  it("takes a block back by the name kept with it, and links nobody by that", async () => {
    const run = await linked();
    const [sam, alex] = [run.person("sam"), run.person("alex")];
    await alex.block("Sam");
    await expect(alex.unblock("Cy")).rejects.toThrow(/^alex blocked nobody called Cy$/u);
    expect(await alex.unblock("Sam")).toEqual({ account: sam.account, lines: ["unblocked Sam: linked again only through a new invite"] });
    expect(run.backend.blocks.size).toBe(0);
    expect((await alex.show()).filter((line) => /^(?:blocked|block|contact):/u.test(line))).toEqual([]);
    const again = await sam.invite();
    expect(await alex.join(again.link)).toEqual([expect.stringMatching(/^joined: you and Sam are connected/u)]);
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
    const opened = PeopleDevice.open({ crypto: core, test, keys: devKeys(dev, test), heads: [genesis.head] });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    const device = opened.device;
    expect(await identityLine(device, START)).toMatchObject({ ok: true });
    // A terminal whose test build is older than the line calls: the release module stands in for it, and has none.
    const old = PeopleDevice.open({ crypto: core, test: core, keys: devKeys(dev, core), heads: [genesis.head] });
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
    const opened = PeopleDevice.open({ crypto: core, test, keys: devKeys(dev, test), heads: [genesis] });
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
