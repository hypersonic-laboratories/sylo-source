// biome-ignore-all lint/security/noSecrets: lines of the app's code, which only look random to the check.
// The agreement to the Terms: signing in is the agreement. One small line under Continue on the step that takes the address or number ("By
// continuing, you agree to the Terms and Privacy Policy.", the two documents real links), no box and no page of its own, and no word on the
// sign-in that names a vendor, a model or an infrastructure provider. The record is kept on the device when the code is verified. The yes to
// what is sent to the AI services is a separate answer on a page of its own, in the iPhone app (features/onboarding/consent-gate.test.ts).
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));
const code = (path: string) => readFileSync(`${SRC}${path}`, "utf8");

describe("the agreement line", () => {
  const line = code("features/onboarding/AgreeLine.tsx");

  it("reads By continuing, you agree to the Terms and Privacy Policy., the two documents as real links", () => {
    expect(line).toContain("return t`By continuing, you agree to the `;");
    expect(line).toContain("return t`Terms`;");
    expect(line).toContain("return t` and `;");
    // "Privacy" and "Policy" held together by a no-break space (a narrow phone breaks before them, never between them)
    expect(line).toContain("return t`Privacy\\u00a0Policy`;");
    expect(line).toContain("<DocWord label={AGREE.terms} url={SITE.terms} />");
    expect(line).toContain("<DocWord label={AGREE.privacy} url={SITE.privacy} />");
    // a phone's press opens the in-app browser; the web's anchor opens a new tab itself, so no press handler there (it would open it twice)
    expect(line).toContain("{ onPress: () => openSite(url) }");
    expect(line).toMatch(/Platform\.OS === "web" \? \{ href: url, hrefAttrs/);
    expect(line).toContain('accessibilityRole="link"');
    // a real address on the web, opened in a new tab: a link a person can also middle-click
    expect(line).toContain('hrefAttrs: { target: "_blank", rel: "noopener noreferrer" }');
  });

  it("has no box and asks nothing: Continue is the agreement", () => {
    expect(line).not.toMatch(/CheckRow|Switch|checkbox|checked/i);
  });

  it("sits under Continue on the email step and on the number step, and only there", () => {
    for (const file of ["features/onboarding/signin/SignIn.tsx", "screens/(onboarding)/phone.tsx"]) {
      const screen = code(file);
      expect(screen, file).toContain('import { AgreeLine } from "@/features/onboarding/AgreeLine";');
      expect(screen, file).toMatch(/\{button\}\s*<AgreeLine \/>/);
    }
    expect(code("screens/(onboarding)/phone-code.tsx")).not.toContain("AgreeLine");
  });

  it("names no vendor, model or infrastructure on the screens of the path", () => {
    const names = /OpenRouter|DeepSeek|\bExa\b|Cloudflare|Railway|Firebase|trusted partners/;
    for (const file of [
      "features/onboarding/AgreeLine.tsx",
      "features/onboarding/signin/SignIn.tsx",
      "screens/(onboarding)/phone.tsx",
      "screens/(onboarding)/phone-code.tsx",
      "screens/(onboarding)/sign-in.tsx",
      "features/settings/AiDataScreen.tsx",
    ]) {
      expect(code(file), file).not.toMatch(names);
    }
  });
});

describe("the record", () => {
  it("is kept when the code is verified, with the terms version, on the real sign-in and the sample-data number alike", () => {
    expect(code("screens/(onboarding)/sign-in.tsx")).toMatch(/recordConsent\(\);\s*\n\s*signIn\(credential\);/);
    expect(code("screens/(onboarding)/phone-code.tsx")).toContain("recordConsent({ egg: false });");
    expect(code("state/onboarding.ts")).toContain("termsVersion: TERMS_VERSION");
    expect(code("features/privacy/terms.ts")).toMatch(/export const TERMS_VERSION = "\d{4}-\d{2}-\d{2}";/);
  });

  it("has no page of its own: the consent page is the AI services' yes, never the Terms'", () => {
    expect(existsSync(`${SRC}app/(onboarding)/data.tsx`)).toBe(false);
    const layout = code("screens/(onboarding)/_layout.tsx");
    expect(layout).not.toContain('name="data"');
    expect(code("screens/(onboarding)/consent.tsx")).toContain('export { Consent as default } from "@/features/onboarding/Consent";');
    const screen = code("features/onboarding/Consent.tsx");
    expect(screen).not.toMatch(/recordConsent\(|TERMS_VERSION|<AgreeLine/);
    const disclosure = code("features/privacy/disclosure.ts");
    expect(disclosure).not.toMatch(/PARTNERS_LINE|AGREE_|handledLede/);
  });
});

describe("the lean path in the shipped build", () => {
  it("turns the steps behind flags off: keys, the kit, connect as a page, autonomy and the recovery words", () => {
    const release = code("release.ts");
    const block = release.slice(release.indexOf("onboarding: {"), release.indexOf("},", release.indexOf("onboarding: {")));
    for (const key of ["keys", "kit", "connect", "autonomy", "recoveryWords"]) {
      expect(block, key).toMatch(new RegExp(`\\b${key}: false,`));
    }
    // the one step that is on: where your Sylo lives, asked before the egg
    expect(block.replace(/\bwhere: true,/, "")).not.toMatch(/: true/);
  });
});
