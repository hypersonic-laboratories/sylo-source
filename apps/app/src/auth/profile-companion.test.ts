// A browser that logs in through a phone (a companion) has no credential of its own, only its kept login (session.companion). A name changed there
// (Settings, Your name) must still go to your Sylo as its profile: sent only with a credential, it never left the page, and the page read the
// name back empty at the next load while your Sylo's facts kept saying "The person".
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => new Map<string, string>());
vi.mock("@/state/storage", async () => {
  const { createJSONStorage } = await import("zustand/middleware");
  return {
    zustandStorage: createJSONStorage(() => ({
      getItem: (k: string) => disk.get(k) ?? null,
      setItem: (k: string, v: string) => void disk.set(k, v),
      removeItem: (k: string) => void disk.delete(k),
    })),
  };
});
vi.mock("@/api/config", () => ({ MOCK: false }));
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

import { useSession } from "@/session/session";
import { useOnboarding } from "@/state/onboarding";
import { pushNow } from "./profile";

const sent: unknown[] = [];

beforeEach(() => {
  sent.length = 0;
  useOnboarding.setState({ onboarded: true, agentName: "Sy", personName: null });
});
afterEach(() => useSession.setState({ credential: undefined, companion: undefined, profile: undefined, guest: false }));

describe("the name and look send from a browser that logs in through a phone", () => {
  const held = { name: "Sy", character: "hedgehog", isHeld: true } as const;
  const meet = (profile: unknown) => void sent.push(profile);

  it("sends the person's name with its kept login and no credential", () => {
    useSession.setState({ credential: undefined, companion: { state: "kept" } as never, profile: held, meet });
    useOnboarding.setState({ personName: "Mira K" });
    pushNow();
    expect(sent).toEqual([{ name: "Sy", character: "hedgehog", personName: "Mira K" }]);
  });

  it("sends nothing from a guest's page, whose account is someone else's: a name typed there is not that person's", () => {
    // a new guest's page holds no profile of the account (it is synced with none), which is when a first name and look would go at once
    useSession.setState({ credential: undefined, companion: { state: "kept" } as never, profile: undefined, guest: true, meet });
    useOnboarding.setState({ personName: "Dana" });
    pushNow();
    expect(sent).toEqual([]);
    useSession.setState({ guest: false });
    pushNow();
    expect(sent).toEqual([{ name: "Sy", character: "hedgehog", personName: "Dana" }]);
  });

  it("sends nothing for a browser whose login is not kept, or a device with no sign-in", () => {
    useSession.setState({ credential: undefined, companion: { state: "loading" } as never, profile: held, meet });
    useOnboarding.setState({ personName: "Mira K" });
    pushNow();
    useSession.setState({ companion: undefined });
    pushNow();
    expect(sent).toEqual([]);
  });
});
