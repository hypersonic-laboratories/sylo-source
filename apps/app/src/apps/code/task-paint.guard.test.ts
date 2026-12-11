/**
 * A task page opened again paints its rows in its first frame, at the heights they had (on an Android release build a reopened task was blank for about 450 ms
 * before its rows showed). The page's lines are in memory in that frame (./useTaskLines.ts `primeTask`); what held the frame was the list: it had no height for any row,
 * drew them at its guess, measured them and drew them again, and the chat's transcript stays clear until no row has changed size for a beat. These guard the wiring that
 * gives the list every height (./task-sizes.ts), so reverting any of it brings the blank page back:
 *
 *   - a row drawn in the list says how tall it is (with the gap above it, which is what the list measures);
 *   - the list is told the heights by the task's own shelf first (a task's rows are keyed by line number, and the brief of every task is `e0-0`, so the chat's one
 *     shared map of measured heights is not a place a task's heights may live), then by the chat's map for rows measured off screen;
 *   - the shelf is a task at a window width and a text size, and is let go with the task's lines;
 *   - the heights are a hint for the first frame only (Legend List trusts a fixed size: it neither measures that row nor reads its layout, so a row that grows, or a text
 *     size that changes, would keep the old height): they are let go once the list is shown, and the list then measures every row. The behaviour is held in a real browser
 *     (./task-hints.render.test.ts); these hold that the page and the transcript are wired to it.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const here = filePathOf(new URL("./", import.meta.url));
const read = (path: string) => fs.readFileSync(`${here}${path}`, "utf8");
const transcript = read("TaskTranscript.tsx");
const hints = read("useRowHints.ts");
const chat = (path: string) => fs.readFileSync(`${here}../../features/chat/${path}`, "utf8");
const lines = read("useTaskLines.ts");
const kept = read("task-kept.ts");

describe("a task page opened again", () => {
  it("has each drawn row note its height, gap included, under the key the list gives it", () => {
    expect(transcript).toMatch(/onLayout=\{[^}]*noteTaskRow\(shelf, rowKey\(item, first \? 0 : 1\), e\.nativeEvent\.layout\.height \+ above\)/);
    expect(transcript).toMatch(/<Row item=\{item\} prev=\{items\[index - 1\]\} first=\{index === 0\} shelf=\{shelf\} \/>/);
  });

  it("gives the list the heights the task's shelf holds before the chat's map of rows measured off screen", () => {
    expect(transcript).toMatch(/hint\(rowKey\(item, index\)\) \?\? knownRowSize\(item, index\)/);
    expect(transcript).toMatch(/knownSize=\{knownSize\}/);
    expect(transcript).not.toMatch(/knownSize=\{knownRowSize\}/);
  });

  it("keeps a shelf for the task at the window's width and text size, on a phone and not on the web, whose list measures a row before it paints it", () => {
    expect(transcript).toMatch(
      /const \{ width \} = useWindowDimensions\(\);\s+const fontScale = useFontScale\(\);\s+const shelf = Platform\.OS === "web" \? undefined : shelfOf\(thread, width, fontScale\);/,
    );
    expect(transcript).toMatch(/keptSizesOf\(\s*shelf,\s*width,\s*fontScale,/);
  });

  it("gives the heights as a hint for the first frame only: until the list is shown, on the shelf the page opened on", () => {
    expect(transcript).toMatch(/const \{ hint, onShown \} = useRowHints\(shelf\);/);
    expect(transcript).toMatch(/onShown=\{onShown\}/);
    expect(hints).toMatch(/const hinting = shelf !== undefined && shelf === openedOn && !shown;/);
    expect(hints).toMatch(/\(key: string\) => \(hinting \? knownTaskRow\(shelf, key\) : undefined\)/);
    expect(hints).toMatch(/const onShown = useCallback\(\(\) => setShown\(true\), \[\]\);/);
  });

  it("has the transcript say when it is shown, and measure the rows again when the hints are let go", () => {
    const list = chat("Transcript.tsx");
    expect(list).toMatch(/if \(listShown\) onShown\?\.\(\);/);
    expect(list).toMatch(/useRemeasureOnHintsGone\(innerRef, knownSize\);/);
    expect(chat("useRemeasureOnHintsGone.ts")).toMatch(/list\.current\?\.clearCaches\?\.\(\{ mode: "sizes" \}\);/);
  });

  it("hands the heights to the device with the task's lines, and the kept copy puts them on the shelf when the task is picked", () => {
    expect(transcript).toMatch(/keepSizes\(session, task, sizes\)/);
    expect(transcript).toMatch(/useEffect\(\(\) => \(\) => keep\.current\(\), \[\]\)/);
    expect(lines).toMatch(/seedTaskRows\(threadOf\(session\.key, task\), kept\.sizes\)/);
    expect(kept).toMatch(/\.\.\.\(held\.sizes === undefined \? \{\} : \{ sizes: held\.sizes \}\)/);
  });

  it("lets the heights go with the task's lines", () => {
    expect(lines).toMatch(/forgetTaskSizes\(\)/);
  });
});
