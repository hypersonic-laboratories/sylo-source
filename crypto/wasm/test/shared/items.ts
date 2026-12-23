// The items with words through the package's API on the release module, in whichever runtime imports this (people spec 1.8, rule 64): every
// case of `write_item_body` and `read_item_body` asked as your Sylo asks them, and a typed text made ready before it is written.

import { parseVectorFile, type VectorCase, VectorFields, type VectorValue } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import { type CompiledModule, type ItemBody, SyloCrypto } from "../../ts/index.ts";

function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  return Array.isArray(value) ? value.map(plain) : value;
}

export function defineItemTests(runtime: string, load: () => Promise<CompiledModule>, text: string): void {
  const file = parseVectorFile(text, "people", 1);
  const cases = (operation: string): readonly VectorCase[] => file.cases.filter((vector) => vector.operation === operation);
  const instance = async (): Promise<SyloCrypto> => SyloCrypto.instantiate(await load(), { environment: "staging" });

  describe(`an item with words through the API in ${runtime}`, () => {
    test.for(cases("write_item_body"))("write_item_body $id", async (vector) => {
      const item = { kind: vector.inputs.text("kind"), members: plain(vector.inputs.object("members")) } as ItemBody;
      const outcome = (await instance()).writeItemBody(item);
      expect(outcome).toEqual("error" in vector ? { ok: false, code: vector.error } : { ok: true, body: vector.expected.bytes("body") });
    });

    test.for(cases("read_item_body"))("read_item_body $id", async (vector) => {
      const kind = vector.inputs.text("kind");
      const outcome = (await instance()).readItemBody({ kind, body: vector.inputs.bytes("body") });
      expect(outcome).toEqual("error" in vector ? { ok: false, code: vector.error } : { ok: true, kind, members: plain(vector.expected.object("members")) });
    });

    test("a typed text is made ready first, and what that leaves alone is refused", async () => {
      const crypto = await instance();
      const typed = ["Zoe\u0308", "and\tSam\rat", "home\u2029now"].join("\r\n").replace("home", "\u2028home");
      const ready = crypto.itemText(typed);
      expect(ready).toBe("Zo\u00eb\nand Sam\nat\n\nhome\nnow");
      expect(crypto.writeItemBody({ kind: "ask", members: { text: typed } })).toEqual({ ok: false, code: "malformed_item_body" });
      const written = crypto.writeItemBody({ kind: "ask", members: { text: ready } });
      if (!written.ok) {
        throw new Error(written.code);
      }
      expect(crypto.readItemBody({ kind: "ask", body: written.body })).toEqual({ ok: true, kind: "ask", members: { text: ready } });
      // A leading U+FEFF is a character of the text and not a byte order mark: nothing is taken out silently (rule 64).
      expect(crypto.itemText("\ufeffhi")).toBe("\ufeffhi");
      const marked = crypto.writeItemBody({ kind: "ask", members: { text: "\ufeffhi" } });
      expect(marked.ok && crypto.readItemBody({ kind: "ask", body: marked.body })).toEqual({ ok: true, kind: "ask", members: { text: "\ufeffhi" } });
      expect(crypto.itemText("a\u202eb")).toBe("a\u202eb");
      expect(crypto.writeItemBody({ kind: "ask", members: { text: "a\u202eb" } })).toEqual({ ok: false, code: "malformed_item_body" });
    });
  });
}
