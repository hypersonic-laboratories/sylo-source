// The idle tail a deployment keeps: an hour everywhere, shortened by a var only where dev tokens are taken (local dev).
import { describe, expect, it } from "vitest";
import { IDLE_TAIL_MS, idleTailMs } from "./sylo-timing.ts";

describe("the idle tail", () => {
  it("is the var's milliseconds in local dev, so a trial of the sealed state need not wait minutes", () => {
    expect(idleTailMs({ SYLO_ENV: "local", IDLE_TAIL_MS: "60000" })).toBe(60_000);
  });

  it("is never longer than the hour, whatever the var says", () => {
    expect(idleTailMs({ SYLO_ENV: "local", IDLE_TAIL_MS: String(IDLE_TAIL_MS + 1) })).toBe(IDLE_TAIL_MS);
    expect(idleTailMs({ SYLO_ENV: "local", IDLE_TAIL_MS: "9007199254740991" })).toBe(IDLE_TAIL_MS);
  });

  it("is the hour without the var, or with one that is no whole positive number", () => {
    expect(idleTailMs({ SYLO_ENV: "local" })).toBe(IDLE_TAIL_MS);
    for (const bad of ["", "soon", "0", "-5", "1.5", "1e400"]) {
      expect(idleTailMs({ SYLO_ENV: "local", IDLE_TAIL_MS: bad })).toBe(IDLE_TAIL_MS);
    }
  });

  it("ignores the var on staging, production and a deployment nobody named", () => {
    for (const deployment of ["staging", "production", "preview", undefined]) {
      expect(idleTailMs({ SYLO_ENV: deployment, IDLE_TAIL_MS: "60000" })).toBe(IDLE_TAIL_MS);
    }
  });
});
