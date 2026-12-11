import { describe, expect, it } from "vitest";
import { z } from "zod";
import { notWithin, type Schema } from "./schema-subset.ts";

const input = (schema: z.ZodType): Schema => z.toJSONSchema(schema, { unrepresentable: "any", io: "input" }) as Schema;
const problems = (inner: z.ZodType, outer: z.ZodType): string[] => notWithin(input(inner), input(outer));

describe("a schema within another", () => {
  const body = z.strictObject({ platform: z.enum(["ios", "android"]), name: z.string().max(10), tags: z.array(z.string()).optional(), at: z.int().min(0) });

  it("fits itself, and a looser one", () => {
    expect(problems(body, body)).toEqual([]);
    const looser = z.strictObject({
      platform: z.enum(["ios", "android", "web"]),
      name: z.string().max(20),
      tags: z.array(z.string()).optional(),
      at: z.number(),
      extra: z.string().optional(),
    });
    expect(problems(body, looser)).toEqual([]);
  });

  it("finds a member that changed kind, deep inside", () => {
    expect(
      problems(body, z.strictObject({ platform: z.number(), name: z.string().max(10), tags: z.array(z.string()).optional(), at: z.int().min(0) })),
    ).toEqual(["$.platform: string is no longer a kind it takes (number)"]);
    expect(
      problems(z.strictObject({ list: z.array(z.strictObject({ id: z.string() })) }), z.strictObject({ list: z.array(z.strictObject({ id: z.int() })) })),
    ).toEqual(["$.list[].id: string is no longer a kind it takes (integer)"]);
  });

  it("finds a value taken out of an enum, a tighter bound, a new required member and a member no longer taken", () => {
    expect(problems(body, z.strictObject({ platform: z.enum(["ios"]), name: z.string().max(10), at: z.int().min(0) }))).toEqual([
      '$.platform: ["android"] not among ["ios"]',
      "$.tags: a member that is no longer taken (the object is closed)",
    ]);
    expect(
      problems(
        body,
        z.strictObject({ platform: z.enum(["ios", "android"]), name: z.string().max(5), tags: z.array(z.string()).optional(), at: z.int().min(1) }),
      ),
    ).toEqual(["$.name: longest text 10 > 5", "$.at: smallest number 0 < 1"]);
    expect(problems(z.strictObject({ a: z.string().optional() }), z.strictObject({ a: z.string().optional(), b: z.string() }))).toEqual([
      "$.b: now required, and was optional or absent",
    ]);
  });

  it("reads a response the other way: a member the reader requires must still be given, and a value it does not know must not be", () => {
    const read = z.object({ used: z.int(), state: z.enum(["a", "b"]) });
    const output = (schema: z.ZodType): Schema => z.toJSONSchema(schema, { unrepresentable: "any", io: "input" }) as Schema;
    expect(notWithin(output(z.object({ used: z.int(), state: z.enum(["a"]), more: z.string() })), output(read))).toEqual([]);
    expect(notWithin(output(z.object({ usedBytes: z.int(), state: z.enum(["a"]) })), output(read))).toEqual([
      "$.used: now required, and was optional or absent",
    ]);
    expect(notWithin(output(z.object({ used: z.int(), state: z.enum(["a", "b", "c"]) })), output(read))).toEqual(['$.state: ["c"] not among ["a","b"]']);
  });

  it("takes a union whole: each branch must fit some branch", () => {
    expect(problems(z.union([z.string(), z.null()]), z.union([z.string(), z.null(), z.int()]))).toEqual([]);
    expect(problems(z.union([z.string(), z.int()]), z.union([z.string(), z.null()]))).toEqual(["$|1: integer is no longer a kind it takes (string or null)"]);
  });
});
