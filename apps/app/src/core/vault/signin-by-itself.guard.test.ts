import { describe, expect, it } from "vitest";

// Rule 593's by-itself choice has one home, `packages/protocol/src/client/signin-by-itself.ts`, which the phone and desktop (`SigninCore`) and the web
// key page all import. These guards fail if `SigninCore` goes back to deciding it for itself.
const read = (name: string): string => {
  const process = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = process.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
  return fs.readFileSync(new URL(name, import.meta.url), "utf8");
};
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("the by-itself choice lives in one shared module", () => {
  const core = code(read("./signin-core.ts"));

  it("signin-core.ts imports the choice and the login's word from the shared module", () => {
    expect(core).toMatch(/import \{[^}]*\bbyItselfChoice\b[^}]*\} from "@sylo\/protocol\/client\/signin-by-itself";/);
    expect(core).toMatch(/import \{[^}]*\banswersByItself\b[^}]*\} from "@sylo\/protocol\/client\/signin-by-itself";/);
    expect(core).toMatch(/\bbyItselfChoice\(\{/);
    expect(core).toMatch(/\banswersByItself\(fills\)/);
  });

  it("signin-core.ts defines no private copy of the choice, the level, the caps or their windows", () => {
    expect(core).not.toMatch(/#byItselfChoice\s*\(/);
    expect(core).not.toMatch(/#levelAllows\s*\(/);
    expect(core).not.toMatch(/function (soleAnswer|chooseAnswer)/);
    // the ranking and the distinct-item caps are the shared module's: the core passes facts and hints, and holds no sort or window of its own
    expect(core).not.toMatch(/\.sort\(\(x, y\) => [^)]*\.at\b/);
    expect(core).not.toMatch(/\bBY_ITSELF_ANSWERS_A_RUN\b/);
    expect(core).not.toMatch(/\b(BY_ITSELF_A_RUN|BY_ITSELF_AN_HOUR|BY_ITSELF_A_DAY|BY_ITSELF_SKEW_MS|OPEN_MS|HOUR_MS|DAY_MS)\b/);
    expect(core).not.toMatch(/now - at < /);
  });

  it("the shared module is the one place a by-itself answer is picked: it returns an id from the logins the core says take in the origin only, hints never add one, and the login's own word decides", () => {
    const shared = code(read("../../../../../packages/protocol/src/client/signin-by-itself.ts"));
    expect(shared).toMatch(/chooseAnswer\(looked\.found, looked\.hints, /);
    expect(shared).toMatch(/const can = found\.filter/);
    // the login's word (`ask` never, anything else answers) is read here and nowhere else: callers pass the member
    expect(shared).toMatch(/answersByItself\(one\.fills\)/);
    expect(shared).toMatch(/fills !== "ask"/);
    expect(core).not.toMatch(/\.fills === "(ask|own)"/);
  });

  it("the shared module imports nothing, reads no clock and touches no store", () => {
    const shared = code(read("../../../../../packages/protocol/src/client/signin-by-itself.ts"));
    expect(shared).not.toMatch(/^\s*import\s/m);
    expect(shared).not.toMatch(/Date\.now|new Date|performance\.now|setTimeout|localStorage|indexedDB|fetch\(|process\.|document\./);
  });
});

// Rule 593: the level alone decides whether a device answers with no tap. No lease of the person's own check stands between the level and the answer,
// and nothing on any screen offers or shows one. These fail if a lease comes back into the decision or onto a screen.
describe("no lease: the level is the only gate", () => {
  const fs = (Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown }).getBuiltinModule("node:fs") as {
    readdirSync(path: URL, options: { withFileTypes: true }): { name: string; isDirectory(): boolean }[];
  };
  /** Every non-test source under `dir`, as a path relative to this file. */
  const sources = (dir: string): string[] =>
    fs.readdirSync(new URL(dir, import.meta.url), { withFileTypes: true }).flatMap((entry) => {
      if (entry.isDirectory()) {
        return entry.name === "node_modules" ? [] : sources(`${dir}${entry.name}/`);
      }
      return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [`${dir}${entry.name}`] : [];
    });
  const LeaseWords =
    /\b(grantLease|endLease|getLease|useLease|LeaseDock|LeaseGroup|LeaseView|LeaseWatch|ByItselfLease|leaseCovers|leaseStanding|leaseWarnMs|LEASE_NOTE|LEASE_LENGTHS_MS|LEASE_MAX_MS|signLease|verifyLease|forgetLease)\b/;

  it("no app source offers, shows, makes or reads a lease for signing in by itself", () => {
    const found = sources("../../").filter((path) => LeaseWords.test(code(read(path))));
    expect(found).toEqual([]);
  });

  it("the shared choice has no lease input and never says no_lease", () => {
    const shared = code(read("../../../../../packages/protocol/src/client/signin-by-itself.ts"));
    // the one place the word stays is the list of fixed words, for a device built before the level alone decided
    expect(shared.replace('  "no_lease",\n', "")).not.toMatch(/(?<![a-z])lease/i);
    expect(shared).not.toMatch(/return [^;]*"no_lease"|why: "no_lease"/);
  });

  it("signin-core.ts neither names the lease note nor says no_lease", () => {
    const core = code(read("./signin-core.ts"));
    expect(core).not.toMatch(/(?<![a-z])lease/i);
  });
});
