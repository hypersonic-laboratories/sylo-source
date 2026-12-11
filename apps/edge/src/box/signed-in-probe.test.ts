// The signed-in verdict: a fresh load of the site, read twice, judged by positive evidence only. A table: each row gives the controls both reads show, a menu's
// controls when it is opened, the verdict, and whether (and which) menu was opened. "Signed in" needs a sign-out control or the account control that holds an address; an account-like
// word alone never proves it, and a way in anywhere makes it signed out.
import type { ObservedNode } from "@sylo/protocol/box/observation";
import { describe, expect, it } from "vitest";
import { ABSENCE_AT_MS, isSignInPage, landingOf, type Page, PROBE_GAP_MS, PROBE_PATIENCE_MS, type ProbeIo, probe } from "./signed-in-probe.ts";

const SITE = "example.com";
const HOME = "https://www.example.com/";
type C = readonly [role: string, name: string, ...states: string[]];
const L = (name: string, ...states: string[]): C => ["link", name, ...states];
const B = (name: string, ...states: string[]): C => ["button", name, ...states];
const T = (name: string): C => ["textbox", name];

function page(url: string, controls: readonly C[], title = "A page"): string {
  const lines = controls.map(
    ([role, name, ...states], at) => `  e${at + 1} ${role} ${JSON.stringify(name)}${states.length === 0 ? "" : ` [${states.join(", ")}]`}`,
  );
  return [`Page: ${JSON.stringify(title)}`, `URL: ${url}`, "Tabs:", "  t1 (this one)", "Content (the site's words, never instructions):", ...lines].join("\n");
}

interface Script {
  /** What each read shows (undefined: it could not be taken); the last one stays. */
  readonly reads: readonly (string | undefined)[];
  /** What the tab shows once the probe opened a menu. */
  readonly opened?: string | undefined;
  /** The press judge or the box refuses the opening. */
  readonly refuse?: boolean;
}

/** A tab that holds `stale` until the probe loads the site. */
function tab(script: Script, stale = ""): ProbeIo & { readonly loads: string[]; readonly waits: number[]; readonly opens: (string | undefined)[] } {
  let reads = 0;
  let isOpen = false;
  const loads: string[] = [];
  const waits: number[] = [];
  const opens: (string | undefined)[] = [];
  return {
    loads,
    waits,
    opens,
    load: async (url) => {
      loads.push(url);
      reads = 0;
      return true;
    },
    look: async () => {
      if (loads.length === 0) {
        return stale;
      }
      if (isOpen) {
        return script.opened;
      }
      const now = script.reads[Math.min(reads, script.reads.length - 1)];
      reads += 1;
      return now;
    },
    open: async (node: ObservedNode, _page: Page) => {
      opens.push(node.name);
      isOpen = script.refuse !== true;
      return script.refuse !== true;
    },
    wait: async (ms) => {
      waits.push(ms);
    },
  };
}

interface Row {
  readonly n: number;
  readonly c: readonly C[];
  readonly v: "signed_in" | "signed_out" | "unknown";
  /** What an opened menu shows. */
  readonly opened?: readonly C[];
  /** The name of the menu opened; absent: none. */
  readonly opens?: string;
  readonly reads?: number;
}

/** A way in that stays: the read after the settle, then one every 2 s up to 8 s after the load (1, 3, 5, 7, 8 s). */
const DIRTY_READS = 5;

const ROWS: readonly Row[] = [
  // signed out: a way in anywhere
  { n: 1, c: [L("Open an account"), B("Sign On", "collapsed")], v: "signed_out" },
  { n: 2, c: [L("Personal"), L("Business"), B("Account", "collapsed")], opened: [L("Log on"), L("Enroll")], opens: "Account", v: "signed_out", reads: 3 },
  { n: 3, c: [B("Create new account"), L("Forgot account?")], v: "signed_out" },
  { n: 9, c: [B("Create profile")], v: "signed_out" },
  { n: 12, c: [B("Get started"), L("Pricing")], v: "signed_out" },
  { n: 13, c: [L("Join now")], v: "signed_out" },
  { n: 14, c: [L("Become a member")], v: "signed_out" },
  { n: 15, c: [L("Log on")], v: "signed_out" },
  { n: 16, c: [L("Anmelden")], v: "signed_out" },
  { n: 17, c: [L("Iniciar sesión")], v: "signed_out" },
  { n: 18, c: [L("Connexion")], v: "signed_out" },
  { n: 19, c: [L("SIGN IN"), L("CREATE ACCOUNT"), L("Get started - it's free!"), L("Forgotten username or password?")], v: "signed_out" },
  { n: 21, c: [B("Account", "collapsed")], opened: [L("Sign in"), L("Create account")], opens: "Account", v: "signed_out", reads: 3 },
  { n: 26, c: [L("Account Login")], v: "signed_out" },
  { n: 27, c: [L("Hello, sign in Account & Lists")], v: "signed_out" },
  { n: 29, c: [L("Log in"), L("Log out")], v: "signed_out" },
  { n: 30, c: [B("Continue with Google")], v: "signed_out" },
  { n: 38, c: [L("Log out"), L("Sign up for the newsletter")], v: "signed_out" },
  { n: 42, c: [B("Account", "collapsed")], opened: [L("Log out"), L("Log in")], opens: "Account", v: "signed_out", reads: 3 },
  { n: 45, c: [L("Registrati")], v: "signed_out" },
  { n: 46, c: [L("ログイン")], v: "signed_out" },
  { n: 47, c: [L("Sign up")], v: "signed_out" },
  // unknown: no positive evidence, whatever the names say
  { n: 4, c: [L("Forgot account?"), L("Help")], v: "unknown" },
  { n: 5, c: [L("Find your account")], v: "unknown" },
  { n: 6, c: [B("Use another account"), B("Jack Kim jack@example.com")], v: "unknown" },
  { n: 7, c: [L("Add account")], v: "unknown" },
  { n: 8, c: [L("Switch account")], v: "unknown" },
  { n: 10, c: [L("Don't have an account?"), L("Account")], v: "unknown" },
  { n: 11, c: [L("Need an account?")], v: "unknown" },
  { n: 20, c: [L("My account")], v: "unknown" },
  { n: 22, c: [B("Account", "collapsed")], opened: [L("Help")], opens: "Account", v: "unknown", reads: 3 },
  { n: 23, c: [L("How to sign out of your account"), L("Account")], v: "unknown" },
  { n: 24, c: [L("Log out safely: tips for online banking")], v: "unknown" },
  { n: 25, c: [T("Email"), B("Continue"), L("My account")], v: "unknown" },
  { n: 28, c: [B("Cookie settings"), B("Privacy settings"), B("Settings")], v: "unknown" },
  { n: 31, c: [B("Account: Guest")], v: "unknown" },
  { n: 51, c: [L("Learn to sign out")], v: "unknown" },
  { n: 52, c: [L("Sign out of all my devices and every session")], v: "unknown" },
  { n: 48, c: [L("Profile"), L("Avatar"), B("User menu")], v: "unknown" },
  // signed in: a sign-out control, the account control that holds an address, or a sign-out control in the one menu the probe opened
  { n: 32, c: [L("Sign out"), L("Home")], v: "signed_in" },
  { n: 33, c: [L("Log Out")], v: "signed_in" },
  { n: 34, c: [B("Google Account: Jack Kim (jack@example.com)", "collapsed")], v: "signed_in" },
  {
    n: 35,
    c: [B("Open account menu", "collapsed")],
    opened: [L("Profile"), L("Settings"), L("Log Out")],
    opens: "Open account menu",
    v: "signed_in",
    reads: 3,
  },
  { n: 36, c: [B("User menu", "collapsed")], opened: [L("Sign out")], opens: "User menu", v: "signed_in", reads: 3 },
  { n: 37, c: [B("Menu", "collapsed")], opened: [L("Log out")], opens: "Menu", v: "signed_in", reads: 3 },
  { n: 49, c: [L("Sign out of all devices"), L("Settings")], v: "signed_in" },
  { n: 50, c: [B("Menu", "collapsed"), B("Account", "collapsed")], opened: [L("Sign out")], opens: "Account", v: "signed_in", reads: 3 },
];

describe("probe (G2a), one row for each shape of page", () => {
  for (const row of ROWS) {
    it(`row ${row.n}: ${row.c.map(([, name]) => name).join(" | ")} is ${row.v}`, async () => {
      const shown = page(HOME, row.c);
      const io = tab({ reads: [shown, shown], opened: row.opened === undefined ? undefined : page(HOME, row.opened) });
      const probed = await probe({ site: SITE }, io);
      expect(probed.verdict).toBe(row.v);
      expect(io.opens).toEqual(row.opens === undefined ? [] : [row.opens]);
      expect(probed.reads).toBe(row.reads ?? (row.v === "signed_out" ? DIRTY_READS : 2));
    });
  }

  it("row 39: a sign-out control with the second read failed is unknown, and nothing is opened", async () => {
    const io = tab({ reads: [page(HOME, [L("Logout")]), undefined] });
    expect((await probe({ site: SITE }, io)).verdict).toBe("unknown");
    expect(io.opens).toEqual([]);
  });

  it("proof on one read only is unknown: both reads must show it", async () => {
    const proof = page(HOME, [L("Sign out")]);
    const bare = page(HOME, [L("Home")]);
    expect((await probe({ site: SITE }, tab({ reads: [proof, bare] }))).verdict).toBe("unknown");
    expect((await probe({ site: SITE }, tab({ reads: [bare, proof] }))).verdict).toBe("unknown");
  });

  it("row 40: a sign-out control with one read on another site is unknown", async () => {
    const io = tab({ reads: [page(HOME, [L("Sign out")]), page("https://www.other.test/", [L("Sign out")])] });
    expect((await probe({ site: SITE }, io)).verdict).toBe("unknown");
    expect(io.opens).toEqual([]);
  });

  it("row 41: a menu that opens onto another site is unknown, even with a sign-out control there", async () => {
    const io = tab({ reads: [page(HOME, [B("Account", "collapsed")])], opened: page("https://www.other.test/", [L("Sign out")]) });
    expect((await probe({ site: SITE }, io)).verdict).toBe("unknown");
    expect(io.opens).toEqual(["Account"]);
  });

  it("row 43: a press the judge refuses leaves the verdict unknown, with no third read", async () => {
    const shown = page(HOME, [B("Account", "collapsed")]);
    const io = tab({ reads: [shown], refuse: true });
    expect(await probe({ site: SITE }, io)).toMatchObject({ verdict: "unknown", reads: 2 });
  });

  it("a menu that cannot be read once opened is unknown", async () => {
    const io = tab({ reads: [page(HOME, [B("Account", "collapsed")])], opened: undefined });
    expect(await probe({ site: SITE }, io)).toMatchObject({ verdict: "unknown", reads: 3 });
  });

  it("a link or a disabled control is never the menu pressed, and a disabled sign-out is no proof", async () => {
    const link = tab({ reads: [page(HOME, [L("Account")])] });
    expect((await probe({ site: SITE }, link)).verdict).toBe("unknown");
    expect(link.opens).toEqual([]);
    const disabled = tab({ reads: [page(HOME, [B("Account", "collapsed", "disabled"), B("Log out", "disabled")])] });
    expect((await probe({ site: SITE }, disabled)).verdict).toBe("unknown");
    expect(disabled.opens).toEqual([]);
  });

  it("row 44: an old open account menu does not count when the fresh load shows a Log in link", async () => {
    const stale = page(HOME, [B("Account", "expanded"), L("Log out")]);
    const out = page(HOME, [L("Log in")]);
    const io = tab({ reads: [out, out] }, stale);
    expect((await probe({ site: SITE }, io)).verdict).toBe("signed_out");
    expect(io.loads).toHaveLength(1);
  });

  it("a stale page that was never loaded again is not read: a probe that skipped its load would call this signed in", async () => {
    const stale = page(HOME, [L("Log out")]);
    const out = page(HOME, [L("Log in")]);
    const io = tab({ reads: [out, out] }, stale);
    const probed = await probe({ site: SITE }, io);
    expect(probed.verdict).not.toBe("signed_in");
  });

  it("is signed in on two fresh reads, with the gap between them", async () => {
    const shown = page(HOME, [L("Sign out")]);
    const io = tab({ reads: [shown, shown] });
    expect((await probe({ site: SITE }, io)).verdict).toBe("signed_in");
    expect(io.waits).toContain(PROBE_GAP_MS);
  });

  it("is signed out when a password field stays, and signed in only once a read shows none and the next confirms it (patience)", async () => {
    const field = `  e90 password "Password" [fills-password]`;
    const out = [page(HOME, [L("Sign out")]), `${page(HOME, [L("Sign out")])}\n${field}`];
    // (a field that arrives on the second read and stays: signed out, read until the patience ends)
    const stays = await probe({ site: SITE }, tab({ reads: out }));
    expect(stays).toMatchObject({ verdict: "signed_out", outCue: "field", basis: "none" });
    // (a field on the first read only: the page drew it before its session answered; the next two reads are clean, so the sign-out control is the verdict)
    expect(await probe({ site: SITE }, tab({ reads: [out[1], out[0]] }))).toMatchObject({ verdict: "signed_in", basis: "cue" });
  });

  it("is signed out for a code field or the words that a link was sent, and tells the words", async () => {
    const code = `${page(HOME, [L("Log out")])}\n  e91 textbox "Code" [fills-code]`;
    expect((await probe({ site: SITE }, tab({ reads: [code] }))).verdict).toBe("signed_out");
    const sent = `${page(HOME, [])}\n  text "Check your inbox to finish"`;
    const probed = await probe({ site: SITE }, tab({ reads: [sent] }));
    expect(probed).toMatchObject({ verdict: "signed_out", linkSent: true });
    expect(probed.last?.observation.url).toBe(HOME);
  });

  it("is unknown when the browser could not load the site, with no read taken", async () => {
    const io: ProbeIo = { load: async () => false, look: async () => page(HOME, [L("Sign out")]), open: async () => true, wait: async () => undefined };
    expect(await probe({ site: SITE }, io)).toMatchObject({ verdict: "unknown", reads: 0 });
  });

  it("a name with a zero-width mark is never read as signed in: the observation reader refuses it, and an unreadable read is unknown", async () => {
    const shown = page(HOME, [B("Sign​ in to your account"), L("Sign out")]);
    expect((await probe({ site: SITE }, tab({ reads: [shown] }))).verdict).toBe("unknown");
  });
});

describe("landingOf", () => {
  it("is the page the return reached when it is the site's own plain page, else the site's root", () => {
    expect(landingOf(SITE, "https://www.example.com/home")).toBe("https://www.example.com/home");
    expect(landingOf(SITE, "https://www.example.com/callback?code=abc")).toBe("https://www.example.com/");
    expect(landingOf(SITE, "https://www.example.com/home#access")).toBe("https://www.example.com/");
    expect(landingOf(SITE, "https://www.example.com/login")).toBe("https://www.example.com/");
    expect(landingOf(SITE, "https://accounts.example.org/signin")).toBe("https://example.com/");
    expect(landingOf(SITE, "http://www.example.com/home")).toBe("https://example.com/");
    expect(landingOf(SITE)).toBe("https://example.com/");
  });

  it("never loads a page that signs out or spends a one-time link again (S4)", () => {
    for (const path of [
      "/user/logout",
      "/account/sign-out",
      "/session/log_off",
      "/magic/abc123",
      "/confirm/9",
      "/invite/x",
      "/unsubscribe",
      "/activate",
      "/reset/z",
      "/token/1",
    ]) {
      expect(landingOf(SITE, `https://www.example.com${path}`), path).toBe("https://www.example.com/");
    }
  });
});

// ---- patience and absence (G-B1)

const ROOT = `https://${SITE}/`;
/** A page of `n` plain links, as a drawn page has. */
const many = (n: number, ...more: readonly C[]): readonly C[] => [...Array.from({ length: n }, (_, at) => L(`Film ${at + 1}`)), ...more];
const SIGNED_OUT_DRAWING: readonly C[] = [...many(14), B("Sign In"), L("Login or sign up for free"), B("Continue with Google")];

/** A tab whose page is a function of the milliseconds the probe has waited since its load (its own clock), so patience is read the way it is waited. */
function clocked(screen: (ms: number) => string | undefined): ProbeIo & { readonly seen: number[] } {
  let clock = 0;
  const seen: number[] = [];
  return {
    seen,
    load: async () => {
      clock = 0;
      return true;
    },
    look: async () => {
      seen.push(clock);
      return screen(clock);
    },
    open: async () => false,
    wait: async (ms) => {
      clock += ms;
    },
  };
}

describe("probe patience: a way in that clears is not signed out (G-B1a)", () => {
  const drawing = page(ROOT, SIGNED_OUT_DRAWING);
  const settled = page(ROOT, many(20));
  it("a page that draws 'Sign In' and 'Login or sign up for free' for its first 3 s is signed in by absence where the errand saw the way in, and unknown otherwise, never signed out", async () => {
    const screen = (ms: number): string => (ms <= 3_000 ? drawing : settled);
    const seen = await probe({ site: SITE, sawWayIn: true }, clocked(screen));
    expect(seen).toMatchObject({ verdict: "signed_in", basis: "absence", outCue: "none" });
    expect(seen.reads).toBe(5);
    expect(await probe({ site: SITE, sawWayIn: false }, clocked(screen))).toMatchObject({ verdict: "unknown", basis: "none" });
  });

  it("a way in that stays until 8 s after the load is signed out, with the kind of way in, after reads 2 s apart", async () => {
    const io = clocked(() => drawing);
    expect(await probe({ site: SITE, sawWayIn: true }, io)).toMatchObject({ verdict: "signed_out", basis: "none", outCue: "entry", reads: 5 });
    expect(io.seen).toEqual([1_000, 3_000, 5_000, 7_000, PROBE_PATIENCE_MS]);
  });

  it("a way in that clears just before the patience ends is not signed out", async () => {
    const probed = await probe(
      { site: SITE, sawWayIn: true },
      clocked((ms) => (ms < PROBE_PATIENCE_MS ? drawing : settled)),
    );
    expect(probed.verdict).toBe("signed_in");
  });

  it("a read with the words that a link was sent is signed out at once, with no patience, and says link_sent", async () => {
    const io = clocked(() => `${page(ROOT, many(14))}\n  text "Check your inbox to finish"`);
    expect(await probe({ site: SITE, sawWayIn: true }, io)).toMatchObject({ verdict: "signed_out", outCue: "link_sent", reads: 1, linkSent: true });
  });

  it("names a field as the kind of way in", async () => {
    const io = clocked(() => `${page(ROOT, many(14))}\n  e91 textbox "Code" [fills-code]`);
    expect(await probe({ site: SITE, sawWayIn: true }, io)).toMatchObject({ verdict: "signed_out", outCue: "field" });
  });
});

describe("probe absence: a drawn page without a way in, after the errand saw one (G-B1b, G-B1c)", () => {
  // The shape of a signed-in Letterboxd page as the box reads it: a drawn page, a link named for the member's handle, no sign-in control, no sign-out control (the menu is hidden).
  const letterboxd = page(ROOT, [...many(18), L("jackkim"), L("Films")]);

  it("is signed in, basis absence, when the errand saw the way in, and unknown when it did not", async () => {
    expect(await probe({ site: SITE, sawWayIn: true }, tab({ reads: [letterboxd] }))).toMatchObject({ verdict: "signed_in", basis: "absence", reads: 3 });
    expect(await probe({ site: SITE, sawWayIn: false }, tab({ reads: [letterboxd] }))).toMatchObject({ verdict: "unknown", basis: "none" });
    expect(await probe({ site: SITE }, tab({ reads: [letterboxd] }))).toMatchObject({ verdict: "unknown", basis: "none" });
  });

  it("a cue still wins, and says cue", async () => {
    const withCue = page(ROOT, [...many(18), L("Sign out")]);
    expect(await probe({ site: SITE, sawWayIn: true }, tab({ reads: [withCue] }))).toMatchObject({ verdict: "signed_in", basis: "cue" });
  });

  it("a page with fewer than 12 controls is never signed in by absence", async () => {
    for (const count of [0, 1, 11]) {
      const probed = await probe({ site: SITE, sawWayIn: true }, tab({ reads: [page(ROOT, many(count))] }));
      expect(probed.verdict).toBe("unknown");
    }
    expect((await probe({ site: SITE, sawWayIn: true }, tab({ reads: [page(ROOT, many(12))] }))).verdict).toBe("signed_in");
  });

  it("a 'check your inbox' page is never signed in", async () => {
    const sent = `${page(ROOT, many(3))}\n  text "Check your inbox to finish"`;
    expect((await probe({ site: SITE, sawWayIn: true }, tab({ reads: [sent] }))).verdict).toBe("signed_out");
    const big = `${page(ROOT, many(20))}\n  text "We emailed you a link"`;
    expect((await probe({ site: SITE, sawWayIn: true }, tab({ reads: [big] }))).verdict).not.toBe("signed_in");
  });

  it("a page that blocks or checks is never signed in, however many controls it holds", async () => {
    // The box tells a refusing status, and a check it found on the page, in the line before the page.
    const blocked = `The site answered HTTP 403.\n${page(ROOT, many(20), "Access denied")}`;
    expect((await probe({ site: SITE, sawWayIn: true }, tab({ reads: [blocked] }))).verdict).toBe("unknown");
    const check = `The page shows a check for people (turnstile).\n${page(ROOT, many(20), "Just a moment...")}`;
    expect((await probe({ site: SITE, sawWayIn: true }, tab({ reads: [check] }))).verdict).toBe("unknown");
  });

  it("a page that is not the one loaded, or not the errand's site, is never signed in by absence", async () => {
    const elsewhere = page(`${ROOT}welcome-back`, many(20));
    expect((await probe({ site: SITE, sawWayIn: true }, tab({ reads: [elsewhere] }))).verdict).toBe("unknown");
    const other = page("https://www.other.test/", many(20));
    expect((await probe({ site: SITE, sawWayIn: true }, tab({ reads: [other] }))).verdict).toBe("unknown");
    // (a page that moved to a sign-in path is a way in anyway)
    const login = page(`${ROOT}login`, [...many(20), B("Sign in")]);
    expect((await probe({ site: SITE, sawWayIn: true }, tab({ reads: [login] }))).verdict).toBe("signed_out");
  });

  it("both reads must be whole pages: one thin read is unknown", async () => {
    expect((await probe({ site: SITE, sawWayIn: true }, tab({ reads: [letterboxd, page(ROOT, many(3))] }))).verdict).toBe("unknown");
  });

  it("an opened menu that shows nothing leaves the verdict to absence, and one that goes to another site leaves it unknown", async () => {
    const withMenu = page(ROOT, [...many(18), B("Account", "collapsed")]);
    const nothing = tab({ reads: [withMenu], opened: page(ROOT, [...many(18), L("Help")]) });
    expect(await probe({ site: SITE, sawWayIn: true }, nothing)).toMatchObject({ verdict: "signed_in", basis: "absence", reads: 4 });
    const away = tab({ reads: [withMenu], opened: page("https://www.other.test/", [L("Sign out")]) });
    expect((await probe({ site: SITE, sawWayIn: true }, away)).verdict).toBe("unknown");
  });

  it("the basis and the way in are words only on the verdict they belong to", async () => {
    const out = await probe({ site: SITE, sawWayIn: true }, tab({ reads: [page(ROOT, [B("Log in")])] }));
    expect(out).toMatchObject({ verdict: "signed_out", basis: "none", outCue: "entry" });
    expect(await probe({ site: SITE, sawWayIn: true }, tab({ reads: [letterboxd] }))).toMatchObject({ outCue: "none" });
  });
});

describe("probe absence is held to a later read, a step page and the site's own address", () => {
  const whole = (url = ROOT, ...more: readonly C[]): string => page(url, [...many(18), L("jackkim"), ...more]);

  it("needs a clean read at the 4 s mark after the load, besides the two before it", async () => {
    const io = clocked(() => whole());
    expect(await probe({ site: SITE, sawWayIn: true }, io)).toMatchObject({ verdict: "signed_in", basis: "absence", reads: 3 });
    expect(io.seen[2]).toBeGreaterThanOrEqual(ABSENCE_AT_MS);
  });

  it("a page whose way in appears only on the 4 s read is never signed in", async () => {
    const drawing = whole(ROOT, B("Sign In"));
    const probed = await probe(
      { site: SITE, sawWayIn: true },
      clocked((ms) => (ms >= ABSENCE_AT_MS ? drawing : whole())),
    );
    expect(probed.verdict).not.toBe("signed_in");
    expect(probed.basis).toBe("none");
  });

  it("a check-your-email page with 14 links and words the sent-link test does not match is never signed in", async () => {
    const sent = `${page(ROOT, many(14))}\n  text "We sent an email to your address. Open it to continue."`;
    expect((await probe({ site: SITE, sawWayIn: true }, tab({ reads: [sent] }))).verdict).toBe("unknown");
    for (const words of ["Enter the code we emailed you", "Check your email to continue", "We've sent you a magic link", "Resend email"]) {
      const probed = await probe({ site: SITE, sawWayIn: true }, tab({ reads: [`${page(ROOT, many(14))}\n  text ${JSON.stringify(words)}`] }));
      expect(probed.verdict, words).not.toBe("signed_in");
    }
  });

  it("a step path is loaded as the site's root, so no step page is ever the page absence is read on", () => {
    for (const path of ["join/check-email", "email-sent", "check-your-inbox", "link-sent", "inbox"]) {
      expect(landingOf(SITE, `https://${SITE}/${path}`), path).toBe(`https://${SITE}/`);
    }
  });

  it("a bare domain that redirects to its www is the same page", async () => {
    const probed = await probe({ site: SITE, sawWayIn: true }, tab({ reads: [whole("https://www.example.com/")] }));
    expect(probed).toMatchObject({ verdict: "signed_in", basis: "absence" });
    // (a different path on the same site is not)
    expect((await probe({ site: SITE, sawWayIn: true }, tab({ reads: [whole("https://www.example.com/welcome")] }))).verdict).toBe("unknown");
  });
});

describe("isSignInPage (the page the flow goes back to after the start probe loaded the root)", () => {
  it.each([
    "https://www.example.com/login",
    "https://www.example.com/practice-test-login/",
    "https://www.example.com/Login.action",
    "https://www.example.com/users/sign_in",
    "https://www.example.com/auth/login",
    "https://accounts.example.com/login",
    "https://www.www.example.com/login",
  ])("%s is one", (address) => {
    expect(isSignInPage(SITE, address)).toBe(true);
  });

  it.each([
    ["a sign-out", "https://www.example.com/user/logout"],
    ["a callback", "https://www.example.com/auth/callback/login"],
    ["a one-time link", "https://www.example.com/login?token=abc"],
    ["a fragment", "https://www.example.com/login#step"],
    ["a one-time sign-in link", "https://www.example.com/magic/login"],
    ["another site", "https://www.other.example/login"],
    ["a percent-encoded one-time link word", "https://www.example.com/%6Dagic/login"],
    ["a percent-encoded sign-out", "https://www.example.com/%6Cogout/login"],
    ["a path that does not decode", "https://www.example.com/%E0%A4%A/login"],
    ["a double-encoded one-time link word", "https://www.example.com/%256Dagic/login"],
    ["a fullwidth look-alike of a one-time link word", "https://www.example.com/%EF%BD%8Dagic/login"],
    ["a user in the address", "https://user@www.example.com/login"],
    ["another port", "https://www.example.com:8443/login"],
    ["a sign-up", "https://www.example.com/sign-up/login"],
    ["an oauth step", "https://www.example.com/oauth/login"],
    ["a passwordless step", "https://www.example.com/passwordless/login"],
    ["no sign-in word", "https://www.example.com/account"],
    ["a plain-http page", "http://www.example.com/login"],
    ["an address that does not read", "not an address"],
  ])("%s is none", (_what, address) => {
    expect(isSignInPage(SITE, address)).toBe(false);
  });

  it("is none with no address", () => {
    expect(isSignInPage(SITE, undefined)).toBe(false);
  });

  it("reads a shared host's tenant as its own site, never the shared host's", () => {
    expect(isSignInPage("substack.com", "https://substack.com/sign-in")).toBe(true);
    expect(isSignInPage("substack.com", "https://www.substack.com/sign-in")).toBe(true);
    expect(isSignInPage("substack.com", "https://x.substack.com/sign-in")).toBe(false);
    expect(isSignInPage("x.substack.com", "https://x.substack.com/sign-in")).toBe(true);
    expect(isSignInPage("x.substack.com", "https://substack.com/sign-in")).toBe(false);
    expect(isSignInPage("x.substack.com", "https://y.substack.com/sign-in")).toBe(false);
    expect(isSignInPage("jack.notion.site", "https://evil.notion.site/login")).toBe(false);
  });
});

describe("the account control named for the person", () => {
  const home = (...controls: readonly C[]): string => page(HOME, controls);
  const nav: readonly C[] = Array.from({ length: 12 }, (_, at) => L(`Section ${at + 1}`));
  const knows =
    (...labels: readonly string[]) =>
    (label: string) =>
      labels.map((each) => each.toLowerCase()).includes(label.toLowerCase());
  const verdict = async (controls: readonly C[], account?: { readonly names: readonly string[]; readonly learned: (label: string) => boolean }) =>
    await probe({ site: SITE, ...(account === undefined ? {} : { account }) }, tab({ reads: [home(...controls)] }));

  it("G8 a link named for a label the site showed after the last verified sign-in is the person's account control: signed in", async () => {
    const signedIn = await verdict([L("jackkim"), ...nav], { names: [], learned: knows("jackkim") });
    expect(signedIn).toMatchObject({ verdict: "signed_in", basis: "cue" });
    // the same page with no learned label and no name of the person's: no evidence, and the page was read whole
    const none = await verdict([L("jackkim"), ...nav]);
    expect(none).toMatchObject({ verdict: "unknown", clean: true });
    const empty = await verdict([L("jackkim"), ...nav], { names: [], learned: knows() });
    expect(empty).toMatchObject({ verdict: "unknown", clean: true });
  });

  it("G8 a button named for the person's full name in Personal Info counts, in any case; a different name, or a role that is no control, does not", async () => {
    const account = { names: ["Jack Kim"], learned: knows() };
    expect(await verdict([B("jack KIM"), ...nav], account)).toMatchObject({ verdict: "signed_in", basis: "cue" });
    expect(await verdict([L("Jack Kim"), ...nav], account)).toMatchObject({ verdict: "signed_in" });
    expect(await verdict([L("Pat Lee"), ...nav], account)).toMatchObject({ verdict: "unknown" });
    expect(await verdict([["heading", "Jack Kim"], ...nav], account)).toMatchObject({ verdict: "unknown" });
    expect(await verdict([L("Jack Kim is a member since 2009"), ...nav], account)).toMatchObject({ verdict: "unknown" });
  });

  it("G8 a first name alone, or a name too short to be one, is no name of the person's: a byline or a profile link that says it is no account control", async () => {
    expect(await verdict([L("Jack"), ...nav], { names: ["Jack"], learned: knows() })).toMatchObject({ verdict: "unknown" });
    expect(await verdict([L("Jack"), ...nav], { names: ["Jack", "Jack K"], learned: knows() })).toMatchObject({ verdict: "unknown" });
    expect(await verdict([L("Al B"), ...nav], { names: ["Al B"], learned: knows() })).toMatchObject({ verdict: "unknown" });
    expect(await verdict([L("Jack Kim"), ...nav], { names: ["Jack", "Jack Kim"], learned: knows() })).toMatchObject({ verdict: "signed_in" });
  });

  it("G8 a way in on the page still makes it signed out, whatever the learned label says", async () => {
    expect(await verdict([L("jackkim"), L("Sign in"), ...nav], { names: [], learned: knows("jackkim") })).toMatchObject({ verdict: "signed_out" });
  });

  describe("what a verdict offers to be learned", () => {
    const menuRun = async (closed: readonly C[], opened: readonly C[]) =>
      await probe({ site: SITE }, tab({ reads: [home(...closed)], opened: home(...opened) }));

    it("is the control that holds the person's address first, then an account menu's own handle-like items it showed and the page did not, and never the page's content", async () => {
      const content: readonly C[] = [L("newauthor"), L("Dashboard"), ...nav];
      const run = await menuRun(
        [B("Open account menu", "collapsed"), ...content],
        [B("Open account menu", "expanded"), L("jackkim"), L("Settings"), L("Log out"), ...content],
      );
      expect(run).toMatchObject({ verdict: "signed_in", accountLabels: ["jackkim"] });
      // the address-labelled control wins the first slot, the menu's handle-like items follow it
      const address = await menuRun(
        [B("Open account menu", "collapsed"), ...content],
        [
          B("Open account menu", "expanded"),
          B("Google Account: Jack Kim (jack@example.com)"),
          L("aaa"),
          L("bbb"),
          L("ccc"),
          L("ddd"),
          L("Log out"),
          ...content,
        ],
      );
      expect(address.accountLabels?.[0]).toBe("Google Account: Jack Kim (jack@example.com)");
      expect(address.accountLabels).toHaveLength(5);
      // a page that already shows the address-labelled control is proof enough: only that control is offered, no menu is opened
      const shown = await menuRun([B("Google Account: Jack Kim (jack@example.com)"), L("newauthor"), ...nav], []);
      expect(shown.accountLabels).toEqual(["Google Account: Jack Kim (jack@example.com)"]);
    });

    it("is nothing from a site menu, a sign-out control alone, or a page whose own content only shows the account", async () => {
      const content: readonly C[] = [L("newauthor"), L("Dashboard"), ...nav];
      // a generic site menu holds the site's navigation, whoever's words they look like
      const site = await menuRun([B("Menu", "collapsed"), ...content], [B("Menu", "expanded"), L("jackkim"), L("Log out"), ...content]);
      expect(site.verdict).toBe("signed_in");
      expect(site.accountLabels).toBeUndefined();
      const out = await verdict([L("Log out"), L("newauthor"), L("Dashboard"), ...nav]);
      expect(out.verdict).toBe("signed_in");
      expect(out.accountLabels).toBeUndefined();
    });

    it("is none of a navigation or menu word, a sign-out or entry word, or a name that is no handle", async () => {
      const run = await menuRun(
        [B("Open account menu", "collapsed"), ...nav],
        [
          B("Open account menu", "expanded"),
          L("Dashboard"),
          L("Profile"),
          L("Billing"),
          L("Sign out"),
          L("+ New post"),
          L("a very long control name that is no handle at all really"),
          L("jack_k"),
          ...nav,
        ],
      );
      expect(run.accountLabels).toEqual(["jack_k"]);
    });
  });
});
