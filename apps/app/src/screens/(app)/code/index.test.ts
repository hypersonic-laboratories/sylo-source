// A load of /code?id=<session> opens that session: the address names it, the kept "open" one does not win.
import { beforeEach, describe, expect, it, vi } from "vitest";

const params = vi.hoisted(() => ({ value: {} as Record<string, string> }));
vi.mock("expo-router", () => ({ useLocalSearchParams: () => params.value }));
vi.mock("@/apps/code", () => ({ CodeScreen: "CodeScreen" }));

import RemoteIndex from "./index";

describe("the Remote index route", () => {
  beforeEach(() => {
    params.value = {};
  });

  it("opens the session the address names", () => {
    params.value = { id: "B", fixture: "x" };
    const el = RemoteIndex() as unknown as { props: { sessionKey?: string; fixture?: string } };
    expect(el.props.sessionKey).toBe("B");
    expect(el.props.fixture).toBe("x");
  });

  it("names none when the address has no id, so the one that was open comes back", () => {
    const el = RemoteIndex() as unknown as { props: { sessionKey?: string } };
    expect(el.props.sessionKey).toBeUndefined();
  });
});
