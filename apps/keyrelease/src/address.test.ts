// The name of a person's key-release object is `<account>.main`, written one to one (crypto objects spec, rule 99; key release spec, rule 25):
// any other slot's name, or any other spelling of the account, gives no account, so an object so named serves no one.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { accountOf, addressOf } from "./address.ts";

const account = new Uint8Array(32).map((_, index) => index * 7 + 1);
const text = encodeBase64url(account);
/** The characters from `first` to `last`, as their codes run. */
const run = (first: string, last: string) =>
  Array.from({ length: last.charCodeAt(0) - first.charCodeAt(0) + 1 }, (_, index) => String.fromCharCode(first.charCodeAt(0) + index));
/** base64url's 64 characters, in the order of the values they spell. */
const ALPHABET = [...run("A", "Z"), ...run("a", "z"), ...run("0", "9"), "-", "_"];

describe("an object's name", () => {
  it("gives the account it names in slot main, and is the name addressOf writes", () => {
    expect(addressOf(account)).toBe(`${text}.main`);
    expect(accountOf(`${text}.main`)).toEqual(account);
  });

  it("gives no account for another slot's object of the same account", () => {
    for (const slot of ["other", "work", "mai", "mainx", "MAIN", "Main", "main ", "", "0"]) {
      expect(accountOf(`${text}.${slot}`), slot).toBeUndefined();
    }
  });

  it("gives no account for a name without an account, or with extra dots, separators or text around it", () => {
    for (const name of [
      ".main",
      "main",
      text,
      `${text}.`,
      `${text}..main`,
      `${text}.main.main`,
      `${text}.other.main`,
      `${text}.main.other`,
      `.${text}.main`,
      `x.${text}.main`,
      ` ${text}.main`,
      `${text}.main\n`,
      `${text}/main`,
      `${text}:main`,
      `${text}main`,
    ]) {
      expect(accountOf(name), JSON.stringify(name)).toBeUndefined();
    }
  });

  it("gives no account for an account spelled any way but its one base64url text: too short, too long, padded, base64 or non-canonical", () => {
    // 43 characters carry 258 bits, so the last one's two low bits are spare: set, they spell the same 32 bytes another way.
    const last = text.at(-1) ?? "";
    const spare = ALPHABET[ALPHABET.indexOf(last) | 1] ?? "";
    expect(spare).not.toBe(last);
    for (const spelled of [
      text.slice(1),
      `${text}A`,
      `${text}=`,
      `${text.slice(0, -1)}${spare}`,
      encodeBase64url(new Uint8Array(31)),
      encodeBase64url(new Uint8Array(33)),
      `${text.slice(0, -1)}+`,
      `${text.slice(0, -1)}/`,
    ]) {
      expect(accountOf(`${spelled}.main`), spelled).toBeUndefined();
    }
  });
});
