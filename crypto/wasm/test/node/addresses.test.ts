// Addresses past 2 GiB: WebAssembly's i32 reaches JavaScript signed, so the package reads every address the module gives it as unsigned. A
// Worker's memory never gets that far; Node's can. The module here is built by hand, the smallest one speaking the package's ABI, with its
// buffers and the randomness it asks for all past 2 GiB.

import { expect, test } from "vitest";
import { SyloCrypto } from "../../ts/index.ts";
import { wasm } from "../../ts/runtime.ts";
import { watched } from "../shared/instance.ts";

const encoder = new TextEncoder();
const PAST_2_GIB = 0x8000_0000;
const OUTPUT = PAST_2_GIB;
const INPUT = PAST_2_GIB + 0x1000;
const RANDOM = PAST_2_GIB + 0x2000;
// 2 GiB and 128 KiB, in 64 KiB pages.
const PAGES = 32_770;

function unsigned(value: number): number[] {
  const bytes: number[] = [];
  let rest = value;
  do {
    const byte = rest % 128;
    rest = Math.floor(rest / 128);
    bytes.push(rest === 0 ? byte : byte | 0x80);
  } while (rest !== 0);
  return bytes;
}

/** An i32 constant's signed LEB128, the way the module's code and data offsets write one. */
function signed(value: number): number[] {
  const bytes: number[] = [];
  let rest = value | 0;
  for (;;) {
    const byte = rest & 0x7f;
    rest >>= 7;
    const done = (rest === 0 && (byte & 0x40) === 0) || (rest === -1 && (byte & 0x40) !== 0);
    bytes.push(done ? byte : byte | 0x80);
    if (done) {
      return bytes;
    }
  }
}

function vector(items: readonly number[][]): number[] {
  return [...unsigned(items.length), ...items.flat()];
}

function name(text: string): number[] {
  const bytes = [...encoder.encode(text)];
  return [...unsigned(bytes.length), ...bytes];
}

function section(id: number, content: readonly number[]): number[] {
  return [id, ...unsigned(content.length), ...content];
}

function body(code: readonly number[]): number[] {
  const withLocals = [0, ...code, 0x0b];
  return [...unsigned(withLocals.length), ...withLocals];
}

const I32 = 0x7f;
const CONST = 0x41;

/** The tape of `{ abi: 2, testInputs: false }`: what `version` answers, and a map any other call takes as its result. */
function answer(): number[] {
  const key = (text: string) => [...[text.length, 0, 0, 0], ...encoder.encode(text)];
  return [7, 2, 0, 0, 0, ...key("abi"), 3, 2, 0, 0, 0, 0, 0, 0, 0, ...key("testInputs"), 1];
}

function module(): Uint8Array {
  const output = answer();
  const types = vector([
    [0x60, 2, I32, I32, 0],
    [0x60, 1, I32, 1, I32],
    [0x60, 0, 1, I32],
    [0x60, 0, 0],
  ]);
  const imports = vector([[...name("sylo"), ...name("random"), 0, 0]]);
  const functions = vector([[1], [2], [2], [2], [3], [3], [2], [2]]);
  const memory = vector([[0, ...unsigned(PAGES)]]);
  const exported = ["input", "call", "output", "outputLength", "clear", "dropAll", "stackLow", "stackHigh"];
  const exports = vector([[...name("memory"), 2, 0], ...exported.map((entry, index) => [...name(entry), 0, index + 1])]);
  const code = vector([
    body([CONST, ...signed(INPUT)]),
    body([CONST, ...signed(RANDOM), CONST, 16, 0x10, 0, CONST, 0]),
    body([CONST, ...signed(OUTPUT)]),
    body([CONST, ...signed(output.length)]),
    body([]),
    body([]),
    body([CONST, 0]),
    body([CONST, ...signed(65_536)]),
  ]);
  const data = vector([[0, CONST, ...signed(OUTPUT), 0x0b, ...unsigned(output.length), ...output]]);
  return new Uint8Array([
    ...[0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    ...section(1, types),
    ...section(2, imports),
    ...section(3, functions),
    ...section(5, memory),
    ...section(7, exports),
    ...section(10, code),
    ...section(11, data),
  ]);
}

test("addresses past 2 GiB, from the module's exports and in its randomness import, are read as the unsigned numbers they are", async () => {
  const compiled = await wasm.compile(module());
  const { crypto, memory } = watched(compiled, { environment: "staging" });
  expect(memory().length).toBe(PAGES * 65_536);
  expect(
    memory()
      .subarray(RANDOM, RANDOM + 16)
      .some((byte) => byte !== 0),
  ).toBe(true);
  crypto.dropAll();
  expect(crypto.testInputs).toBe(false);
  // a module that says no core version (one built before it said one) has none, and still starts
  expect(crypto.coreVersion).toBeUndefined();
  expect(SyloCrypto.instantiate(compiled, { environment: "production" }).environment).toBe("production");
});
