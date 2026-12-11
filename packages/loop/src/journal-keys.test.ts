// biome-ignore-all lint/security/noSecrets: the fixtures are made-up keys, which the scrub must cut
// Nothing key-shaped is stored in the Journal, whatever the model writes (DECISIONS item 11): the check on its own, and through the readers of an answer.
import { describe, expect, it } from "vitest";
import { readItems, readSummary } from "./journal-items.ts";
import { scrubKeys } from "./journal-keys.ts";

// Keys are built at run time, so none is written in this file as a whole.
const sk = ["sk", "proj", "A1b2C3d4E5f6G7h8I9j0"].join("-");
const gh = `${["ghp"].join("")}_${"a1B2c3D4e5F6g7H8i9J0k1L2"}`;
const aws = `${"AKIA"}${"IOSFODNN7EXAMPLE"}`;
const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0NTY3ODkwIn0", "dozjgNryP4J3jVmNHl0w5N"].join(".");
const hex = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b";
const long = "q8Zk2Lm9Xv4Bn7Tc1Rw6Yp3Hd5Sg0Fa";

describe("scrubKeys", () => {
  it("cuts a key by its maker's prefix, a bearer credential, a hash and a long mixed run, and keeps the sentence", () => {
    expect(scrubKeys(`Connected the mailbox with ${sk} today`)).toBe("Connected the mailbox with today");
    expect(scrubKeys(`Pushed with ${gh}.`)).toBe("Pushed with.");
    expect(scrubKeys(`Rotated ${aws} for the backup`)).toBe("Rotated for the backup");
    expect(scrubKeys(`Signed in as ${jwt}`)).toBe("Signed in as");
    expect(scrubKeys("Called it with Bearer abcdef0123456789xyz and it worked")).toBe("Called it with and it worked");
    expect(scrubKeys(`Fixed commit ${hex}`)).toBe("Fixed commit");
    expect(scrubKeys(`Stored ${long} safely`)).toBe("Stored safely");
  });

  it("cuts the fragment that follows the word for a key, and leaves the word", () => {
    expect(scrubKeys("Meshy key bQ9g shows 27 credits")).toBe("Meshy key shows 27 credits");
    expect(scrubKeys("The token is srn7 and refused")).toBe("The token and refused");
    expect(scrubKeys("password: x7Qp2")).toBe("password");
    expect(scrubKeys('secret "a1b2c3d4"')).toBe("secret");
  });

  it("leaves plain words, names, versions, money and numbers alone", () => {
    for (const text of [
      "Voice chat works again; the mic was reading zero",
      "Released RS 0.1.63 for the Mac",
      "Cut Hetzner by about $298 a month",
      "Reviewed 740 recordings with Lucas",
      "The key idea is simple",
      "Rotated the API key for Vault",
      "Internationalization and telecommunications were looked at",
      "Moved the well-established-onboarding-experience copy",
    ]) {
      expect(scrubKeys(text)).toBe(text);
    }
  });

  it("is empty when nothing but a key was there", () => {
    expect(scrubKeys(sk)).toBe("");
  });
});

// The AWS documentation's example secret access key: 40 base64 characters with a `/` and a `+` in it.
const awsSecret = ["wJalrXUtnFEMI", "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/");
const awsSecretPlus = ["wJalrXUtnFEMI", "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("+");
// The block's markers are assembled here, so no source holds a whole made-up key block for a secret scan to find.
const fence = (edge: "BEGIN" | "END", kind: string): string => `${"-".repeat(5)}${edge} ${kind}${"-".repeat(5)}`;
const pemBody = ["MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC7", "VJTUt9Us8cKjMzEfYyjiWA4R4/M2bS1GB4t7NXp98C3SC6dVMvDuictGeurT8jNb"];

describe("scrubKeys, cut", () => {
  const cases: [string, string, string][] = [
    ["an AWS access key id", `Rotated ${aws} today`, "Rotated today"],
    ["an AWS temporary key id", `Used ${["ASIA", "Y34FZKBOKMUTVV7A"].join("")} today`, "Used today"],
    ["an AWS secret access key with slashes", `Secret was ${awsSecret} ok`, "Secret was ok"],
    ["an AWS secret access key with a plus", `Stored ${awsSecretPlus} here`, "Stored here"],
    ["a whole PEM block", `Key ${[fence("BEGIN", "RSA PRIVATE KEY"), ...pemBody, fence("END", "RSA PRIVATE KEY")].join("\n")} saved`, "Key saved"],
    ["a PEM block on one line", `Key ${[fence("BEGIN", "PRIVATE KEY"), ...pemBody, fence("END", "PRIVATE KEY")].join(" ")} saved`, "Key saved"],
    [
      "an unterminated PEM header and body",
      `Pasted ${[fence("BEGIN", "OPENSSH PRIVATE KEY"), ...pemBody, "b3Blbn+/="].join("\n")}\nthen moved on`,
      "Pasted then moved on",
    ],
    [
      "a password in a url, keeping scheme, user and host",
      "Connected postgres://admin:S3cr3tP4ss@db.internal:5432/app",
      "Connected postgres://admin@db.internal:5432/app",
    ],
    ["a password of letters in a url", "Open https://bob:hunter@example.com/x", "Open https://bob@example.com/x"],
    ["a Hugging Face token", `Used ${["hf", "aBcDeFgHiJkLmNoPqRsTuVwXyZ012345"].join("_")} to pull`, "Used to pull"],
    ["a GitLab token", `Used ${["glpat", "aBcDeFgHiJkLmNoPqRsT"].join("-")} to push`, "Used to push"],
    [
      "a Slack webhook url",
      `Posted to ${["https://hooks.slack.com/services", "T0123ABCD", "B0123ABCD", "aBcDeFgHiJkLmNoPqRsTuVwX"].join("/")} fine`,
      "Posted to fine",
    ],
    ["a Slack bot token", `Used ${["xoxb", "1234567890", "abcdefghijkl"].join("-")} ok`, "Used ok"],
    ["a Stripe live key", `Used ${["sk", "live", "51H8abcdEFGHijkl1234"].join("_")} ok`, "Used ok"],
    ["an npm token", `Used ${["npm", "aBcDeFgHiJkLmNoPqRsTuVwXyZ0123456789"].join("_")} ok`, "Used ok"],
    ["a 32-hex key", "Key 0123456789abcdef0123456789abcdef set", "Key set"],
    ["a UUID", "Id 123e4567-e89b-12d3-a456-426614174000 set", "Id set"],
    ["a Google key", `Used ${["AIza", "SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6"].join("")} ok`, "Used ok"],
    ["a spoken password of letters", "The password is swordfish", "The password"],
    ["a spoken password after a colon", "password: correcthorsebatterystaple", "password"],
    ["a spoken password in quotes", 'The password is "swordfish".', "The password."],
    ["a spoken passcode of digits", "passcode 482913", "passcode"],
    ["a spoken passcode after a connector", "The passcode is 482913.", "The passcode."],
    ["a spoken PIN", "His PIN is 4829 now", "His PIN now"],
    ["a spoken PIN, bare", "PIN 4829", "PIN"],
    ["a spoken passphrase", "Her passphrase was tangerine", "Her passphrase"],
    ["a spoken secret", "The secret is rosebud", "The secret"],
    ["a password being set", "Changed the password to hunter2", "Changed the password"],
    ["a code that holds a digit", "The code is A7K2P9", "The code"],
    ["a verification code", "Your verification code 482913 came", "Your verification code came"],
    ["the end of a key", "The API key ends in 4f2a", "The API key"],
    ["a token that is only digits", "The token is 1234567890", "The token"],
  ];
  it.each(cases)("%s", (_name, text, cut) => {
    expect(scrubKeys(text)).toBe(cut);
  });
});

describe("scrubKeys, kept", () => {
  const kept = [
    "Renamed hub-audit-edit-buttons-v2-layout in the hub",
    "Moved sk-ii-skincare-products-review to the shelf",
    "Pulled the hf_data_pipeline_config file",
    "Planned the Secret Santa for the team",
    "Planned secret santa2026 for the team",
    "Switched to key gpt4o for the bench",
    "The keyboard shortcut works",
    "Hit the token-limit again",
    "Lost my keys at Café2go",
    "Released 0.1.63 and then 1.226",
    "Updated macOS 26.1 on the Mac",
    "Cut about $1,298.50 a month",
    "Shipped on 2026-11-05",
    "Colour #1a2b3c4d5e6f chosen",
    "Merged abc1234 and 9f86d08",
    "Please reset my password",
    "Changed the password yesterday",
    "The password manager is open",
    "The password is required",
    "The password is incorrect",
    "The PIN is wrong",
    "The secret is out",
    "The code is broken",
    "The key idea is simple",
    "Rotated the API key for Vault",
    "Added a password to the vault",
    "Pin the note to the top",
    "Open https://example.com/docs/Page2 and postgres://admin@db.internal/app",
    "Edited packages/loop/src/journal-keys.test.ts and apps/edge/src/sylo.ts",
  ];
  it.each(kept)("%s", (text) => {
    expect(scrubKeys(text)).toBe(text);
  });
});

describe("what an answer is read as", () => {
  it("keeps no key in an item, whichever field the model put it in", () => {
    const answer = JSON.stringify({
      items: [
        { app: `Vault ${gh}`, ask: `Connect my mail with ${sk}`, done: `Connected it; key bQ9g ${hex} rotated`, state: "done", n: 1 },
        { ask: sk, done: "Nothing", state: "done", n: 1 },
      ],
    });
    const items = readItems(answer);
    expect(items).toHaveLength(1);
    expect(items?.[0]).toMatchObject({ app: "Vault", ask: "Connect my mail with", done: "Connected it; key rotated" });
    expect(JSON.stringify(items)).not.toMatch(/bQ9g|sk-|ghp_|9f86d081/u);
  });

  it("keeps no key in a headline, a bullet or a line still open", () => {
    const summary = readSummary(
      JSON.stringify({
        headline: `Mail connected with ${sk}`,
        bullets: [`Used ${long} to sign in`, `Hash ${hex}`],
        still_open: [`Token is ${aws} and waiting`],
      }),
    );
    expect(summary).toEqual({ headline: "Mail connected with", bullets: ["Used to sign in", "Hash"], stillOpen: ["Token is and waiting"] });
  });
});

describe("scrubKeys, in lab", () => {
  it("keeps a code the person said, which the default mode cuts, and still cuts a token-shaped string", () => {
    expect(scrubKeys("Locker code is 4471")).toBe("Locker code");
    expect(scrubKeys("Locker code is 4471", true)).toBe("Locker code is 4471");
    expect(scrubKeys("Gate PIN 4829 and the gate code is 4829", true)).toBe("Gate PIN 4829 and the gate code is 4829");
    expect(scrubKeys(`Pushed with ${gh} and locker code is 4471`, true)).toBe("Pushed with and locker code is 4471");
  });

  it("keeps it through the readers of an answer only when asked to", () => {
    const answer = JSON.stringify({ items: [{ ask: "Locker code is 4471 saved", state: "done" }] });
    expect(readItems(answer)?.[0]?.ask).not.toContain("4471");
    expect(readItems(answer, true)?.[0]?.ask).toBe("Locker code is 4471 saved");
    const summary = JSON.stringify({ headline: "Told me the gate code is 4829", bullets: [], still_open: [] });
    expect(readSummary(summary)?.headline).not.toContain("4829");
    expect(readSummary(summary, true)?.headline).toBe("Told me the gate code is 4829");
  });
});
