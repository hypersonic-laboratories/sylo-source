// The schema an app may ask the AI to hold its answer to (the apps spec, rule 18): the closed subset, the strict form a provider takes, and the check of an answer.
import { describe, expect, it } from "vitest";
import { type AppSchemaNode, checkAgainst, MAX_SCHEMA_BYTES, MAX_SCHEMA_NODES, readAppSchema, toProviderSchema } from "./app-schema.ts";

const read = (schema: unknown): AppSchemaNode => {
  const result = readAppSchema(schema);
  if (!result.ok) {
    throw new Error(result.problem);
  }
  return result.schema;
};

const PRICE = { type: "object", properties: { price: { type: "number" } } };

/** An object nested `levels` deep: the root is the first level. */
function nested(levels: number): unknown {
  let node: unknown = { type: "object", properties: { leaf: { type: "string" } } };
  for (let level = 1; level < levels; level += 1) {
    node = { type: "object", properties: { next: node } };
  }
  return node;
}

describe("ai.schema-subset: what a schema may say", () => {
  it("reads every type and keyword the subset lists", () => {
    const schema = read({
      type: "object",
      description: "A deal",
      properties: {
        name: { type: "string", maxLength: 40, description: "Its name" },
        kind: { type: ["string", "null"], enum: ["new", "used"] },
        price: { type: "number", minimum: 0, maximum: 1_000_000 },
        count: { type: "integer", minimum: 1 },
        live: { type: "boolean" },
        nothing: { type: "null" },
        tags: { type: "array", items: { type: "string", enum: ["a", "b"] }, maxItems: 5 },
      },
    });
    expect(schema.properties?.map(([name]) => name)).toEqual(["name", "kind", "price", "count", "live", "nothing", "tags"]);
    expect(readAppSchema({ type: "array", items: { type: "integer" } }).ok).toBe(true);
  });

  it("refuses everything the subset leaves out", () => {
    const refused: [string, unknown][] = [
      // biome-ignore lint/style/useNamingConvention: `$ref` is the JSON Schema keyword the subset leaves out.
      ["$ref", { type: "object", properties: { a: { $ref: "#/x" } } }],
      ["oneOf", { type: "object", properties: { a: { oneOf: [{ type: "string" }] } } }],
      ["anyOf", { type: "object", properties: { a: { anyOf: [{ type: "string" }] } } }],
      ["allOf", { type: "object", properties: { a: { allOf: [{ type: "string" }] } } }],
      ["pattern", { type: "object", properties: { a: { type: "string", pattern: "^a" } } }],
      ["format", { type: "object", properties: { a: { type: "string", format: "date" } } }],
      ["additionalProperties", { type: "object", properties: { a: { type: "string" } }, additionalProperties: true }],
      ["required", { type: "object", properties: { a: { type: "string" } }, required: ["a"] }],
      ["default", { type: "object", properties: { a: { type: "string", default: "x" } } }],
      ["a keyword of another type", { type: "object", properties: { a: { type: "number", maxLength: 3 } } }],
      ["a root that is a string", { type: "string" }],
      ["a root that is not a node", "string"],
      ["a null root", null],
      ["no properties", { type: "object", properties: {} }],
      ["an array with no items", { type: "array" }],
      ["a bad name", { type: "object", properties: { "a-b": { type: "string" } } }],
      ["a list of two non-null types", { type: "object", properties: { a: { type: ["string", "number"] } } }],
      ["null first in a nullable", { type: "object", properties: { a: { type: ["null", "string"] } } }],
      ["a long description", { type: "object", properties: { a: { type: "string", description: "x".repeat(201) } } }],
      ["an empty enum", { type: "object", properties: { a: { type: "string", enum: [] } } }],
      ["a number in an enum", { type: "object", properties: { a: { type: "string", enum: [1] } } }],
      ["maxLength 0", { type: "object", properties: { a: { type: "string", maxLength: 0 } } }],
      ["maxItems 1001", { type: "array", items: { type: "string" }, maxItems: 1001 }],
      ["33 properties", { type: "object", properties: Object.fromEntries(Array.from({ length: 33 }, (_, at) => [`p${at}`, { type: "string" }])) }],
      ["an infinite bound", { type: "object", properties: { a: { type: "number", minimum: Number.POSITIVE_INFINITY } } }],
    ];
    for (const [what, schema] of refused) {
      expect(readAppSchema(schema).ok, what).toBe(false);
    }
  });

  it("holds depth to 5, nodes to 128 and size to 8192 bytes: one over each is refused", () => {
    expect(readAppSchema(nested(4)).ok).toBe(true);
    // `nested(n)` is n objects and a leaf: the leaf is one level below the last object.
    expect(readAppSchema(nested(5)).ok).toBe(false);
    expect(readAppSchema(nested(6)).ok).toBe(false);
    const wide = (count: number): unknown => ({
      type: "array",
      items: {
        type: "array",
        items: { type: "object", properties: Object.fromEntries(Array.from({ length: count }, (_, at) => [`p${at}`, { type: "string" }])) },
      },
    });
    // 2 arrays + the object + 32 properties is 35 nodes: four wide objects in a list of objects would pass the count, so build 129 with several objects.
    const objects = (count: number): unknown => ({
      type: "object",
      properties: Object.fromEntries(
        Array.from({ length: 8 }, (_, at) => [
          `o${at}`,
          { type: "object", properties: Object.fromEntries(Array.from({ length: Math.ceil(count / 8) }, (__, each) => [`p${each}`, { type: "string" }])) },
        ]),
      ),
    });
    expect(readAppSchema(wide(32)).ok).toBe(true);
    // 1 root + 8 objects + 8 * 15 leaves = 129 nodes; 8 * 14 leaves is 121.
    expect(MAX_SCHEMA_NODES).toBe(128);
    expect(readAppSchema(objects(8 * 15)).ok).toBe(false);
    expect(readAppSchema(objects(8 * 14)).ok).toBe(true);
    // Bytes: long names and descriptions fill the budget with few nodes. `sized(full, a, b)` has `full` properties of 200-character descriptions and two with `a` and `b`.
    const sized = (count: number, lengthA: number, lengthB: number): unknown => ({
      type: "object",
      properties: {
        ...Object.fromEntries(
          Array.from({ length: count }, (_, at) => [`${"n".repeat(60)}${String(at).padStart(3, "0")}`, { type: "string", description: "d".repeat(200) }]),
        ),
        first: { type: "string", description: "d".repeat(lengthA) },
        second: { type: "string", description: "d".repeat(lengthB) },
      },
    });
    const bytesOf = (schema: unknown): number => JSON.stringify(schema).length;
    let full = 1;
    while (bytesOf(sized(full + 1, 0, 0)) <= MAX_SCHEMA_BYTES) {
      full += 1;
    }
    const room = MAX_SCHEMA_BYTES - bytesOf(sized(full, 0, 0));
    const [first, second] = [Math.min(200, room), Math.max(0, room - 200)];
    expect(second).toBeLessThan(200);
    // The schema as the host writes it is exactly at the limit, and one byte more is refused.
    expect(bytesOf(sized(full, first, second))).toBe(MAX_SCHEMA_BYTES);
    expect(readAppSchema(sized(full, first, second)).ok).toBe(true);
    expect(readAppSchema(sized(full, first, second + 1)).ok).toBe(false);
  });

  it("stops a schema that loops back on itself, or whose getter throws, without hanging or throwing", () => {
    const loop: Record<string, unknown> = { type: "array" };
    loop.items = loop;
    expect(readAppSchema(loop).ok).toBe(false);
    const getter = {
      type: "object",
      get properties(): never {
        throw new Error("boom");
      },
    };
    expect(readAppSchema(getter).ok).toBe(false);
  });

  it("copies what it reads: changing the original afterwards changes nothing in the schema", () => {
    const original = { type: "object", properties: { a: { type: "string", enum: ["x"] } } };
    const schema = read(original);
    original.properties.a.enum.push("y");
    original.properties.a.type = "number";
    expect(checkAgainst(schema, { a: "x" })).toBe(true);
    expect(checkAgainst(schema, { a: "y" })).toBe(false);
  });
});

describe("ai.provider-schema-strict: the form a strict provider takes", () => {
  it("lists every property in required and forbids others, at every object", () => {
    const schema = read({
      type: "object",
      properties: {
        a: { type: "string" },
        list: { type: "array", items: { type: "object", properties: { b: { type: "integer" }, c: { type: ["string", "null"], enum: ["k"] } } } },
      },
    });
    const wire = toProviderSchema(schema) as {
      required: string[];
      additionalProperties: boolean;
      properties: { list: { items: { required: string[]; additionalProperties: boolean; properties: { c: { type: unknown; enum: unknown } } } } };
    };
    expect(wire.required).toEqual(["a", "list"]);
    expect(wire.additionalProperties).toBe(false);
    expect(wire.properties.list.items.required).toEqual(["b", "c"]);
    expect(wire.properties.list.items.additionalProperties).toBe(false);
    // A nullable enum lists null, as a strict provider reads the enum before the type.
    expect(wire.properties.list.items.properties.c).toEqual({ type: ["string", "null"], enum: ["k", null] });
  });

  it("writes only keywords a strict provider knows", () => {
    const text = JSON.stringify(
      toProviderSchema(
        read({
          type: "object",
          properties: {
            a: { type: "number", minimum: 1, maximum: 2, description: "d" },
            b: { type: "array", items: { type: "string", maxLength: 3 }, maxItems: 2 },
          },
        }),
      ),
    );
    for (const keyword of ["$ref", "oneOf", "anyOf", "pattern", "format", "default"]) {
      expect(text).not.toContain(keyword);
    }
  });
});

describe("checkAgainst: an answer held to the schema", () => {
  it("takes what matches and refuses what does not, bound by bound", () => {
    const schema = read({
      type: "object",
      properties: {
        name: { type: "string", maxLength: 3 },
        kind: { type: ["string", "null"], enum: ["new", "used"] },
        price: { type: "number", minimum: 0, maximum: 10 },
        count: { type: "integer" },
        live: { type: "boolean" },
        tags: { type: "array", items: { type: "string" }, maxItems: 2 },
      },
    });
    const good = { name: "abc", kind: null, price: 1.5, count: 2, live: false, tags: ["a"] };
    expect(checkAgainst(schema, good)).toBe(true);
    expect(checkAgainst(schema, { ...good, kind: "used" })).toBe(true);
    for (const bad of [
      { ...good, name: "abcd" },
      { ...good, name: "😀😀😀😀" },
      { ...good, kind: "old" },
      { ...good, price: -1 },
      { ...good, price: 11 },
      { ...good, price: "1" },
      { ...good, price: Number.NaN },
      { ...good, count: 1.5 },
      { ...good, live: 0 },
      { ...good, tags: ["a", "b", "c"] },
      { ...good, tags: [1] },
      { ...good, extra: 1 },
      { name: "abc" },
      [],
      null,
      "text",
    ]) {
      expect(checkAgainst(schema, bad), JSON.stringify(bad)).toBe(false);
    }
    expect(checkAgainst(schema, { ...good, name: "😀😀😀" })).toBe(true);
  });

  it("answers an array root, and refuses a null where the type is not nullable", () => {
    const schema = read({ type: "array", items: { type: "object", properties: { id: { type: "integer" } } } });
    expect(checkAgainst(schema, [{ id: 1 }, { id: 2 }])).toBe(true);
    expect(checkAgainst(schema, [])).toBe(true);
    expect(checkAgainst(schema, [{ id: null }])).toBe(false);
    expect(checkAgainst(schema, [null])).toBe(false);
  });

  it("reads names such as __proto__ and constructor as own keys, never through the prototype", () => {
    // Parsed, not written as a literal: in a literal `__proto__:` sets the prototype, and a schema that arrives over the RPC has it as a plain own key.
    const schema = read(JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"},"constructor":{"type":"string"}}}'));
    expect(schema.properties?.map(([name]) => name)).toEqual(["__proto__", "constructor"]);
    expect(checkAgainst(schema, JSON.parse('{"__proto__":"a","constructor":"b"}'))).toBe(true);
    // The names are inherited by every object, and still do not count as given.
    expect(checkAgainst(schema, {})).toBe(false);
    expect(checkAgainst(schema, JSON.parse('{"__proto__":"a"}'))).toBe(false);
    expect(checkAgainst(read(PRICE), JSON.parse('{"price":1,"__proto__":{"x":1}}'))).toBe(false);
    // The provider's form keeps the name as a property too.
    expect(Object.keys((toProviderSchema(schema) as { properties: object }).properties)).toEqual(["__proto__", "constructor"]);
  });

  it("does not throw on a hostile value, and stops at the visit limit", () => {
    const schema = read({ type: "array", items: { type: "array", items: { type: "array", items: { type: "integer" } } } });
    const getter = {
      get length(): number {
        throw new Error("boom");
      },
    };
    expect(checkAgainst(schema, getter)).toBe(false);
    const big = Array.from({ length: 400 }, () => Array.from({ length: 400 }, () => [1]));
    expect(checkAgainst(schema, big)).toBe(false);
    expect(
      checkAgainst(
        schema,
        Array.from({ length: 100 }, () => Array.from({ length: 100 }, () => [1])),
      ),
    ).toBe(true);
  });
});
