// The client protocol's numeric minors are closed at CAPS_MINOR (specs README, Versions). Until then a minor was taken in landing order: the server sends a
// member, frame or value to a connection whose minor is at least the one that added it, and a client's decoder refuses a frame with a member it doesn't
// know (rule 4), so a minor that landed below one clients already said reached every client built from main since, and they dropped the whole frame. No
// branch could know main's top while it was written, so two PRs always took the same number. What a change adds to the wire now is a capability named in
// caps.ts (caps.test.ts). v1.minors.json is the order the minors landed in, and it ends at CAPS_MINOR: these tests fail a line after it, a minor above it,
// and any change to what landed. That a pull request keeps main's lines exactly (no landed line edited, moved or renumbered) needs main's copy, which the test
// jobs don't check out: tools/src/ci/ledger.ts checks it, and caps.ts's entries, in CI's changes job. Each wire line names its gate and pins its changelog
// row by hash, so a landed line can't quietly mean something else.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CAPS_MINOR } from "./caps.ts";
import { decodeServerFrame } from "./codec.ts";
import { CODEC_MINOR, PROTOCOL_MINOR } from "./frames.ts";
import { SESSION_MINOR } from "./session.ts";

interface Landed {
  readonly minor: number;
  readonly after: number;
  readonly wire: boolean;
  readonly gate?: string;
  readonly what: string;
  readonly row: string;
}

interface Ledger {
  readonly closed?: string;
  readonly frozen: { readonly upTo: number; readonly neverLanded: readonly number[] };
  readonly landed: readonly Landed[];
}

const root = new URL("../../../../", import.meta.url);
const ledger = JSON.parse(readFileSync(new URL("docs/specs/client-protocol/v1.minors.json", root), "utf8")) as Ledger;
const spec = readFileSync(new URL("docs/specs/client-protocol/v1.md", root), "utf8");
const commands = readFileSync(new URL("docs/specs/commands/v1.md", root), "utf8");
const vectors = JSON.parse(readFileSync(new URL("docs/specs/client-protocol/v1.vectors.json", root), "utf8")) as { readonly version: string };

const CLOSED = `the client protocol's minors closed at 1.${CAPS_MINOR}: take a capability name in caps.ts (specs README, Versions)`;
const RENUMBER = `${CLOSED}. Keep every line that landed exactly as it is`;

const { upTo, neverLanded } = ledger.frozen;
const last = ledger.landed.at(-1);
const HEADER = "- **Version:** 1.";
const header = Number(
  spec
    .split("\n")
    .find((line) => line.startsWith(HEADER))
    ?.slice(HEADER.length),
);
// A changelog row, however its cells are spaced: the minor and the row's whole text.
const rowLines = [...spec.matchAll(/^\|\s*1\.(\d+)\s*\|.*$/gmu)].map((match) => ({ minor: Number(match[1]), text: match[0] }));
const rows = rowLines.map(({ minor }) => minor);
// The constants that track the top rather than gate a change of their own (rule 10).
const TOP_CONSTANTS = new Set(["PROTOCOL_MINOR", "SESSION_MINOR", "CODEC_MINOR"]);
const landedMinors = new Set(ledger.landed.map(({ minor }) => minor));
const wireMinors = new Set(ledger.landed.filter(({ wire }) => wire).map(({ minor }) => minor));

/** Every export of this folder's modules named `*_MINOR` that holds a number, by name (a re-export is the same constant): what the server and the clients gate on. */
async function gates(): Promise<ReadonlyMap<string, number>> {
  const folder = new URL("./", import.meta.url);
  const found = new Map<string, number>();
  for (const file of readdirSync(folder).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))) {
    const module = (await import(new URL(file, folder).href)) as Record<string, unknown>;
    for (const [name, value] of Object.entries(module)) {
      if (name.endsWith("_MINOR") && typeof value === "number") {
        expect(found.get(name) ?? value, `${name} holds two values`).toBe(value);
        found.set(name, value);
      }
    }
  }
  return found;
}

describe("the client protocol's minors, in the order they landed", () => {
  it("is why: a client built from main refuses a whole frame that carries one member it does not know", () => {
    const runStart = '{"v":1,"type":"run_start","runId":"run-1","title":"Finding dentists","at":1791288003000';
    expect(decodeServerFrame(`${runStart}}`).ok).toBe(true);
    expect(decodeServerFrame(`${runStart},"later":"a member of a minor this client never learned"}`)).toEqual({ ok: false, code: "invalid_frame" });
  });

  it("is one line: each minor names the one that landed before it and is above it", () => {
    expect(last, "the ledger holds main's top").toBeDefined();
    ledger.landed.forEach(({ minor, after, what }, index) => {
      const before = index === 0 ? upTo : ledger.landed[index - 1]?.minor;
      expect(after, `1.${minor} (${what}) names 1.${after} as the minor before it, but 1.${before} landed before it: ${RENUMBER}`).toBe(before);
      expect(minor, `1.${minor} (${what}) is not above 1.${after}, main's top when it landed: ${RENUMBER}`).toBeGreaterThan(after);
    });
  });

  it("puts the last landed minor in the spec's header, and every landed minor in its changelog, pinned by its row's hash", () => {
    expect(header, "the spec's header is the last line of v1.minors.json").toBe(last?.minor);
    for (const { minor, row } of ledger.landed) {
      const text = rowLines.find((each) => each.minor === minor)?.text;
      expect(text, `1.${minor} has a row in the change log`).toBeDefined();
      expect(
        createHash("sha256")
          .update(text ?? "")
          .digest("hex"),
        `1.${minor}'s changelog row is not the one that landed: a landed row is never edited, and a later change is a file in changes/`,
      ).toBe(row);
    }
  });

  it("holds one changelog row for each minor", () => {
    const seen = new Set<number>();
    for (const minor of rows) {
      expect(seen.has(minor), `the change log holds 1.${minor} twice: ${RENUMBER}`).toBe(false);
      seen.add(minor);
    }
  });

  it("lands no changelog row below the top it found", () => {
    for (const minor of rows) {
      if (minor > upTo) {
        expect(landedMinors.has(minor), `the change log's 1.${minor} is not a line of v1.minors.json: ${RENUMBER}`).toBe(true);
      } else {
        expect(neverLanded.includes(minor), `the change log's 1.${minor} fills a minor main passed long ago: ${RENUMBER}`).toBe(false);
      }
    }
  });

  it("speaks the highest minor that changed the wire, in the code and the vectors", () => {
    expect(PROTOCOL_MINOR, "PROTOCOL_MINOR is the highest line of v1.minors.json with `wire` true").toBe(Math.max(...wireMinors));
    expect(vectors.version, "the vectors' version is PROTOCOL_MINOR's").toBe(`1.${PROTOCOL_MINOR}`);
  });

  it("names one exported constant, holding its minor, as the gate of each wire line", async () => {
    const found = await gates();
    for (const { minor, wire, gate } of ledger.landed) {
      if (wire) {
        expect(
          gate === undefined ? undefined : found.get(gate),
          `1.${minor}'s gate ${gate ?? "(none named)"} is an export of this folder holding ${minor}`,
        ).toBe(minor);
      } else {
        expect(gate, `1.${minor} changes no wire, so it names no gate`).toBeUndefined();
      }
    }
  });

  it("gates on landed minors only: none at or below a minor clients already said before it", async () => {
    const found = await gates();
    for (const [name, minor] of found) {
      expect(minor, `${name} is above PROTOCOL_MINOR`).toBeLessThanOrEqual(PROTOCOL_MINOR);
      if (TOP_CONSTANTS.has(name)) {
        continue;
      }
      if (minor > upTo) {
        const line = ledger.landed.find((each) => each.wire && each.minor === minor);
        expect(line?.gate, `${name} is ${minor}, not the gate of a line of v1.minors.json with \`wire\` true: ${RENUMBER}`).toBe(name);
      } else {
        expect(rows.includes(minor) && !neverLanded.includes(minor), `${name} is ${minor}, a minor main passed without it: ${RENUMBER}`).toBe(true);
      }
    }
  });

  it("is closed: the last line is CAPS_MINOR's, the ledger says so, and nothing follows it", () => {
    expect(ledger.closed, CLOSED).toBe("CAPS_MINOR");
    expect(last?.gate, CLOSED).toBe("CAPS_MINOR");
    expect(last?.minor, CLOSED).toBe(CAPS_MINOR);
    expect(
      ledger.landed.filter(({ minor }) => minor > CAPS_MINOR).map(({ minor }) => `1.${minor}`),
      CLOSED,
    ).toEqual([]);
    expect(Math.max(...rows, ...wireMinors), CLOSED).toBe(CAPS_MINOR);
  });

  it("speaks CAPS_MINOR for good: hello.minor, the session's and the codec's", () => {
    expect(PROTOCOL_MINOR, CLOSED).toBe(CAPS_MINOR);
    expect(SESSION_MINOR, CLOSED).toBe(CAPS_MINOR);
    expect(CODEC_MINOR, CLOSED).toBe(CAPS_MINOR);
    // The cloud Sylo's SERVER_MINOR lives in the edge, which this package can't read; apps/edge/src/protocol-raise.test.ts holds it to CAPS_MINOR too.
  });

  it("keeps the spec's change log to the minors that landed, and later changes in changes/", () => {
    const rowsAbove = rows.filter((minor) => minor > CAPS_MINOR);
    expect(
      rowsAbove,
      `the client protocol's change log stops at 1.${CAPS_MINOR}: a later change is a file docs/specs/client-protocol/changes/<name>.md (specs README, Versions)`,
    ).toEqual([]);
    const commandRows = [...commands.matchAll(/^\|\s*1\.(\d+)\s*\|/gmu)].map((match) => Number(match[1]));
    const commandsHeader = Number(commands.match(/^- \*\*Version:\*\* 1\.(\d+)$/mu)?.[1]);
    expect(commandsHeader).toBe(272);
    expect(
      commandRows.filter((minor) => minor > 272),
      "the commands spec's header and change log stop at 1.272: a later change is a file docs/specs/commands/changes/<slug>.md (specs README, Versions)",
    ).toEqual([]);
  });
});
