import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadToken, TOKEN_ENV, TokenError, tokenFile } from "./tokens.ts";

const HOME = join("home", "someone");
const PATH = tokenFile(HOME, "staging");
const TOKEN = "t".repeat(43);
const OTHER = "u".repeat(43);

function load(files: Readonly<Record<string, string>>, environ: Readonly<Record<string, string>> = {}, user = "dev-test") {
  return loadToken({
    home: HOME,
    env: "staging",
    user,
    environ,
    readText: (path) => {
      const text = files[path];
      if (text === undefined) {
        throw Object.assign(new Error(`ENOENT: no such file or directory, open '${path}'`), { code: "ENOENT" });
      }
      return text;
    },
  });
}

function problem(files: Readonly<Record<string, string>>, environ: Readonly<Record<string, string>> = {}): string {
  try {
    load(files, environ);
  } catch (error) {
    expect(error).toBeInstanceOf(TokenError);
    return error instanceof Error ? error.message : "";
  }
  throw new Error("expected a TokenError");
}

describe("dev tokens", () => {
  it("takes the token whose user id is --user from the environment's file", () => {
    const file = JSON.stringify({ [OTHER]: "dev-me", [TOKEN]: "dev-test" });
    expect(load({ [PATH]: file })).toEqual({ token: TOKEN, source: `the token for dev-test in ${PATH}`, userId: "dev-test" });
    expect(PATH).toBe(join(HOME, ".sylo", "dev-tokens-staging.json"));
  });

  it("lets SYLO_DEV_TOKEN override the file, which then needn't exist", () => {
    expect(load({}, { [TOKEN_ENV]: TOKEN })).toEqual({ token: TOKEN, source: TOKEN_ENV, userId: undefined });
  });

  it("names the file and the user in every problem, never a token or the file's text", () => {
    const messages = [
      problem({}),
      problem({ [PATH]: `{"${TOKEN}": "dev-test",` }),
      problem({ [PATH]: `["${TOKEN}"]` }),
      problem({ [PATH]: JSON.stringify({ [TOKEN]: "dev-me" }) }),
      problem({ [PATH]: JSON.stringify({ "dev-test": TOKEN }) }),
      problem({ [PATH]: JSON.stringify({ [`${TOKEN}!`]: "dev-test" }) }),
      problem({}, { [TOKEN_ENV]: `${TOKEN}!` }),
    ];
    expect(messages).toEqual([
      `there's no token file at ${PATH}`,
      `${PATH} must hold a JSON object from each dev token to its user id`,
      `${PATH} must hold a JSON object from each dev token to its user id`,
      `${PATH} has no token for dev-test`,
      `${PATH} maps user ids to tokens; it should map each token to its user id, like the edge Worker's DEV_TOKENS`,
      `the token for dev-test in ${PATH} isn't a dev token: those are 32 to 256 letters, digits, - and _`,
      `${TOKEN_ENV} isn't a dev token: those are 32 to 256 letters, digits, - and _`,
    ]);
    for (const message of messages) {
      expect(message).not.toContain(TOKEN);
    }
  });

  it("doesn't carry the JSON parser's error, which quotes the file", () => {
    try {
      load({ [PATH]: `{"${TOKEN}" "dev-test"}` });
    } catch (error) {
      expect(error instanceof Error && error.cause).toBeFalsy();
      return;
    }
    throw new Error("expected a TokenError");
  });
});
