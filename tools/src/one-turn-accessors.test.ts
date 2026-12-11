// Each chat runs its own turn, so nothing of the person's asks for "the" turn: the router hands every call to the chat it is about, and the object asks the chat
// it means. These checks keep the single-turn reads from coming back, and the single-turn flags from being set outside the one per-chat record.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string): string => readFileSync(`${ROOT}${path}`, "utf8");

const ROUTER = read("packages/loop/src/chats.ts");
const OBJECT = read("apps/edge/src/sylo.ts");

/** The body of the `Turns` router class: from its declaration to the end of the file's last class member before the `keyOf` helper. */
function routerBody(): string {
  const start = ROUTER.indexOf("export class Turns<C>");
  const end = ROUTER.indexOf("function keyOf(");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return ROUTER.slice(start, end);
}

describe("one turn per chat", () => {
  it("has no router accessor that answers for 'the' turn", () => {
    const body = routerBody();
    for (const name of ["current", "thread", "answering", "placing", "reading", "windowed"]) {
      expect(body, `Turns.${name}()`).not.toMatch(new RegExp(`^  ${name}\\(`, "mu"));
    }
  });

  it("is asked of the chat the object means, never of the router", () => {
    expect(OBJECT).not.toMatch(/#turns\.(?:current|thread|answering|placing|reading|windowed)\(\)/u);
  });

  it("keeps a turn running, quiet or asking only in the per-chat record", () => {
    expect(OBJECT).not.toMatch(/#isTurning\s*=[^=]/u);
    expect(OBJECT).not.toMatch(/#turnQuiet|#turnAsking/u);
    expect(OBJECT).toMatch(/readonly #turning = new Map</u);
  });

  it("has no line that tells a chat it waits for another", () => {
    expect(OBJECT + ROUTER + read("packages/loop/src/turns.ts")).not.toMatch(/Finishing something in another chat/u);
  });
});
