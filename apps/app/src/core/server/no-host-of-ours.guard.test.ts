// A pinned install names no host of Sylo's beyond what it keeps on purpose (core/server/pinned.ts). Every module of the app that names one of our
// hosts, through the deployment table, the extension's store item or a written `sylo.im` address, is listed here with what it is on a pinned
// install: kept on purpose (and why), never reached there (and why), or one that reads the pin itself. A module added later that names our
// hosts fails this until someone says which it is, so a new way to talk to our services is never added unseen.
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** A file URL's path as TypeScript's file system names it: `B:/…` on Windows, `/…` elsewhere. */
function pathOf(url: URL): string {
  const path = decodeURIComponent(url.pathname);
  return /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path;
}

const SRC = pathOf(new URL("../../", import.meta.url));
/** The app's own modules, but its tests, its sample data and its development seeds, which no signed-in build runs. */
const sources = ts.sys
  .readDirectory(SRC, [".ts", ".tsx"])
  .map((file) => ({ name: file.slice(SRC.length), text: ts.sys.readFile(file) ?? "" }))
  .filter((file) => !/\.test\.tsx?$|(^|\/)(mock|sample[^/]*|dev-seed|seeds\.dev|[^/]*\.dev)\.tsx?$/.test(file.name));

/** Naming one of our hosts: the deployment table or the extension's store item imported, or a `sylo.im` address written, outside a comment. */
const NAMES_OURS = /from "@sylo\/protocol\/(deployments|extension-store)"|["'`][^"'`\n]*\bsylo\.im\b/;
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\/|(^|[^:])\/\/[^\n]*/g, "$1");

/** Named on purpose on a pinned install: the app is ours whichever server it uses. */
const KEPT: Readonly<Record<string, string>> = {
  "core/config/endpoints.ts": "the desktop app's download page and the call voices' samples; a pinned install's edge and backend come from its pin",
  "features/settings/links.ts": "help, terms, privacy and contact: the app's own",
  "features/settings/HelpScreen.tsx": "help and contact: the app's own",
  "features/settings/AboutScreen.tsx": "the app's own about page",
  "features/people/terms.ts": "the Terms: the app's own",
  "release.ts": "the extension's store item, which Add a device's Chrome way, left out on a pinned install, offers",
  "features/chrome/model.ts":
    "Sylo in Chrome's setup, the extension's store item: the desktop window still offers it pinned, from Your Sylo's Computer card and Computer use (Add a device leaves its way out)",
  "locales/en/chat.ts": "translated words",
  "locales/en/core.ts": "translated words",
  "locales/en/people.ts": "translated words",
  "locales/en/settings.ts": "translated words",
  "locales/es/chat.ts": "translated words",
  "locales/es/core.ts": "translated words",
  "locales/es/people.ts": "translated words",
  "locales/es/settings.ts": "translated words",
  "locales/ko/chat.ts": "translated words",
  "locales/ko/core.ts": "translated words",
  "locales/ko/people.ts": "translated words",
  "locales/ko/settings.ts": "translated words",
};

/** Never reached on a pinned install. */
const UNREACHED: Readonly<Record<string, string>> = {
  "core/errors/options.ts": "our error tracker: a pinned install starts no reporting (core/errors/reporting.ts, core/boot.ts)",
  "app/web-login.tsx": "a browser tab's login through a phone: never the desktop window (core/companion/web-login.ts), the one page that keeps a pin",
  "features/web-device/origins.ts": "the key page of a browser's device: a browser tab only, which keeps no pin; the desktop window has no key page",
  "core/devices/test-web.ts": "the key page's test device: a browser tab only, which keeps no pin",
  "core/people/test-links.ts": "the stand-ins of linking two people, which the tests alone import",
  "core/billing/web-link/words.ts": "the web billing link, which a pinned install's Plan screen never shows (core/billing/plan-surface.ts)",
  "features/chat/browser/live/waiting.ts": "the browser box's live view: a person's server has no box",
  "core/web-where/ask-extension.ts": "the where step's ask of our extension: a pinned install is never asked where its Sylo lives (state/onboarding.ts)",
};

/** Reads the pin itself, and names no host of ours on a pinned install. */
const READS_PIN: readonly string[] = [
  "core/pairing/backend.ts",
  "core/pairing/link.ts",
  "features/hub/frame.tsx",
  "features/pairing/add-ways.ts",
  "features/onboarding/consent-words.ts",
];

const naming = sources.filter((file) => NAMES_OURS.test(code(file.text))).map((file) => file.name);

describe("the hosts of ours a pinned install names", () => {
  it("are each kept on purpose, never reached there, or behind a read of the pin: a new one is a decision, made here", () => {
    const unsaid = naming.filter((name) => KEPT[name] === undefined && UNREACHED[name] === undefined && !READS_PIN.includes(name));
    expect(unsaid).toEqual([]);
  });

  it("lists nothing that names none any more", () => {
    const listed = [...Object.keys(KEPT), ...Object.keys(UNREACHED), ...READS_PIN];
    expect(listed.filter((name) => !naming.includes(name))).toEqual([]);
  });

  it("puts each module that reads the pin behind it", () => {
    for (const name of READS_PIN) {
      const text = sources.find((file) => file.name === name)?.text ?? "";
      expect(text, name).toMatch(/\bisPinned\(\)|\bpinned\b/);
    }
  });

  it("is seen (the check can fail)", () => {
    expect(sources.length).toBeGreaterThan(500);
    expect(naming.length).toBeGreaterThan(10);
  });
});
