/**
 * Remote is one switch for a whole computer, set on that computer. Nothing in the app says "Not turned on", sends the person to a folder setting that
 * does not exist, or leaves the header's computer unchoosable when more than one is on.
 */
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readdirSync(path: string, options: { recursive: true }): string[];
  readFileSync(path: string, encoding: "utf8"): string;
};
const here = filePathOf(new URL(".", import.meta.url));
const src = filePathOf(new URL("../../", import.meta.url));
const read = (name: string) => fs.readFileSync(`${here}${name}`, "utf8");

describe("the words of an off computer", () => {
  it("leave no sentence in the app that sends the person to a per-folder setting", () => {
    const old = [/Not turned on/, /Turn on Coding sessions for/, /No folders yet\. Start Claude Code/, /choose a project folder in Sylo/];
    const offenders: string[] = [];
    for (const file of fs.readdirSync(src, { recursive: true })) {
      if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) continue;
      const text = fs.readFileSync(`${src}${file}`, "utf8");
      for (const pattern of old) if (pattern.test(text)) offenders.push(`${file}: ${pattern}`);
    }
    expect(offenders).toEqual([]);
  });
});

describe("the computer choice in the header", () => {
  const thread = read("NewThread.tsx");

  it("opens from the header's line only when more than one computer is on, and sets the computer", () => {
    expect(thread).toMatch(/host && online\.length > 1 \? \{ onPill: \(\) => setHostsOpen\(true\)/);
    expect(thread).toContain("starting.set(chooseFromHeader(starting, host?.id, id))");
    // Remote's header: the name is a button only when it is given a press, and without a second computer it is only words
    const header = read("CodeHeader.tsx");
    expect(header).toMatch(/\{onPill \? \(\s*<PressableScale/);
    expect(header).toContain("<View style={styles.words}>{words}</View>");
  });

  it("gives the picker the computers that are off, and an off computer starts nothing", () => {
    expect(thread).toContain("off={off}");
    expect(thread).toMatch(/if \(!host \|\| off\.has\(host\.id\)\) return undefined/);
    expect(thread).not.toContain("disabled:");
  });
});

describe("the folder picker's typed folder", () => {
  const tools = read("ComposerTools.tsx");

  it("is offered only for a computer that has Remote on, and names its computer when more than one is on", () => {
    // the off computer's section returns before the one that carries `type`
    expect(tools).toMatch(/if \(off\.has\(h\.id\)\) return \{ key: h\.id, title: h\.label, rows: \[\], none: codeOffWords\(h\.label\) \};/);
    expect(tools).toContain("typedFolder(typed, many ? h.label : undefined)");
  });
});

describe("a notice under the chat's header", () => {
  it("starts below the header's measured foot, never at a fixed offset the computer's line outgrows", () => {
    const thread = read("thread/ThreadView.tsx");
    expect(thread).toMatch(/paddingTop: chrome\.headerH \}\]\}>\s*<Notice\s+icon=\{icons\.computer\}\s+title=\{words\.title\}/);
  });

  it("carries this Mac's own switch only when the off computer is this Mac", () => {
    const banners = read("Banners.tsx");
    expect(banners).toContain("HANDS_HERE && host !== undefined && isThisMac(state, host)");
    expect(banners).toContain('readiness.kind === "remote_off" && here ? <CodeSwitchHere /> : undefined');
  });
});
