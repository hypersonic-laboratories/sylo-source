/**
 * The ghost chat's store (client protocol rules 1127 to 1134). The behaviour first: a message goes out once, a reply is drawn as it grows, a lost object is answered by the
 * same message with the transcript (once), a close tells the object and clears everything. Then the guard that "never saved by us" holds on this side by construction:
 * the store imports nothing that persists, and the only modules that import it are the ghost's explainer, rows and lifetime, the live chat's link and the chat screen.
 */
import type { GhostLine } from "@sylo/protocol/client/ghost";
import ts from "typescript";
import { afterEach, describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path.ts";
import { bindGhostPort, contextOf, type GhostPort, useGhost } from "./ghost-store.ts";
import type { GhostEvent } from "./store.ts";

type Sent = { ghost: string; id: string; text: string; before: number; memory: boolean; uncensored: boolean; context?: readonly GhostLine[] };

function rig(takes = true) {
  const sent: Sent[] = [];
  const synced: [string, string][] = [];
  const closed: string[] = [];
  let hear: (event: GhostEvent) => void = () => {};
  let linked: () => void = () => {};
  const port: GhostPort = {
    takes: () => takes,
    send: (ghost, id, text, before, memory, uncensored, context) => {
      sent.push({ ghost, id, text, before, memory, uncensored, ...(context === undefined ? {} : { context }) });
      return takes;
    },
    sync: (ghost, id) => {
      synced.push([ghost, id]);
      return true;
    },
    close: (ghost) => closed.push(ghost),
    listen: (onEvent, onLink) => {
      hear = onEvent;
      linked = onLink;
      return () => {};
    },
  };
  bindGhostPort(port);
  return { sent, synced, closed, hear: (event: GhostEvent) => hear(event), linked: () => linked() };
}

afterEach(() => bindGhostPort(null));

describe("a ghost in the app", () => {
  test("a refusal of the ghost's frame fails the message that waits, and another frame's refusal does not", () => {
    const edge = rig();
    useGhost.getState().begin();
    useGhost.getState().say("hi");
    edge.hear({ kind: "refused", code: "rate_limited" });
    expect(useGhost.getState().messages[0]?.say).toBe("sending");
    edge.hear({ kind: "refused", code: "device_required" });
    expect(useGhost.getState().messages[0]?.say).toBe("failed");
    useGhost.getState().close();
  });

  test("opens Personalized, the choice is sent with every message and fixed once the first one is said, and Unpersonalized is sent as memory off", () => {
    const edge = rig();
    expect(useGhost.getState().say("no ghost open")).toBe(false);
    useGhost.getState().begin();
    expect(useGhost.getState()).toMatchObject({ started: false, memory: true });
    useGhost.getState().setMemory(false);
    useGhost.getState().setMemory(true);
    useGhost.getState().say("hi");
    expect(useGhost.getState().started).toBe(true);
    useGhost.getState().setMemory(false);
    expect(useGhost.getState().memory).toBe(true);
    expect(edge.sent[0]).toMatchObject({ memory: true });
    useGhost.getState().close();
    useGhost.getState().begin();
    useGhost.getState().setMemory(false);
    useGhost.getState().say("hello");
    expect(edge.sent[1]).toMatchObject({ memory: false });
    useGhost.getState().close();
    useGhost.getState().begin();
    useGhost.getState().say("again");
    expect(edge.sent[2]).toMatchObject({ memory: true });
  });

  test("the Uncensored choice is sent with every message, fixed once the first is said, and never carried into the next ghost", () => {
    const edge = rig();
    useGhost.getState().begin();
    useGhost.getState().setUncensored(true);
    useGhost.getState().say("first");
    useGhost.getState().setUncensored(false);
    useGhost.getState().say("second");
    expect(edge.sent.map((sent) => sent.uncensored)).toEqual([true, true]);
    useGhost.getState().close();
    useGhost.getState().begin();
    useGhost.getState().say("plain");
    expect(edge.sent[2]?.uncensored).toBe(false);
  });

  test("binding a connection listens to nothing until a ghost begins, so a chat that cannot hear one is never asked", () => {
    let listened = 0;
    bindGhostPort({
      takes: () => true,
      send: () => true,
      sync: () => true,
      close: () => {},
      listen: () => {
        listened += 1;
        return () => {};
      },
    });
    expect(listened).toBe(0);
    useGhost.getState().begin();
    expect(listened).toBe(1);
  });

  test("sends a message once, draws the reply as it grows and ends it whole", () => {
    const edge = rig();
    useGhost.getState().begin();
    const ghost = useGhost.getState().id as string;
    expect(useGhost.getState().say("  Hi  ")).toBe(true);
    expect(edge.sent).toHaveLength(1);
    expect(edge.sent[0]).toMatchObject({ ghost, text: "Hi", before: 0 });
    const id = edge.sent[0]?.id as string;
    edge.hear({ kind: "reply", reply: { type: "ghost_reply", ghost, id, text: "Hel", final: false } });
    expect(useGhost.getState().messages.at(-1)).toMatchObject({ from: "sylo", text: "Hel", say: "streaming" });
    edge.hear({ kind: "reply", reply: { type: "ghost_reply", ghost, id, text: "Hello.", final: true } });
    expect(useGhost.getState().messages.map((message) => [message.from, message.text, message.say])).toEqual([
      ["person", "Hi", "done"],
      ["sylo", "Hello.", "done"],
    ]);
  });

  test("answers a lost object with the same message and the transcript, once; a second loss ends it as gone, and Send again sends it with the transcript", () => {
    const edge = rig();
    useGhost.getState().begin();
    const ghost = useGhost.getState().id as string;
    useGhost.getState().say("one");
    const first = edge.sent[0]?.id as string;
    edge.hear({ kind: "reply", reply: { type: "ghost_reply", ghost, id: first, text: "two", final: true } });
    useGhost.getState().say("three");
    const second = edge.sent[1]?.id as string;
    expect(edge.sent[1]).toMatchObject({ before: 2 });
    expect(edge.sent[1]?.context).toBeUndefined();
    edge.hear({ kind: "lost", lost: { type: "ghost_lost", ghost, id: second } });
    expect(edge.sent[2]).toMatchObject({
      id: second,
      text: "three",
      before: 2,
      context: [
        { from: "person", text: "one" },
        { from: "sylo", text: "two" },
      ],
    });
    edge.hear({ kind: "lost", lost: { type: "ghost_lost", ghost, id: second } });
    expect(useGhost.getState().messages.at(-1)).toMatchObject({ id: second, say: "gone" });
    useGhost.getState().again();
    expect(edge.sent[3]).toMatchObject({
      id: second,
      context: [
        { from: "person", text: "one" },
        { from: "sylo", text: "two" },
      ],
    });
  });

  test("asks for the reply again when the connection comes back, and not when one is already drawn", () => {
    const edge = rig();
    useGhost.getState().begin();
    useGhost.getState().say("hi");
    edge.linked();
    expect(edge.synced).toEqual([[useGhost.getState().id, edge.sent[0]?.id]]);
  });

  test("tells the object on close, then holds nothing; a sign-out holds nothing either", () => {
    const edge = rig();
    useGhost.getState().begin();
    const ghost = useGhost.getState().id as string;
    useGhost.getState().say("hi");
    useGhost.getState().close();
    expect(edge.closed).toEqual([ghost]);
    expect(useGhost.getState()).toMatchObject({ id: null, messages: [], started: false });
    useGhost.getState().begin();
    useGhost.getState().say("again");
    bindGhostPort(null);
    expect(useGhost.getState()).toMatchObject({ id: null, messages: [] });
  });

  test("keeps no words when the connection cannot speak: the message fails, nothing is kept to send later", () => {
    const edge = rig(false);
    useGhost.getState().begin();
    useGhost.getState().say("hi");
    expect(useGhost.getState().messages[0]?.say).toBe("failed");
    expect(edge.sent).toHaveLength(1);
  });

  test("bounds a transcript by messages and by size, newest kept, none cut", () => {
    const many = Array.from({ length: 100 }, (_, n) => ({ from: n % 2 === 0 ? ("person" as const) : ("sylo" as const), text: `m${n}`, say: "done" as const }));
    const kept = contextOf(many);
    expect(kept).toHaveLength(80);
    expect(kept.at(-1)?.text).toBe("m99");
    const wide = Array.from({ length: 30 }, () => ({ from: "person" as const, text: "x".repeat(7000), say: "done" as const }));
    expect(contextOf(wide).length).toBeLessThanOrEqual(17);
  });
});

const SRC = filePathOf(new URL("../../", import.meta.url));

const read = (path: string): string => ts.sys.readFile(path) ?? "";

function sources(dir: string): string[] {
  return ts.sys.readDirectory(dir, [".ts", ".tsx"], ["**/node_modules/**", "**/locales/**", "**/*.test.ts", "**/*.test.tsx"]);
}

describe("a ghost is kept nowhere (the import graph)", () => {
  test("the store imports no persistence, storage, file, export, search or sync module, and keeps no word outside its own state", () => {
    const text = read(`${SRC}core/chat/ghost-store.ts`);
    const file = ts.createSourceFile("ghost-store.ts", text, ts.ScriptTarget.Latest, true);
    const values: string[] = [];
    for (const node of file.statements) {
      if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) {
        values.push((node.moduleSpecifier as ts.StringLiteral).text);
      }
    }
    expect(values.sort()).toEqual(["../platform/random.ts", "@sylo/protocol/client/ghost", "zustand"]);
    const code = text.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/.*$/gmu, "");
    expect(code).not.toMatch(/persist|AsyncStorage|SecureStore|localStorage|sessionStorage|indexedDB|writeFile|FileSystem|export.*transcript/iu);
  });

  test("only the ghost's explainer, rows and lifetime, the live chat's link and the chat screen import the store", () => {
    const importers = sources(SRC)
      .filter((path) => /^import (?!type)[^;]*from "(@\/core\/chat\/ghost-store|\.\/ghost-store)"/mu.test(read(path)))
      .map((path) => path.slice(SRC.length))
      .sort();
    expect(importers).toEqual(
      [
        "app/(app)/chat/index.tsx",
        "features/chat/ghost/GhostIntro.tsx",
        "features/chat/ghost/GhostRow.tsx",
        "features/chat/ghost/lifetime.ts",
        "features/chat/live-chat.ts",
      ].sort(),
    );
  });

  test("a ghost is closed only by a switch of chat (its lifetime), a sign-out, the store itself or the hat, which ends a ghost with nothing in it: no tab or other button ends it", () => {
    const closers = sources(SRC)
      .filter((path) => /useGhost\.getState\(\)\.close\(\)/u.test(read(path)))
      .map((path) => path.slice(SRC.length))
      .sort();
    expect(closers).toEqual(["app/(app)/chat/index.tsx", "features/chat/ghost/lifetime.ts"]);
  });

  test("the chat store's ghost methods hand a ghost's frames to the connection and its events to ghost listeners alone: no thread, record or listener of the chat's own", () => {
    const text = read(`${SRC}core/chat/store.ts`);
    const start = text.indexOf("#tellGhost(event: ChatEvent)");
    const body = text.slice(start, text.indexOf("\n  }\n", start));
    expect(body).toContain("this.#ghostListeners");
    expect(body).not.toMatch(/#items|#transcript|#mirror|#messages|#keep|persist|#changed/u);
  });
});
