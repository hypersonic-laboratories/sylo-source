// A switch is a state change; the address follows once the thread is drawn and only for the last session opened.
import { beforeEach, describe, expect, it, vi } from "vitest";

const setParams = vi.fn();
const push = vi.fn();
const pushState = vi.fn();
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));
vi.stubGlobal("window", {
  history: { pushState: (...a: unknown[]) => pushState(...a), state: null },
  location: { href: "http://localhost/code/a", pathname: "/code/a", search: "" },
});
vi.mock("expo-router", () => ({ router: { setParams: (p: unknown) => setParams(p), push: (p: unknown) => push(p), replace: () => undefined } }));

import { isEcho, noteAddress, noteShown, openPrevious, resetSessions, takeEcho, useSessions } from "./sessions";

beforeEach(() => {
  setParams.mockClear();
  push.mockClear();
  resetSessions();
});

describe("opening a session", () => {
  it("sets the state at once and the address once the thread is drawn, for the last one only", async () => {
    useSessions.getState().open("a");
    useSessions.getState().open("b");
    expect(useSessions.getState().openKey).toBe("b");
    expect(setParams).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(setParams).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(setParams).toHaveBeenCalledWith({ id: "b" });
  });

  it("pushes a history entry for a switch away from a session in the address, and no screen: the address moves by setParams alone", async () => {
    pushState.mockClear();
    noteAddress("a");
    useSessions.getState().open("b");
    await vi.waitFor(() => expect(setParams).toHaveBeenCalledWith({ id: "b" }), { timeout: 2000 });
    expect(pushState).toHaveBeenCalledTimes(1);
    // the entry is at the new session's own address, so a router that does not write it still leaves the address naming what is shown
    expect(pushState.mock.calls[0]?.[2]).toBe("/code/b");
    expect(push).not.toHaveBeenCalled();
  });

  it("walks back from the second session to the first when the first was on show without being opened (the phone's back key)", () => {
    noteShown("a");
    useSessions.getState().open("b");
    expect(openPrevious()).toBe(true);
    expect(useSessions.getState().openKey).toBe("a");
    expect(openPrevious()).toBe(false);
  });

  it("walks A to B to C back to A in the order visited, and leaves from A", () => {
    noteShown("a");
    for (const key of ["b", "c"]) useSessions.getState().open(key);
    expect(openPrevious()).toBe(true);
    expect(useSessions.getState().openKey).toBe("b");
    expect(openPrevious()).toBe(true);
    expect(useSessions.getState().openKey).toBe("a");
    expect(openPrevious()).toBe(false);
  });

  it("walks A to B to C to B to A as four entries and the one screen", async () => {
    pushState.mockClear();
    noteAddress("a");
    for (const key of ["b", "c", "b", "a"]) {
      useSessions.getState().open(key);
      await vi.waitFor(() => expect(setParams).toHaveBeenLastCalledWith({ id: key }), { timeout: 2000 });
      noteAddress(key);
    }
    expect(pushState).toHaveBeenCalledTimes(4);
    expect(push).not.toHaveBeenCalled();
  });

  it("takes the address a Back moved to as the one it is on: the next session opened gets an entry of its own, not a fill-in", async () => {
    pushState.mockClear();
    useSessions.getState().showFromHistory("a");
    useSessions.getState().open("b");
    await vi.waitFor(() => expect(setParams).toHaveBeenCalledWith({ id: "b" }), { timeout: 2000 });
    expect(pushState).toHaveBeenCalledTimes(1);
  });

  it("fills the empty address in without an entry, so Back from the first session leaves the app", async () => {
    pushState.mockClear();
    useSessions.getState().open("a");
    await vi.waitFor(() => expect(setParams).toHaveBeenCalledWith({ id: "a" }), { timeout: 2000 });
    expect(pushState).not.toHaveBeenCalled();
  });

  it("knows its own address when the router echoes it, once, and a link to it later is the person's", async () => {
    useSessions.getState().open("a");
    await vi.waitFor(() => expect(setParams).toHaveBeenCalled(), { timeout: 2000 });
    expect(isEcho("a")).toBe(true);
    expect(isEcho("z")).toBe(false);
    expect(takeEcho("a")).toBe(true);
    expect(takeEcho("a")).toBe(false);
  });
});

describe("the address that follows", () => {
  it("is not asked for by a session that is no longer the open one", async () => {
    useSessions.getState().open("a");
    // the person's own navigation moved the state on before the address followed
    useSessions.setState({ openKey: "z" });
    await new Promise((r) => setTimeout(r, 500));
    expect(setParams).not.toHaveBeenCalled();
    expect(isEcho("a")).toBe(false);
  });

  it("does not move in the frames of the switch", async () => {
    useSessions.getState().open("a");
    await new Promise((r) => setTimeout(r, 100));
    expect(setParams).not.toHaveBeenCalled();
  });
});
