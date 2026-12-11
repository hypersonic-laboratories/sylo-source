/**
 * What keeps a Remote thread's paint cheap, pinned in the source it lives in (the screen itself needs a device): the bar's live blur is off while a thread is open,
 * a thread's rows draw once before the first paint, the person's and the program's rows are light off the web, and the chrome around the list is not drawn again
 * for each block that lands.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const read = (name: string) => fs.readFileSync(filePathOf(new URL(`../${name}`, import.meta.url)), "utf8");
const code = (name: string) =>
  read(name)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

describe("the thread's paint", () => {
  it("says nothing is under the bar from the screen, which a switch does not remount, and in the new thread", () => {
    const screen = code("CodeScreen.tsx");
    expect(screen).toContain('from "@/nav/under-bar"');
    const at = screen.indexOf("export function CodeScreen");
    expect(screen.slice(at, at + 200)).toContain("useBarClaim(false)");
    // a claim made in the keyed thread is dropped and made again in each switch: the blur comes on for that frame
    expect(code("thread/ThreadView.tsx")).not.toContain("useBarClaim");
    const fresh = code("NewThread.tsx");
    expect(fresh).toContain('from "@/nav/under-bar"');
    const fromNew = fresh.indexOf("export function NewThread");
    expect(fresh.slice(fromNew, fromNew + 400)).toContain("useBarClaim(false)");
  });

  it("seeds the rows' store with the first build, so a row never reads an empty thread first", () => {
    const view = code("thread/ThreadView.tsx");
    expect(view).toMatch(/createThreadStore\(\[\.\.\.items\]\.reverse\(\)\.map\(chatItemOf\)/);
    expect(view).not.toMatch(/createThreadStore\(\[\]\)/);
  });

  it("draws the person's row light off the web, and keeps the chat's own row for the web and for words your Sylo sent", () => {
    const row = code("thread/Row.tsx");
    expect(row).toMatch(/Platform\.OS === "web" \|\| l\.item\.bySylo \?\s*\(?\s*<UserBubble item=\{l\.item\} thumbs \/>\s*\)?\s*: \(?\s*<OwnBubble/);
    expect(read("thread/OwnBubble.tsx")).not.toMatch(/features\/chat\/Messages"/);
  });

  it("makes a reply's words selectable on the web only, with a hold that offers Copy elsewhere", () => {
    const row = code("thread/Row.tsx");
    expect(row).toContain("words(false)");
    expect(row).toContain("words(true)");
    expect(row).toMatch(/Platform\.OS === "web"\) return <WebReply[\s\S]*<HoldBubble/);
    expect(row).toMatch(/function WebReply[\s\S]*<Holdable[\s\S]*words\(true\)/);
    expect(read("thread/Hold.tsx")).toContain("MessageMenu");
  });

  it("lets the words of a reply still arriving be selected in a session's thread, on both of its drawings, and freezes the words Select holds", () => {
    const words = fs.readFileSync(filePathOf(new URL("../../../fx/StreamingText.tsx", import.meta.url)), "utf8");
    expect(words).toContain("selectable={selectable && (selectWhileStreaming || !streaming)}");
    // the new thread's row, and the chat's own row a Remote thread is drawn with where the new thread is not on
    expect(code("thread/Row.tsx")).toContain("selectWhileStreaming={selectable}");
    const messages = fs.readFileSync(filePathOf(new URL("../../../features/chat/Messages.tsx", import.meta.url)), "utf8");
    expect(messages).toContain("selectWhileStreaming={!isChat}");
    const parts = fs.readFileSync(filePathOf(new URL("../../../features/chat/SyloParts.tsx", import.meta.url)), "utf8");
    expect(parts).toContain("selectWhileStreaming={selectWhileStreaming}");
    const select = fs.readFileSync(filePathOf(new URL("../../../features/chat/SelectableWords.tsx", import.meta.url)), "utf8");
    expect(select).toMatch(/export function FrozenWords[\s\S]*useState\(\(\) => text\)/);
    expect(code("thread/Row.tsx")).toContain("<FrozenWords text={plainText(row.text)} at={at} />");
    expect(messages).toContain("<FrozenWords text={plainText(body)} at={selectAt} />");
  });

  it("does not draw the composer, the sheets or the file host again for a block that lands", () => {
    expect(code("CodeComposer.tsx")).toContain("export const CodeComposer = memo(");
    expect(code("SessionSettings.tsx")).toContain("export const SessionSettingsButton = memo(");
    expect(code("TasksSheet.tsx")).toContain("export const SessionTasks = memo(");
    expect(code("FileHost.tsx")).toContain("export const FileHost = memo(");
    const view = code("thread/ThreadView.tsx");
    expect(view).toContain("toLatest={toLatest}");
    expect(view).not.toMatch(/toLatest=\{\(\) =>/);
    expect(view).toMatch(/shown=\{settingsShown\}/);
    // the header's control (the circle on a phone, the session rail's button on a wide window) and the wide window's panel are memoized
    expect(view).toMatch(/const tasksControl = useMemo\(/);
    expect(view).toMatch(/const openTasksPanel = useCallback\(/);
    // the composer's plane depends on a boolean of the rows, never the rows
    expect(view).toMatch(/\[thread\.refusal, thread\.phase, retrying, oldHost, draft\]/);
  });
});

describe("the thread's scroll indicator", () => {
  it("draws a reader who is up the thread from the list as they left it", () => {
    const view = code("thread/ThreadView.tsx");
    expect(view).toContain("holdNewest(leftAs.current, items,");
    expect(view).toMatch(/if \(!away\) \{/);
    expect(view).toMatch(/data=\{drawn\}/);
  });
});
