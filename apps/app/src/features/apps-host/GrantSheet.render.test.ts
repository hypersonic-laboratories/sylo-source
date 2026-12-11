/**
 * The grant sheet drawn by react-native-web: the tile, the name and the source, what the app can and cannot do, each capability with the app's own reason, what reaches the
 * person's data or their Mac listed first and marked, the plain Mac line on a host capability, and the two answers. The sheet is a page, so no view exists behind it.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// the screens redraw on a language change through the provider, which reads the device locale (a native module Node does not run): a render here needs only the hook
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/nav/frame", () => ({ usePageColumn: () => ({ width: "100%" }) }));
vi.mock("react-native", async () => await import("react-native-web"));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("@/design", async () => {
  const { colors } = await import("../../design/tokens");
  return { useTheme: () => ({ scheme: "light", colors: colors.light }) };
});
// the Hub's own parts stand in as marked elements: the sheet must be built from them (the same header, section heads, rows and chips as the app page), not drawn its own way
vi.mock("@/features/hub/look", () => ({
  T: ({ children, kind, tone }: { children?: unknown; kind: string; tone?: string }) =>
    createElement("p", { "data-kind": kind, "data-tone": tone }, children as never),
}));
vi.mock("@/features/hub/detail-parts", () => ({
  Block: ({ title, children, testID }: { title?: string; children?: unknown; testID?: string }) =>
    createElement("section", { "data-block": title, "data-testid": testID }, children as never),
  Hair: () => createElement("hr"),
  Sites: ({ sites }: { sites: readonly string[] }) =>
    createElement(
      "ul",
      { "data-sites": "1" },
      sites.map((site) => createElement("li", { key: site }, site)),
    ),
}));
vi.mock("@/features/hub/icons", () => {
  const icon = (name: string) => () => createElement("svg", { "data-icon": name });
  return { CheckIcon: icon("check"), CloseIcon: icon("close"), ChevronRight: icon("chevron") };
});
vi.mock("@/ui", () => ({
  Button: ({ label, testID, variant, dimmed }: { label: string; testID: string; variant: string; dimmed?: boolean }) =>
    createElement("button", { type: "button", "data-testid": testID, "data-variant": variant, "data-dimmed": dimmed === true ? "1" : undefined }, label),
  PressableScale: ({ children, testID }: { children?: unknown; testID?: string }) => createElement("a", { "data-testid": testID }, children as never),
}));

import { manifestSchema } from "@sylo/bundle/manifest";
import { sheetCapabilities } from "@/apps/pod";
import { GrantSheet } from "./GrantSheet";

const manifest = manifestSchema.parse({
  sylo: 1,
  kind: "app",
  id: "usage",
  version: 1,
  title: "Usage",
  subtitle: "Limits",
  description: "d",
  by: "Your Sylo",
  can: ["Read HyperRouter's status from your Mac"],
  cannot: ["Sign in to any account"],
  app: {
    view: "view/index.html",
    capabilities: [
      { api: "files", why: "Keep a picture of the week" },
      { api: "host.fetch", why: "Read http://127.0.0.1:4317/api/profiles on your Mac" },
    ],
  },
});

describe("GrantSheet", () => {
  const html = renderToStaticMarkup(
    createElement(GrantSheet, {
      title: "Usage",
      source: "Made by your Sylo",
      tile: createElement("i", { "data-tile": "usage" }),
      can: manifest.can,
      cannot: manifest.cannot,
      capabilities: sheetCapabilities(manifest as never),
      onAllow: () => {},
      onNotNow: () => {},
    }),
  );

  it("names the app and where it came from, and says what it can and cannot do", () => {
    for (const text of ["Usage", "Made by your Sylo", "data-tile", "Read HyperRouter&#x27;s status from your Mac", "Sign in to any account"])
      expect(html).toContain(text);
  });

  it("lists the sensitive capability first, marked, with its reason and the Mac line", () => {
    expect(html.indexOf("grant-capability-host.fetch")).toBeLessThan(html.indexOf("grant-capability-files"));
    expect(html).toContain("Sensitive");
    expect(html).toContain("Read http://127.0.0.1:4317/api/profiles on your Mac");
    expect(html).toContain("Runs programs on your Mac as you, within what that Mac allows.");
    expect(html).toContain("Keep a picture of the week");
    // only the Mac capability is marked: its accessibility label and its mark, and the other row has neither
    expect(html.split('data-testid="grant-capability-files"')[1]).not.toContain("Sensitive");
  });

  it("offers Allow and Not now in the Hub's primary and secondary button styles", () => {
    expect(html).toMatch(/data-testid="grant-allow" data-variant="accent"/);
    expect(html).toMatch(/data-testid="grant-not-now" data-variant="soft"/);
  });

  it("is the Hub page's structure: sentence-case section heads, a tick per can, a cross per cannot, no uppercase eyebrow", () => {
    for (const head of ["What it can do", "What it cannot do", "What it may use"]) expect(html).toContain(`data-block="${head}"`);
    expect(html).toContain('data-icon="check"');
    expect(html).toContain('data-icon="close"');
    expect(html).not.toContain('data-kind="eyebrow"');
    expect(html).toContain('data-kind="t2"');
    // the capabilities are rows of one grouped card with a hairline between them
    expect(html.match(/<hr\/>/g)?.length).toBe(1);
  });

  it("lists the sites a net grant covers as chips, and a key as a row with its state", () => {
    const withSites = renderToStaticMarkup(
      createElement(GrantSheet, {
        title: "Dash",
        source: "From a file",
        tile: createElement("i"),
        can: [],
        cannot: [],
        capabilities: [
          {
            api: "net",
            label: "Reach websites",
            why: "Read prices",
            sensitive: false,
            note: "a.example.com, b.example.com",
            sites: ["a.example.com", "b.example.com"],
          },
        ],
        keys: [{ name: "k", label: "Claude sign-in", set: false }],
        onKeys: () => {},
        onAllow: () => {},
        onNotNow: () => {},
      }),
    );
    expect(withSites).toContain('data-sites="1"');
    expect(withSites).toContain("<li>b.example.com</li>");
    expect(withSites).toContain("Not set");
    expect(withSites).toContain("You type each key on this device. It is never shown again, and the app never holds it.");
  });
});

describe("GrantSheet keys and Drive folders", () => {
  const base = {
    title: "Usage",
    source: "Made by your Sylo",
    tile: createElement("i"),
    can: [],
    cannot: [],
    capabilities: [],
    onAllow: () => {},
    onNotNow: () => {},
  };

  it("says when Allow was not kept, and nothing otherwise", () => {
    expect(renderToStaticMarkup(createElement(GrantSheet, { ...base, error: "Couldn't save, try again" }))).toContain("Couldn&#x27;t save, try again");
    expect(renderToStaticMarkup(createElement(GrantSheet, base))).not.toContain("grant-error");
  });

  it("lists the keys the app uses, each Set or Not set, and opens the Keys sheet", () => {
    const out = renderToStaticMarkup(
      createElement(GrantSheet, {
        ...base,
        keys: [
          { name: "claude", label: "Claude sign-in", set: true },
          { name: "codex", label: "ChatGPT sign-in", set: false },
        ],
        onKeys: () => {},
      }),
    );
    expect(out).toContain("grant-keys");
    expect(out).toContain("Claude sign-in");
    expect(out).toContain('data-testid="grant-key-codex"');
    expect(out).toContain("Not set");
    expect(out).toContain("never shown again");
    expect(renderToStaticMarkup(createElement(GrantSheet, base))).not.toContain("grant-keys");
  });

  it("lets Allow be pressed with every key still unset: keys are set after, never before", () => {
    const out = renderToStaticMarkup(createElement(GrantSheet, { ...base, keys: [{ name: "codex", label: "ChatGPT sign-in", set: false }], onKeys: () => {} }));
    expect(out).toContain('data-testid="grant-allow"');
    expect(out).not.toContain('data-dimmed="1"');
  });

  it("offers the Drive as the whole or as the folders it has, and none until the person chooses", () => {
    const out = renderToStaticMarkup(
      createElement(GrantSheet, {
        ...base,
        drive: { folders: ["Statements", "Taxes"], whole: false, picked: ["Taxes"], onWhole: () => {}, onToggle: () => {} },
      }),
    );
    for (const text of ["grant-drive-whole", "grant-drive-some", "grant-folder-Statements", "grant-folder-Taxes"]) expect(out).toContain(text);
    const whole = renderToStaticMarkup(
      createElement(GrantSheet, { ...base, drive: { folders: ["Taxes"], whole: true, picked: [], onWhole: () => {}, onToggle: () => {} } }),
    );
    expect(whole).not.toContain("grant-folder-");
  });
});
