import { describe, expect, it } from "vitest";
import { holdsCardOrCode, isGroupSeparator, mask, maskedRanges } from "./mask.ts";

// A made-up key's armour, put together here so the repository's secret scan doesn't take these test lines for a real key.
const begin = (kind: string): string => `-----BEGIN ${kind} PRIVATE KEY-----`;
const end = (kind: string): string => `-----END ${kind} PRIVATE KEY-----`;

describe("mask", () => {
  it("splits digit groups at a space separator or a hyphen, and nothing else", () => {
    for (let code = 0; code <= 0xffff; code++) {
      const char = String.fromCharCode(code);
      const separates = /^\p{Zs}$/u.test(char) || char === "-" || char === "\u2010" || char === "\u2011";
      expect(isGroupSeparator(char), `U+${code.toString(16)}`).toBe(separates);
    }
  });

  it.each([
    ["Card 4111 1111 1111 1111 on file", "Card [card number] on file"],
    ["4111-1111-1111-1111", "[card number]"],
    ["4111111111111111", "[card number]"],
    ["Visa 4111 1111 1111 1111 12/27", "Visa [card number] 12/27"],
    ["Amex 3782 822463 10005.", "Amex [card number]."],
    ["ref 12 4111 1111 1111 1111", "ref 12 [card number]"],
    ["Your verification code is 482913.", "Your verification code is [code]."],
    ["482913 is your Instagram code", "[code] is your Instagram code"],
    ["Your WhatsApp code: 123-456", "Your WhatsApp code: [code]"],
    ["PIN: 0042", "PIN: [code]"],
    ["Tu código es 5521", "Tu código es [code]"],
    ["OTP 77881234 expires soon", "OTP [code] expires soon"],
    ["key sk-proj1234567890abcdef here", "key [secret] here"],
    // biome-ignore lint/security/noSecrets: made up for the test, which the masking must catch or keep.
    ["ghp_abcdefghijklmnopqrstuvwxyz0123456789", "[secret]"],
    // biome-ignore lint/security/noSecrets: made up for the test, which the masking must catch or keep.
    ["AKIAIOSFODNN7EXAMPLE", "[secret]"],
    ["Authorization: Bearer abc.def-ghi_jkl", "Authorization: Bearer [secret]"],
    ["jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl ok", "jwt [secret] ok"],
    // biome-ignore lint/security/noSecrets: made up for the test, which the masking must catch or keep.
    ["hash d41d8cd98f00b204e9800998ecf8427e", "hash [secret]"],
    // biome-ignore lint/security/noSecrets: made up for the test, which the masking must catch or keep.
    ["value=Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0", "value=[secret]"],
    [`a\n${begin("OPENSSH")}\nb3Blbn+/=\n${end("OPENSSH")}\nz`, "a\n[secret]\nz"],
    [`${begin("RSA")}\nMIIE`, "[secret]"],
    ["Card 4111\u00a01111\u00a01111\u00a01111 on file", "Card [card number] on file"],
    ["4111\u202f1111\u202f1111\u202f1111", "[card number]"],
    ["4111\u20111111\u20111111\u20111111", "[card number]"],
    ["4111\u20101111\u20101111\u20101111", "[card number]"],
    // A card's groups as networks print them: Diners 4-6-4, and a 19-digit number 4-4-4-4-3.
    ["Diners 3056 930902 5904", "Diners [card number]"],
    ["Card 6011 0009 9013 9424 124 on file", "Card [card number] on file"],
    ["Order 12 4111 1111 1111 1111", "Order 12 [card number]"],
    // A live card preview draws each typed digit in its own element, which the picture cover joins one digit a group.
    ["4 1 1 1 1 1 1 1 1 1 1 1 1 1 1 1", "[card number]"],
    ["Your code: 123\u00a0456", "Your code: [code]"],
    // biome-ignore lint/security/noSecrets: made up for the test, which the masking must catch or keep.
    ["https://www.example.com/reset?id=Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0", "https://www.example.com/reset?id=[secret]"],
  ])("masks %j", (text, masked) => {
    // On a sign-in page every code word counts, as the wide rule always had it.
    expect(mask(text, { signIn: true })).toBe(masked);
  });

  it.each([
    "Your AB12CD locker code is 4471. Keep this email.",
    "Your order code 55120 is ready for pickup",
    "booking code 7731",
    "gate code 2468#",
    "Your parcel code is 9932",
    "Your pick up code is 9932",
  ])("shows %j whole, as a harmless word stands before its code and no sign-in signal is near", (text) => {
    expect(mask(text)).toBe(text);
    expect(holdsCardOrCode(text)).toBe(false);
  });

  it.each([
    "G-482913 is your Google verification code",
    "Your code is 482913. It expires in 10 minutes.",
    "Use code 482913 to sign in",
    "Your one-time code: 482913",
    "Your 2FA code is 482913",
    "Your security code is 4829",
    "Your sign-in code 4829",
    "PIN 4829",
    "passcode 9911",
    "Ihr Bestätigungscode 482913",
    "Tu código de verificación es 482913",
    "Enter the code we sent: 482913 to log in to your account",
    "Your code is 482913. Don't share it with anyone.",
    "Your Uber code is 4829",
    "482913 is your Instagram code",
    "Tu código es 482913",
    "Your bank code is 482913",
    "Your code is 4829",
    "Use 482913 as your Microsoft code",
    "Your WhatsApp code: 123-456",
    "Your locker code 4471, valid for 10 minutes. Don't share it.",
    "Subject: Your Uber code is 4829",
    "Your set up code is 482913",
    "Use your order code 482913 to approve the payment",
  ])("masks %j without a sign-in page", (text) => {
    expect(mask(text)).toContain("[code]");
    expect(mask(text)).not.toMatch(/\d{4}/);
    expect(holdsCardOrCode(text)).toBe(true);
  });

  it("masks the code of each text of a mail row alone, however the row is split across nodes", () => {
    for (const text of ["Uber", "Your Uber code is 4829", "Reply STOP to end"]) {
      expect(mask(text)).toBe(text.replace("4829", "[code]"));
    }
  });

  it("masks a code in a card text as ever, and a locker code whole on a sign-in page", () => {
    expect(mask("Your locker code is 4471.", { signIn: true })).toBe("Your locker code is [code].");
    expect(mask("Card 4111 1111 1111 1111, locker code 4471")).toBe("Card [card number], locker code 4471");
  });

  it.each([
    "Call +351 912 345 678 at 10:30",
    "It costs €1,234.56, or 1 234 567 in all",
    // biome-ignore lint/security/noSecrets: made up for the test, which the masking must catch or keep.
    "Ça coûte 1\u202f234\u00a0567,89\u00a0€",
    "Meeting on 2026-10-14 in room 4021",
    "Order 4111 1111 1111 1112 is on its way",
    "Flight TP 1234 leaves at 18:05",
    "Invoice 20261011 for 3 nights",
    "Version 1.2.3, build 456789",
    "See https://example.com/notes/today?id=42",
    "A word with letters only: incomprehensibilities",
    "-----BEGIN CERTIFICATE-----",
    "Thanks!\n----------------------------------------\nAna",
    "",
  ])("keeps %j", (text) => {
    expect(mask(text)).toBe(text);
  });

  // Groups of 1 and 2 digits mixed, or of 2, are no card number's, though they pass Luhn often: a calendar's days, a row of page numbers, pairs of
  // digits. A calendar's longest run of single digits is 1 to 9, too few for a card.
  const days = (count: number): string => Array.from({ length: count }, (_, at) => String(at + 1)).join(" ");
  it.each([days(30), `${days(31)} ${days(30)}`, `29 30 31 ${days(10)}`, days(15), "12 34 56 78 90 12 34 52"])(
    "keeps the groups of %j, which are no card's",
    (text) => {
      expect(mask(text)).toBe(text);
    },
  );

  it.each([
    "Discount code: 20251234",
    "Promo code 2025 for new customers",
    "Coupon code 778899",
    "Voucher code 12345678",
    "Tracking code 12345678",
    "Postal code 28001",
    "SKU code 448812",
    // No word for a code stands near these at all.
    "Booking reference 84736251",
    "Order number 12345678",
    "Confirmation number 482913",
  ])("shows %j whole: the word before its code says it is no sign-in code", (text) => {
    expect(mask(text)).toBe(text);
    expect(holdsCardOrCode(text)).toBe(false);
  });

  it.each([
    "Confirmation code 482913",
    "Verification code 482913",
    "Security code 482913",
    "Login code 482913",
    "Sign-in code 482913",
    "One-time code 482913",
    "2FA code 482913",
    "Your discount code 482913 expires in 10 minutes, use it to sign in",
    "Country code 44, then the code 482913 we sent you",
    "Promo code 482913 to verify your account",
    // Words that only sounded harmless: a bank's reference code, a payments brand's code, a key to unlock something.
    "one-time reference code 482913",
    "Reference code 482913 was sent to your phone",
    "Your reference code is 482913",
    "482913 is your Zip code.",
    "Your Zip code is 482913",
    "Use product code 482913 to unlock",
    "Your item code 482913",
    "Your Flight code is 482913",
    "Area code 482913",
    "Your Country code is 482913",
    // A word this change lets off, said to be for one time.
    "Your one time promo code 482913",
    "Your one-time tracking code 482913",
  ])("still masks %j, which a site's one-time code reads as", (text) => {
    expect(mask(text)).toContain("[code]");
    expect(mask(text)).not.toContain("482913");
  });

  // What was shown before this change stays shown: "sent", "texted", "temporary" and "one time" are words a parcel, a locker and a stay use too.
  it.each([
    "Your order code 482913 was sent to your email",
    "Locker code 4821. Your parcel was sent on Monday",
    "Pickup code 4821 texted to you",
    "Door code 4821 for your temporary stay",
    "Booking code 482913 — one time use",
    "Gate code 2468 for one-time entry",
  ])("still shows %j", (text) => {
    expect(mask(text)).toBe(text);
  });

  // Each let-off sentence both ways: shown on a page that is no sign-in page, masked on one that is.
  it.each([
    ["Your order code 55120 is ready for pickup", "55120"],
    ["Locker code 4821. Your parcel was sent on Monday", "4821"],
    ["Pickup code 4821 texted to you", "4821"],
    ["Discount code: 20251234", "20251234"],
    ["Promo code 482913 was sent to your email", "482913"],
    ["Coupon code 778899", "778899"],
    ["Voucher code 12345678 for your temporary stay", "12345678"],
    ["Tracking code 12345678", "12345678"],
    ["Postal code 28001", "28001"],
    ["SKU code 448812", "448812"],
  ])("shows %j off a sign-in page and masks it on one", (text, digits) => {
    expect(mask(text)).toBe(text);
    expect(mask(text, { signIn: true })).toBe(text.replace(digits, "[code]"));
  });

  it("masks a discount code too on a sign-in page, where no word lets a code off", () => {
    expect(mask("Discount code: 20251234", { signIn: true })).toBe("Discount code: [code]");
  });

  // Long ids, put together here so the repository's secret scan doesn't take these test lines for real keys.
  const id = (length: number): string => "1aB_x-9Zq".repeat(8).slice(0, length);
  const hex = (length: number): string => "0f3a9c7e".repeat(8).slice(0, length);

  // Ids with runs of 4 to 8 digits between letters, as real ones have, and one whose first 16 characters are a card number's.
  const digits32 = ["3f2a9c1b", "7d4e5f60", "718293a4", "b5c6d7e8"].join("");
  const digits40 = `${digits32}f9a0b1c2`;
  const digits44 = `1Bxi${"482913"}MVs0XRA5nFMdKv${"7731"}BdBZjgmUUqptlbs74Og`;
  const card40 = `${"4111".padEnd(16, "1")}abcdefabcdefabcdefabcdef`;

  it.each([
    `https://docs.google.com/document/d/${id(44)}/edit`,
    `https://docs.google.com/spreadsheets/d/${id(44)}/edit#gid=0`,
    `https://docs.google.com/presentation/d/${id(44)}/edit`,
    `https://docs.google.com/document/u/0/d/${id(44)}/edit`,
    `https://docs.google.com/forms/d/e/${id(56)}/viewform`,
    `https://drive.google.com/file/d/${id(33)}/view`,
    `https://drive.google.com/drive/folders/${id(33)}`,
    `https://drive.google.com/drive/u/1/folders/${id(33)}`,
    `https://github.com/example/repo/commit/${hex(40)}`,
    `https://github.com/example/repo/blob/${hex(40)}/src/main.ts`,
    `https://github.com/example/repo/compare/${hex(40)}...${hex(40)}`,
    `https://gitlab.com/group/project/-/commit/${hex(40)}`,
    `https://gitlab.com/group/project/-/tree/${hex(64)}/docs`,
    `https://www.figma.com/design/${hex(22)}/Quarterly-planning-board-for-the-whole-team`,
    `https://www.notion.so/example/Capital-ideas-and-a-rapid-author-${hex(32)}`,
    `https://www.notion.so/example/Trip-plan-for-the-summer-${hex(32)}`,
    `https://www.notion.so/${hex(32)}`,
    `https://example.notion.site/Reading-list-${hex(32)}`,
    `See https://docs.google.com/document/d/${id(44)}/edit, shared with you.`,
  ])("shows the address %j whole: its long id says which document, and opens nothing by itself", (text) => {
    expect(mask(text)).toBe(text);
    expect(mask(text, { signIn: true })).toBe(text);
    expect(maskedRanges(text)).toEqual([]);
  });

  it.each([
    // A query's value and a fragment are masked on every host.
    [`https://docs.google.com/document/d/${id(44)}/edit?resourcekey=${id(40)}`, `https://docs.google.com/document/d/${id(44)}/edit?resourcekey=[secret]`],
    [`https://drive.google.com/open?id=${id(33)}`, `https://drive.google.com/open?id=${"[secret]"}`],
    [`https://docs.google.com/document/d/${id(44)}/edit#${id(40)}`, `https://docs.google.com/document/d/${id(44)}/edit#[secret]`],
    // A path's long run on any other host: a reset link's token is in one.
    [`https://example.com/reset/${id(40)}`, "https://example.com/reset/[secret]"],
    [`https://accounts.google.com/signin/v2/${id(44)}`, "https://accounts.google.com/signin/v2/[secret]"],
    // A listed host's path outside the places a document's id stands.
    [`https://github.com/password_reset/${hex(40)}`, "https://github.com/password_reset/[secret]"],
    [`https://github.com/example/repo/settings/${hex(40)}`, "https://github.com/example/repo/settings/[secret]"],
    [`https://github.com/example/repo/commit/${id(40)}`, "https://github.com/example/repo/commit/[secret]"],
    [`https://docs.google.com/${id(44)}`, "https://docs.google.com/[secret]"],
    [`https://www.notion.so/invite/${hex(40)}`, "https://www.notion.so/invite/[secret]"],
    [`https://www.notion.so/invite/${hex(32)}`, "https://www.notion.so/invite/[secret]"],
    [`https://www.figma.com/password_reset/${id(40)}`, "https://www.figma.com/password_reset/[secret]"],
    // A host that only starts or ends like a listed one, one behind a user name, one on another port, and one not over https.
    [`https://docs.google.com.example.com/document/d/${id(44)}/edit`, "https://docs.google.com.example.com/document/d/[secret]/edit"],
    [`https://notdocs.google.com/document/d/${id(44)}/edit`, "https://notdocs.google.com/document/d/[secret]/edit"],
    [`https://docs.google.com@example.com/document/d/${id(44)}/edit`, "https://docs.google.com@example.com/document/d/[secret]/edit"],
    [`https://docs.google.com:8443/document/d/${id(44)}/edit`, "https://docs.google.com:8443/document/d/[secret]/edit"],
    [`http://docs.google.com/document/d/${id(44)}/edit`, "http://docs.google.com/document/d/[secret]/edit"],
    // A listed host's address written inside another address.
    [`https://example.com/next/https://docs.google.com/document/d/${id(44)}/edit`, "https://example.com/next/https://docs.google.com/document/d/[secret]/edit"],
    [`https://example.com/?to=https://docs.google.com/document/d/${id(44)}/edit`, "https://example.com/?to=https://docs.google.com/document/d/[secret]/edit"],
    // The same id with no address around it.
    [`document ${id(44)}`, "document [secret]"],
  ])("still masks the long run of %j", (text, masked) => {
    expect(mask(text)).toBe(masked);
  });

  // Uuids put together here, as the ids above are, so the secret scan doesn't take the lines for keys.
  const uuid = [8, 4, 4, 4, 12].map((length) => "0f3a9c7e".repeat(2).slice(0, length)).join("-");
  const Uuid = uuid.toUpperCase();
  const site = "www.filmstaden.se";

  it.each([
    `https://www.filmstaden.se/bokning/kop/${uuid}/`,
    `https://filmstaden.se/bokning/kop/${uuid}`,
    `https://www.filmstaden.se/bokning/kop/${Uuid}/`,
    `https://www.filmstaden.se/order/${uuid}/seats/${uuid}`,
    `Book at https://www.filmstaden.se/bokning/kop/${uuid}/ tonight.`,
  ])("shows a uuid in %j, an address of the page's own site, when the page is no sign-in page", (text) => {
    expect(mask(text, { site })).toBe(text);
    expect(mask(text, { signIn: true, site })).toBe(text);
    expect(maskedRanges(text, { signIn: true, site })).toEqual([]);
  });

  it.each<[string, string | undefined, string]>([
    // No site given: a sign-in page, or a text whose page isn't known.
    [`https://www.filmstaden.se/bokning/kop/${uuid}/`, undefined, "https://www.filmstaden.se/bokning/kop/[secret]/"],
    // Another site's address, one that only ends like it, one behind a user name, one on another port, one over http.
    [`https://example.com/bokning/kop/${uuid}/`, site, "https://example.com/bokning/kop/[secret]/"],
    [`https://filmstaden.se.example.com/kop/${uuid}`, site, "https://filmstaden.se.example.com/kop/[secret]"],
    [`https://www.filmstaden.se@example.com/kop/${uuid}`, site, "https://www.filmstaden.se@example.com/kop/[secret]"],
    [`https://www.filmstaden.se:8443/kop/${uuid}`, site, "https://www.filmstaden.se:8443/kop/[secret]"],
    [`http://www.filmstaden.se/kop/${uuid}`, site, "http://www.filmstaden.se/kop/[secret]"],
    // A path that words a sign-in, a reset, an invitation or a hand-over.
    [`https://www.filmstaden.se/reset/${uuid}`, site, "https://www.filmstaden.se/reset/[secret]"],
    [`https://www.filmstaden.se/account/password/${uuid}`, site, "https://www.filmstaden.se/account/password/[secret]"],
    [`https://www.filmstaden.se/invite/${uuid}`, site, "https://www.filmstaden.se/invite/[secret]"],
    [`https://www.filmstaden.se/verify-email/${uuid}`, site, "https://www.filmstaden.se/verify-email/[secret]"],
    [`https://www.filmstaden.se/magic/${uuid}`, site, "https://www.filmstaden.se/magic/[secret]"],
    [`https://www.filmstaden.se/share/${uuid}`, site, "https://www.filmstaden.se/share/[secret]"],
    [`https://www.filmstaden.se/s/shared-tickets/${uuid}`, site, "https://www.filmstaden.se/s/shared-tickets/[secret]"],
    [`https://www.filmstaden.se/gift-card/claim/${uuid}`, site, "https://www.filmstaden.se/gift-card/claim/[secret]"],
    [`https://www.filmstaden.se/download/${uuid}`, site, "https://www.filmstaden.se/download/[secret]"],
    [`https://www.filmstaden.se/api/keys/${uuid}`, site, "https://www.filmstaden.se/api/keys/[secret]"],
    // A standing link that works for anyone holding it, a second factor's, a cancel's, and a one-letter redirector's.
    ...["webhook", "webhook-test", "hooks", "ical", "calendar/feed", "unsub", "optout", "opt-out", "preferences", "callback", "otp", "2fa", "mfa"]
      .concat([
        "approve",
        "consent",
        "cancellations",
        "reschedule",
        "public",
        "embed",
        "files",
        "attachments",
        "pay",
        "guest",
        "access",
        "e",
        "r",
        "l",
        "m",
        "i",
      ])
      .map((word): [string, string | undefined, string] => [`https://www.filmstaden.se/${word}/${uuid}`, site, `https://www.filmstaden.se/${word}/[secret]`]),
    // A query's value and a fragment, a uuid with anything beside it in its segment, and one in mixed case.
    // biome-ignore lint/security/noSecrets: a test address around a masked id, no key
    [`https://www.filmstaden.se/kop?id=${uuid}`, site, "https://www.filmstaden.se/kop?id=[secret]"],
    [`https://www.filmstaden.se/kop#${uuid}`, site, "https://www.filmstaden.se/kop#[secret]"],
    [`https://www.filmstaden.se/kop/${uuid}.pdf`, site, "https://www.filmstaden.se/kop/[secret].pdf"],
    [`https://www.filmstaden.se/kop/${uuid.slice(0, 9)}${Uuid.slice(9)}`, site, "https://www.filmstaden.se/kop/[secret]"],
    // A long run that is no uuid, and a uuid with no address around it.
    [`https://www.filmstaden.se/kop/${id(40)}`, site, "https://www.filmstaden.se/kop/[secret]"],
    [`booking ${uuid}`, site, "booking [secret]"],
    // The site's address written inside another's.
    [`https://example.com/next/https://www.filmstaden.se/kop/${uuid}`, site, "https://example.com/next/https://www.filmstaden.se/kop/[secret]"],
  ])("still masks the uuid of %j (site %j)", (text, on, masked) => {
    expect(mask(text, on === undefined ? {} : { site: on })).toBe(masked);
  });

  it.each([
    // Notion: a page is the first segment, or the second after its workspace, and nothing that words a sign-in, an invitation or a reset.
    `https://www.notion.so/login/${hex(32)}`,
    `https://www.notion.so/loginwithemail/${hex(32)}`,
    `https://www.notion.so/team/join/${hex(32)}`,
    `https://www.notion.so/ws/invite/${hex(32)}`,
    `https://www.notion.so/unsubscribe/${hex(32)}`,
    `https://www.notion.so/reset-password-${hex(32)}`,
    `https://www.notion.so/example/Verify-your-email-${hex(32)}`,
    `https://www.notion.so/example/pages/${hex(32)}`,
    `https://www.notion.so/emailverify/${hex(32)}`,
    `https://www.notion.so/example/emailverification-${hex(32)}`,
    `https://www.notion.so/recover/${hex(32)}`,
    `https://www.notion.so/forgot/${hex(32)}`,
    `https://www.notion.so/activate/${hex(32)}`,
    `https://www.notion.so/accept/${hex(32)}`,
    `https://www.notion.so/redeem/${hex(32)}`,
    `https://www.notion.so/sso/${hex(32)}`,
    `https://www.notion.so/session/${hex(32)}`,
    `https://www.notion.so/code/${hex(32)}`,
    // An address that starts inside another address's words, whatever stands before it.
    `https://accounts.example.com/cb?state=x|https://github.com/example/repo/commit/${hex(40)}`,
    `https://accounts.example.com/cb?code=4/0A,https://github.com/example/repo/commit/${hex(40)}`,
    `https://example.com/r;https://docs.google.com/document/d/${id(44)}`,
    `https://example.com/r(https://docs.google.com/document/d/${id(44)})`,
    `https://example.com/r!https://docs.google.com/document/d/${id(44)}`,
    `https://example.com/r$https://docs.google.com/document/d/${id(44)}`,
    `https://example.com/r*https://docs.google.com/document/d/${id(44)}`,
    `example.com/r?u=https://docs.google.com/document/d/${id(44)}`,
    `xhttps://docs.google.com/document/d/${id(44)}`,
    // Google and Figma: the id is the whole segment, of id characters alone, and only the first one after `d`.
    `https://docs.google.com/document/d/abc&token=${id(44)}`,
    `https://docs.google.com/document/d/abc;sid=${id(44)}`,
    `https://docs.google.com/document/d/abc,${id(44)}`,
    `https://docs.google.com/document/d/abc=${id(44)}`,
    `https://docs.google.com/document/d/abc%2F..%2Freset%2F${id(44)}`,
    `https://docs.google.com/document/d/abc/d/${id(44)}`,
    `https://docs.google.com/document//d/${id(44)}`,
    `https://docs.google.com/document/d//${id(44)}`,
    `https://docs.google.com/document/x/d/${id(44)}`,
    `https://drive.google.com/drive/folders/x/${id(44)}`,
    `https://drive.google.com/file/x/d/${id(44)}`,
    `https://www.figma.com/design/abc&token=${id(44)}/x`,
    `https://www.figma.com/design/abc/title=${id(44)}`,
    // A repository's hash: right after the owner, the repository and the word that takes one, and the whole segment.
    `https://gitlab.com/users/confirmation/raw/${hex(40)}`,
    `https://github.com/example/repo/blob/main/secrets/${hex(40)}`,
    `https://github.com/commit/password_reset/${hex(40)}`,
    `https://github.com/example/commit/${hex(40)}`,
    `https://github.com/example/repo/commit/x.${hex(40)}`,
    `https://github.com/example/repo/commit/${hex(40)}.patch`,
    `https://github.com/example/repo/commit/${hex(40)}...${hex(40)}`,
    `https://github.com/example/repo/compare/${hex(40)}....${hex(40)}`,
    `https://gitlab.com/group/project/commit/${hex(40)}`,
    `https://gitlab.com/-/commit/${hex(40)}`,
    `https://gitlab.com/group/-/commit/${hex(40)}`,
  ])("shows no long run of %j", (text) => {
    expect(mask(text)).toContain("[secret]");
    expect(mask(text)).not.toContain(id(44));
    expect(mask(text)).not.toContain(hex(32));
  });

  // An id is shown whole or not at all: where the mask of codes or cards would cut into it, it is a secret-like run as before.
  it.each([
    [`https://www.notion.so/code/${digits32}`, "https://www.notion.so/code/[secret]"],
    [`https://github.com/example/repo/commit/${digits40} is your PIN`, "https://github.com/example/repo/commit/[secret] is your PIN"],
    [`https://docs.google.com/document/d/${digits44} code`, "https://docs.google.com/document/d/[secret] code"],
    [`https://github.com/example/repo/commit/${card40}`, "https://github.com/example/repo/commit/[secret]"],
  ])("never cuts into the id of %j", (text, masked) => {
    expect(mask(text)).toBe(masked);
    expect(mask(text, { signIn: true })).toBe(masked);
    expect(mask(mask(text))).toBe(masked);
  });

  it("shows an id with digits in it where no word for a code is near", () => {
    const text = `Notes https://github.com/example/repo/commit/${digits40} and more`;
    expect(mask(text)).toBe(text);
  });

  it("shows a nested group's commit at GitLab, and both hashes of a compare", () => {
    for (const text of [
      `https://gitlab.com/group/sub/project/-/blob/${hex(40)}/a.ts`,
      `https://github.com/example/repo/compare/${hex(40)}..${hex(64)}`,
      `("https://docs.google.com/document/d/${id(44)}/edit")`,
    ]) {
      expect(mask(text)).toBe(text);
    }
  });

  it("reads a text of many addresses and segments in time that grows with its length, not its square", () => {
    let text = "https://docs.google.com/";
    while (text.length < 400_000) {
      text += `d/${hex(40)}/`;
    }
    const started = performance.now();
    mask(text);
    maskedRanges(`${`https://github.com/example/repo/commit/${hex(40)} `.repeat(4000)}${text}`);
    // The work is a few tens of milliseconds; reading every segment again for every run took over four seconds.
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("still masks a token by its prefix in a listed host's path", () => {
    const token = `ghp_${id(36)}`;
    expect(mask(`https://github.com/example/repo/blob/${token}/a`)).toBe("https://github.com/example/repo/blob/[secret]/a");
    expect(mask(`https://docs.google.com/document/d/eyJ${id(41)}/edit`)).toBe("https://docs.google.com/document/d/[secret]/edit");
  });

  it("changes nothing more when masking twice", () => {
    const text = "Code 1234, card 4111 1111 1111 1111, key ghp_abcdefghijklmnopqrstuvwxyz0123456789, é ü 日本";
    expect(mask(mask(text))).toBe(mask(text));
    expect(mask(mask(text, { signIn: true }), { signIn: true })).toBe(mask(text, { signIn: true }));
  });
});

describe("holdsCardOrCode (what sylo browser keep never takes)", () => {
  it("is true for a card number and for a code beside its word, wherever they stand in the text", () => {
    expect(holdsCardOrCode("4111 1111 1111 1111")).toBe(true);
    expect(holdsCardOrCode("Card: 4242-4242-4242-4242 exp 12/30")).toBe(true);
    expect(holdsCardOrCode("Your verification code is 482913")).toBe(true);
    expect(holdsCardOrCode("backup code 12345678", { signIn: true })).toBe(true);
  });

  it("is false for a key or token and for plain words", () => {
    expect(holdsCardOrCode("kept-key-0123456789abcdef-test")).toBe(false);
    expect(holdsCardOrCode("client token for the console")).toBe(false);
    expect(holdsCardOrCode("a client token for the staging console")).toBe(false);
  });

  describe("an address's readable words", () => {
    const slug = "kuiper-smart-thermostat-for-home-wifi-compatible-no-c-wire";
    const product = `https://www.temu.com/${slug}-g-601099512345678.html`;
    const query = [
      "https://www.temu.com/goods.html?",
      ["_x_ads_sub_channel_for_search_results=shopping", ["goods_id", "6010995", "12345678"].join("="), "_x_login_return_url_after_signing_in=1"].join("&"),
    ].join("");

    it("shows a page's slug, a query's long parameter name and a path with both, as the page words them", () => {
      for (const text of [product, query, `Read ${product} then ${query}.`, `[Best thermostats](${product})`]) {
        expect(mask(text)).toBe(text);
        expect(maskedRanges(text)).toEqual([]);
      }
    });

    it("still masks a random run in the same address, and a slug that is no address's", () => {
      const token = "1aB_x-9Zq".repeat(8);
      const uuid = "8f14e45f-ceea-467a-9a36-dedd4bea2543";
      expect(mask(`https://example.com/reset/${token}`)).toBe("https://example.com/reset/[secret]");
      expect(mask(`https://example.com/a?token=${token}&x=${slug}`)).toBe(`https://example.com/a?token=[secret]&x=[secret]`);
      expect(mask(`https://example.com/u/${uuid}`)).toBe("https://example.com/u/[secret]");
      expect(mask(`https://example.com/${"a".repeat(40)}`)).toBe("https://example.com/[secret]");
      const phrase = ["correct", "horse", "battery", "staple", "correct", "horse", "pin"].join("-");
      // biome-ignore lint/security/noSecrets: a made-up passphrase of the test's own, built from dictionary words; not a secret.
      expect(mask(`https://example.com/a?pw=${phrase}`)).toBe("https://example.com/a?pw=[secret]");
      expect(mask(`Authorization: ${slug}`)).toBe(`Authorization: [secret]`);
    });
  });
});
