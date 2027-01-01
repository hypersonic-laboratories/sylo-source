// The onboarding layout itself (screens/(onboarding)/_layout.tsx), rendered with its effects over the real session store: a step past joining gives way
// to it as this device turns out not to be on the account, once, with the stack still drawn.
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hookRoot } from "../../fx/test-hook-root.ts";

const at = vi.hoisted(() => ({ segments: ["(onboarding)", "consent"], replaced: [] as string[], stacks: 0, redirects: [] as string[] }));

vi.mock("expo-router", () => {
  const Stack = Object.assign(
    () => {
      at.stacks += 1;
      return null;
    },
    { Screen: () => null },
  );
  return {
    Stack,
    Redirect: ({ href }: { href: string }) => {
      at.redirects.push(href);
      return null;
    },
    router: { replace: (href: string) => at.replaced.push(href) },
    useSegments: () => at.segments,
    useGlobalSearchParams: () => ({}),
  };
});
vi.mock("@/api/config", () => ({ MOCK: false }));
vi.mock("@/design", () => ({ useReducedMotion: () => false, useTheme: () => ({ colors: { bg: { canvas: "white" } } }) }));
vi.mock("@/features/onboarding/hidden", () => ({ HIDDEN_ONBOARDING_ROUTES: new Set(), HIDDEN_WHERE_PAGES: new Set(), SAMPLE_DEV_STATE_PAGES: new Set() }));
vi.mock("@/features/onboarding/back-to", () => ({ openedByBack: () => false }));
vi.mock("@/features/onboarding/no-way-back", () => ({ NoWayBack: () => null }));
vi.mock("@/features/onboarding/StepFade", () => ({ noteWalk: () => undefined, StepFade: () => null }));
vi.mock("@/features/onboarding/WindowDrag", () => ({ WindowDrag: () => null }));
vi.mock("@/features/onboarding/where/go", () => ({ movingFromSettings: () => false }));
vi.mock("@/features/onboarding/wide", () => ({ useWideStep: () => false }));
vi.mock("@/ui/DetailSheet", () => ({ detailOptions: {} }));
vi.mock("@/state/onboarding", async () => {
  const { sessionPhase, useSession } = await import("../../session/session.ts");
  const facts = { onboarded: false, consentedAt: null, egg: null, whereLeft: null };
  return {
    useOnboarding: (pick: (s: typeof facts) => unknown) => pick(facts),
    entryRoute: () => (sessionPhase(useSession.getState()) === "join" ? "/new-device" : "/consent"),
  };
});

const { useSession } = await import("../../session/session.ts");
const { default: OnboardingLayout } = await import("../../screens/(onboarding)/_layout.tsx");

const before = useSession.getState();
let root: ReturnType<typeof hookRoot>;

/** Lets React commit what a change of the store scheduled. */
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  root.flush();
};

beforeEach(() => {
  Object.assign(at, { segments: ["(onboarding)", "consent"], replaced: [], stacks: 0, redirects: [] });
  useSession.setState({ loaded: true, problem: null, gate: "none", credential: { kind: "session", session: "s", user: "u" }, standing: "on" });
  root = hookRoot();
});
afterEach(() => {
  root.unmount();
  useSession.setState(before, true);
});

describe("the onboarding layout as this device turns out removed", () => {
  it("replaces consent with the new-device page, once, and never takes the stack away", async () => {
    root.render(createElement(OnboardingLayout));
    await settle();
    expect(at.replaced).toEqual([]);
    useSession.setState({ standing: "off" });
    await settle();
    expect(at.replaced).toEqual(["/new-device"]);
    at.segments = ["(onboarding)", "new-device"];
    at.stacks = 0;
    root.render(createElement(OnboardingLayout));
    await settle();
    expect(at.replaced).toEqual(["/new-device"]);
    expect(at.redirects).toEqual([]);
    expect(at.stacks).toBeGreaterThan(0);
  });

  it.each(["on", "unknown", "checking"] as const)("leaves the step alone while the standing is %s", async (standing) => {
    useSession.setState({ standing });
    root.render(createElement(OnboardingLayout));
    await settle();
    expect(at.replaced).toEqual([]);
    expect(at.redirects).toEqual([]);
  });
});
