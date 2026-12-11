// What a browser's web grant says of watching the person's own Chrome (crypto objects spec, rules 116 and 287): only `ext.view` lets the browser's session
// key sign a view's offer, and a grant made before it says none.
import { describe, expect, it } from "vitest";
import { grantSaysView } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const BROWSER = new Uint8Array(65).fill(4);

describe("a web grant that says view", () => {
  it("is read from the signed intent: yes with `ext.view`, no for a grant made before it and for an intent that is no web grant", () => {
    const person = new TestPerson();
    const watching = person.grant(BROWSER, { view: true });
    const earlier = person.grant(BROWSER);
    expect(grantSaysView(person.crypto, watching.bytes)).toBe(true);
    expect(grantSaysView(person.crypto, earlier.bytes)).toBe(false);
    expect(grantSaysView(person.crypto, new Uint8Array([1, 2, 3]))).toBe(false);
  });
});
