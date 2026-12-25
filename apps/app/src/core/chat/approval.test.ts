import { describe, expect, it } from "vitest";
import { appActionWords, approvalWords, CALL_SPARKS_PER_MINUTE, displayName, nanpText, withAllowedLabel } from "./approval.ts";

const BASE = { v: 1, type: "action", account: new Uint8Array(32), run: "turn-1", idem: new Uint8Array(16), connection: "AAAAAAAAAAAAAAAAAAAAAA" };

describe("an approval card's words", () => {
  it("name every recipient of a send, its subject, attachments and the whole text, and the account by this device's label for it", () => {
    const words = approvalWords(
      {
        ...BASE,
        kind: "send",
        to: ["ana@example.com", "bo@example.com"],
        cc: ["cy@example.com"],
        bcc: ["di@example.com"],
        subject: "Friday",
        text: "Lunch at 1?",
        attachments: [{ name: "menu.pdf", media: "application/pdf", size: 2048, hash: new Uint8Array(32) }],
      },
      (connection) => (connection === BASE.connection ? "me@example.com" : undefined),
    );
    expect(words).toEqual({
      kind: "send",
      ask: "send a message",
      account: "me@example.com",
      rows: [
        { label: "To", value: "ana@example.com, bo@example.com" },
        { label: "Cc", value: "cy@example.com" },
        { label: "Bcc", value: "di@example.com" },
        { label: "Subject", value: "Friday" },
        // found in the Library by its hash and size (core/files/provenance.ts), not by its name
        // the name is isolated, so whatever it holds cannot reorder the size after it
        { label: "Attached", value: "\u2068menu.pdf\u2069 (2 KB)", of: { name: "menu.pdf", sha256: "A".repeat(43), size: 2048 } },
      ],
      body: "Lunch at 1?",
      email: { to: ["ana@example.com", "bo@example.com"], cc: ["cy@example.com"], subject: "Friday", text: "Lunch at 1?" },
    });
  });

  it("take a send for a message to a contact by what it goes through, never by how the name reads, and never as an email to edit", () => {
    for (const name of ["Jack", "boss@work.com"]) {
      const words = approvalWords({ ...BASE, connection: "contact-rec-1", kind: "send", to: [name], text: "I land at 6." });
      expect(words).toMatchObject({ ask: "send a message", contact: name, rows: [{ label: "To", value: name }], body: "I land at 6." });
      expect(words).not.toHaveProperty("email");
    }
    for (const over of [{ to: ["Jack"] }, { to: ["jack@example.com"] }, { to: ["Jack"], connection: "test" }]) {
      const other = approvalWords({ ...BASE, kind: "send", text: "I land at 6.", ...over });
      expect(other).not.toHaveProperty("contact");
      expect(other).toHaveProperty("email");
    }
  });

  describe("an attached file's name, which comes from the signed request", () => {
    const send = (attachment: Record<string, unknown>) => {
      const words = approvalWords({ ...BASE, kind: "send", to: ["ana@example.com"], text: "Hi", attachments: [attachment] } as never);
      return words?.rows.find((row) => row.label === "Attached");
    };
    const Good = { media: "application/pdf", size: 2048, hash: new Uint8Array(32) };
    // written apart, so none of it reads as a secret
    const [Rlo, Fsi, Pdi, Zwsp, Shy] = ["\u202E", "\u2068", "\u2069", "\u200B", "\u00AD"];
    const isolated = (name: string, size = "2 KB") => [Fsi, name, Pdi, ` (${size})`].join("");

    it("shows a bidi control as its code, not as the reordering it does, and isolates the name before its size", () => {
      const row = send({ ...Good, name: ["invoice", Rlo, "fdp.exe"].join("") });
      expect(row?.value).toBe(isolated(["invoice", "‹U+202E›", "fdp.exe"].join("")));
      expect(row?.value).not.toContain(Rlo);
      // and says that no file can have this name
      expect(row?.problem).toMatch(/isn’t a name a file can have/);
    });

    it("drops the characters that cannot be seen, and writes a control out", () => {
      expect(displayName(["a", Zwsp, "b", Shy, "c.pdf"].join(""))).toBe([Fsi, "abc.pdf", Pdi].join(""));
      expect(displayName("a\nb")).toBe([Fsi, "a", "‹U+000A›", "b", Pdi].join(""));
      expect(displayName("a\uD800b")).toBe([Fsi, "a\uFFFDb", Pdi].join(""));
    });

    it("keeps a name that is a good one as it is, in its isolate, with no complaint", () => {
      const row = send({ ...Good, name: "Receipt 2026.pdf" });
      expect(row?.value).toBe(isolated("Receipt 2026.pdf"));
      expect(row?.problem).toBeUndefined();
      expect(row?.note).toBeUndefined();
    });

    it("says it could not check a file that has no valid hash, and finds nothing in the Library for it", () => {
      for (const hash of [undefined, new Uint8Array(31), "AAAA"]) {
        const row = send({ name: "menu.pdf", media: "application/pdf", size: 2048, hash });
        expect(row?.of).toBeUndefined();
        expect(row?.note).toBe("This file could not be checked.");
      }
      expect(send({ ...Good, name: "menu.pdf", size: -1 })?.note).toBe("This file could not be checked.");
    });
  });

  it("show an all-day event by its first and last days, and a timed one from one 00:00 UTC to the next by its times", () => {
    const event = { ...BASE, kind: "event", title: "Lisbon trip", start: Date.UTC(2026, 9, 19), end: Date.UTC(2026, 9, 22) };
    const days = approvalWords({ ...event, all_day: true })?.rows ?? [];
    expect(days.map((row) => row.label)).toEqual(["What", "Starts", "Ends"]);
    expect(days[1]?.value).toMatch(/19/);
    expect(days[2]?.value).toMatch(/21/);
    expect(days.map((row) => row.value).join(" ")).not.toMatch(/:/);
    const timed = approvalWords({ ...event, all_day: false })?.rows ?? [];
    expect(timed[1]?.value).toMatch(/:/);
  });

  it("say what a purchase, a deletion and a share would do", () => {
    expect(
      approvalWords({ ...BASE, kind: "purchase", merchant: "example.com", amount: 1250, currency: "EUR", payment: "site-card" })?.rows.map((row) => row.label),
    ).toEqual(["From", "Amount", "Paid with"]);
    expect(approvalWords({ ...BASE, kind: "delete", what: "email", items: ["m1", "m2"] })?.ask).toBe("delete 2 emails");
    expect(approvalWords({ ...BASE, kind: "share", what: "file", items: ["f1"], with: ["ana@example.com"], access: "edit" })).toMatchObject({
      ask: "share 1 file",
      rows: [
        { label: "With", value: "ana@example.com" },
        { label: "Access", value: "Can edit" },
        { label: "Items", value: "f1" },
      ],
    });
  });

  it("say who a call rings and on what line, whose name it gives, what it may share, how it sounds, its limits and its Sparks", () => {
    const call = {
      ...BASE,
      kind: "call",
      to: "+14165550187",
      name: "BlueWave Pool Service",
      topic: "Pool cleaning",
      purpose: "Book the every-other-week plan if a visit is under $150. Don’t pay anything on the call.",
      for: "Carla Mendes",
      line: "fixed",
      voice: "sage",
      voicemail: "standard",
      minutes: 10,
      hold: 5,
      record: true,
    };
    expect(approvalWords(call)).toEqual({
      kind: "call",
      ask: "call BlueWave Pool Service",
      account: "From a number of your Sylo’s",
      rows: [
        { label: "Number", value: "(416) 555-0187", note: "Landline" },
        { label: "About", value: "Pool cleaning" },
        { label: "For", value: "Carla Mendes" },
        { label: "May share", value: "Only your name and what it’s about" },
        { label: "Voice", value: "Sage" },
        { label: "Voicemail", value: "Says who’s calling and why" },
        { label: "Limit", value: "Up to 10 min, on hold up to 5 min" },
        { label: "Recorded", value: "Yes, kept for you" },
        { label: "Sparks", value: "Up to about 188M Sparks" },
      ],
      body: call.purpose,
    });
    const sharing = approvalWords({
      ...call,
      line: "voip",
      share: ["Account 4471", "Moving on Nov 2"],
      callback: "+16475550100",
      voice: "own",
      voicemail: "custom",
      vmText: "Please text me back.",
      minutes: 3,
      record: false,
    });
    expect(sharing?.rows).toEqual(
      expect.arrayContaining([
        { label: "Number", value: "(416) 555-0187", note: "Internet line, listed as BlueWave Pool Service" },
        { label: "May share", value: "Account 4471\nMoving on Nov 2" },
        { label: "Callback", value: "(647) 555-0100" },
        { label: "Voice", value: "Your own voice" },
        { label: "Voicemail", value: "Your words: Please text me back." },
        { label: "Recorded", value: "No, transcribed only" },
        { label: "Sparks", value: `Up to about ${Math.round((3 * CALL_SPARKS_PER_MINUTE) / 1e6)}M Sparks` },
      ]),
    );
    expect(nanpText("+442079460000")).toBe("+442079460000");
    // Each of the twelve voices by its own name, never the name the line gives it.
    for (const [voice, name] of [
      ["hazel", "Hazel"],
      ["finch", "Finch"],
      ["moss", "Moss"],
      ["heron", "Heron"],
    ]) {
      expect(approvalWords({ ...call, voice })?.rows).toContainEqual({ label: "Voice", value: name });
    }

    // A number the person allowed says so, never a line no lookup found, and by the label their own list holds for it (rule 263).
    const allowed = approvalWords({ ...call, to: "+14165550118", name: "Mum", line: "allowed" });
    expect(allowed?.rows[0]).toEqual({ label: "Number", value: "(416) 555-0118", note: "A number you allowed" });
    expect(allowed?.allowedNumber).toBe("+14165550118");
    const labelled = allowed === undefined ? undefined : withAllowedLabel(allowed, (number) => (number === "+14165550118" ? "Mum (test phone)" : undefined));
    expect(labelled?.rows[0]).toEqual({ label: "Number", value: "(416) 555-0118", note: "A number you allowed: Mum (test phone)" });
    // Off the list since: the plain note; any other call is as it was.
    expect(allowed === undefined ? undefined : withAllowedLabel(allowed, () => undefined)).toBe(allowed);
    const fixed = approvalWords(call);
    expect(fixed === undefined ? undefined : withAllowedLabel(fixed, () => "Mum")).toBe(fixed);
    expect(fixed?.allowedNumber).toBeUndefined();
  });

  it("can't be written for a kind this device doesn't know, so the card reads as one it can't read", () => {
    expect(approvalWords({ ...BASE, kind: "teleport" })).toBeUndefined();
  });
});

describe("an app action's words", () => {
  const appAction = {
    ...BASE,
    kind: "app",
    app: "github",
    tool: "github.create-issue",
    version: "20261014_00",
    fields: [
      { name: "repo", label: "Repository", value: "garden" },
      { name: "body", label: "Text", value: "Every morning.\nTwice when it's hot." },
      { name: "number", label: "Number", value: 12 },
      { name: "locked", label: "Locked", value: false },
    ],
  };

  it("name the app, the tool and every field by its label, its value as the tool gets it", () => {
    expect(appActionWords(appAction, (connection) => (connection === BASE.connection ? "ana-example" : undefined))).toEqual({
      app: "github",
      tool: "github.create-issue",
      version: "20261014_00",
      account: "ana-example",
      rows: [
        { label: "Repository", value: "garden" },
        { label: "Text", value: "Every morning.\nTwice when it's hot." },
        { label: "Number", value: "12" },
        { label: "Locked", value: "No" },
      ],
    });
  });

  it("read nothing of another kind, or of a field they can't show whole", () => {
    expect(appActionWords({ ...appAction, kind: "send" })).toBeUndefined();
    expect(appActionWords({ ...appAction, fields: [{ name: "repo", label: "Repository", value: new Uint8Array(2) }] })).toBeUndefined();
    expect(appActionWords({ ...appAction, fields: [] })).toBeUndefined();
  });

  it("write the card: the app by its name, the tool in plain words, then every field whole, in order", () => {
    expect(approvalWords(appAction, (connection) => (connection === BASE.connection ? "ana-example" : undefined))).toEqual({
      kind: "app",
      ask: "use GitHub",
      account: "ana-example",
      rows: [
        { label: "Action", value: "Create issue" },
        { label: "Repository", value: "garden" },
        { label: "Text", value: "Every morning.\nTwice when it's hot." },
        { label: "Number", value: "12" },
        { label: "Locked", value: "No" },
      ],
    });
    // an app this build doesn't list is named by its id; the account by the card's fallback until this device reads it
    const unlisted = approvalWords({ ...appAction, app: "garden", tool: "garden.add_bed" });
    expect(unlisted).toMatchObject({ ask: "use garden", account: "Your connected account" });
    expect(unlisted?.rows[0]).toEqual({ label: "Action", value: "Add bed" });
    // one this build's table lacks but its catalogue lists (a later build's connector) is named from the catalogue, even one that needs an app of ours
    expect(approvalWords({ ...appAction, app: "googlekeep", tool: "googlekeep.create_note" })?.ask).toBe("use Google Keep");
  });

  it("write no card for an app action they can't show whole, so the device signs nothing for it", () => {
    expect(approvalWords({ ...appAction, fields: [{ name: "repo", label: "Repository", value: new Uint8Array(2) }] })).toBeUndefined();
    expect(approvalWords({ ...appAction, fields: [] })).toBeUndefined();
    expect(approvalWords({ ...appAction, version: 3 })).toBeUndefined();
  });
});

describe("a coding program's step's words", () => {
  const code = { ...BASE, connection: "host-1", kind: "code", program: "claude-code", folder: "~/Developer/garden" };
  const allow = { ...code, step: "allow", target: "r1", request: new Uint8Array(16), tool: "Bash", input: '{"command":"pnpm test"}', hash: new Uint8Array(32) };

  it("name the program, the Mac by this device's label and the folder, with a tool's input whole", () => {
    expect(approvalWords(allow, (connection) => (connection === "host-1" ? "Ana's MacBook" : undefined))).toEqual({
      kind: "code",
      ask: "let a coding session use Bash",
      account: "Ana's MacBook",
      rows: [
        { label: "Program", value: "Claude Code" },
        { label: "Folder", value: "~/Developer/garden" },
        { label: "Tool", value: "Bash" },
      ],
      body: '{"command":"pnpm test"}',
      code: { step: "allow", target: expect.any(String), request: expect.any(String), tool: "Bash", input: '{"command":"pnpm test"}' },
    });
    expect(approvalWords(allow)?.account).toBe("Your Mac");
  });

  it("show a new run's words, mode and model, and a send's words, exactly as they go", () => {
    expect(approvalWords({ ...code, step: "send", target: "r1", text: "Add a test." })).toMatchObject({
      ask: "give a coding session your words",
      body: "Add a test.",
    });
    const start = approvalWords({ ...code, step: "start", text: "Fix it.\nThen stop.", mode: "acceptEdits", model: "sonnet" });
    expect(start).toMatchObject({ ask: "start a coding session", body: "Fix it.\nThen stop." });
    expect(start?.rows.slice(2)).toEqual([
      { label: "Mode", value: "Edits files without asking" },
      { label: "Model", value: "sonnet" },
    ]);
  });

  it("write no card for a step or a program it can't read whole, so the device signs nothing for it", () => {
    expect(approvalWords({ ...allow, step: "stop" })).toBeUndefined();
    expect(approvalWords({ ...allow, program: "codex" })).toBeUndefined();
    expect(approvalWords({ ...allow, input: undefined })).toBeUndefined();
    expect(approvalWords({ ...code, step: "start", text: "x", mode: "plan" })).toBeUndefined();
  });
});
