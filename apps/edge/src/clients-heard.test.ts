// When a client connection counts as gone: nothing heard on it, no frame and no keepalive the runtime answered, for 75 s.
import { describe, expect, it } from "vitest";
import { CLIENT_SILENT_MS, ClientsHeard } from "./clients-heard.ts";

const AT = 1_800_000_000_000;
const socket = (): WebSocket => ({}) as WebSocket;

describe("a client connection's silence", () => {
  // Breaks if a keepalive the runtime answered alone stops counting as heard: a healthy idle phone would be let go of.
  it("is broken by a keepalive the runtime answered, and runs from the last one", () => {
    const one = socket();
    let answered: Date | null = new Date(AT);
    const heard = new ClientsHeard(() => answered);
    expect(heard.silent(one, AT + 30_000)).toBe(false);
    expect(heard.silent(one, AT + 74_000)).toBe(false);
    expect(heard.silent(one, AT + 76_000)).toBe(true);
    answered = new Date(AT + 60_000);
    expect(heard.silent(one, AT + 76_000)).toBe(false);
  });

  it("is broken by a frame, whatever the keepalive's time", () => {
    const one = socket();
    const heard = new ClientsHeard(() => new Date(AT));
    heard.heard(one, AT + 50_000);
    expect(heard.silent(one, AT + 100_000)).toBe(false);
    expect(heard.silent(one, AT + 50_000 + CLIENT_SILENT_MS)).toBe(true);
  });

  it("gives a connection with no time yet (the object woke from hibernation) the benefit of the doubt from then", () => {
    const one = socket();
    const heard = new ClientsHeard(() => null);
    expect(heard.silent(one, AT)).toBe(false);
    expect(heard.silent(one, AT + 74_000)).toBe(false);
    expect(heard.silent(one, AT + 76_000)).toBe(true);
  });

  it("is each connection's own", () => {
    const quiet = socket();
    const talking = socket();
    const heard = new ClientsHeard(() => null);
    heard.heard(quiet, AT);
    heard.heard(talking, AT + 70_000);
    expect(heard.silent(quiet, AT + 80_000)).toBe(true);
    expect(heard.silent(talking, AT + 80_000)).toBe(false);
  });

  it("says when it turns silent, and whether it was heard after a time, from frames and answered keepalives alike", () => {
    const one = socket();
    let answered: Date | null = new Date(AT);
    const heard = new ClientsHeard(() => answered);
    expect(heard.silentAt(one, AT + 10_000)).toBe(AT + CLIENT_SILENT_MS);
    expect(heard.heardAfter(one, AT + 5_000)).toBe(false);
    answered = new Date(AT + 20_000);
    expect(heard.heardAfter(one, AT + 5_000)).toBe(true);
    heard.heard(one, AT + 30_000);
    expect(heard.silentAt(one, AT + 40_000)).toBe(AT + 30_000 + CLIENT_SILENT_MS);
    expect(heard.heardAfter(one, AT + 25_000)).toBe(true);
    expect(heard.heardAfter(one, AT + 30_000)).toBe(false);
  });

  it("never turns silent where silence counts for nothing", () => {
    const heard = new ClientsHeard(() => new Date(AT), false);
    expect(heard.silentAt(socket(), AT + 10 * CLIENT_SILENT_MS)).toBeUndefined();
    expect(heard.silent(socket(), AT + 10 * CLIENT_SILENT_MS)).toBe(false);
  });

  // Breaks if the benefit of the doubt given after a hibernation reads as the connection heard: a dead one would drop what was held for it.
  it("never counts the benefit of the doubt as heard", () => {
    const one = socket();
    const heard = new ClientsHeard(() => null);
    expect(heard.silent(one, AT + 100_000)).toBe(false);
    expect(heard.heardAfter(one, AT)).toBe(false);
  });
});
