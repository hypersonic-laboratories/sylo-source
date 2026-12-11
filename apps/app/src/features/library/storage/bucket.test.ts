// A bucket the person brings as a place for their Drive: the providers' prefills, the typed fields as the desktop app takes them, why a check stopped in plain
// words, the row lines, whether a bucket's files fit in the other places, and the copy (no dash, none of the words the product never says to a person).
import { describe, expect, it } from "vitest";

import type { AddAnswer } from "@/core/desktop/drive-buckets-commands";
import { type DrivePlace, readBreakdown } from "@/core/files/drive-usage";
import { leaveRefusedLine } from "@/core/home/copy";
import { readFileSync } from "../../../ui/headlessChrome";

import * as words from "./bucket";
import {
  buckets,
  canCheck,
  capacityBytes,
  checkWords,
  endpointFollowing,
  fieldsOf,
  firstDraft,
  nameOf,
  providerFill,
  removal,
  removeTitle,
  removeWords,
  rowLine,
} from "./bucket";
import { SAMPLE_SCENARIOS, sampleUsage, setSampleScenario } from "./sample";

const GB = 1e9;
const place = (patch: Partial<DrivePlace> = {}): DrivePlace => ({
  id: "w",
  kind: "s3",
  role: "store",
  used: 12 * GB,
  capacity: 100 * GB,
  state: "ready",
  name: "Wasabi",
  ...patch,
});
const filled = () => ({
  ...firstDraft("wasabi"),
  bucket: "my-sylo",
  keyId: "AKIAEXAMPLE",
  secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  gigabytes: "100",
});

describe("the providers", () => {
  it("prefill the endpoint and region a bucket there usually has, and how it is addressed", () => {
    expect(providerFill("wasabi")).toEqual({ endpoint: "https://s3.us-east-1.wasabisys.com", region: "us-east-1", pathStyle: false });
    expect(providerFill("b2")).toEqual({ endpoint: "https://s3.us-west-004.backblazeb2.com", region: "us-west-004", pathStyle: false });
    expect(providerFill("r2")).toEqual({ endpoint: "", region: "auto", pathStyle: true });
    expect(providerFill("other")).toEqual({ endpoint: "", region: "", pathStyle: true });
  });

  it("follow the region while the address is still the one they made, and leave one the person typed", () => {
    const wasabi = providerFill("wasabi");
    expect(endpointFollowing("wasabi", wasabi, "eu-central-1")).toBe("https://s3.eu-central-1.wasabisys.com");
    expect(endpointFollowing("wasabi", { endpoint: "https://s3.mine.example.com", region: "us-east-1" }, "eu-central-1")).toBe("https://s3.mine.example.com");
    expect(endpointFollowing("r2", { endpoint: "https://acct.r2.cloudflarestorage.com", region: "auto" }, "weur")).toBe(
      "https://acct.r2.cloudflarestorage.com",
    );
  });
});

describe("the room given", () => {
  it("is GB as typed, in bytes, within what a place may give", () => {
    expect(capacityBytes("100")).toBe(100 * GB);
    expect(capacityBytes(" 1,5 ")).toBe(1.5 * GB);
    expect(capacityBytes("1")).toBe(GB);
    expect(capacityBytes("0.5")).toBeUndefined();
    expect(capacityBytes("100000")).toBe(100_000 * GB);
    expect(capacityBytes("100001")).toBeUndefined();
    for (const bad of ["", "ten", "-5", "1e3", "1.2.3", "NaN", "Infinity"]) {
      expect(capacityBytes(bad), bad).toBeUndefined();
    }
  });
});

describe("the typed fields", () => {
  it("go to the desktop app whole once every one that is needed is there, named for the provider when no name is given", () => {
    const draft = filled();
    expect(canCheck(draft)).toBe(true);
    expect(fieldsOf(draft)).toEqual({
      name: "Wasabi",
      endpoint: "https://s3.us-east-1.wasabisys.com",
      bucket: "my-sylo",
      region: "us-east-1",
      keyId: "AKIAEXAMPLE",
      secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      capacity: 100 * GB,
      pathStyle: false,
    });
    expect(fieldsOf({ ...draft, name: "  Photos  " })?.name).toBe("Photos");
    expect(nameOf({ ...draft, provider: "other" })).toBe("Other");
  });

  it("are none while one is missing, so Check and add stays off", () => {
    for (const missing of ["endpoint", "bucket", "region", "keyId", "secret", "gigabytes"] as const) {
      const draft = { ...filled(), [missing]: "" };
      expect(canCheck(draft), missing).toBe(false);
      expect(fieldsOf(draft), missing).toBeUndefined();
    }
    expect(canCheck({ ...filled(), gigabytes: "0.1" })).toBe(false);
  });

  it("keep the secret as typed, spaces and all, and send it nowhere but the add", () => {
    expect(fieldsOf({ ...filled(), secret: " a b " })?.secret).toBe(" a b ");
  });
});

describe("why a check stopped", () => {
  const stopped = (answer: Exclude<AddAnswer, { ok: true }>) => checkWords(answer);

  it("names the step and then the reason", () => {
    expect(stopped({ ok: false, step: "put", code: "denied" })).toEqual({
      title: "Saving a test file failed.",
      reason: "The bucket refused these keys. Check them, and that they may read, write and delete.",
    });
    expect(stopped({ ok: false, step: "get", code: "mismatch" })).toEqual({
      title: "Reading the test file back failed.",
      reason: "The bucket gave back a different file than Sylo saved.",
    });
    expect(stopped({ ok: false, step: "range", code: "range_ignored" }).reason).toBe("The bucket can't read part of a file, which Sylo needs.");
    expect(stopped({ ok: false, step: "delete", code: "timeout" })).toEqual({
      title: "Deleting the test file failed.",
      reason: "The bucket took too long to answer.",
    });
    expect(stopped({ ok: false, step: "put", code: "unreachable" }).reason).toBe("The address did not answer. Check it and your connection.");
    expect(stopped({ ok: false, step: "put", code: "no_bucket" }).reason).toBe("There is no bucket with that name at this address.");
    expect(stopped({ ok: false, step: "put", code: "wrong_region" }).reason).toBe("The bucket is in another region. Check the region.");
  });

  it("gives the bucket's status for an error and never any text of the bucket's own", () => {
    expect(stopped({ ok: false, step: "put", code: "failed", status: 503 }).reason).toBe("The bucket answered with an error (503).");
    expect(stopped({ ok: false, step: "put", code: "failed" }).reason).toBe("The bucket answered with an error.");
  });

  it("says a refused address in the product's words, and a failure with no host in plain ones", () => {
    expect(stopped({ ok: false, step: "fields", code: "endpoint" }).title).toBe(
      "Use an https address, or http to an address on this computer or your own network.",
    );
    expect(stopped({ ok: false, code: "unavailable" }).title).toBe("Sylo couldn't check your bucket.");
  });

  it("puts a refused field next to its field", () => {
    expect(words.FIELD_OF.endpoint).toBe("endpoint");
    expect(words.FIELD_OF.keys).toBe("keys");
    expect(words.FIELD_OF.full).toBeUndefined();
  });
});

describe("a bucket's row", () => {
  it("says what it holds of what it gives while it answers", () => {
    expect(rowLine(place())).toBe("12 GB of 100 GB given to your Drive");
  });

  it("says which place is away and to connect it, in the one table's words", () => {
    expect(rowLine(place({ state: "away", name: "Wasabi" }))).toBe("On Wasabi. Connect it to open.");
  });

  it("says how much is left to move while it empties", () => {
    expect(rowLine(place({ state: "leaving", used: 4 * GB }))).toBe("Emptying. 4 GB left to move.");
  });

  it("is read from the usage answer, a bucket among the places, one that is leaving included", () => {
    const frame = {
      parts: [{ class: "files", bytes: 10 }],
      places: [
        { id: "disk", kind: "disk", role: "store", used: 10, capacity: 100, state: "ready" },
        { id: "w", kind: "s3", role: "store", used: 4, capacity: 100, state: "leaving", name: "Wasabi" },
        { id: "x", kind: "tape", role: "store", used: 1, capacity: 1, state: "ready" },
      ],
    };
    const read = readBreakdown(frame, 10);
    expect(read?.places?.map((p) => `${p.kind}:${p.state}`)).toEqual(["disk:ready", "s3:leaving"]);
    expect(buckets(read?.places).map((p) => p.id)).toEqual(["w"]);
  });
});

describe("removing a bucket", () => {
  const disk = place({ id: "disk", kind: "disk", name: "This computer", used: 0, capacity: 1000 * GB });

  it("moves its files first when the other places have room for them", () => {
    const how = removal(place(), [disk, place()], 300 * GB);
    expect(how).toEqual({ kind: "move", size: "12 GB" });
    expect(removeWords("Wasabi", how)).toEqual({
      body: "Sylo moves its 12 GB to your other places first, then deletes them from the bucket and forgets its keys.",
      button: "Move and remove",
    });
    expect(removeTitle("Wasabi")).toBe("Remove Wasabi?");
  });

  it("counts another ready bucket's room, and not one that is leaving or away", () => {
    const other = place({ id: "o", used: 90 * GB, capacity: 100 * GB });
    expect(removal(place(), [place(), other], 5 * GB).kind).toBe("move");
    expect(removal(place(), [place(), { ...other, state: "leaving" }], 5 * GB).kind).toBe("short");
    expect(removal(place(), [place(), { ...other, state: "away" }], 5 * GB).kind).toBe("short");
  });

  it("is off, and says how much to free, when the rest has no room", () => {
    const how = removal(place(), [place()], 4 * GB);
    expect(how).toEqual({ kind: "short", size: "12 GB", short: "8 GB" });
    expect(removeWords("Wasabi", how)).toEqual({
      body: "There's no room for its 12 GB in your other places. Free up 8 GB on this computer, then try again.",
      button: undefined,
    });
  });

  it("is off while the bucket can't be reached, since its files can't be read", () => {
    const how = removal(place({ state: "away" }), [place({ state: "away" })], 900 * GB);
    expect(how).toEqual({ kind: "away" });
    expect(removeWords("Wasabi", how)).toEqual({ body: "Connect Wasabi first. Sylo needs it to move its files.", button: undefined });
  });

  it("only forgets a bucket that holds nothing", () => {
    const how = removal(place({ used: 0 }), [place({ used: 0 })], 0);
    expect(removeWords("Wasabi", how)).toEqual({ body: "Sylo forgets this bucket and its keys.", button: "Remove" });
    expect(removal(place({ used: 0, state: "away" }), [], 0).kind).toBe("empty");
  });

  it("never counts a negative room", () => {
    expect(removal(place(), [place()], -5).kind).toBe("short");
  });
});

describe("a move off this computer", () => {
  it("is refused while a bucket holds files, in words that say what to do", () => {
    expect(leaveRefusedLine("places_in_use")).toBe("Remove your bucket first. Files kept there can't move with your Sylo yet.");
  });
});

describe("the sample situations", () => {
  it("show a bucket ready, away and emptying, and each still adds up", () => {
    for (const scenario of SAMPLE_SCENARIOS) {
      setSampleScenario(scenario);
      const got = sampleUsage();
      expect(
        (got.parts ?? []).reduce((n, p) => n + p.bytes, 0),
        scenario,
      ).toBe(got.used);
    }
    setSampleScenario("buckets");
    expect(rowLine(sampleUsage().places?.find((p) => p.kind === "s3") as DrivePlace)).toBe("12 GB of 100 GB given to your Drive");
    setSampleScenario("away");
    expect(sampleUsage().places?.find((p) => p.kind === "s3")?.state).toBe("away");
    setSampleScenario("emptying");
    expect(sampleUsage().places?.find((p) => p.kind === "s3")?.state).toBe("leaving");
    setSampleScenario("ok");
  });
});

describe("the copy", () => {
  const lines = (): string[] => {
    const strings: string[] = [];
    for (const value of Object.values(words)) {
      if (typeof value === "string") {
        strings.push(value);
      } else if (typeof value === "function" && value.length === 0) {
        const said: unknown = (value as () => unknown)();
        if (typeof said === "string") strings.push(said);
      }
    }
    const tables = [Object.fromEntries(words.PROVIDERS.map((id) => [id, words.providerLabel(id)]))];
    const more = [
      rowLine(place()),
      rowLine(place({ state: "away" })),
      rowLine(place({ state: "leaving" })),
      removeTitle("Wasabi"),
      ...tables.flatMap((t) => Object.values(t)),
    ];
    const codes = ["unreachable", "denied", "no_bucket", "wrong_region", "mismatch", "range_ignored", "timeout", "failed"] as const;
    const steps = ["put", "get", "range", "delete"] as const;
    const fields = ["fields", "endpoint", "name", "bucket", "region", "keys", "capacity", "full"] as const;
    for (const step of steps) {
      for (const code of codes) {
        const said = checkWords({ ok: false, step, code, status: 500 });
        more.push(said.title, said.reason);
      }
    }
    for (const code of fields) {
      more.push(checkWords({ ok: false, step: "fields", code }).title);
    }
    more.push(...Object.values(checkWords({ ok: false, step: "keep", code: "failed" })), ...Object.values(checkWords({ ok: false, code: "unavailable" })));
    for (const how of [
      removal(place(), [disk()], 300 * GB),
      removal(place(), [place()], 0),
      removal(place({ state: "away" }), [], 0),
      removal(place({ used: 0 }), [], 0),
    ]) {
      const said = removeWords("Wasabi", how);
      more.push(said.body, ...(said.button === undefined ? [] : [said.button]));
    }
    return [...strings, ...more];
  };
  const disk = () => place({ id: "disk", kind: "disk", used: 0, capacity: 1000 * GB });

  it("holds no em dash or en dash, and none of the words the product never says to a person", () => {
    const all = lines();
    expect(all.length).toBeGreaterThan(40);
    for (const line of all) {
      expect(line, line).not.toMatch(/[–—]/u);
      expect(line, line).not.toMatch(/\b(agent|assistant|bot|worker)s?\b/iu);
    }
  });

  it("is the same in the sheets' sources, which draw only words from here and plain labels", () => {
    for (const file of ["BucketSheet.tsx", "RemoveBucketSheet.tsx", "Places.tsx"]) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      const quoted = [...source.matchAll(/"([^"\n]*[A-Za-z][^"\n]*)"/g)].map((m) => m[1] ?? "");
      for (const text of quoted) {
        expect(text, `${file}: ${text}`).not.toMatch(/[–—]/u);
        expect(text, `${file}: ${text}`).not.toMatch(/\b(agent|assistant|bot|worker)s?\b/iu);
      }
    }
  });

  it("keeps a secret out of every log and every stored place on the page's side", () => {
    for (const file of ["BucketSheet.tsx", "RemoveBucketSheet.tsx", "Places.tsx", "bucket.ts", "use-buckets.ts"]) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      expect(source, file).not.toMatch(/console\.|AsyncStorage|localStorage|SecureStore|useStorage\b/u);
    }
    // the secret is a hidden field
    const sheet = readFileSync(new URL("./BucketSheet.tsx", import.meta.url), "utf8");
    expect(sheet).toMatch(/secureTextEntry/u);
  });

  it("shows Add a bucket only on the computer that keeps the Sylo, and its line elsewhere", () => {
    const source = readFileSync(new URL("./Places.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/here && mine\.length < MAX_BUCKETS/u);
    expect(source).toMatch(/!here && pod \? <Row title=\{phoneLine\(\)\}/u);
    expect(words.phoneLine()).toBe("Add a bucket on the computer that keeps your Sylo.");
  });
});
