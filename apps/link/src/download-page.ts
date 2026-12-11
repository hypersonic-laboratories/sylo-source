// The download page at /download: the installer for the computer the request comes from first, with its version, size and SHA-256, and
// the other systems' behind a quiet "Other systems". Plain HTML with no script, which the response's Content-Security-Policy refuses anyway,
// in the app's own colours and type. With nothing released yet it says so, and offers nothing.
import { escapeHtml } from "./html.ts";
import { type Release, type ReleaseFile, releaseFilePath, SIGNED_SUMS, SUMS } from "./release.ts";
import type { ReleaseKey } from "./release-key.ts";
import { SYSTEM_INFO, SYSTEMS, type System } from "./systems.ts";

export interface DownloadPageInput {
  /** The release on offer, or none yet. */
  readonly release: Release | undefined;
  /** The computer the request comes from, when it's one with a desktop app. */
  readonly system: System | undefined;
  /** The Linux key, shown only beside a release whose sums it signed. */
  readonly key: ReleaseKey | undefined;
  readonly signedSums: boolean;
}

// The brand mark (assets/brand/sylo-logo.svg), inline: the page may load nothing.
// BEGIN GENERATED logo:mark (tools/make-logo.py from assets/brand/sylo-logo.svg; do not edit)
const MARK = `<svg class="mark" width="36" height="40" role="img" aria-label="Sylo" viewBox="213 121 182 205"><defs><radialGradient id="mark" cx="304" cy="118" r="215" gradientUnits="userSpaceOnUse" gradientTransform="translate(304 118) scale(.62 1) translate(-304 -118)"><stop offset=".1" stop-color="#E5BDE9"/><stop offset=".55" stop-color="#6DBBE5"/><stop offset="1" stop-color="#2F7EC0"/></radialGradient></defs><path d="M318.4 127.38L375.8 144.35A24 24 0 0 1 393 167.36L393 234.812C393 264.72 375.383 291.821 348.051 303.963L317.8 317.4A34 34 0 0 1 290.2 317.4L259.949 303.963C232.617 291.821 215 264.72 215 234.812L215 167.32A24 24 0 0 1 232.14 144.32L288.79 127.42A52 52 0 0 1 318.4 127.38Z" fill="url(#mark)"/><path d="M233.67 158.57A2.6 2.6 0 0 1 232.32 155.43L232.42 155.12A2.51 2.51 0 0 1 235.66 153.53L301.96 177.49A6 6 0 0 0 306.04 177.49L372.34 153.53A2.51 2.51 0 0 1 375.58 155.12L375.68 155.44A2.6 2.6 0 0 1 374.34 158.58L314.64 187.45A5 5 0 0 0 311.83 191.66L306.47 284.13A2.34 2.34 0 0 1 304.13 286.33L303.88 286.33A2.34 2.34 0 0 1 301.54 284.11L296.66 191.69A5 5 0 0 0 293.83 187.45Z" fill="#fff"/></svg>`;
// END GENERATED logo:mark

// The app's tokens (apps/app/src/design/tokens.ts): canvas, text, sunken, the inverse pill of its primary button, link and focus colours.
const STYLE = `
:root { color-scheme: light dark; --bg: #FFFFFF; --text: #111217; --muted: #5D5D68; --sunken: #F1F2F6; --line: rgba(17,18,23,.14);
  --pill: #18181B; --pill-hover: #2B2B31; --on-pill: #FFFFFF; --link: #1F64A3; --focus: #2F7EC0; }
@media (prefers-color-scheme: dark) { :root { --bg: #0B0B0C; --text: #F5F5F6; --muted: #B0B0B8; --sunken: #1C1C20; --line: rgba(255,255,255,.16);
  --pill: #F2F2F3; --pill-hover: #FFFFFF; --on-pill: #0B0B0C; --link: #7CBCF0; --focus: #7CBCF0; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 17px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  -webkit-font-smoothing: antialiased; }
main { max-width: 34rem; margin: 0 auto; padding: 72px 16px 64px; }
.mark { display: block; margin: 0 0 28px; }
h1 { font-size: 40px; line-height: 44px; letter-spacing: -0.02em; font-weight: 700; margin: 0 0 8px; }
h2 { font-size: 20px; line-height: 26px; font-weight: 650; margin: 0 0 2px; }
p { margin: 0; }
.lede, .needs { color: var(--muted); }
.test { margin: 12px 0 0; padding: 10px 14px; background: var(--sunken); border-radius: 12px; font-size: 15px; line-height: 21px; }
.actions { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 12px; margin: 28px 0 16px; }
.others .actions { margin: 14px 0 12px; }
.button { display: flex; align-items: center; justify-content: center; min-height: 52px; padding: 12px 20px; border-radius: 999px;
  border: 1px solid var(--line); color: var(--text); font-weight: 600; text-decoration: none; text-align: center; }
.button:hover { background: var(--sunken); }
.button.primary { background: var(--pill); border-color: var(--pill); color: var(--on-pill); min-height: 60px; font-size: 18px; }
.button.primary:hover { background: var(--pill-hover); }
a:focus-visible, summary:focus-visible { outline: 2px solid var(--focus); outline-offset: 3px; }
.file { font-size: 13px; line-height: 18px; color: var(--muted); margin: 0 0 10px; }
.file b { font-weight: 600; color: var(--text); }
code, pre { font: 13px/18px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.file code { display: block; word-break: break-all; }
.note { font-size: 15px; line-height: 21px; color: var(--muted); margin: 6px 0 0; }
.note a, .file a { color: var(--link); }
.steps { margin: 14px 0 0; padding-left: 22px; font-size: 15px; line-height: 22px; }
.steps li { margin: 2px 0; }
.steps code { background: var(--sunken); border-radius: 6px; padding: 1px 5px; overflow-wrap: break-word; }
.verify { margin: 14px 0 0; }
.verify summary { font-size: 13px; }
pre { margin: 8px 0 0; padding: 12px 14px; background: var(--sunken); border-radius: 12px; white-space: pre-wrap; word-break: break-all; }
details { margin: 40px 0 0; }
summary { display: inline-block; cursor: pointer; list-style: none; color: var(--muted); font-size: 15px; }
summary::-webkit-details-marker { display: none; }
summary::after { content: "\\203A"; display: inline-block; margin-left: 6px; transition: transform .2s; }
details[open] summary::after { transform: rotate(90deg); }
@media (prefers-reduced-motion: reduce) { summary::after { transition: none; } }
.others section { border-top: 1px solid var(--line); padding: 24px 0 8px; margin: 0; }
.others section:first-of-type { margin-top: 16px; }
@media (max-width: 480px) { main { padding-top: 48px; } h1 { font-size: 34px; line-height: 40px; } }
`;

const BYTES_IN_MB = 1_000_000;

/** A size as a person reads it: megabytes, one decimal under 100. */
export function megabytes(size: number): string {
  const mb = size / BYTES_IN_MB;
  return `${mb < 100 ? mb.toFixed(1) : Math.round(mb).toString()} MB`;
}

/** A fingerprint in groups of four, as `gpg --fingerprint` prints it. */
function grouped(fingerprint: string): string {
  return fingerprint.replace(/(.{4})(?!$)/g, "$1 ");
}

function filesOf(release: Release | undefined, system: System): readonly ReleaseFile[] {
  const wanted = SYSTEM_INFO[system].downloads.map(({ download }) => download);
  return (release?.files ?? []).filter((file) => wanted.includes(file.download));
}

function buttons(release: Release, files: readonly ReleaseFile[], system: System, first: boolean): string {
  const links = SYSTEM_INFO[system].downloads.flatMap(({ download, label }, index) => {
    const file = files.find((candidate) => candidate.download === download);
    if (file === undefined) {
      return [];
    }
    const kind = first && index === 0 ? "button primary" : "button";
    return [`<a class="${kind}" href="${escapeHtml(releaseFilePath(release.version, file.name))}" download>${escapeHtml(label)}</a>`];
  });
  return `<div class="actions">${links.join("")}</div>`;
}

function sums(files: readonly ReleaseFile[], system: System): string {
  const labelled = files.length > 1;
  const lines = files
    .map((file) => {
      const label = labelled ? `<b>${escapeHtml(SYSTEM_INFO[system].downloads.find(({ download }) => download === file.download)?.label ?? "")}</b> · ` : "";
      return `<p class="file">${label}${megabytes(file.size)} · SHA-256<code>${escapeHtml(file.sha256)}</code></p>`;
    })
    .join("");
  return `<details class="verify"><summary>Check the download</summary>${lines}</details>`;
}

function linuxVerify(release: Release, input: DownloadPageInput): string {
  if (input.key === undefined || !input.signedSums) {
    return "";
  }
  const sumsLink = escapeHtml(releaseFilePath(release.version, SUMS));
  const signedLink = escapeHtml(releaseFilePath(release.version, SIGNED_SUMS));
  return `<p class="note">Signed with our <a href="/download/keys/sylo-release.asc">GPG key</a>, <code>${grouped(input.key.fingerprint)}</code>. Check with <a href="${sumsLink}">SHA256SUMS</a> and <a href="${signedLink}">its signature</a>:</p>
<pre><code>gpg --import sylo-release.asc &amp;&amp; gpg --verify SHA256SUMS.asc &amp;&amp; sha256sum -c --ignore-missing SHA256SUMS</code></pre>`;
}

/** A step's text, with a backticked part as code. */
function step(text: string): string {
  return `<li>${escapeHtml(text)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")}</li>`;
}

function notes(release: Release, system: System, input: DownloadPageInput): string {
  const steps = `<ol class="steps">${SYSTEM_INFO[system].steps.map(step).join("")}</ol>`;
  const updates = `${steps}<p class="note">${escapeHtml(SYSTEM_INFO[system].updates)}</p>`;
  return system === "linux" ? `${updates}${linuxVerify(release, input)}` : updates;
}

// Staging's builds are the only ones before production exists; their version says so (`1.4.0-staging.57`), and so does the page.
function testBuild(release: Release): string {
  return release.version.includes("-staging.") ? `<p class="test">Test build. This is its own app and runs beside any other Sylo.</p>` : "";
}

/** A system's downloads under its own heading, as "Other systems" lists them. */
function otherSystem(release: Release, system: System, input: DownloadPageInput): string {
  const files = filesOf(release, system);
  const info = SYSTEM_INFO[system];
  return `<section><h2>${info.name}</h2><p class="needs">${info.needs}</p>${buttons(release, files, system, false)}${sums(files, system)}${notes(release, system, input)}</section>`;
}

function body(input: DownloadPageInput): string {
  const { release, system } = input;
  const offered = SYSTEMS.filter((each) => filesOf(release, each).length > 0);
  if (release === undefined || offered.length === 0) {
    return `<h1>Sylo for ${system === undefined ? "your computer" : SYSTEM_INFO[system].name}</h1><p class="lede">Coming soon.</p>`;
  }
  if (system === undefined) {
    const all = offered.map((each) => otherSystem(release, each, input)).join("");
    return `<h1>Sylo for your computer</h1><p class="lede">Open this page on your computer to download Sylo.</p>${testBuild(release)}<details class="others"><summary>Version ${escapeHtml(release.version)} for each system</summary>${all}</details>`;
  }
  const info = SYSTEM_INFO[system];
  const files = filesOf(release, system);
  const top =
    files.length === 0
      ? `<h1>Sylo for ${info.name}</h1><p class="lede">Coming soon.</p>`
      : `<h1>Sylo for ${info.name}</h1><p class="lede">Version ${escapeHtml(release.version)} · ${info.needs}</p>${testBuild(release)}${buttons(release, files, system, true)}${sums(files, system)}${notes(release, system, input)}`;
  const others = offered.filter((each) => each !== system);
  if (others.length === 0) {
    return top;
  }
  const listed = others.map((each) => otherSystem(release, each, input)).join("");
  return `${top}<details class="others"><summary>Other systems</summary>${listed}</details>`;
}

export function downloadPage(input: DownloadPageInput): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="description" content="Sylo for Mac, Windows and Linux.">
<title>Download Sylo</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${MARK}
${body(input)}
</main>
</body>
</html>
`;
}
