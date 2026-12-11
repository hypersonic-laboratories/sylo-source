import { describe, expect, it, vi } from "vitest";

vi.mock("expo-router", () => ({ router: { push: vi.fn(), navigate: vi.fn() } }));
vi.mock("@/features/things/handoff", () => ({ openInChat: vi.fn() }));
vi.mock("./noted/use-noted", () => ({ useMepediaSource: vi.fn() }));

import { router } from "expo-router";

import { headerOf } from "./header";

const base = { noted: {}, pages: { has: {} } } as never;

describe("Mepedia's header", () => {
  it("is a + that opens Add a fact and Import memories, with the settings button beside it", () => {
    const header = headerOf({ ...(base as object), brings: {}, keeping: {} } as never);
    expect(header.action).toBeUndefined();
    expect(header.menu?.items.map((item) => item.label)).toEqual(["Add a fact", "Import memories"]);
    expect(header.settings).toMatchObject({ label: "Memory settings" });
  });

  it("opens Memory, the page in Mepedia's own stack", () => {
    const header = headerOf({ ...(base as object), keeping: {} } as never);
    header.settings?.onPress();
    expect(router.push).toHaveBeenLastCalledWith("/mepedia/memory");
  });

  it("has no settings button where the only thing to do is import: the + does that", () => {
    const header = headerOf({ ...(base as object), brings: {} } as never);
    expect(header.menu?.items.map((item) => item.label)).toEqual(["Add a fact", "Import memories"]);
    expect(header.settings).toBeUndefined();
  });

  it("is Tasks' plain + alone where nothing can be imported or set", () => {
    const header = headerOf(base);
    expect(header.menu).toBeUndefined();
    expect(header.settings).toBeUndefined();
    expect(header.action?.label).toBe("Add a fact");
  });
});
