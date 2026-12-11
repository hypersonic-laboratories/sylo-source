// Which computer this is, asked of the Sylo app through Chrome's native messaging: only an id is taken from an answer, and nothing the app does can
// hold the link's admission for long or end it.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it, vi } from "vitest";
import { computerOf, idIn, joinOf, MACHINE_HOST, machineOf, nameIn } from "../src/machine.ts";

const ID = encodeBase64url(new Uint8Array(16).fill(8));
const ACCOUNT = encodeBase64url(new Uint8Array(32).fill(1));

describe("machineOf", () => {
  it("asks the Sylo app's host for the account's id and returns the id it answers", async () => {
    const ask = vi.fn(async () => ({ v: 1, machine: ID }));
    expect(await machineOf(ACCOUNT, ask)).toBe(ID);
    expect(ask).toHaveBeenCalledWith(MACHINE_HOST, { v: 1, type: "machine", account: ACCOUNT });
    expect(MACHINE_HOST).toBe("im.sylo.machine");
  });

  it("returns none when there is no app or no host manifest: Chrome rejects", async () => {
    const ask = vi.fn(async () => {
      throw new Error("Specified native messaging host not found.");
    });
    expect(await machineOf(ACCOUNT, ask)).toBeUndefined();
  });

  it("returns none when the host is asked and says it has none", async () => {
    expect(await machineOf(ACCOUNT, async () => ({ v: 1, error: "unavailable" }))).toBeUndefined();
  });

  it("does not wait on a host that does not answer", async () => {
    vi.useFakeTimers();
    try {
      const pending = machineOf(ACCOUNT, () => new Promise(() => undefined), 3000);
      await vi.advanceTimersByTimeAsync(3000);
      expect(await pending).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("idIn", () => {
  it("takes an id from exactly the answer the app gives", () => {
    expect(idIn({ v: 1, machine: ID })).toBe(ID);
  });

  it("takes nothing else", () => {
    for (const answer of [
      undefined,
      null,
      "machine",
      [],
      {},
      { machine: ID },
      { v: 2, machine: ID },
      { v: 1, machine: 5 },
      { v: 1, machine: "" },
      { v: 1, machine: "has space" },
      { v: 1, machine: "x".repeat(65) },
      { v: 1, machine: ID, extra: true },
      { v: 1, error: "unavailable" },
    ]) {
      expect(idIn(answer)).toBeUndefined();
    }
  });
});

describe("computerOf", () => {
  it("asks the app for the computer's name and returns the one name it answers", async () => {
    const ask = vi.fn(async () => ({ v: 1, name: "Bison" }));
    expect(await computerOf(ask)).toBe("Bison");
    expect(ask).toHaveBeenCalledWith(MACHINE_HOST, { v: 1, type: "computer" });
  });

  it("takes none from any other answer, an error, or no app", async () => {
    for (const answer of [
      undefined,
      null,
      [],
      {},
      { v: 1, name: "" },
      { v: 1, name: "  " },
      { v: 1, name: 5 },
      { v: 2, name: "Bison" },
      { v: 1, name: "Bison", extra: 1 },
      { v: 1, error: "unavailable" },
      { v: 1, name: "a\nb" },
      { v: 1, name: "a\u202Eb" },
      { v: 1, name: "x".repeat(65) },
    ]) {
      expect(nameIn(answer)).toBeUndefined();
    }
    expect(await computerOf(async () => Promise.reject(new Error("Specified native messaging host not found.")))).toBeUndefined();
    expect(await computerOf(() => new Promise(() => undefined), 5)).toBeUndefined();
  });
});

describe("joinOf", () => {
  it("hands the app the code, and says whether the app is running", async () => {
    const ask = vi.fn(async () => ({ v: 1, app: "running" }));
    expect(await joinOf("K7MPQ9WX4J", ask)).toBe("running");
    expect(ask).toHaveBeenCalledWith(MACHINE_HOST, { v: 1, type: "join", code: "K7MPQ9WX4J" });
    expect(await joinOf("K7MPQ9WX4J", async () => ({ v: 1, app: "closed" }))).toBe("closed");
  });

  it("says none for any other answer, an error, a host that is not there or one that does not answer", async () => {
    for (const answer of [
      undefined,
      null,
      [],
      {},
      { v: 1, app: "yes" },
      { v: 1, app: "running", extra: 1 },
      { v: 2, app: "running" },
      { v: 1, error: "unavailable" },
    ]) {
      expect(await joinOf("K7MPQ9WX4J", async () => answer)).toBe("none");
    }
    expect(await joinOf("K7MPQ9WX4J", async () => Promise.reject(new Error("no host")))).toBe("none");
    // Chrome's own two errors for a host it will not start for this extension: nothing there to start
    expect(await joinOf("K7MPQ9WX4J", async () => Promise.reject(new Error("Specified native messaging host not found.")))).toBe("absent");
    // ...and one Chrome found but will not start for this extension: an app is there that has not named it
    expect(await joinOf("K7MPQ9WX4J", async () => Promise.reject(new Error("Access to the specified native messaging host is forbidden.")))).toBe("unnamed");
    expect(await joinOf("K7MPQ9WX4J", () => new Promise(() => undefined), 5)).toBe("none");
  });

  it("names the environment the extension pairs with, and hears that an app here is for another", async () => {
    const ask = vi.fn(async () => ({ v: 1, app: "elsewhere" }));
    expect(await joinOf("K7MPQ9WX4J", ask, 3000, "staging")).toBe("elsewhere");
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith(MACHINE_HOST, { v: 1, type: "join", code: "K7MPQ9WX4J", env: "staging" });
    expect(await joinOf("K7MPQ9WX4J", async () => ({ v: 1, app: "running" }), 3000, "staging")).toBe("running");
    // Without the extension saying one, an app can't say it is another's.
    expect(await joinOf("K7MPQ9WX4J", async () => ({ v: 1, app: "elsewhere" }))).toBe("elsewhere");
  });

  it("asks a host that does not know environments the way it always was asked", async () => {
    const asked: object[] = [];
    const older = async (_host: string, message: object) => {
      asked.push(message);
      return Object.keys(message).length === 3 ? { v: 1, app: "running" } : { v: 1, error: "unavailable" };
    };
    expect(await joinOf("K7MPQ9WX4J", older, 3000, "staging")).toBe("running");
    expect(asked).toEqual([
      { v: 1, type: "join", code: "K7MPQ9WX4J", env: "staging" },
      { v: 1, type: "join", code: "K7MPQ9WX4J" },
    ]);
    // A host that refuses both ways (the code is no code, or too many wait) is none, and is not asked a third time.
    const refuses = vi.fn(async () => ({ v: 1, error: "unavailable" }));
    expect(await joinOf("K7MPQ9WX4J", refuses, 3000, "staging")).toBe("none");
    expect(refuses).toHaveBeenCalledTimes(2);
  });
});
