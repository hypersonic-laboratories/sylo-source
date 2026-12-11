// The app's boundary reports a render error with the components it went through (React hands them to componentDidCatch and nowhere else): names and
// positions only, capped, never anything the error or a component held.
import { beforeEach, describe, expect, it, vi } from "vitest";

const reported = vi.hoisted(() => [] as unknown[][]);

// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ StyleSheet: { create: <T>(styles: T) => styles }, View: "View", Platform: { OS: "web" }, useColorScheme: () => "light" }));
// biome-ignore lint/style/useNamingConvention: the component's own name.
vi.mock("../ui/button.tsx", () => ({ Button: "Button" }));
// biome-ignore lint/style/useNamingConvention: the component's own name.
vi.mock("../ui/text.tsx", () => ({ Text: "Text" }));
vi.mock("./reporting.ts", () => ({ reportError: (...args: unknown[]) => reported.push(args) }));

const { ErrorBoundary } = await import("./boundary.tsx");

const CANARY = "canary-6d1f0c2e-stack";

beforeEach(() => {
  reported.length = 0;
});

describe("ErrorBoundary.componentDidCatch", () => {
  it("reports the error from the render tree with React's component stack", () => {
    const boundary = new ErrorBoundary({ children: null });
    const error = new Error("Maximum update depth exceeded");
    const componentStack =
      "\n    at ContainerLayoutCoordinator (http://localhost:8081/index.bundle:5280:15)\n    at LegendList (http://localhost:8081/index.bundle:8000:1)";
    boundary.componentDidCatch(error, { componentStack });
    expect(reported).toEqual([[error, "app.render", { componentStack }]]);
  });

  it("derives the failed state, so the fallback draws", () => {
    expect(ErrorBoundary.getDerivedStateFromError()).toEqual({ hasFailed: true });
  });

  it("reports without a stack when React gave none", () => {
    const boundary = new ErrorBoundary({ children: null });
    boundary.componentDidCatch(new Error(CANARY), { componentStack: null });
    expect(reported[0]?.[2]).toEqual({ componentStack: null });
  });
});
