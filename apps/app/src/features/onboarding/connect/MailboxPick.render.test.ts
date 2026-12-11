/**
 * The connect sheet's first step where more than one mailbox is offered (./MailboxPick), drawn by react-native-web to markup with the words the
 * sheet gives it (./view `mailboxPickWords`). It is a consent surface, so what is held here is that no mailbox is put forward:
 *
 * - one row a mailbox, in the order given, each one button named by its mailbox and what it covers, with the same hint;
 * - the rows are drawn alike: strip a row of its own words and its own ids and every row is the same markup, so none is chosen, marked, larger
 *   or ends in a different control;
 * - no row is a radio or carries a checked or selected state: nothing comes picked;
 * - with two mailboxes or three, and whichever comes first.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

// the real react-native cannot be parsed by Node: the web build's renderer stands in, with the few native modules the row reaches
vi.mock("react-native", async () => {
  const web = await import("react-native-web");
  return { ...web, useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }) };
});
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: web.Text },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {} }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    withDelay: (_ms: number, value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
    FadeIn: { duration: () => ({}) },
    FadeOut: { duration: () => ({}) },
  };
});
vi.mock("react-native-svg", () => ({}));
vi.mock("expo-linear-gradient", async () => ({ LinearGradient: (await import("react-native-web")).View }));
vi.mock("expo-symbols", async () => {
  const { createElement: h } = await import("react");
  const web = await import("react-native-web");
  return { SymbolView: ({ name }: { name: { web: string } }) => h(web.View, { dataSet: { symbol: name.web } }) };
});
vi.mock("../../../../modules/sylo-clamp", () => ({ SyloClampText: null }));
vi.mock("../../../design/haptics", () => ({ haptic: () => {} }));
vi.mock("../../../design/useReducedMotion", () => ({ useReducedMotion: () => true, useReduceTransparency: () => false }));
vi.mock("../../../design/theme", async () => {
  const { colors, elevation } = await import("../../../design/tokens");
  return {
    useTheme: () => ({
      scheme: "light",
      isDark: false,
      colors: colors.light,
      elevation: Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v.light])),
      light: { glow: { cta: "", picked: "" } },
      i: 0,
    }),
  };
});
// the plate is ./ProviderRow's own (its logo on a tile, hidden from a screen reader): here a box of its size, the same for every mailbox
vi.mock("./ProviderRow", async () => {
  const { createElement: h } = await import("react");
  const web = await import("react-native-web");
  return {
    PROVIDER_TEXT_INSET: 68,
    ProviderPlate: ({ size = 40 }: { provider: string; size?: number }) => h(web.View, { "aria-hidden": true, style: { width: size, height: size } }),
  };
});

import { MailboxPick } from "./MailboxPick.tsx";
import type { ConnectorProvider } from "./source.ts";
import { mailboxPickWords } from "./view.ts";

const GMAIL: ConnectorProvider = { id: "gmail", name: "Gmail", levels: ["read", "draft", "act"], revokes: true, mail: true };
const OUTLOOK: ConnectorProvider = { id: "outlook", name: "Outlook", levels: ["read", "draft", "act"], revokes: true, mail: true };
const FASTMAIL: ConnectorProvider = { id: "fastmail", name: "Fastmail", levels: ["read"], revokes: false, mail: true };

let n = 0;
function draw(mail: readonly ConnectorProvider[]): string {
  const words = mailboxPickWords(mail, "Maple");
  const name = `mailbox-pick-${n++}`;
  AppRegistry.registerComponent(name, () => () => createElement(MailboxPick, { rows: words.rows, hint: words.hint, onPick: () => {} }));
  const { element } = AppRegistry.getApplication(name, {});
  return renderToStaticMarkup(element);
}

/** Each row's markup, from its own opening tag to the next row's (or the end), in the order drawn. */
function rowsOf(html: string): { id: string; tag: string; html: string }[] {
  const starts = [...html.matchAll(/<[^>]*data-testid="connect-pick-([^"]+)"[^>]*>/g)];
  return starts.map((m, i) => {
    const from = m.index ?? 0;
    const next = starts[i + 1];
    // up to the hairline between rows, which is the group's, not the row's
    const until = next ? html.lastIndexOf("<div", (next.index ?? html.length) - 1) : html.length;
    return { id: m[1] ?? "", tag: m[0], html: html.slice(from, next ? Math.min(until, next.index ?? html.length) : html.length) };
  });
}

/** A row with what is its own taken out (its id, its name, what it covers), and the classes react-native-web makes up left as they are. */
function shapeOf(row: { id: string; html: string }, own: readonly string[]): string {
  let shape = row.html.replaceAll(row.id, "ID");
  for (const words of [...own].sort((a, b) => b.length - a.length)) shape = shape.replaceAll(words, "WORDS");
  // the closing tags of the group, after the last row
  return shape.replace(/(?:<\/div>)+$/, "");
}

describe("the mailbox step's rows", () => {
  it("draws one button a mailbox, in the order given, named by its mailbox and what it covers, with the same hint", () => {
    const rows = rowsOf(draw([GMAIL, OUTLOOK]));
    expect(rows.map((row) => row.id)).toEqual(["gmail", "outlook"]);
    expect(rows[0]?.tag).toContain('aria-label="Gmail, Gmail and Google Workspace"');
    expect(rows[1]?.tag).toContain('aria-label="Outlook, Outlook.com and Microsoft 365"');
    for (const row of rows) {
      expect(row.tag).toContain('role="button"');
      expect(row.tag).toContain('tabindex="0"');
      // its name and what it covers are drawn, each once
      const words = mailboxPickWords([GMAIL, OUTLOOK], "Maple").rows.find((each) => each.id === row.id);
      expect(row.html.split(`>${words?.name}<`).length - 1).toBe(1);
      expect(row.html.split(`>${words?.covers}<`).length - 1).toBe(1);
    }
    // the order is the order offered, whichever it is
    expect(rowsOf(draw([OUTLOOK, GMAIL])).map((row) => row.id)).toEqual(["outlook", "gmail"]);
  });

  it("draws every row alike: none is chosen, marked, larger, or ends in a different control", () => {
    for (const mail of [
      [GMAIL, OUTLOOK],
      [OUTLOOK, GMAIL],
    ]) {
      const html = draw(mail);
      const words = mailboxPickWords(mail, "Maple").rows;
      const shapes = rowsOf(html).map((row) => {
        const mine = words.find((each) => each.id === row.id);
        return shapeOf(row, [mine?.label ?? "", mine?.covers ?? "", mine?.name ?? ""]);
      });
      expect(shapes).toHaveLength(2);
      expect(shapes[1]).toBe(shapes[0]);
      // each ends in the same mark, and there is no other control in a row
      for (const row of rowsOf(html)) {
        expect(row.html.split('data-symbol="chevron_right"').length - 1).toBe(1);
        expect(row.html.split('role="button"').length - 1).toBe(1);
      }
      // nothing comes picked: no radio, no checked or selected state, no check mark
      expect(html).not.toMatch(/role="radio"|aria-checked|aria-selected|aria-pressed|aria-current/);
      expect(html).not.toContain('data-symbol="check');
    }
  });

  it("lists three the same way, a mailbox with nothing more to say by its name alone", () => {
    const rows = rowsOf(draw([GMAIL, OUTLOOK, FASTMAIL]));
    expect(rows.map((row) => row.id)).toEqual(["gmail", "outlook", "fastmail"]);
    expect(rows[2]?.tag).toContain('aria-label="Fastmail"');
    for (const row of rows) expect(row.html.split('data-symbol="chevron_right"').length - 1).toBe(1);
  });

  it("hides the mark from a screen reader: the row's own name says it all", () => {
    const html = draw([GMAIL, OUTLOOK]);
    for (const row of rowsOf(html)) expect(row.html).toMatch(/aria-hidden="true"[^>]*>\s*<div[^>]*data-symbol="chevron_right"/);
  });
});
