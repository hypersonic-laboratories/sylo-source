// A source with a real domain draws that site's favicon image; the letter disc is only what stands there until the picture loads or when it fails.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const web = await import("react-native-web");
  return { ...web, Platform: { ...web.Platform, OS: "web" } };
});
vi.mock("@/core/config/build-settings", () => ({ buildSettings: () => ({ env: "staging" }) }));
vi.mock("expo-image", () => ({ Image: (props: { source: { uri: string } }) => createElement("img", { "data-favicon": props.source.uri }) }));
vi.mock("@/design", () => ({
  useTheme: () => ({ colors: { bg: { sunken: "#111" }, border: { default: "#222", subtle: "#333" } } }),
  radius: { full: 99, row: 12 },
}));
vi.mock("@/ui", async () => {
  const { Text, View } = await import("react-native-web");
  return {
    LetterDisc: ({ domain }: { domain: string }) => createElement("i", { "data-letter": domain }),
    PressableScale: View,
    Text,
  };
});

const { SourceChips } = await import("./SourceChips.tsx");

const source = (host: string, title: string) => ({ href: `https://${host}/page`, host, site: host, title });

describe("the Sources pill's discs", () => {
  it("draw each cited site's favicon image, with the letter disc beneath it for a picture that has not loaded", () => {
    const run = { sources: [source("circuitandchime.com", "Best thermostats"), source("temu.com", "")] };
    const html = renderToStaticMarkup(createElement(SourceChips, { run: run as never, open: () => {} }));
    for (const host of ["circuitandchime.com", "temu.com"]) {
      expect(html).toContain(`data-favicon="https://edge.staging.sylo.im/v1/favicon?host=${host}"`);
      expect(html).toContain(`data-letter="${host}"`);
    }
  });
});
