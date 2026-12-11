// Runs the people spec's invite link vectors (docs/specs/people/v1.md, rules 21 to 23) against @sylo/protocol/invite-link, the reader the app
// opens and pastes invite links with. The derivations and the join proof are the crypto core's to run (crypto/vectors/coverage.json).
import { readFileSync } from "node:fs";
import { PRODUCTION_LINK_HOST, STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { readInviteLink, writeInviteLink } from "@sylo/protocol/invite-link";
import { describe, expect, test } from "vitest";
import coverage from "../coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("people", 1), repoRoot), "utf8"), "people", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "invite link (TypeScript)";
const OPERATIONS = new Set(["write_invite_link", "read_invite_link"]);
const cases = file.cases.filter((vector) => OPERATIONS.has(vector.operation));

function run(vector: VectorCase): { readonly ok: boolean; readonly code?: string } {
  const { inputs } = vector;
  switch (vector.operation) {
    case "write_invite_link":
      return writeInviteLink(inputs.text("host"), inputs.bytes("invite"), inputs.bytes("secret"), inputs.bytes("inviter"));
    case "read_invite_link":
      return readInviteLink(inputs.text("url"), inputs.text("link_host"));
    default:
      throw new Error(`no check for \`${vector.operation}\``);
  }
}

describe(`people ${file.version.major}.${file.version.minor}: the invite link`, () => {
  test.for(cases)("$id", (vector) => {
    const result = run(vector);
    if ("error" in vector) {
      expect(result).toEqual({ ok: false, code: vector.error });
      return;
    }
    expect(result.ok).toBe(true);
    for (const name of vector.expected.names()) {
      expect(Reflect.get(result, name), name).toEqual(vector.expected.get(name));
    }
  });

  test("claims exactly the cases it runs", () => {
    expect(cases.length).toBeGreaterThan(0);
    expect(claimedCases(coverage, RUNNER, file)).toEqual(cases.map((vector) => vector.id));
  });
});

describe("a link written and read back", () => {
  const bytes = (size: number, fill: number) => new Uint8Array(size).fill(fill);

  test("gives the same invite, on the host it was written for and no other", () => {
    const [invite, secret, inviter] = [bytes(16, 1), bytes(32, 2), bytes(32, 3)];
    const written = writeInviteLink(STAGING_LINK_HOST, invite, secret, inviter);
    if (!written.ok) {
      throw new Error(written.code);
    }
    expect(readInviteLink(written.url, STAGING_LINK_HOST)).toEqual({ ok: true, kind: "person", invite, secret, inviter });
    expect(readInviteLink(written.url, PRODUCTION_LINK_HOST)).toEqual({ ok: false, code: "not_an_invite_link" });
  });
});
