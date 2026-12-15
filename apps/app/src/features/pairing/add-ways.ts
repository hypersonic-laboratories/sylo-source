import { t } from "@lingui/core/macro";
import { PRODUCTION_APP_HOST, STAGING_APP_HOST } from "@sylo/protocol/deployments";

/**
 * Add a device's first page: the four kinds of device a person adds, and how each one starts, so the code to scan or type is on its screen. Every
 * one signs in first and then shows a code (or, a new phone, opens its camera too): a phone and a computer by the app, a browser at Sylo on the
 * web, and Chrome by the Sylo extension. The addresses are the build's own environment's; a build with none (a local one) names none.
 */
export type AddWayKind = "phone" | "computer" | "web" | "extension";

export interface AddWay {
  readonly kind: AddWayKind;
  readonly title: string;
  readonly line: string;
}

export interface AddWayFacts {
  /** The desktop app's download page (Endpoints.downloadPage), shown without its scheme. */
  readonly downloadPage?: string | undefined;
  /** Sylo on the web's host for this build's environment (webAppHost). */
  readonly webApp?: string | undefined;
  /** Whether this build has Sylo in Chrome (RELEASE.chromeExtension, only where its Chrome Web Store item is): without it, Chrome isn't offered. */
  readonly chrome: boolean;
  /**
   * The install is pinned to a person's server: no browser way and no Chrome way, as both sign in at Sylo's own service (our web app, our
   * extension), where the person would make a second account.
   */
  readonly pinned?: boolean;
}

/** Sylo on the web's address for an environment: production's and staging's; none for a local build, whose web app is this machine's. */
export function webAppHost(environment: string | undefined): string | undefined {
  if (environment === "production") return PRODUCTION_APP_HOST;
  if (environment === "staging") return STAGING_APP_HOST;
  return undefined;
}

/** An address as a person reads it off a screen and types it: no scheme, no trailing slash ("sylo.im/download"). */
export function shownAddress(url: string | undefined): string | undefined {
  if (url === undefined || url === "") return undefined;
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname.replace(/\/$/, "");
    return `${parsed.host}${path}`;
  } catch {
    return undefined;
  }
}

export function addWays(facts: AddWayFacts): readonly AddWay[] {
  const download = shownAddress(facts.downloadPage);
  const web = facts.webApp;
  const ways: AddWay[] = [
    { kind: "phone", title: t`A phone or tablet`, line: t`Get Sylo from the App Store or Google Play, then sign in.` },
    {
      kind: "computer",
      title: t`A computer`,
      line:
        download === undefined
          ? t`Get the Sylo app for Mac, Windows or Linux, then sign in.`
          : t`Get the Sylo app for Mac, Windows or Linux at ${download}, then sign in.`,
    },
  ];
  if (facts.pinned === true) {
    return ways;
  }
  ways.push({
    kind: "web",
    title: t`A browser`,
    line: web === undefined ? t`Open Sylo on the web and sign in.` : t`Go to ${web} and sign in.`,
  });
  if (facts.chrome) {
    ways.push({ kind: "extension", title: t`Chrome on a computer`, line: t`Add Sylo from the Chrome Web Store, then open it from Chrome's toolbar.` });
  }
  return ways;
}

/** The first page's words, beside the ways: what adding does, and what is pressed here once the new device shows its code. */
export const ADD_INTRO = {
  /** A phone scans the new device's code (or shows its own, for a new phone to scan); a computer shows its own or types the other's. */
  line: (scans: boolean) =>
    scans
      ? t`Sign in on the new device, then scan the code it shows. Once you approve it, it can open your Sylo.`
      : t`Sign in on the new device. Then show a code here for it, or type the code it shows. Once you approve it, it can open your Sylo.`,
  get ways() {
    return t`On the new device`;
  },
  get scan() {
    return t`Scan the code`;
  },
  get showInstead() {
    return t`Show a code instead`;
  },
  get show() {
    return t`Show a code`;
  },
  get type() {
    return t`Type the code`;
  },
  get setUpChrome() {
    return t`Set up`;
  },
};
