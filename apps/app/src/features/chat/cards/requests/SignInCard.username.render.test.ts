/**
 * The sign-in card for a step that asks for the email or username alone (`field: "username"`), drawn to markup from the source it is handed with the screen's parts
 * stood in for by plain elements that print their words: its lead line, the tray's words when no saved login holds a username, and "Type it here" to open its
 * one field. The form's own shape is `formFields` (sign-in-tray): one field and "Continue" here, the password's two fields and "Sign in" for a password request.
 */
import { createElement as h, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => {
  Reflect.set(globalThis, "__DEV__", false);
  return { source: undefined as unknown, acts: undefined as undefined | { primary?: { onPress: () => void }; extra?: { onPress: () => void } } };
});

type Act = { label: string; hint?: string; onPress: () => void };
const el = (tag: string, props: Record<string, unknown> | null, ...kids: ReactNode[]) => h(tag, props, ...kids);

vi.mock("react-native", () => ({
  StyleSheet: { create: (styles: unknown) => styles, flatten: (style: unknown) => style },
  View: (props: { children?: ReactNode }) => el("div", null, props.children),
}));
vi.mock("react-native-reanimated", () => ({ default: { View: (props: { children?: ReactNode }) => el("div", null, props.children) } }));
vi.mock("expo-router", () => ({ router: { push: () => {} } }));
vi.mock("expo-symbols", () => ({ SymbolView: () => null }));
// the clay pictures are images: node loads none
vi.mock("./art", () => ({ REQUEST_ART: { login: 1, code: 2, texted: 3, link: 4, keep: 5, browser: 6 } }));
vi.mock("@/core/browser/names", () => ({ placeNamed: () => "Sylo" }));
vi.mock("@/design", () => ({
  announce: () => {},
  concentric: () => 0,
  radius: { panel: 0 },
  useReducedMotion: () => true,
  useTheme: () => ({ colors: { accent: { text: "", solid: "" }, text: { primary: "", secondary: "", tertiary: "" } } }),
}));
vi.mock("@/presence", () => ({ useCoverWhileFocused: () => ({}) }));
vi.mock("@/ui", () => ({
  Button: (props: { label: string }) => el("button", null, props.label),
  Field: (props: { label: string }) => el("label", null, props.label),
  PressableScale: (props: { children?: ReactNode }) => el("span", null, props.children),
  Text: (props: { children?: ReactNode }) => el("span", null, props.children),
}));
vi.mock("@/ui/useBiometryName", () => ({
  hereOf: () => "mac",
  onHere: () => "on this computer",
  useBiometry: () => ({}),
  withheldText: () => "",
}));
vi.mock("../../browser/live/use-place", () => ({ useTurnPlace: () => undefined }));
vi.mock("../../motion", () => ({ appearStyle: () => ({}) }));
vi.mock("../../store", () => ({ useChat: { getState: () => ({ takeWheel: () => {} }) } }));
vi.mock("../HonestLine", () => ({ HonestLine: (props: { text: string }) => el("p", null, props.text) }));
vi.mock("../CardShell", () => ({ CardShell: (props: { children?: ReactNode }) => el("section", null, props.children) }));
vi.mock("../parts", () => ({
  CARD_PAD: 0,
  CardHead: (props: { title: string; line?: string }) => el("h1", null, props.title, props.line ? el("small", null, props.line) : null),
  Note: (props: { text: string }) => el("p", null, props.text),
  Actions: (props: { primary?: Act; extra?: Act; also?: Act; ways?: Act[]; notNow?: () => void }) => {
    world.acts = props;
    return el(
      "div",
      null,
      ...[props.primary, props.extra, props.also, ...(props.ways ?? [])].flatMap((act) =>
        act === undefined ? [] : [el("button", { key: act.label }, `${act.label} | ${act.hint ?? ""}`)],
      ),
      props.notNow ? el("button", null, "Not now") : null,
    );
  },
}));
vi.mock("./parts", () => ({
  SiteLine: () => null,
  Tile: (props: { children?: ReactNode }) => el("i", null, props.children),
  Tray: (props: { children?: ReactNode }) => el("div", null, props.children),
  useAsk: () => ({ fresh: false, beam: false }),
}));
vi.mock("./signin-source", () => ({ useSignInSource: () => world.source }));

import type { SignInRequest } from "../../../../mock/cards/types.ts";
import { SignInCard } from "./SignInCard.tsx";
import { formFields } from "./sign-in-tray.ts";

const request = { id: "r1", kind: "signin", live: true, purpose: "get the bill", site: { domain: "example.com" } } as unknown as SignInRequest;
const base = {
  saved: [{ id: "l1", account: "a···@example.com" }],
  seeds: [],
  field: "password",
  username: true,
  form: true,
  phase: "waiting",
  useSaved: () => {},
  decline: () => {},
};

function html(source: object): string {
  world.source = { ...base, ...source };
  return renderToStaticMarkup(h(SignInCard, { turn: { id: "t1" } as never, request, at: 0, answer: undefined, name: "Sylo" } as never));
}

describe("a sign-in card for a step that asks for the email or username alone", () => {
  it("says the site asks for it first, offers the saved login that holds one, and opens a form", () => {
    const out = html({ field: "username", username: false });
    expect(out).toContain("example.com asks for your email or username first.");
    expect(out).toContain("Use saved login");
    expect(out).not.toMatch(/—|agent|assistant|\bbot\b|worker/i);
  });

  it("says no login saved there holds an email or username when none does, and offers to type it", () => {
    const out = html({ field: "username", username: false, saved: [] });
    expect(out).toContain("No login saved for example.com has an email or username.");
    expect(out).toContain("Type it here");
    expect(out).not.toContain("No saved login for");
  });

  it("is a password request's card as it was", () => {
    const out = html({});
    expect(out).toContain("Sign in to example.com?");
    expect(out).not.toContain("asks for your email or username first");
  });
});

describe("the form of a sign-in card", () => {
  it("is one field, Email or username, and Continue, with no password field, for a step that asks for the email or username alone", () => {
    expect(formFields({ field: "username", username: false })).toEqual({ account: true, password: false, submit: "Continue" });
  });

  it("is the password with the email or username before it where the page asks both, and the code alone for a code", () => {
    expect(formFields({ field: "password", username: true })).toEqual({ account: true, password: true, submit: "Sign in" });
    expect(formFields({ field: "password", username: false })).toEqual({ account: false, password: true, submit: "Sign in" });
    expect(formFields({ field: "code", username: false })).toEqual({ account: false, password: true, submit: "Sign in" });
  });
});
