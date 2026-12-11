// The Hub's reader checks through the package's API on the release module, in whichever runtime imports this: every verify_head, check_index and
// check_entry case of the hub spec's vectors, asked as the edge Worker and the apps ask them, not through the test build's dispatcher.

import { parseVectorFile, type VectorCase, VectorFields, type VectorValue } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import { type CompiledModule, SyloCrypto } from "../../ts/index.ts";

/** A vector value as the plain JSON value it stands for: what an entry's text is made of. */
function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  return Array.isArray(value) ? (value as readonly VectorValue[]).map(plain) : value;
}

function has(fields: VectorFields, name: string): boolean {
  return fields.names().includes(name);
}

export function defineHubTests(runtime: string, load: () => Promise<CompiledModule>, text: string): void {
  const file = parseVectorFile(text, "hub", 1);
  const cases = (operation: string): readonly VectorCase[] => file.cases.filter((vector) => vector.operation === operation);

  describe(`the Hub's reader checks through the API in ${runtime}`, () => {
    test.for(cases("verify_head"))("verify_head $id", async (vector) => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const inputs = vector.inputs;
      const outcome = crypto.verifyHead({
        head: inputs.bytes("head"),
        keys: inputs.array("keys").map((key) => {
          const fields = key as VectorFields;
          return { kid: fields.bytes("kid"), pk: fields.bytes("pk"), generation: has(fields, "generation") ? fields.integer("generation") : 0 };
        }),
        env: inputs.text("env") as "production" | "staging",
        accepted: { generation: has(inputs, "generation") ? inputs.integer("generation") : 0, seq: inputs.integer("seq") },
        ...(has(inputs, "held") ? { held: inputs.bytes("held") } : {}),
        now: inputs.integer("now"),
      });
      if ("error" in vector) {
        expect(outcome).toEqual({ ok: false, code: vector.error });
      } else {
        const expected = vector.expected;
        expect(outcome).toMatchObject({
          ok: true,
          generation: expected.integer("generation"),
          seq: expected.integer("seq"),
          index: expected.bytes("index"),
          expires: expected.integer("expires"),
        });
      }
    });

    test.for(cases("check_index"))("check_index $id", async (vector) => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const outcome = crypto.checkHubIndex(vector.inputs.text("text"));
      if ("error" in vector) {
        expect(outcome).toEqual({ ok: false, code: vector.error });
      } else {
        expect(outcome).toEqual({ ok: true, entries: plain(vector.expected.get("entries")), skipped: plain(vector.expected.get("skipped")) });
      }
    });

    test.for(cases("check_entry"))("check_entry $id", async (vector) => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const inputs = vector.inputs;
      const outcome = crypto.checkHubEntry({
        entry: JSON.stringify(plain(inputs.get("entry"))),
        ...(has(inputs, "body") ? { body: inputs.text("body") } : {}),
        withdrawn: has(inputs, "withdrawn") ? (inputs.array("withdrawn") as readonly string[]) : [],
      });
      if ("error" in vector) {
        expect(outcome).toEqual({ ok: false, code: vector.error });
      } else {
        expect(outcome).toEqual({ ok: true, id: vector.expected.text("id"), kind: vector.expected.text("kind") });
      }
    });

    const hash = (digit: string): string => digit.repeat(64);
    const skill = (n: number, description: string): string =>
      JSON.stringify({
        id: `skill-${n}`,
        kind: "skill",
        version: 1,
        title: "A title",
        subtitle: "A subtitle",
        description,
        by: "Sylo",
        reviewed: "2026-10-21",
        source: "https://example.com/x",
        picture: hash("a"),
        rank: 10,
        body: hash("b"),
        asks: ["Do it."],
        uses: ["web read", "web search"],
        sites: ["example.com"],
        needs: ["browser"],
      });

    test("an index near its 4 MiB limit, of the most entries, is read by an instance with the default call limit", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const description = `One line. ${"x".repeat(1100)}`;
      const entries = Array.from({ length: 2000 }, (_, n) => skill(n, description));
      const index = `{"hub":1,"entries":[${entries.join(",")}],"withdrawn":[]}`;
      expect(index.length).toBeGreaterThan(3_000_000);
      expect(index.length).toBeLessThanOrEqual(4_194_304);
      const outcome = crypto.checkHubIndex(index);
      expect(outcome).toMatchObject({ ok: true, skipped: [] });
      expect(outcome.ok && outcome.entries.length).toBe(2000);
    });

    test("an index that costs far more values than its bytes say is refused, and so is an object whose last member repeats its first", async () => {
      const crypto = SyloCrypto.instantiate(await load(), { environment: "staging" });
      const filler = Array.from({ length: 400_001 }, () => "[]").join(",");
      expect(crypto.checkHubIndex(`{"hub":1,"entries":[],"withdrawn":[],"zz":[${filler}]}`)).toEqual({ ok: false, code: "invalid_index" });
      const members = Array.from({ length: 100_000 }, (_, n) => `"m${n}":1`);
      expect(crypto.checkHubIndex(`{"hub":1,"entries":[],"withdrawn":[],${members.join(",")},"m0":1}`)).toEqual({ ok: false, code: "invalid_index" });
    });

    test("the cases are all there", () => {
      expect(cases("verify_head").length).toBeGreaterThanOrEqual(35);
      expect(cases("check_index").length).toBeGreaterThan(0);
      expect(cases("check_entry").length).toBeGreaterThan(0);
    });
  });
}
