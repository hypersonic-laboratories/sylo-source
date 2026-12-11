import { describe, expect, it } from "vitest";
import { parseDevTokens, userForDevToken } from "./dev-tokens.ts";

const ALICE = "alice-test-token-0000000000000000";
const BOB = "bob-test-token-00000000000000000000";

describe("the dev tokens secret", () => {
  it("maps each token to its user", () => {
    const tokens = parseDevTokens(JSON.stringify({ [ALICE]: "alice", [BOB]: "bob_2" }));
    expect(tokens).toEqual(
      new Map([
        [ALICE, "alice"],
        [BOB, "bob_2"],
      ]),
    );
  });

  it("refuses the whole secret when any part is wrong", () => {
    const refused = [
      undefined,
      "",
      "not json",
      "null",
      "[]",
      JSON.stringify([ALICE, "alice"]),
      "{}",
      JSON.stringify({ [ALICE]: "alice", "short-token": "bob" }),
      JSON.stringify({ [`${ALICE}=`]: "alice" }),
      JSON.stringify({ [ALICE]: "alice smith" }),
      JSON.stringify({ [ALICE]: "a".repeat(65) }),
      JSON.stringify({ [ALICE]: "" }),
      JSON.stringify({ [ALICE]: 7 }),
      JSON.stringify(Object.fromEntries(Array.from({ length: 257 }, (_, index) => [`${ALICE}${index}`, "alice"]))),
      " ".repeat(65537),
    ];
    for (const secret of refused) {
      expect(parseDevTokens(secret)).toBeUndefined();
    }
  });

  it("finds the user of a presented token, and no one for anything else", async () => {
    const tokens = parseDevTokens(JSON.stringify({ [ALICE]: "alice", [BOB]: "bob" }));
    if (tokens === undefined) {
      throw new Error("the fixture didn't parse");
    }
    expect(await userForDevToken(tokens, ALICE)).toBe("alice");
    expect(await userForDevToken(tokens, BOB)).toBe("bob");
    for (const presented of ["", ALICE.slice(0, -1), `${ALICE}0`, ALICE.toUpperCase(), "alice"]) {
      expect(await userForDevToken(tokens, presented)).toBeUndefined();
    }
  });
});
