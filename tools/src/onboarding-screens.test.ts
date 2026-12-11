// biome-ignore-all lint/security/noSecrets: lines of the app's code, which only look random to the check.
// Pinned from the source, since each is a thing seen on a phone: the egg and the first screen take their size from the window as it is
// now (the web's safe-area frame is measured once at load), Make it yours shows the pod as it will be and asks nothing about keeping the hedgehog,
// and the chat's menu button is its icon alone.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const code = (path: string) => readFileSync(`${SRC}${path}`, "utf8");

describe("the egg and the first screen", () => {
  it.each(["features/onboarding/egg/Egg.tsx", "features/onboarding/arrival/Arrival.tsx"])(
    "%s reads the window, not the web's stale safe-area frame",
    (path) => {
      const source = code(path);
      expect(source).toContain("useWindowDimensions()");
      expect(source).not.toContain("useSafeAreaFrame");
    },
  );
});

describe("Make it yours: the look", () => {
  const page = code("screens/(onboarding)/name.tsx");

  it("shows the pod as it will be (the look chosen, live), and asks nothing about keeping the hedgehog", () => {
    expect(page).toContain("<SyloPresence");
    expect(page).not.toMatch(/species=|Keep the hedgehog|unless you pick/);
    expect(page).toContain("change: t`You can change both any time.`,");
  });
});

describe("the chat's menu button", () => {
  it("is the icon alone, labelled for a screen reader", () => {
    const header = code("features/chat/ChatHeader.tsx");
    // The icon is MenuCircle; the website beside the rail swaps it for MenuPill (its words in place of the circle) only when given `pill`, so the circle holds no text.
    const button = header.slice(header.indexOf("function MenuCircle"), header.indexOf("export function MenuPill"));
    expect(header.slice(header.indexOf("export function MenuButton"), header.indexOf("function MenuCircle"))).toContain("<MenuCircle");
    // HeaderButton is the flat (no web blur) glass round button, held still across header redraws
    expect(button).toContain("<HeaderButton");
    expect(header).toContain("const HeaderButton = memo(function HeaderButton(props: GlassIconButtonProps)");
    // the name is the chat's own "Chats" unless the screen says its list another (a coding session says "Sessions"), and the dot's words follow it
    expect(button).toMatch(/\${name}, new reply/);
    expect(button).toContain("said?.label ?? t`Chats`");
    expect(button).not.toMatch(/<Text\b/);
  });
});
