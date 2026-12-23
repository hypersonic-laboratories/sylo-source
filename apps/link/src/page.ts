// The link pages, for a browser that has no Sylo to open the link in: the pairing link's (pairing code spec, rule 13), the downloads and that a
// code lasts under a minute; and an invite link's (`/i` and `/g`, the people spec's rules 21 and 22), the downloads and "open this link again",
// since nothing carries a link through a store, and for a phone that has Sylo and showed this page all the same (a link typed into a browser's
// address bar opens no app) where to paste the link in the app. Plain HTML with no script, which the response's Content-Security-Policy refuses anyway, and
// neither reads the fragment, which no browser sends; their look is the product's to settle.
import type { LinkConfig } from "./config.ts";
import { escapeHtml } from "./html.ts";

function download(label: string, url: URL | undefined): string {
  return url === undefined ? "" : `<li><a href="${escapeHtml(url.href)}">${label}</a></li>`;
}

function downloads(config: LinkConfig): string {
  const listed = [
    download("Sylo for iPhone and iPad", config.iosStore),
    download("Sylo for Android", config.androidStore),
    download("Sylo for desktop", config.desktopDownload),
  ].join("");
  return listed === "" ? "<p>Sylo can't be downloaded here yet.</p>" : `<ul>${listed}</ul>`;
}

export function linkPage(config: LinkConfig): string {
  return page(
    "Get Sylo",
    "This link opens Sylo on a phone that has it. Install Sylo, then scan or type a new code: each one works for under a minute.",
    config,
  );
}

/** What an invite link is for: a person's invite (`/i`), or a group's (`/g`), which the app answers with "Groups are coming" until groups exist. */
export type InviteKind = "person" | "group";

const INVITE_LINES: Readonly<Record<InviteKind, string>> = {
  person: "Someone invited you to Sylo. Get Sylo, then open this link again: the invite opens in the app.",
  group: "Someone invited you to a group on Sylo. Get Sylo, then open this link again: the invite opens in the app.",
};

/** For someone who has Sylo already. The page can't open the app with the invite: that would take a script that reads the link's secret. */
const PASTE_LINE = "Already have Sylo? Copy this link, then in the app go to Settings, People, Open an invite link, and paste it.";

/** The page an invite link opens where no Sylo answers it, a phone included: an app installed from a store can't get the link back by itself. */
export function invitePage(config: LinkConfig, kind: InviteKind): string {
  return page("You're invited to Sylo", INVITE_LINES[kind], config, kind === "person" ? PASTE_LINE : undefined);
}

function page(title: string, line: string, config: LinkConfig, after?: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>${escapeHtml(title)}</title>
<style>
body { margin: 0; padding: 48px 16px; font: 17px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
main { max-width: 32rem; margin: 0 auto; }
h1 { font-size: 28px; margin: 0 0 12px; }
ul { list-style: none; padding: 0; margin: 24px 0 0; }
li { margin: 0 0 12px; }
a { display: block; padding: 14px 16px; border: 1px solid currentColor; border-radius: 12px; color: inherit; text-decoration: none; font-weight: 600; }
</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(line)}</p>
${downloads(config)}${after === undefined ? "" : `\n<p>${escapeHtml(after)}</p>`}
</main>
</body>
</html>
`;
}
