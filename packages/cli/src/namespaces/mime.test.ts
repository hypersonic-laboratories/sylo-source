import { describe, expect, test } from "vitest";
import { readRaw } from "./fake-gmail.ts";
import {
  addressesIn,
  base64url,
  buildBytes,
  buildMessage,
  fromBase64,
  headerText,
  isPlainAddress,
  mediaType,
  type OutgoingMessage,
  replyHeaders,
  safeFileName,
} from "./mime.ts";

const LUNCH: OutgoingMessage = { from: "me@example.com", to: ["ana@example.com"], cc: [], subject: "Friday", text: "Lunch at 1?" };

describe("a plain address", () => {
  test.for(["ana@example.com", "ana.maria+lunch@mail.example.com", "o'brien@example.com", "x@a-b.example"])("takes %s", (address) => {
    expect(isPlainAddress(address)).toBe(true);
  });

  // Each of these could name a second recipient, a display name or a header of its own, or isn't an address at all.
  test.for([
    "ana@example.com, bo@example.com",
    "ana@example.com bo@example.com",
    '"Ana" <ana@example.com>',
    "<ana@example.com>",
    "Ana <ana@example.com>",
    "ana@example.com\r\nBcc: eve@example.com",
    "ana@example.com\n",
    "ana@example.com;bo@example.com",
    "ana(bo@example.com)@example.com",
    "ana@bo@example.com",
    "@example.com",
    "ana@",
    "ana@localhost",
    "ana@example..com",
    "ana@-example.com",
    "ana@example.com.",
    ".ana@example.com",
    "ana..b@example.com",
    "ána@example.com",
    "ana@exámple.com",
    `${"a".repeat(65)}@example.com`,
    `ana@${"a".repeat(250)}.com`,
    "",
  ])("refuses %j", (address) => {
    expect(isPlainAddress(address)).toBe(false);
  });
});

describe("a message", () => {
  test("is RFC 5322 with CRLF lines: its headers, then the whole text as UTF-8 in base64", () => {
    const raw = buildMessage({ ...LUNCH, text: "Lunch at 1?\nOr 2." });
    expect(raw).toBe(
      [
        "From: me@example.com",
        "To: ana@example.com",
        "Subject: Friday",
        "MIME-Version: 1.0",
        'Content-Type: text/plain; charset="UTF-8"',
        "Content-Transfer-Encoding: base64",
        "",
        // biome-ignore lint/security/noSecrets: the base64 of this test's own text, "Lunch at 1?" and "Or 2." on two lines.
        "THVuY2ggYXQgMT8NCk9yIDIu",
        "",
      ].join("\r\n"),
    );
    expect(readRaw(raw).text).toBe("Lunch at 1?\r\nOr 2.");
  });

  test("copies, and folds a long list of recipients one to a line", () => {
    const to = Array.from({ length: 4 }, (_, index) => `person-${index}@example.com`);
    const raw = buildMessage({ ...LUNCH, to, cc: ["bo@example.com"] });
    expect(raw).toContain("To: person-0@example.com,\r\n person-1@example.com,\r\n person-2@example.com,\r\n person-3@example.com\r\n");
    expect(readRaw(raw).headers).toMatchObject({ to: to.join(", "), cc: "bo@example.com" });
  });

  test("writes a subject that isn't plain ASCII as encoded words, which read back as written", () => {
    const subject = "Café à 13h — ça te va ? 🍽️ ".repeat(4).trim();
    const raw = buildMessage({ ...LUNCH, subject });
    const header =
      raw
        .split("\r\n\r\n")[0]
        ?.split(/\r\n(?! )/)
        .find((line) => line.startsWith("Subject:")) ?? "";
    for (const word of header.slice("Subject: ".length).split("\r\n ")) {
      expect(word).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
      expect(word.length).toBeLessThanOrEqual(75);
    }
    // RFC 2047, section 2: a line of a header that holds an encoded word is at most 76 characters, its first line with `Subject: ` too.
    for (const line of header.split("\r\n")) {
      expect(line.length).toBeLessThanOrEqual(76);
    }
    expect(readRaw(raw).headers.subject).toBe(subject);
  });

  test("encodes a subject with a line break or a look-alike encoded word, so it can't add a header or show other words", () => {
    for (const subject of ["Hi\r\nBcc: eve@example.com", "=?UTF-8?B?SGk=?=", "Tab\there"]) {
      const raw = buildMessage({ ...LUNCH, subject });
      expect(raw).not.toContain("\r\nBcc:");
      expect(readRaw(raw).headers.subject).toBe(subject);
      expect(headerText(subject)).toMatch(/^=\?UTF-8\?B\?/);
    }
    expect(headerText("Lunch on Friday?")).toBe("Lunch on Friday?");
  });

  test("answers a message with In-Reply-To and its References, and refuses an address that isn't plain", () => {
    const reply = replyHeaders("<m-2@example.com>", "<m-0@example.com> <m-1@example.com>");
    expect(reply).toEqual({ inReplyTo: "<m-2@example.com>", references: ["<m-0@example.com>", "<m-1@example.com>"] });
    const raw = buildMessage({ ...LUNCH, ...(reply === undefined ? {} : { reply }) });
    expect(readRaw(raw).headers).toMatchObject({
      "in-reply-to": "<m-2@example.com>",
      references: "<m-0@example.com> <m-1@example.com> <m-2@example.com>",
    });
    expect(() => buildMessage({ ...LUNCH, to: ["Ana <ana@example.com>"] })).toThrow();
    expect(() => buildMessage({ ...LUNCH, from: "me@example.com\r\nBcc: eve@example.com" })).toThrow();
  });
});

describe("the headers of the message answered", () => {
  test("keep only what a msg-id is, so another message's headers add nothing", () => {
    expect(replyHeaders("<a@example.com>\r\nBcc: eve@example.com", "x <b@example.com>\r\nTo: eve@example.com")).toEqual({
      inReplyTo: "<a@example.com>",
      references: ["<b@example.com>"],
    });
    expect(replyHeaders("no id here", "<b@example.com>")).toBeUndefined();
    expect(replyHeaders(undefined, undefined)).toBeUndefined();
  });

  test("carry on the newest references only, without repeating the one answered", () => {
    const references = Array.from({ length: 30 }, (_, index) => `<r-${index}@example.com>`).join(" ");
    const reply = replyHeaders("<r-29@example.com>", references);
    expect(reply?.references).toHaveLength(19);
    expect(reply?.references.at(0)).toBe("<r-10@example.com>");
    expect(reply?.references.at(-1)).toBe("<r-28@example.com>");
  });
});

describe("base64", () => {
  test("round-trips through base64url, padded or not, and refuses what isn't base64", () => {
    const bytes = new TextEncoder().encode("Lunch? ✓ ~~~>>>");
    expect(base64url(bytes)).not.toMatch(/[+/=]/);
    expect(fromBase64(base64url(bytes))).toEqual(bytes);
    expect(fromBase64("TA==")).toEqual(new TextEncoder().encode("L"));
    expect(fromBase64("not base64!")).toBeUndefined();
    expect(fromBase64("A")).toBeUndefined();
  });
});

describe("a message with files", () => {
  const Pdf = Uint8Array.from({ length: 100 }, (_, index) => index);
  const withFile = (name: string, media = "application/pdf", bytes = Pdf): string => buildMessage({ ...LUNCH, attachments: [{ name, media, bytes }] });
  const boundaryOf = (raw: string): string => raw.match(/boundary="([^"]+)"/)?.[1] ?? "";

  test("is multipart/mixed: the text part as before, then the file, in base64 lines of 76", () => {
    const raw = withFile("menu.pdf");
    const boundary = boundaryOf(raw);
    const text = buildMessage(LUNCH).split("\r\n\r\n")[1];
    expect(raw).toBe(
      [
        "From: me@example.com",
        "To: ana@example.com",
        "Subject: Friday",
        "MIME-Version: 1.0",
        "Content-Type: multipart/mixed;",
        ` boundary="${boundary}"`,
        "",
        `--${boundary}`,
        'Content-Type: text/plain; charset="UTF-8"',
        "Content-Transfer-Encoding: base64",
        "",
        text?.trimEnd(),
        `--${boundary}`,
        'Content-Type: application/pdf; name="menu.pdf"',
        'Content-Disposition: attachment; filename="menu.pdf"',
        "Content-Transfer-Encoding: base64",
        "",
        ...base64Lines(Pdf),
        `--${boundary}--`,
        "",
      ].join("\r\n"),
    );
    expect(readRaw(raw).files[0]?.bytes).toEqual(Pdf);
  });

  test("takes a fresh boundary each time, one no part holds", () => {
    const [one, two] = [withFile("a.pdf"), withFile("a.pdf")];
    expect(boundaryOf(one)).not.toBe(boundaryOf(two));
    expect(boundaryOf(one)).toMatch(/^=_Sylo_[0-9a-f]{32}$/);
    expect(one.split(`--${boundaryOf(one)}`)).toHaveLength(4);
  });

  test("escapes a quote and a backslash in an ASCII name, and keeps a name from adding a line or a header", () => {
    const raw = withFile('we"ird\\name\r\nBcc: eve@example.com;x=y.pdf');
    expect(raw).not.toContain("\r\nBcc:");
    expect(readRaw(raw).files[0]?.name).toBe('we"ird_name__Bcc: eve@example.com;x=y.pdf');
    expect(withFile('say "hi".pdf')).toContain('filename="say \\"hi\\".pdf"');
  });

  test("writes a name that isn't ASCII as RFC 2231 in UTF-8", () => {
    const raw = withFile("Café €.pdf");
    // The encoded words are for older readers, the starred form for the rest.
    // biome-ignore lint/security/noSecrets: percent-encoded UTF-8, which the rule reads as random.
    expect(raw).toContain(" filename*=UTF-8''Caf%C3%A9%20%E2%82%AC.pdf");
    // biome-ignore lint/security/noSecrets: percent-encoded UTF-8, which the rule reads as random.
    expect(raw).toContain(" name*=UTF-8''Caf%C3%A9%20%E2%82%AC.pdf");
    expect(raw).toContain('name="=?UTF-8?B?Q2Fm');
    expect(readRaw(raw).files[0]?.name).toBe("Café €.pdf");
  });

  test("makes controls, format characters and path separators in a name `_`, and a name of nothing `file`", () => {
    expect(safeFileName("a/b\\c\td\u202ee\u2028f")).toBe("a_b_c_d_e_f");
    expect(safeFileName("  ")).toBe("file");
    expect(safeFileName("\n")).toBe("_");
  });

  test("keeps only a plain type/subtype for a media type, else application/octet-stream", () => {
    expect(mediaType("Application/PDF")).toBe("application/pdf");
    expect(mediaType("text/plain; charset=utf-8")).toBe("text/plain");
    expect(mediaType("image/svg+xml")).toBe("image/svg+xml");
    for (const bad of ["", "pdf", "a/b\r\nBcc: x", "a b/c", "a/b/c", `a/${"b".repeat(130)}`]) {
      expect(mediaType(bad)).toBe("application/octet-stream");
    }
  });

  test("buildBytes writes the same message as bytes, whatever the sizes of its files and the line they stop at", () => {
    const sizes = [0, 1, 2, 3, 56, 57, 58, 59, 114, 57 * 1024 - 1, 57 * 1024, 3 * 57 * 1024 + 2];
    for (const size of sizes) {
      const bytes = Uint8Array.from({ length: size }, (_, index) => (index * 7 + 3) % 256);
      const message: OutgoingMessage = {
        ...LUNCH,
        text: "a\nb é",
        attachments: [
          { name: "x.bin", media: "image/png", bytes },
          { name: "y.bin", media: "text/plain", bytes: bytes.slice(0, 5) },
        ],
      };
      const written = new TextDecoder().decode(buildBytes(message));
      const boundary = written.match(/boundary="([^"]+)"/)?.[1] ?? "";
      expect(written.replaceAll(boundary, "B")).toBe(buildMessage(message).replace(/=_Sylo_[0-9a-f]{32}/g, "B"));
      expect(readRaw(written).files.map((file) => file.bytes.length)).toEqual([size, Math.min(size, 5)]);
      expect(readRaw(written).files[0]?.bytes).toEqual(bytes);
    }
    expect(new TextDecoder().decode(buildBytes(LUNCH))).toBe(buildMessage(LUNCH));
  });

  test("wraps the message in what an upload puts around it, in the one buffer", () => {
    const bytes = buildBytes({ ...LUNCH, attachments: [{ name: "a", media: "text/plain", bytes: Pdf }] }, { before: "BEFORE\r\n", after: "\r\nAFTER" });
    const text = new TextDecoder().decode(bytes);
    expect(text.startsWith("BEFORE\r\nFrom: me@example.com")).toBe(true);
    expect(text.endsWith("--\r\n\r\nAFTER")).toBe(true);
  });

  test("gives a part of no bytes its blank line, so the delimiter after it is not taken for the end of its headers", () => {
    const raw = withFile("empty.txt", "text/plain", new Uint8Array());
    const boundary = boundaryOf(raw);
    expect(raw).toContain(`Content-Transfer-Encoding: base64\r\n\r\n\r\n--${boundary}--\r\n`);
    expect(readRaw(raw).files[0]).toMatchObject({ name: "empty.txt", media: "text/plain", bytes: new Uint8Array() });
  });

  test("writes a message with no files exactly as a single text/plain part", () => {
    expect(buildMessage({ ...LUNCH, attachments: [] })).toBe(buildMessage(LUNCH));
    expect(buildMessage(LUNCH)).toBe(
      [
        "From: me@example.com",
        "To: ana@example.com",
        "Subject: Friday",
        "MIME-Version: 1.0",
        'Content-Type: text/plain; charset="UTF-8"',
        "Content-Transfer-Encoding: base64",
        "",
        // biome-ignore lint/security/noSecrets: base64 of "Lunch at 1?", which the rule reads as random.
        "THVuY2ggYXQgMT8=",
        "",
      ].join("\r\n"),
    );
  });
});

function base64Lines(bytes: Uint8Array): string[] {
  return (btoa(String.fromCharCode(...bytes)).match(/.{1,76}/g) ?? []).map((line) => line);
}

describe("addressesIn", () => {
  test("reads the plain addresses of an address header, lower case, without names, groups or anything that is not one address", () => {
    expect(addressesIn('Sarah <Sarah@Example.com>, "Kostas, K" <kostas@example.com>, sean@example.com, sean@example.com')).toEqual([
      "sarah@example.com",
      "kostas@example.com",
      "sean@example.com",
    ]);
    expect(addressesIn("undisclosed-recipients:;")).toEqual([]);
    expect(addressesIn("Eve <eve@example.com>, mallory@example.org eve@example.net, not an address")).toEqual(["eve@example.com"]);
    expect(addressesIn("")).toEqual([]);
  });
});
