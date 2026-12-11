import ts from "typescript";
import { afterEach, describe, expect, test } from "vitest";
import { bindGhostPort, type GhostPort, useGhost } from "@/core/chat/ghost-store";
import { filePathOf } from "../../../../test-support/file-path";
import { hatAction } from "./hat";

const port: GhostPort = { takes: () => true, send: () => true, sync: () => true, close: () => {}, listen: () => () => {} };
afterEach(() => bindGhostPort(null));

describe("the temporary chat's hat", () => {
  test("opens a temporary chat where one is offered", () => {
    expect(hatAction({ offered: true, open: false, started: false })).toBe("begin");
    expect(hatAction({ offered: false, open: false, started: false })).toBeUndefined();
  });

  test("closes one that has no message yet, even though it is no longer 'offered'", () => {
    expect(hatAction({ offered: false, open: true, started: false })).toBe("end");
  });

  test("is fixed once the first message is said", () => {
    expect(hatAction({ offered: false, open: true, started: true })).toBeUndefined();
  });

  test("tapping it twice before a send leaves no temporary chat", () => {
    bindGhostPort(port);
    useGhost.getState().begin();
    expect(hatAction({ offered: false, open: useGhost.getState().id !== null, started: useGhost.getState().started })).toBe("end");
    useGhost.getState().close();
    expect(useGhost.getState().id).toBeNull();
    expect(hatAction({ offered: true, open: false, started: false })).toBe("begin");
  });

  test("the chat screen hands the header the hat's action, not an offer that ends once it is open", () => {
    const screen = ts.sys.readFile(filePathOf(new URL("../../../app/(app)/chat/index.tsx", import.meta.url))) ?? "";
    expect(screen).toContain("onGhost={hat === undefined ? undefined : onHat}");
    expect(screen).not.toContain("onGhost={ghostOffered ?");
  });
});
