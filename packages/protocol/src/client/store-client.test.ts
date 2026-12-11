import { describe, expect, test } from "vitest";
import {
  ACTS_FIRST_MARK,
  clientFrameSchema,
  declaredMachine,
  declaredScheme,
  declaresActsFirst,
  declaresLiteral,
  LITERAL_LINE,
  LITERAL_MARK,
  literalLine,
  literalText,
  machineMark,
  PROTOCOL_MINOR,
  schemeMark,
} from "./frames.ts";

const hello = (client: string) => clientFrameSchema.safeParse({ type: "hello", minor: PROTOCOL_MINOR, afterSeq: 0, client }).success;

describe("the mark of Transcendence acting first in hello.client (rule 224)", () => {
  test("ends the client's name and is a name the hello already takes, with no minor of its own", () => {
    expect(ACTS_FIRST_MARK).toBe("+acts-first");
    expect(hello("sylo-app/1.4.0+acts-first")).toBe(true);
    expect(declaresActsFirst("sylo-app/1.4.0+acts-first")).toBe(true);
    expect(declaresActsFirst("sylo-chat/0.1.0+acts-first")).toBe(true);
    expect(declaresActsFirst("sylo-app-store/1.4.0+acts-first")).toBe(true);
  });

  test("is not carried by a name without it, or a name the hello refuses", () => {
    expect(declaresActsFirst(undefined)).toBe(false);
    expect(declaresActsFirst("sylo-app/1.4.0")).toBe(false);
    expect(declaresActsFirst("sylo-app/1.4.0+acts-first/x")).toBe(false);
    expect(declaresActsFirst(`${"1".repeat(60)}+acts-first`)).toBe(false);
    expect(declaresActsFirst("sylo app+acts-first")).toBe(false);
  });
});

describe("a literal line and the mark that says a client draws one (rule 982)", () => {
  test("is a message's text behind one invisible separator, read back whole", () => {
    expect(LITERAL_LINE).toBe("\u2063");
    expect(literalLine("Held until you say yes: x.\n**not bold**")).toBe("\u2063Held until you say yes: x.\n**not bold**");
    expect(literalText(literalLine("a [link](https://x.example)"))).toBe("a [link](https://x.example)");
    expect(literalText("plain words")).toBeUndefined();
    expect(literalText("words \u2063 later")).toBeUndefined();
  });

  test("is a mark after the name and version, with acts first or without, a store build's too, and a name the hello takes", () => {
    expect(LITERAL_MARK).toBe("+literal");
    expect(hello("sylo-app/1.4.0+literal+acts-first")).toBe(true);
    expect(declaresLiteral("sylo-app/1.4.0+literal+acts-first")).toBe(true);
    expect(declaresActsFirst("sylo-app/1.4.0+literal+acts-first")).toBe(true);
    expect(declaresLiteral("sylo-app/1.4.0+literal")).toBe(true);
    expect(declaresLiteral("sylo-app-store/1.4.0+literal")).toBe(true);
    expect(declaresLiteral("sylo-app/1.4.0+acts-first+literal")).toBe(true);
  });

  test("is not read from a name without it, a longer mark, or a name the hello refuses", () => {
    expect(declaresLiteral(undefined)).toBe(false);
    expect(declaresLiteral("sylo-app/1.4.0")).toBe(false);
    expect(declaresLiteral("sylo-app/1.4.0+acts-first")).toBe(false);
    expect(declaresLiteral("sylo-app/1.4.0+literally")).toBe(false);
    expect(declaresLiteral("sylo-app/1.4.0+literal/x")).toBe(false);
    expect(declaresLiteral("sylo app/1.4.0+literal")).toBe(false);
    expect(declaresLiteral(`${"1".repeat(60)}+literal`)).toBe(false);
  });
});

describe("the computer a desktop app says it runs on in hello.client (rule 824)", () => {
  const machine = "aaaa-aaaa_bbbbbbbbbbbb";

  test("is the first 12 characters of the Mac's id, in a name the hello takes, that leaves the other marks as they were", () => {
    const mark = machineMark(machine);
    expect(mark).toBe("+m.aaaa-aaaa.bb");
    const client = `sylo-app/10.12.123${LITERAL_MARK}+home-back${mark}${ACTS_FIRST_MARK}`;
    expect(client.length).toBeLessThanOrEqual(64);
    expect(hello(client)).toBe(true);
    expect(declaredMachine(client)).toBe("aaaa-aaaa_bb");
    expect(declaresActsFirst(client)).toBe(true);
    expect(declaresLiteral(client)).toBe(true);
  });

  test("says nothing without an id, and reads nothing from a name that carries none or a malformed one", () => {
    expect(machineMark(undefined)).toBe("");
    expect(machineMark("short")).toBe("");
    expect(machineMark("has spaces in it!!")).toBe("");
    expect(declaredMachine(undefined)).toBeUndefined();
    expect(declaredMachine("sylo-app/1.0.0+literal+acts-first")).toBeUndefined();
    expect(declaredMachine("sylo-app/1.0.0+m.short")).toBeUndefined();
    expect(declaredMachine("sylo-app/1.0.0+m.aaaa-aaaa.bb+m.cccccccccccc")).toBe("aaaa-aaaa_bb");
  });
});

describe("the scheme a phone build that is not the app itself says is its own in hello.client (rule 105)", () => {
  test("is the scheme's label after +s., in a name the hello takes, that leaves the other marks as they were", () => {
    expect(schemeMark("sylo-staging")).toBe("+s.staging");
    for (const client of [
      `sylo-app/10.12.123${LITERAL_MARK}+home-back${schemeMark("sylo-staging")}${ACTS_FIRST_MARK}`,
      `sylo-app-store/1.0.0${LITERAL_MARK}+s.staging`,
    ]) {
      expect(client.length).toBeLessThanOrEqual(64);
      expect(hello(client)).toBe(true);
      expect(declaredScheme(client)).toBe("sylo-staging");
      expect(declaresLiteral(client)).toBe(true);
    }
    expect(declaresActsFirst(`sylo-app/1.0.0+s.staging${ACTS_FIRST_MARK}`)).toBe(true);
    expect(declaredScheme("sylo-app/1.0.0+s.dev")).toBe("sylo-dev");
  });

  test("says nothing for the app's own scheme or one that is not the app's, and reads nothing but one well-formed mark", () => {
    for (const scheme of [undefined, "sylo", "https", "javascript", "sylo-", "sylo-Staging", "sylo-a.b", "myapp-staging", `sylo-${"a".repeat(25)}`]) {
      expect(schemeMark(scheme), String(scheme)).toBe("");
    }
    for (const client of [
      undefined,
      "sylo-app/1.0.0+literal+acts-first",
      "sylo-app/1.0.0+s.",
      "sylo-app/1.0.0+s.Staging",
      "sylo-app/1.0.0+s.a.b",
      "sylo-app/1.0.0+s.9a",
    ]) {
      expect(declaredScheme(client), String(client)).toBeUndefined();
    }
    // Two marks say nothing: the server never chooses between them.
    expect(declaredScheme("sylo-app/1.0.0+s.staging+s.dev")).toBeUndefined();
    // Whatever a name says, the scheme it reads is one of the app's, never a browser's or another app's.
    expect(declaredScheme("sylo-app/1.0.0+s.https")).toBe("sylo-https");
  });
});
