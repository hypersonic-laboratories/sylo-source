// The first screen everyone sees is held as it is: the sign-in screen, its email plate, its steps, its route, its heading and the tap
// counter the app's hidden entries use. A change to any of them is a change to what a person sees on the first screen, and moves its digest
// here in the same commit, with the reason in that commit.
import { describe, expect, it } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const { createHash } = node.getBuiltinModule("node:crypto") as {
  createHash(algorithm: "sha256"): { update(text: string): { digest(encoding: "hex"): string } };
};

/** The code alone, however it is laid out: no comments, one space for any run of white space. */
const flat = (text: string): string =>
  text
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "")
    .replace(/\s+/g, " ")
    .trim();
const digest = (path: string): string =>
  createHash("sha256")
    .update(flat(fs.readFileSync(new URL(path, import.meta.url), "utf8")))
    .digest("hex");

const FIRST_SCREEN: Readonly<Record<string, string>> = {
  "./SignIn.tsx": "980721cdfd03b26676998197c35110e809d400438a96160ae5a2f16caa7121a1",
  "./EmailPlate.tsx": "c013260a501078cc10603cf6cdee89176332d26e1135a6e59e08572e20d6898d",
  "./flow.ts": "c859177158cc674eeae5aadcd6967a9685bb6d871d10e7412f38b3cda9abef96",
  "./focus.ts": "b692236628a27db7d6992619305eb6b0a2e87ee986e5b8521b0da3285fbe4a0a",
  "../../../screens/(onboarding)/sign-in.tsx": "f4bfe9d8099dbd5795c51914d18517085c1b19eee351cf2525b28b15b33e1ba8",
  "../../../ui/BrandHeading.tsx": "e5a2aed4b3c1dc7fbf2ae035b942644cfab52904e37a83925fde182ce5b932b1",
  "../../../core/diagnostics/taps.ts": "8d88fdc7964b849a20689953828e9384735917da189a671bf24483776b8d90c0",
};

describe("the first screen", () => {
  it("is drawn from the same code", () => {
    expect(Object.fromEntries(Object.keys(FIRST_SCREEN).map((path) => [path, digest(path)]))).toEqual(FIRST_SCREEN);
  });
});
