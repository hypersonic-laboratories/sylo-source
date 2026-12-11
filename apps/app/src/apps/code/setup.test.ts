import { beforeEach, describe, expect, it, vi } from "vitest";

import { QUIET_MS, setup, useSetup } from "./setup";
import type { CodeSource, SetupPort, SetupState } from "./source";

const sourceOf = (port: Partial<SetupPort>): CodeSource =>
  ({
    setup: {
      status: async () => "ready",
      enable: async () => "ready",
      disable: async () => true,
      signIn: async () => true,
      ...port,
    },
  }) as unknown as CodeSource;

beforeEach(() => {
  useSetup.getState().clear();
  setup.forget();
});

describe("what turning Remote on does on a Mac", () => {
  it("sets every Mac up when Remote is turned on, each saying how it stands", async () => {
    const enable = vi.fn(async (id: string): Promise<SetupState> => (id === "h2" ? "signed_out" : "ready"));
    await setup.enable(sourceOf({ enable }), ["h1", "h2"]);
    expect(useSetup.getState().standing).toEqual({ h1: "ready", h2: "signed_out" });
  });

  it("leaves a Mac it already knows alone, and a Mac that could not be asked unknown", async () => {
    const enable = vi.fn(async (): Promise<SetupState | undefined> => undefined);
    useSetup.getState().set("known", "ready");
    await setup.enable(sourceOf({ enable }), ["known", "unreachable"]);
    expect(enable).toHaveBeenCalledTimes(1);
    expect(useSetup.getState().standing).toEqual({ known: "ready", unreachable: "unknown" });
  });

  it("takes it away from every Mac when Remote is turned off", async () => {
    const disable = vi.fn(async () => true);
    useSetup.getState().set("h1", "ready");
    await setup.disable(sourceOf({ disable }), ["h1", "h2"]);
    expect(disable.mock.calls).toEqual([["h1"], ["h2"]]);
    expect(useSetup.getState().standing).toEqual({});
  });

  it("opens the sign-in on the Mac for a signed-out one, then looks at how it stands", async () => {
    const calls: string[] = [];
    let signedIn = false;
    const source = sourceOf({
      signIn: async () => {
        calls.push("sign_in");
        signedIn = true;
        return true;
      },
      enable: async () => {
        calls.push("enable");
        return signedIn ? "ready" : "signed_out";
      },
    });
    useSetup.getState().set("h1", "signed_out");
    await setup.fix(source, "h1", "sign_in");
    expect(calls).toEqual(["sign_in", "enable"]);
    expect(useSetup.getState().standing.h1).toBe("ready");
  });

  it("a Mac whose Claude Code can't run yet is looked at again from its banner, and never has a sign-in opened for it", async () => {
    const calls: string[] = [];
    const source = sourceOf({
      signIn: async () => {
        calls.push("sign_in");
        return true;
      },
      enable: async () => {
        calls.push("enable");
        return "ready";
      },
    });
    useSetup.getState().set("h1", "signed_out");
    await setup.fix(source, "h1", "look_again");
    expect(calls).toEqual(["enable"]);
    expect(useSetup.getState().standing.h1).toBe("ready");
  });

  it("looks at a Mac without saying it is busy, so a note on screen does not flicker", async () => {
    useSetup.getState().set("h1", "signed_out");
    const seen: string[] = [];
    const off = useSetup.subscribe((s) => seen.push(s.standing.h1 ?? ""));
    await setup.look(sourceOf({ status: async () => "signed_out" }), ["h1"]);
    off();
    expect(seen).not.toContain("busy");
  });

  it("does nothing for a source with no setup", async () => {
    await setup.enable({} as CodeSource, ["h1"]);
    expect(useSetup.getState().standing).toEqual({});
  });
});

describe("a Mac is asked how it is set up only when something changed", () => {
  const status = vi.fn(async (): Promise<SetupState> => "not_found");
  const enable = vi.fn(async (): Promise<SetupState> => "ready");
  const source = () => sourceOf({ status, enable });
  beforeEach(() => {
    status.mockClear();
    enable.mockClear();
  });

  it("looks once when a Mac comes online, and sends no setup while the screen sits quiet", async () => {
    const src = source();
    let now = 1_000_000;
    await setup.arrive(src, ["h1"], now);
    // the same Macs again on every change of the list, for ten minutes: nothing is asked
    for (let i = 0; i < 75; i++) {
      now += 8_000;
      await setup.arrive(src, ["h1"], now);
    }
    expect(status).toHaveBeenCalledTimes(1);
    expect(enable).not.toHaveBeenCalled();
  });

  it("never sets up on its own: opening sessions, a reconnect or the screen shown again sends no setup", async () => {
    const src = source();
    await setup.arrive(src, ["h1"], 0);
    setup.shown();
    await setup.arrive(src, ["h1"], 10);
    await setup.arrive(src, [], 20);
    await setup.arrive(src, ["h1"], 30);
    expect(enable).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledTimes(1);
  });

  it("looks again when a Mac comes back after a minute, and when the screen is shown again after a minute", async () => {
    const src = source();
    await setup.arrive(src, ["h1"], 0);
    await setup.arrive(src, [], 1);
    await setup.arrive(src, ["h1", "h2"], QUIET_MS + 1);
    expect(status.mock.calls).toEqual([["h1"], ["h1"], ["h2"]]);
    setup.shown();
    await setup.arrive(src, ["h1", "h2"], 2 * QUIET_MS + 2);
    expect(status).toHaveBeenCalledTimes(5);
  });

  it("sets up only straight after the person turned Remote on, once", async () => {
    const src = source();
    setup.turnedOn();
    await setup.arrive(src, ["h1", "h2"], 0);
    expect(enable.mock.calls).toEqual([["h1"], ["h2"]]);
    await setup.arrive(src, ["h1", "h2", "h3"], 1);
    expect(enable).toHaveBeenCalledTimes(2);
    expect(status).toHaveBeenCalledTimes(1);
  });
});
