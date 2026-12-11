// The report a failed name and look send makes: once per kind of failure per launch, with no message.
import { beforeAll, describe, expect, it, vi } from "vitest";

const sentry = vi.hoisted(() => ({ captured: [] as [unknown, unknown][], throws: false }));

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("./client.ts", () => ({
  init: (): void => undefined,
  captureException: (error: unknown, hint: unknown): string => {
    if (sentry.throws) {
      throw new Error("the SDK failed");
    }
    sentry.captured.push([error, hint]);
    return "a".repeat(32);
  },
}));

import { PRODUCTION_GLITCHTIP_HOST } from "./options.ts";
import { reportProfileFailure } from "./profile-report.ts";
import { startErrorReporting } from "./reporting.ts";

/** Two throw sites, so two kinds: the same site thrown again is the same kind. */
const fromHere = (): Error => new TypeError("the person's name was here");
const fromThere = (): Error => new TypeError("and here");

describe("reportProfileFailure", () => {
  beforeAll(() => {
    expect(startErrorReporting(`https://testkey@${PRODUCTION_GLITCHTIP_HOST}/7`, "staging", "abc1234")).toBe("on");
  });

  it("sends the failure under its own site, without its message", () => {
    reportProfileFailure(fromHere());
    expect(sentry.captured).toHaveLength(1);
    const [error, hint] = sentry.captured[0] ?? [];
    expect(hint).toEqual({ tags: { component: "app", site: "profile.send", platform: "ios" } });
    expect(error).toMatchObject({ name: "TypeError", message: "" });
  });

  it("says nothing more of a failure of a kind it has reported, and reports one of another kind", () => {
    reportProfileFailure(fromHere());
    reportProfileFailure(fromHere());
    expect(sentry.captured).toHaveLength(1);
    reportProfileFailure(fromThere());
    expect(sentry.captured).toHaveLength(2);
    reportProfileFailure(new RangeError("another class from the same line"));
    expect(sentry.captured).toHaveLength(3);
  });

  it("never throws, so a report that fails cannot end the send's retry", () => {
    sentry.throws = true;
    expect(() => reportProfileFailure(new SyntaxError("a kind not yet reported"))).not.toThrow();
    sentry.throws = false;
  });
});
