import { STAGING_DOWNLOAD_PAGE } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import { ENVIRONMENTS, type Environment } from "../config.ts";
import { type EmailLanguage, emailLanguage, storedLanguage } from "./language.ts";
import { checkedUrl, escapeHtml, type RenderedEmail, renderEmail } from "./layout.ts";
import { MARK_CID } from "./mark.ts";
import {
  DOWNLOAD_PAGES,
  deletedEmail,
  deletionCancelledEmail,
  deletionRequestedEmail,
  deviceEmail,
  feedbackAnswerEmail,
  nudgeEmail,
  otherEmail,
  PRODUCTION_DOWNLOAD_PAGE,
  recoveryEmail,
  signInEmail,
  welcomeEmail,
} from "./templates.ts";

const AT = Date.UTC(2026, 9, 14, 23, 48);
const STOP = "https://api.example.com/mail/stop?k=AAAA";
const LANGUAGES = ["en", "ko", "es"] as const;

const emails = {
  signIn: (language: EmailLanguage) => signInEmail("042719", language),
  welcome: (language: EmailLanguage) => welcomeEmail("staging", language),
  device: (language: EmailLanguage) => deviceEmail("macos", AT, language),
  recovery: (language: EmailLanguage) => recoveryEmail(AT, language),
  nudge: (language: EmailLanguage) => nudgeEmail(STOP, "staging", language),
  requested: (language: EmailLanguage) => deletionRequestedEmail(AT, language),
  cancelled: (language: EmailLanguage) => deletionCancelledEmail(language),
  deleted: (language: EmailLanguage) => deletedEmail(AT, language),
  reportAnswer: (language: EmailLanguage) => feedbackAnswerEmail("Fixed <now>.\nUpdate the app.", AT, language),
};

/** Every href an email's HTML carries, unescaped. */
function links(html: string): string[] {
  return [...html.matchAll(/href="([^"]*)"/g)].map((match) => (match[1] ?? "").replaceAll("&amp;", "&"));
}

describe("the sign-in email", () => {
  it("carries the code on its own line and in its own well, never in the subject or the preview line (lock screens show both)", () => {
    const email = signInEmail("042719");
    expect(email.subject).toBe("Your Sylo sign-in code");
    const lines = email.text.split("\n");
    expect(lines.slice(0, 5)).toEqual(["Your sign-in code", "", "Use this code to sign in to Sylo.", "", "042719"]);
    expect(email.html).toMatch(/class="s-well s-ink s-code"[^>]*>042719<\/td>/);
    const preview = email.html.match(/<div style="display:none[^>]*>([^&]*)/)?.[1];
    expect(preview).toBe("It works once, for the next 10 minutes.");
    for (const language of LANGUAGES) {
      const words = signInEmail("042719", language);
      expect(words.subject).not.toContain("042719");
      expect(words.text).toMatch(/\n042719\n/);
    }
  });

  it("takes only digits for a code, or letters in two groups of four", () => {
    expect(() => signInEmail("12a456")).toThrow(RangeError);
    expect(() => signInEmail("<b>1</b>")).toThrow(RangeError);
    for (const code of ["BCDFGHJK", "bcdf-ghjk", "BCDF-GHJ1", "BCDF GHJK", "BCD-FGHJK", "BCDF-GHJK-"]) {
      expect(() => signInEmail(code), code).toThrow(RangeError);
    }
  });

  it("draws a standalone server's letter code where the digits go, and changes nothing else", () => {
    for (const language of LANGUAGES) {
      const digits = signInEmail("042719", language);
      const letters = signInEmail("BCDF-GHJK", language);
      expect(letters.subject).toBe(digits.subject);
      expect(letters.text).toBe(digits.text.replace("\n042719\n", "\nBCDF-GHJK\n"));
      expect(letters.html).toBe(digits.html.replace(">042719</td>", ">BCDF-GHJK</td>"));
    }
  });
});

describe("the language an email is written in", () => {
  it.each([
    ["ko-KR", "ko"],
    ["es-MX,es;q=0.9,en;q=0.8", "es"],
    ["fr-CA,fr;q=0.9", "en"],
    ["fr-CA,fr;q=0.9,ko;q=0.5", "ko"],
    ["en-US,en;q=0.9,ko;q=0.8", "en"],
    ["ko;q=0.4,es;q=0.8", "es"],
    ["ko;q=0", "en"],
    ["*", "en"],
    ["", "en"],
    [undefined, "en"],
    ["nonsense;;q=x,,", "en"],
  ] as const)("reads %j as %s", (header, language) => {
    expect(emailLanguage(header)).toBe(language);
  });

  it("reads a user's stored language, English for none or anything else", () => {
    expect([storedLanguage("ko"), storedLanguage("es"), storedLanguage("en"), storedLanguage(null), storedLanguage("fr")]).toEqual([
      "ko",
      "es",
      "en",
      "en",
      "en",
    ]);
  });

  const Banned = /에이전트|어시스턴트|비서|봇|agente|asistente|\bbots?\b|\bassistants?\b|\bagents?\b|—/i;

  it.each(Object.entries(emails))("writes the %s email in each language, with Sylo's own name for itself", (_name, make) => {
    const english = make("en");
    for (const language of LANGUAGES) {
      const email = make(language);
      expect(email.html).toContain(`<html lang="${language}" dir="ltr"`);
      expect(`${email.subject}${email.text}${email.html}`).not.toMatch(Banned);
      if (language !== "en") {
        expect(email.subject).not.toBe(english.subject);
        expect(email.text).not.toBe(english.text);
      }
    }
    expect(make("ko").html).toContain("사일로");
    expect(make("es").subject).toContain("Sylo");
  });

  it("writes days and times in UTC in the language", () => {
    expect(deletionRequestedEmail(AT, "ko").text).toContain("2026년 10월 14일 23:48 UTC");
    expect(deletionRequestedEmail(AT, "es").text).toContain("14 de octubre de 2026 23:48 UTC");
    expect(deletedEmail(AT, "es").text).toContain("14 de octubre de 2026 23:48 UTC");
    expect(deviceEmail("windows", AT).text).toContain("When: 14 October 2026 at 23:48 UTC");
    expect(recoveryEmail(AT, "ko").text).toContain("2026년 10월 14일 23:48 UTC");
  });
});

describe("the layout", () => {
  it.each(Object.entries(emails))("draws the %s email with the attached mark and nothing loaded from anywhere", (_name, make) => {
    for (const language of LANGUAGES) {
      const email = make(language);
      expect(email.attachments).toEqual([expect.objectContaining({ content_id: MARK_CID, disposition: "inline", type: "image/png" })]);
      const images = [...email.html.matchAll(/<img [^>]*src="([^"]*)"/g)].map((match) => match[1]);
      expect(images).toEqual([`cid:${MARK_CID}`]);
      // No remote image, font, stylesheet or script: nothing that would tell a server the email was opened.
      expect(email.html).not.toMatch(/<script|<link|@import|url\(|src="http/i);
      expect(email.html).toContain('<meta name="color-scheme" content="light dark">');
      expect(email.html).toContain("@media (prefers-color-scheme:dark)");
      // The footer: who it's from and why it came, and the promise.
      expect(email.text).toMatch(/\n--\n(Sylo|사일로)\n.+\n.+\n/);
    }
  });

  it("links only where an email asks for something: deletion and security emails carry no link at all (rule 126)", () => {
    expect(links(signInEmail("042719").html)).toEqual([]);
    expect(links(deviceEmail("ios", AT).html)).toEqual([]);
    expect(links(recoveryEmail(AT).html)).toEqual([]);
    expect(links(deletionRequestedEmail(AT).html)).toEqual([]);
    expect(links(deletionCancelledEmail().html)).toEqual([]);
    expect(links(deletedEmail(AT).html)).toEqual([]);
    // Not even a namespace URL: an account email from Sylo with an address in it is a fake.
    for (const email of [
      signInEmail("042719"),
      deviceEmail("ios", AT),
      recoveryEmail(AT),
      deletionRequestedEmail(AT),
      deletionCancelledEmail(),
      deletedEmail(AT),
    ]) {
      expect(`${email.html}${email.text}`).not.toMatch(/https?:/);
    }
    // The button's link twice (Outlook's VML and everyone else's), and nothing else.
    expect(links(welcomeEmail("staging").html)).toEqual([STAGING_DOWNLOAD_PAGE, STAGING_DOWNLOAD_PAGE]);
    expect(links(nudgeEmail(STOP, "staging").html)).toEqual([STAGING_DOWNLOAD_PAGE, STAGING_DOWNLOAD_PAGE, STOP]);
  });

  it("gives the reminder, and only the reminder, a stop link in its HTML and its text", () => {
    const nudge = nudgeEmail(STOP, "staging");
    expect(nudge.text).toContain(`Don't email me reminders: ${STOP}`);
    expect(nudge.text).toContain("This is the only reminder we'll send.");
    for (const make of Object.values(emails)) {
      if (make !== emails.nudge) {
        expect(make("en").text).not.toContain("/mail/stop");
      }
    }
  });

  it("escapes everything it draws, words and links alike", () => {
    const email = otherEmail({
      language: "en",
      subject: "A <b>test</b>",
      preview: 'He said "hi" & left',
      // biome-ignore lint/security/noSecrets: test text, not a secret.
      heading: "<script>alert(1)</script>",
      paragraphs: ["Tom & Jerry's <i>show</i>"],
      button: { label: "Go <now>", url: "https://example.com/a?b=1&c=<2>" },
      note: "1 < 2",
      reason: "Because \"why\" & 'how'",
    });
    expect(email.html).not.toMatch(/<script>|<b>test|<i>show|<now>/);
    expect(email.html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(email.html).toContain("Tom &amp; Jerry&#39;s &lt;i&gt;show&lt;/i&gt;");
    expect(email.html).toContain('href="https://example.com/a?b=1&amp;c=%3C2%3E"');
    // biome-ignore lint/security/noSecrets: test text, not a secret.
    expect(email.text).toContain("<script>alert(1)</script>");
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
  });

  it("links only to https, or http on this machine, and to no address with a password in it", () => {
    expect(checkedUrl("https://sylo.im/download")).toBe("https://sylo.im/download");
    expect(checkedUrl("http://localhost:8787/mail/stop?k=a")).toBe("http://localhost:8787/mail/stop?k=a");
    // biome-ignore lint/security/noSecrets: test text, not a secret.
    for (const bad of ["javascript:alert(1)", "http://sylo.im", "data:text/html,hi", "https://user:pass@sylo.im", "mailto:a@b.example", "not a url"]) {
      expect(() => checkedUrl(bad)).toThrow(RangeError);
    }
    expect(() =>
      renderEmail({ language: "en", subject: "s", preview: "p", heading: "h", blocks: [], button: { label: "x", url: "javascript:x" }, reason: "r" }),
    ).toThrow(RangeError);
  });

  it("says the platform as each language does, and nothing that names the device", () => {
    expect(deviceEmail("macos", AT).text).toContain("Device: Mac");
    expect(deviceEmail("web", AT, "ko").text).toContain("기기: 웹 브라우저");
    expect(deviceEmail("android", AT, "es").text).toContain("Dispositivo: Android");
  });
});

describe("the download page the welcome and the reminder link to (rule 211)", () => {
  type WithPage = (environment: Environment, language: EmailLanguage) => RenderedEmail;
  const welcome: WithPage = (environment, language) => welcomeEmail(environment, language);
  const reminder: WithPage = (environment, language) => nudgeEmail(STOP, environment, language);

  it("is the environment's own from the deployment table, staging's for a local backend too, and the public site's in production", () => {
    expect(DOWNLOAD_PAGES).toEqual({ local: STAGING_DOWNLOAD_PAGE, staging: STAGING_DOWNLOAD_PAGE, production: "https://sylo.im/download" });
    expect(PRODUCTION_DOWNLOAD_PAGE).toBe("https://sylo.im/download");
  });

  it.each(ENVIRONMENTS)("is %s's in the button of each language's welcome and reminder, in the HTML and the plain text", (environment) => {
    const page = DOWNLOAD_PAGES[environment];
    const other = DOWNLOAD_PAGES[environment === "production" ? "staging" : "production"];
    for (const language of LANGUAGES) {
      const [welcomed, reminded] = [welcome(environment, language), reminder(environment, language)];
      expect(links(welcomed.html)).toEqual([page, page]);
      expect(links(reminded.html)).toEqual([page, page, STOP]);
      expect(welcomed.text).toContain(`: ${page}\n`);
      expect(reminded.text).toContain(`: ${page}\n`);
      expect(`${welcomed.html}${welcomed.text}${reminded.html}${reminded.text}`).not.toContain(other);
    }
  });

  // Production's emails stay as they were: the same words and layout as every other deployment's, and the address they always had.
  it.each([
    ["welcome", welcome],
    ["reminder", reminder],
  ] as const)("changes only the address of the %s: production's is staging's with production's page in its place", (_name, make) => {
    const swapped = (text: string) => text.replaceAll(STAGING_DOWNLOAD_PAGE, PRODUCTION_DOWNLOAD_PAGE);
    for (const language of LANGUAGES) {
      const staging = make("staging", language);
      const production = make("production", language);
      expect(production.subject).toBe(staging.subject);
      expect(production.text).toBe(swapped(staging.text));
      expect(production.html).toBe(swapped(staging.html));
      expect(production.attachments).toEqual(staging.attachments);
      expect(make("local", language)).toEqual(staging);
    }
  });
});
