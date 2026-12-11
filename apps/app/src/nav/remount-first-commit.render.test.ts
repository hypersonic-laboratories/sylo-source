// A root mounted again (Android bringing the task back, nav/resume-place.ts) draws the composer and the bones in its first commit, and the transcript's rows
// and the other tabs after it, in a transition: the first commit is rendered here with the real hook the chat screen and the tabs use, and the screen's wiring of it
// is read from its source.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { resumePlace } from "./resume-place.ts";
import { useLateOnReturn } from "./use-late-on-return.ts";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string | URL, encoding: "utf8"): string };
const code = (relative: string) => fs.readFileSync(new URL(relative, import.meta.url), "utf8");

/** What a screen draws in its first commit: the rows only when the hook says now. */
function Screen() {
  const rowsNow = useLateOnReturn();
  return createElement(
    "main",
    null,
    createElement("input", { name: "composer" }),
    rowsNow ? createElement("p", { className: "row" }, "a row") : createElement("i", { className: "bones" }),
  );
}
const firstCommit = () => renderToStaticMarkup(createElement(Screen));

describe("a root mounted again commits the composer before the transcript", () => {
  it("draws the composer and the bones, and no row, in the first commit after the root mounts again", () => {
    resumePlace.mounted();
    expect(firstCommit()).toBe('<main><input name="composer"/><p class="row">a row</p></main>');
    resumePlace.mounted();
    expect(resumePlace.isAgain()).toBe(true);
    expect(firstCommit()).toBe('<main><input name="composer"/><i class="bones"></i></main>');
  });

  it("draws the rows at once once the router has settled on a place under the tabs, and on a launch", () => {
    resumePlace.keep(["(app)", "chat"], "/chat");
    expect(resumePlace.isAgain()).toBe(false);
    expect(firstCommit()).toContain('class="row"');
  });

  it("marks the composer once per mount, in milliseconds since the root mounted", () => {
    resumePlace.mounted();
    const first = resumePlace.sinceMount(Date.now() + 5);
    expect(first).toBeGreaterThanOrEqual(5);
    expect(resumePlace.sinceMount()).toBeUndefined();
  });

  it("is how the chat screen and the tabs draw: rows and the empty body held back, the composer never", () => {
    const chat = code("../app/(app)/chat/index.tsx");
    expect(chat).toContain("const rowsNow = useLateOnReturn();");
    expect(chat).toContain("items={rowsNow ? items : NO_ROWS}");
    expect(chat).toContain("empty={rowsNow ? empty : <ChatBones />}");
    expect(chat).toContain("composer={composer}");
    expect(chat).toContain('appLog.record("composer.mounted", { ms });');
    expect(code("./use-late-on-return.ts")).toContain("startTransition(() => setWaiting(false));");
    expect(code("./TabScreens.tsx")).toContain("const visited = shown && (!ahead || later);");
  });
});
