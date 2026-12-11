/**
 * The sign-in card's question for a login kept for another page of the site (change `signin-site-asks-once`), drawn to markup with the screen's parts stood in
 * for by plain elements that print their words: "Use your example.com login on login.example.com?", "Sylo asks once for each address.", and "Use it here" with
 * its hint, in English, Spanish and Korean; the question for another port as it was; and "Saved for" under a login listed beside a nearer one.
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

import { afterEach } from "vitest";
import { setLocale } from "@/i18n";
import type { SignInRequest } from "../../../../mock/cards/types.ts";
import { SignInCard } from "./SignInCard.tsx";

afterEach(() => {
  setLocale("en");
});

const request = { id: "r1", kind: "signin", live: true, purpose: "get the bill", site: { domain: "login.example.com" } } as unknown as SignInRequest;
const base = {
  saved: [],
  seeds: [],
  field: "password",
  username: true,
  form: true,
  phase: "waiting",
  useSaved: () => {},
  allowAndUse: () => {},
  decline: () => {},
};
const site = (kind: "login" | "code") => ({
  allow: {
    kind,
    reason: "site",
    host: "login.example.com",
    domain: "example.com",
    items: [{ id: "l1", account: "a···@example.com", savedFor: "example.com" }],
  },
});

function html(source: object): string {
  world.source = { ...base, ...source };
  return renderToStaticMarkup(h(SignInCard, { turn: { id: "t1" } as never, request, at: 0, answer: undefined, name: "Sylo" } as never));
}

describe("the question for a login kept for another page of the site", () => {
  it("names the host it was saved for and the page's, says it asks once, and the yes adds the address then fills", () => {
    const out = html(site("login"));
    expect(out).toContain("Use your example.com login on login.example.com?");
    expect(out).toContain("Sylo asks once for each address.");
    expect(out).toContain("Use it here | Adds login.example.com to this login, then fills it");
    expect(out).not.toContain("another port");
    expect(html(site("code"))).toContain("Use your example.com code on login.example.com?");
  });

  it("reads in Spanish and Korean", () => {
    setLocale("es");
    const es = html(site("login"));
    expect(es).toContain("¿Usar tu inicio de sesión de example.com en login.example.com?");
    expect(es).toContain("Sylo lo pregunta una vez por dirección.");
    setLocale("ko");
    const ko = html(site("login"));
    expect(ko).toContain("example.com 로그인을 login.example.com에서 사용할까요?");
    expect(ko).toContain("주소마다 한 번만 물어봐요.");
  });

  it("is the question for another port as it was", () => {
    const out = html({ allow: { kind: "login", host: "login.example.com:8443", domain: "example.com", items: [{ id: "l1", account: "a···@example.com" }] } });
    expect(out).toContain("Also use this login on login.example.com:8443?");
    expect(out).toContain("Your Vault keeps it for another port of example.com.");
  });

  it("says Saved for under a login kept for another page, listed beside a nearer one", () => {
    const out = html({
      saved: [
        { id: "near", account: "n···@example.com" },
        { id: "far", account: "f···@example.com", savedFor: "accounts.example.com" },
      ],
    });
    expect(out).toContain("Saved for accounts.example.com");
    expect(out.match(/Saved for/g)).toHaveLength(1);
  });
});
