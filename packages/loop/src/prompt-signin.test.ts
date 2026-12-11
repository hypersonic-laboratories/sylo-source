// What the browser prompt says of signing in, pinned without a model: one short bullet, the same in both modes, that takes the model to the site's own
// sign-in way in and then to `sylo browser signin`, and has it act on that command's one answer. The pipeline (signin-flow.ts) decides every step after
// that: which field, what to press, whether to read the mail, which Chrome. So the prompt carries no rule for those, never lets the model ask which
// account or type a secret, keeps it off another company's button, and holds a sign-in or sign-out to a look at the page with the evidence.
import { describe, expect, test } from "vitest";
import { BROWSER_TEXT } from "./prompt-text.ts";

// Lab's own sign-in section (lab-voice.test.ts) reads the page's ways in, takes Continue with and a texted code; this bullet.

describe("the lab mode's browser prompt, beside the default's", () => {
  test("holds a sign-in and a sign-out to the same look at the page, and leaves fill, fields and mail to the command", () => {
    const text = BROWSER_TEXT;
    expect(text).toContain("The answer of sylo browser signin is that check for a sign-in");
    expect(text).toContain("Never say signed in or signed out without that look in this task");
    // The one place fill is named is a sign-up's new password, with --account; a sign-in is never filled by the model.
    expect(text.match(/sylo browser fill/gu)).toHaveLength(1);
    expect(text).toContain("sylo browser fill --ref <ref> --account <that email or username>");
    expect(text).not.toMatch(/password field is signed in there/u);
  });

  test("keeps every sign-in bullet short", () => {
    const section = BROWSER_TEXT.slice(BROWSER_TEXT.indexOf("## Signing in"));
    const bullets = section.split("\n").filter((line) => line.startsWith("- "));
    expect(bullets.length).toBeGreaterThanOrEqual(4);
    for (const bullet of bullets) {
      expect(bullet.length).toBeLessThan(900);
    }
  });
});
