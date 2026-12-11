// The switch and the line's configuration: off unless `CALLS` is `on` and every secret has a shape the line can use, and no line without them,
// which is what `sylo call start` answers `unavailable` from.

import { callVoiceFamilies } from "@sylo/protocol/client/call";
import { describe, expect, it } from "vitest";
import {
  callNumbersValue,
  callsOn,
  honoursAllowedLines,
  readCallNumbers,
  readCallVoices,
  readDrainToken,
  readPhoneConfig,
  readTelnyxPublicKey,
  readTestLines,
} from "./config.ts";
import { FakeTelnyx } from "./fake-telnyx.ts";
import { phoneLine, phoneLineFor } from "./line.ts";
import { callsComingFor, callsForAccount } from "./testers.ts";

// Two well-formed account ids (43 base64url characters each), as the object derives them from its name.
const TESTER = `${"A".repeat(42)}Q`;
const SOMEONE = `${"B".repeat(42)}Q`;

describe("calls for the testers alone", () => {
  it("are on for everyone with `on`, for the listed accounts alone with `testers`, and nobody's without the switch", () => {
    const listed = { SYLO_ENV: "staging", CALL_TEST_ACCOUNTS: `${TESTER}, ${TESTER}.main` };
    expect(callsOn({ CALLS: "on" })).toBe(true);
    expect(callsOn({ CALLS: "testers" })).toBe(true);
    expect(callsOn({ CALLS: "yes" })).toBe(false);
    expect(callsForAccount({ ...listed, CALLS: "on" }, SOMEONE)).toBe(true);
    expect(callsForAccount({ ...listed, CALLS: "testers" }, TESTER)).toBe(true);
    expect(callsForAccount({ ...listed, CALLS: "testers" }, SOMEONE)).toBe(false);
    expect(callsForAccount({ ...listed, CALLS: "testers" }, undefined)).toBe(false);
    expect(callsForAccount(listed, TESTER)).toBe(false);
    expect(callsForAccount({ SYLO_ENV: "staging", CALLS: "testers" }, TESTER)).toBe(false);
  });

  it("honours the testers' list only on a local or staging Worker", () => {
    for (const where of ["production", "home"]) {
      expect(callsForAccount({ CALLS: "testers", SYLO_ENV: where, CALL_TEST_ACCOUNTS: TESTER }, TESTER), where).toBe(false);
    }
    expect(callsForAccount({ CALLS: "testers", CALL_TEST_ACCOUNTS: TESTER }, TESTER)).toBe(false);
    expect(callsForAccount({ CALLS: "testers", SYLO_ENV: "local", CALL_TEST_ACCOUNTS: "dev-alice" }, "dev-alice")).toBe(true);
  });

  it("are coming soon only where the edge has calls and the account isn't a tester", () => {
    const testers = { CALLS: "testers", SYLO_ENV: "staging", CALL_TEST_ACCOUNTS: TESTER };
    expect(callsComingFor(testers, SOMEONE)).toBe(true);
    expect(callsComingFor(testers, TESTER)).toBe(false);
    expect(callsComingFor({ ...testers, CALLS: "on" }, SOMEONE)).toBe(false);
    // production has no calls at all: its line is as it was
    expect(callsComingFor({ SYLO_ENV: "production" }, SOMEONE)).toBe(false);
  });

  it("gives a tester the line and anyone else none", async () => {
    const env = { ...(await FakeTelnyx.create()).env(), CALLS: "testers", SYLO_ENV: "staging", CALL_TEST_ACCOUNTS: TESTER };
    expect(readPhoneConfig(env).ok).toBe(true);
    expect(phoneLineFor(env, TESTER)).toBeDefined();
    expect(phoneLineFor(env, SOMEONE)).toBeUndefined();
    expect(phoneLineFor({ ...env, CALLS: "on" }, SOMEONE)).toBeDefined();
  });
});

describe("calls' configuration", () => {
  it("is on with every binding in shape, and gives a line", async () => {
    const env = (await FakeTelnyx.create()).env();
    expect(readPhoneConfig(env).ok).toBe(true);
    expect(phoneLine(env)?.config).toMatchObject({
      connectionId: "fake-connection",
      assistantId: "assistant-fake-0001",
      edgeOrigin: "https://edge.example.com",
    });
  });

  it("is off, with no line, without the switch or with any binding missing or malformed, naming the binding", async () => {
    const env = (await FakeTelnyx.create()).env();
    expect(readPhoneConfig({ ...env, CALLS: "yes" })).toEqual({ ok: false, off: "calls_off" });
    const broken = [
      ["TELNYX_API_KEY", "short"],
      ["TELNYX_PUBLIC_KEY", btoa("too short")],
      ["TELNYX_CONNECTION_ID", "has space"],
      ["TELNYX_ASSISTANT_ID", ""],
      ["TELNYX_LLM_SECRET", "x".repeat(31)],
      ["CALL_TOKEN_KEY", "AAAA"],
      ["CALL_EDGE_ORIGIN", "http://edge.example.com"],
      ["CALL_EDGE_ORIGIN", "https://edge.example.com/phone"],
      // biome-ignore lint/security/noSecrets: a pool of the tests' numbers, not a secret
      ["CALL_NUMBERS", "CA=+16045550100"],
      ["CALL_VOICES", "ember=Telnyx.KokoroTTS.af_heart"],
    ] as const;
    for (const [name, value] of broken) {
      const changed = { ...env, [name]: value };
      expect(readPhoneConfig(changed)).toEqual({ ok: false, off: `${name}_invalid` });
      expect(phoneLine(changed)).toBeUndefined();
    }
    const { CALLS: _off, ...unset } = env;
    expect(phoneLine(unset)).toBeUndefined();
  });

  it("takes test lines only on a local or staging Worker, at most three North American numbers, and keeps calls off with them anywhere else", async () => {
    const env = (await FakeTelnyx.create()).env();
    const on = readPhoneConfig({ ...env, SYLO_ENV: "staging", CALL_TEST_LINES: "+16475550100, +14155550101" });
    expect(on.ok && [...on.config.testLines]).toEqual(["+16475550100", "+14155550101"]);
    const none = readPhoneConfig({ ...env, SYLO_ENV: "production" });
    expect(none.ok && none.config.testLines.size).toBe(0);
    for (const where of [{ SYLO_ENV: "production" }, {}, { SYLO_ENV: "prod" }]) {
      const changed = { ...env, ...where, CALL_TEST_LINES: "+16475550100" };
      expect(readPhoneConfig(changed), JSON.stringify(where)).toEqual({ ok: false, off: "CALL_TEST_LINES_invalid" });
      expect(phoneLine(changed)).toBeUndefined();
    }
    expect(readTestLines({ SYLO_ENV: "local", CALL_TEST_LINES: "+16475550100" })).toEqual(new Set(["+16475550100"]));
    expect(readTestLines({ SYLO_ENV: "staging", CALL_TEST_LINES: " " })).toEqual(new Set());
    expect(readTestLines({ CALL_TEST_LINES: "" })).toEqual(new Set());
    // biome-ignore lint/security/noSecrets: the tests' phone numbers, not a secret
    for (const bad of ["6475550100", "+442071234567", "+11475550100", "+16475550100,+16475550101,+16475550102,+16475550103", "+16475550100;+14155550101"]) {
      expect(readTestLines({ SYLO_ENV: "staging", CALL_TEST_LINES: bad }), bad).toBeUndefined();
    }
  });

  it("honours the numbers a person allows only on a local or staging Worker, and stays on with them ignored anywhere else", async () => {
    const env = (await FakeTelnyx.create()).env();
    for (const where of ["local", "staging"]) {
      const read = readPhoneConfig({ ...env, SYLO_ENV: where });
      expect(read.ok && read.config.allowedLines, where).toBe(true);
      expect(phoneLine({ ...env, SYLO_ENV: where })?.config.allowedLines, where).toBe(true);
    }
    for (const where of [{ SYLO_ENV: "production" }, {}, { SYLO_ENV: "prod" }, { SYLO_ENV: "Staging" }]) {
      const read = readPhoneConfig({ ...env, ...where });
      expect(read.ok && read.config.allowedLines, JSON.stringify(where)).toBe(false);
      expect(phoneLine({ ...env, ...where })?.config.allowedLines, JSON.stringify(where)).toBe(false);
      expect(honoursAllowedLines(where), JSON.stringify(where)).toBe(false);
    }
  });

  it("reads the pool by country, each number once, with at least one US number", () => {
    expect(readCallNumbers("US=+14155550100, +14155550101;CA=+16045550100")).toEqual({ US: ["+14155550100", "+14155550101"], CA: ["+16045550100"] });
    expect(readCallNumbers("US=+14155550100")).toEqual({ US: ["+14155550100"], CA: [] });
    for (const bad of [
      undefined,
      "",
      // biome-ignore lint/security/noSecrets: a pool of the tests' numbers, not a secret
      "CA=+16045550100",
      "US=+14155550100;US=+14155550101",
      "US=+14155550100,+14155550100",
      "US=+11155550100",
      // biome-ignore lint/security/noSecrets: a pool of the tests' numbers, not a secret
      "UK=+442071234567",
      "US=4155550100",
    ]) {
      expect(readCallNumbers(bad), String(bad)).toBeUndefined();
    }
  });

  it("writes the pool from the app's numbers, each under its country by area code, as the edge reads it back", () => {
    const made = callNumbersValue(["+16042000100", "+14152000101", "+13122000142", "+14152000101"]);
    expect(made).toEqual({ ok: true, value: "US=+13122000142,+14152000101;CA=+16042000100" });
    expect(made.ok && readCallNumbers(made.value)).toEqual({ US: ["+13122000142", "+14152000101"], CA: ["+16042000100"] });
    // biome-ignore lint/security/noSecrets: the tests' numbers, not a secret
    for (const bad of [[], ["+16042000100"], ["+18002000100"], ["+442071234567"], ["+1 415 200 0100"]]) {
      expect(callNumbersValue(bad).ok, bad.join()).toBe(false);
    }
  });

  it("takes a drain token of 32 to 512 printable characters, and nothing else", () => {
    expect(readDrainToken("d".repeat(43))).toBe("d".repeat(43));
    for (const bad of [undefined, "", "d".repeat(31), "d".repeat(513), `${"d".repeat(40)} x`]) {
      expect(readDrainToken(bad)).toBeUndefined();
    }
  });

  it("reads the voices of your Sylo the line speaks in, none when unset", () => {
    expect(readCallVoices(undefined)).toEqual({});
    expect(readCallVoices("aster=Telnyx.KokoroTTS.af_heart, wren=Telnyx.Ultra.v-1")).toEqual({ aster: "Telnyx.KokoroTTS.af_heart", wren: "Telnyx.Ultra.v-1" });
    // All twelve, a family's three together.
    const twelve = callVoiceFamilies.flat().map((voice, index) => `${voice}=Telnyx.Ultra.0000000${index.toString(16)}-bb49-4177-8fbb-52238c5056d6`);
    expect(Object.keys(readCallVoices(twelve.join(",")) ?? {})).toEqual(callVoiceFamilies.flat());
    expect(readCallVoices("heron=Telnyx.Ultra.1df0b2fe-acb0-4484-8f32-9e231d9e7a90")).toEqual({ heron: "Telnyx.Ultra.1df0b2fe-acb0-4484-8f32-9e231d9e7a90" });
    for (const bad of [
      "own=Telnyx.Ultra.x",
      "aster=Telnyx.A.b,aster=Telnyx.A.c",
      "aster=not a voice",
      "aster",
      "maeve=Telnyx.Ultra.x",
      "Hazel=Telnyx.Ultra.x",
    ]) {
      expect(readCallVoices(bad), bad).toBeUndefined();
    }
  });

  it("takes Telnyx's webhook key as base64 of 32 bytes", () => {
    expect(readTelnyxPublicKey(btoa(String.fromCharCode(...new Uint8Array(32).fill(9))))?.length).toBe(32);
    expect(readTelnyxPublicKey(btoa(String.fromCharCode(...new Uint8Array(31))))).toBeUndefined();
    expect(readTelnyxPublicKey(undefined)).toBeUndefined();
  });
});
