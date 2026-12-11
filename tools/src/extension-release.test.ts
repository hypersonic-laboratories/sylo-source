import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";
import { PRODUCTION_APP_ORIGIN, STAGING_APP_ORIGIN } from "@sylo/protocol/deployments";
import { afterAll, describe, expect, it } from "vitest";
import {
  bumpProblem,
  compareVersions,
  describeOutcome,
  GitHubUnanswered,
  holdFor,
  main,
  manifestVersion,
  parseVersion,
  planArguments,
  planFor,
  publishAndReport,
  publishArguments,
  publishedTag,
  publishZip,
  refuseRef,
  storeCredentials,
  storeItemFor,
  tagExists,
  tagPrefixFor,
  verifyArguments,
  verifyStoreZip,
  zipEntry,
} from "./extension-release.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const STAGING_ITEM = "ibjjkpklpgadghnpbgffdbbhclipigfl";
/** The public item, production's, which took staging's releases up to 0.1.12. */
const PUBLIC_ITEM = "jlbpfmfleabadilfbkchjbcnpmpmikco";
const credentials = { clientId: "id", clientSecret: "secret-value", refreshToken: "refresh-value", publisherId: "pub_1" };
const CWS = { CWS_CLIENT_ID: "a", CWS_CLIENT_SECRET: "b", CWS_REFRESH_TOKEN: "c", CWS_PUBLISHER_ID: "pub_1" };
/** The runner's variables of each environment's release: production's from a pushed prod-* tag, staging's from main. */
const PRODUCTION_RUN = { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/tags/prod-2026-12-02" };
const STAGING_RUN = { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main" };
/** The checkout's own version, which a release publishes and a zip must carry. */
const VERSION = manifestVersion(readFileSync(join(ROOT, "apps/extension/manifest.json"), "utf8"));
/** Lines as a tool writes them to its output, each ended. */
const said = (...lines: string[]): string => lines.map((line) => `${line}\n`).join("");
const scratch = mkdtempSync(join(tmpdir(), "sylo-extension-release-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A fetch that answers from a script and remembers what it was asked. */
function scripted(answers: Array<{ status?: number; body?: unknown }>) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body });
    const answer = answers.shift();
    if (answer === undefined) {
      throw new Error(`unexpected call to ${String(url)}`);
    }
    return new Response(answer.body === undefined ? "" : JSON.stringify(answer.body), { status: answer.status ?? 200 });
  }) as typeof fetch;
  return { fetcher, calls };
}

const never = (async () => {
  throw new Error("must not call anything");
}) as unknown as typeof fetch;

interface ZipFile {
  readonly name: string;
  readonly content: string | Uint8Array;
  /** 0 stored, 8 deflated (the default). */
  readonly method?: number;
  readonly flags?: number;
  readonly crc?: number;
  /** The name its local header gives, when it is not the directory's. */
  readonly localName?: string;
}

/** A zip as `zip -X -r` writes one: each file's local header and data, then the central directory naming each, then its end. */
function zipOf(files: readonly ZipFile[]): Uint8Array {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const data = Buffer.from(file.content);
    const method = file.method ?? 8;
    const packed = method === 8 ? deflateRawSync(data) : data;
    const name = Buffer.from(file.name);
    const localName = Buffer.from(file.localName ?? file.name);
    const crc = file.crc ?? crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(file.flags ?? 0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(localName.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(file.flags ?? 0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    parts.push(local, localName, packed);
    directory.push(central, name);
    offset += 30 + localName.length + packed.length;
  }
  const listed = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(listed.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, listed, end]));
}

/** The manifest of an environment's store build, as apps/extension/build.mjs writes it, with any key changed. */
function storeManifest(environment: "staging" | "production", changes: { [key: string]: unknown } = {}) {
  return {
    manifest_version: 3,
    name: environment === "production" ? "Sylo" : "Sylo Staging",
    version: VERSION,
    minimum_chrome_version: "126",
    background: { service_worker: "background.js", type: "module" },
    permissions: ["debugger", "tabGroups", "storage", "unlimitedStorage", "declarativeNetRequest", "nativeMessaging", "system.display"],
    externally_connectable: { matches: [`${environment === "production" ? PRODUCTION_APP_ORIGIN : STAGING_APP_ORIGIN}/*`] },
    ...changes,
  };
}

/** An environment's store zip: its manifest and a worker, as the release builds it. */
function storeZip(environment: "staging" | "production", changes: { [key: string]: unknown } = {}, more: readonly ZipFile[] = []): Uint8Array {
  return zipOf([
    { name: "manifest.json", content: JSON.stringify(storeManifest(environment, changes)) },
    { name: "background.js", content: "export {};\n" },
    ...more,
  ]);
}

/** The zip written to a file of this test's own folder, for the commands that take a path. */
function zipFile(name: string, zip: Uint8Array): string {
  const path = join(scratch, name);
  writeFileSync(path, zip);
  return path;
}

describe("versions", () => {
  it("compares numbers, not text", () => {
    expect(compareVersions("0.1.10", "0.1.9")).toBeGreaterThan(0);
    expect(compareVersions("0.2.0", "0.10.0")).toBeLessThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
  });

  it("refuses what the store would not take", () => {
    for (const bad of ["1.0", "1.0.0.1", "01.0.0", "1.0.0-beta", ""]) {
      expect(() => parseVersion(bad), bad).toThrow();
    }
    expect(manifestVersion('{"version":"0.1.5"}')).toBe("0.1.5");
    expect(() => manifestVersion("{}")).toThrow();
  });
});

describe("a change that needs a bump", () => {
  const changed = ["apps/extension/src/link.ts"];
  const unasked = () => Promise.reject(new Error("must not ask"));

  it("fails when a published version's shipped files change and the version stays, naming the tag that says so", async () => {
    for (const tag of ["extension-v0.1.5", "extension-production-v0.1.5"]) {
      const problem = await bumpProblem({ baseVersion: "0.1.5", headVersion: "0.1.5", changed, publishedAs: () => Promise.resolve(tag) });
      expect(problem).toContain(`0.1.5 is already published (tag ${tag})`);
      expect(problem).toContain("apps/extension/src/link.ts");
    }
  });

  it("passes while the version is not published yet, however much changes", async () => {
    expect(await bumpProblem({ baseVersion: "0.1.5", headVersion: "0.1.5", changed, publishedAs: () => Promise.resolve(undefined) })).toBeUndefined();
  });

  it("passes when the version went up, without asking the tag", async () => {
    expect(await bumpProblem({ baseVersion: "0.1.5", headVersion: "0.1.6", changed, publishedAs: unasked })).toBeUndefined();
  });

  it("passes a change that ships nothing, without asking the tag", async () => {
    expect(
      await bumpProblem({ baseVersion: "0.1.5", headVersion: "0.1.5", changed: ["apps/extension/test/build.test.ts", "docs/x.md"], publishedAs: unasked }),
    ).toBeUndefined();
  });

  it("fails a version that goes down", async () => {
    expect(await bumpProblem({ baseVersion: "0.1.5", headVersion: "0.1.4", changed: [], publishedAs: unasked })).toContain("goes down");
  });
});

describe("the published tags", () => {
  const api = { repository: "owner/name", token: "t" };
  const asked = (calls: ReadonlyArray<{ url: string }>) => calls.map((call) => call.url.replace("https://api.github.com/repos/owner/name/git/ref/tags/", ""));

  it("are each environment's own: staging's the tags the releases have always made, production's ones no extension-v* pattern matches", () => {
    expect(tagPrefixFor("staging")).toBe("extension-v");
    expect(tagPrefixFor("production")).toBe("extension-production-v");
    expect(`${tagPrefixFor("production")}0.1.15`.startsWith(tagPrefixFor("staging"))).toBe(false);
    for (const environment of ["local", "", "Production", "constructor"]) {
      expect(() => tagPrefixFor(environment), environment).toThrow("is not an environment a store build is released for");
    }
  });

  it("are yes on 200, no on 404, and an error on anything else, asked by each environment's name", async () => {
    const staging = scripted([{ status: 200 }]);
    expect(await tagExists(api, "staging", "0.1.3", staging.fetcher)).toBe(true);
    const production = scripted([{ status: 404 }]);
    expect(await tagExists(api, "production", "0.1.4", production.fetcher)).toBe(false);
    expect([...asked(staging.calls), ...asked(production.calls)]).toEqual(["extension-v0.1.3", "extension-production-v0.1.4"]);
    await expect(tagExists(api, "staging", "0.1.4", scripted([{ status: 500 }]).fetcher)).rejects.toThrow("500");
  });

  // The tool exits 3 for these, so prepush skips the check instead of failing a push on a network it doesn't have.
  it("are unanswered, not a verdict, when GitHub can't be reached or answers neither yes nor no", async () => {
    const offline: typeof fetch = () => Promise.reject(new TypeError("fetch failed"));
    await expect(tagExists(api, "staging", "0.1.4", offline)).rejects.toMatchObject({ exit: 3 });
    await expect(tagExists(api, "staging", "0.1.4", offline)).rejects.toBeInstanceOf(GitHubUnanswered);
    await expect(publishedTag(api, "0.1.4", offline)).rejects.toThrow("GitHub could not be asked whether extension-v0.1.4 exists");
    for (const status of [401, 403, 500, 503]) {
      await expect(tagExists(api, "staging", "0.1.4", scripted([{ status }]).fetcher), String(status)).rejects.toBeInstanceOf(GitHubUnanswered);
    }
  });

  // A release cut before staging's nightly publishes a version to production alone; staging's item must never take other contents under that number.
  it("count a version as published when either environment's tag exists", async () => {
    const productionOnly = scripted([{ status: 404 }, { status: 200 }]);
    expect(await publishedTag(api, "0.1.5", productionOnly.fetcher)).toBe("extension-production-v0.1.5");
    expect(asked(productionOnly.calls)).toEqual(["extension-v0.1.5", "extension-production-v0.1.5"]);
    const stagingFirst = scripted([{ status: 200 }]);
    expect(await publishedTag(api, "0.1.5", stagingFirst.fetcher)).toBe("extension-v0.1.5");
    expect(asked(stagingFirst.calls)).toEqual(["extension-v0.1.5"]);
    expect(await publishedTag(api, "0.1.5", scripted([{ status: 404 }, { status: 404 }]).fetcher)).toBeUndefined();
  });
});

describe("the plan", () => {
  const api = { repository: "owner/name", token: "t" };
  const unread = () => {
    throw new Error("the release order is read only for a version not published");
  };

  it("asks production's tag for production, then staging's, and says both", async () => {
    const { fetcher, calls } = scripted([{ status: 404 }, { status: 200 }]);
    expect(await planFor("production", { api, version: "0.1.15", releaseOrder: () => "", fetcher })).toBe(
      said("version=0.1.15", "published=false", "hold=", "staging-published=true"),
    );
    expect(calls.map((call) => call.url)).toEqual([
      "https://api.github.com/repos/owner/name/git/ref/tags/extension-production-v0.1.15",
      "https://api.github.com/repos/owner/name/git/ref/tags/extension-v0.1.15",
    ]);
  });

  it("says production publishes whether or not staging's item has had the version", async () => {
    const { fetcher } = scripted([{ status: 404 }, { status: 404 }]);
    expect(await planFor("production", { api, version: "0.1.15", releaseOrder: () => "", fetcher })).toBe(
      said("version=0.1.15", "published=false", "hold=", "staging-published=false"),
    );
  });

  it("asks staging's tag alone for staging, as before", async () => {
    const { fetcher, calls } = scripted([{ status: 200 }]);
    expect(await planFor("staging", { api, version: "0.1.15", releaseOrder: unread, fetcher })).toBe(said("version=0.1.15", "published=true", "hold="));
    expect(calls.map((call) => call.url)).toEqual(["https://api.github.com/repos/owner/name/git/ref/tags/extension-v0.1.15"]);
  });

  it("holds a version in either environment while a note for it stands, and reads none once it is published", async () => {
    const note = "<!-- extension-hold 0.1.15: the edge first -->\n";
    expect(
      await planFor("production", { api, version: "0.1.15", releaseOrder: () => note, fetcher: scripted([{ status: 404 }, { status: 404 }]).fetcher }),
    ).toBe(said("version=0.1.15", "published=false", "hold=the edge first", "staging-published=false"));
    expect(await planFor("staging", { api, version: "0.1.15", releaseOrder: () => note, fetcher: scripted([{ status: 404 }]).fetcher })).toContain(
      "hold=the edge first\n",
    );
    expect(await planFor("production", { api, version: "0.1.15", releaseOrder: unread, fetcher: scripted([{ status: 200 }, { status: 200 }]).fetcher })).toBe(
      said("version=0.1.15", "published=true", "hold=", "staging-published=true"),
    );
  });

  it("takes staging's when no environment is named, or one named with --env, and nothing else", () => {
    expect(planArguments([])).toEqual({ environment: "staging" });
    expect(planArguments(["--env", "production"])).toEqual({ environment: "production" });
    for (const rest of [["production"], ["--env"], ["--env", "--soft"], ["--env", "production", "--env", "staging"], ["--soft"]]) {
      expect(planArguments(rest), rest.join(" ")).toBeUndefined();
    }
  });

  it("refuses an environment with no store release before asking anything", async () => {
    await expect(planFor("local", { api, version: "0.1.15", releaseOrder: unread, fetcher: never })).rejects.toThrow("is not an environment");
  });
});

describe("the store credentials", () => {
  it("name the missing one and print no value", () => {
    expect(() => storeCredentials({ CWS_CLIENT_ID: "a", CWS_CLIENT_SECRET: "b", CWS_REFRESH_TOKEN: "", CWS_PUBLISHER_ID: "p" })).toThrow(
      "CWS_REFRESH_TOKEN is not set",
    );
    expect(() => storeCredentials({ CWS_CLIENT_ID: "a", CWS_CLIENT_SECRET: "b", CWS_REFRESH_TOKEN: "c", CWS_PUBLISHER_ID: "../x" })).toThrow("publisher id");
  });
});

describe("publishing to the store", () => {
  const itemId = storeItemFor("staging");
  const item = `publishers/pub_1/items/${itemId}`;
  const sleep = () => Promise.resolve();

  const idle = { body: {} };
  const inReview = (version: string) => ({
    body: { submittedItemRevisionStatus: { state: "PENDING_REVIEW", distributionChannels: [{ crxVersion: version }] } },
  });
  const live = (version: string) => ({ body: { publishedItemRevisionStatus: { state: "PUBLISHED", distributionChannels: [{ crxVersion: version }] } } });
  const names = (calls: Array<{ method: string; url: string }>) => calls.map((call) => `${call.method} ${call.url.replace(/^.*[/:]/, "")}`);

  it("asks the store first, uploads, waits for it to finish, then submits", async () => {
    const { fetcher, calls } = scripted([
      { body: { access_token: "short-lived" } },
      idle,
      { body: { uploadState: "IN_PROGRESS" } },
      { body: { lastAsyncUploadState: "SUCCEEDED" } },
      { body: {} },
    ]);
    expect(await publishZip(new Uint8Array([1, 2, 3]), "0.1.5", credentials, { fetcher, sleep, itemId })).toBe("submitted");
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "POST https://oauth2.googleapis.com/token",
      `GET https://chromewebstore.googleapis.com/v2/${item}:fetchStatus`,
      `POST https://chromewebstore.googleapis.com/upload/v2/${item}:upload`,
      `GET https://chromewebstore.googleapis.com/v2/${item}:fetchStatus`,
      `POST https://chromewebstore.googleapis.com/v2/${item}:publish`,
    ]);
  });

  it("uploads nothing when the same version is already in review", async () => {
    const { fetcher, calls } = scripted([{ body: { access_token: "t" } }, inReview("0.1.5")]);
    expect(await publishZip(new Uint8Array([1]), "0.1.5", credentials, { fetcher, sleep, itemId })).toBe("already-submitted");
    expect(names(calls)).toEqual(["POST token", "GET fetchStatus"]);
  });

  it("uploads nothing when the same version is already live", async () => {
    const { fetcher, calls } = scripted([{ body: { access_token: "t" } }, live("0.1.5")]);
    expect(await publishZip(new Uint8Array([1]), "0.1.5", credentials, { fetcher, sleep, itemId })).toBe("already-published");
    expect(calls).toHaveLength(2);
  });

  it("waits, uploading nothing, while another version is in review", async () => {
    const { fetcher, calls } = scripted([{ body: { access_token: "t" } }, inReview("0.1.4")]);
    expect(await publishZip(new Uint8Array([1]), "0.1.5", credentials, { fetcher, sleep, itemId })).toBe("waiting");
    expect(calls).toHaveLength(2);
  });

  // A new item's first version is uploaded by hand in the dashboard: the next version waits for its review, and goes up once it is live.
  it("on a new item, waits while its hand-uploaded first version is in review, then uploads the next once that one is live", async () => {
    const waiting = scripted([{ body: { access_token: "t" } }, inReview("0.1.13")]);
    expect(await publishZip(new Uint8Array([1]), "0.1.14", credentials, { fetcher: waiting.fetcher, sleep, itemId })).toBe("waiting");
    expect(names(waiting.calls)).toEqual(["POST token", "GET fetchStatus"]);
    const next = scripted([{ body: { access_token: "t" } }, live("0.1.13"), { body: { uploadState: "SUCCEEDED" } }, { body: {} }]);
    expect(await publishZip(new Uint8Array([1]), "0.1.14", credentials, { fetcher: next.fetcher, sleep, itemId })).toBe("submitted");
    expect(names(next.calls)).toEqual(["POST token", "GET fetchStatus", "POST upload", "POST publish"]);
  });

  it("only submits a version the store has staged", async () => {
    const staged = { body: { submittedItemRevisionStatus: { state: "STAGED", distributionChannels: [{ crxVersion: "0.1.5" }] } } };
    const { fetcher, calls } = scripted([{ body: { access_token: "t" } }, staged, { body: {} }]);
    expect(await publishZip(new Uint8Array([1]), "0.1.5", credentials, { fetcher, sleep, itemId })).toBe("submitted");
    expect(names(calls)).toEqual(["POST token", "GET fetchStatus", "POST publish"]);
  });

  it("calls a review that began after the question waiting, not a failure", async () => {
    const refusal = { status: 400, body: { error: { message: "Item is pending review" } } };
    const upload = scripted([{ body: { access_token: "t" } }, idle, refusal]);
    expect(await publishZip(new Uint8Array([1]), "0.1.5", credentials, { fetcher: upload.fetcher, sleep, itemId })).toBe("waiting");
    const submit = scripted([{ body: { access_token: "t" } }, idle, { body: { uploadState: "SUCCEEDED" } }, refusal]);
    expect(await publishZip(new Uint8Array([1]), "0.1.5", credentials, { fetcher: submit.fetcher, sleep, itemId })).toBe("waiting");
  });

  it("still fails on a store error that is not about a review", async () => {
    const { fetcher } = scripted([{ body: { access_token: "t" } }, idle, { status: 400, body: { error: { message: "INVALID_ITEM_METADATA" } } }]);
    await expect(publishZip(new Uint8Array([1]), "0.1.5", credentials, { fetcher, sleep, itemId })).rejects.toThrow("INVALID_ITEM_METADATA");
  });

  it("never submits an upload the store did not take", async () => {
    const { fetcher, calls } = scripted([{ body: { access_token: "t" } }, idle, { body: { uploadState: "FAILED" } }]);
    await expect(publishZip(new Uint8Array([1]), "0.1.5", credentials, { fetcher, sleep, itemId })).rejects.toThrow("did not take the upload (FAILED)");
    expect(calls).toHaveLength(3);
  });

  it("says why Google refused, and carries no credential in the message", async () => {
    const { fetcher } = scripted([{ status: 400, body: { error: "invalid_grant", error_description: "refresh-value" } }]);
    const message = await publishZip(new Uint8Array([1]), "0.1.5", credentials, { fetcher, sleep, itemId }).then(
      () => "",
      (caught: unknown) => (caught instanceof Error ? caught.message : String(caught)),
    );
    expect(message).toContain("invalid_grant");
    for (const secret of ["secret-value", "refresh-value"]) {
      expect(message).not.toContain(secret);
    }
  });
});

describe("the store item a release publishes to", () => {
  it("is staging's own item for staging, never the public item", () => {
    expect(storeItemFor("staging")).toBe(STAGING_ITEM);
    expect(storeItemFor("staging")).not.toBe(PUBLIC_ITEM);
  });

  it("is the public item for production, never staging's", () => {
    expect(storeItemFor("production")).toBe(PUBLIC_ITEM);
    expect(storeItemFor("production")).not.toBe(storeItemFor("staging"));
  });

  it("refuses a local build and a name no environment has", () => {
    for (const environment of ["local", "", "Staging", "preview", "constructor"]) {
      expect(() => storeItemFor(environment), environment).toThrow("is not an environment a store build is released for");
    }
  });

  it("publishes staging's zip to staging's item when no environment is named, as before", () => {
    expect(publishArguments(["x.zip"])).toEqual({ zip: "x.zip", soft: false, environment: "staging" });
    expect(publishArguments(["x.zip", "--soft"])).toEqual({ zip: "x.zip", soft: true, environment: "staging" });
    expect(publishArguments(["x.zip", "--env", "production"])).toEqual({ zip: "x.zip", soft: false, environment: "production" });
    expect(publishArguments(["x.zip", "--env", "staging", "--soft"])).toEqual({ zip: "x.zip", soft: true, environment: "staging" });
    expect(publishArguments(["x.zip", "--soft", "--env", "production"])).toEqual({ zip: "x.zip", soft: true, environment: "production" });
  });

  it("takes no other arguments", () => {
    for (const rest of [[], ["--soft"], ["x.zip", "--env"], ["x.zip", "--env", "--soft"], ["x.zip", "--soft", "--soft"], ["x.zip", "production"]]) {
      expect(publishArguments(rest), rest.join(" ")).toBeUndefined();
    }
    expect(publishArguments(["x.zip", "--env", "staging", "--env", "production"])).toBeUndefined();
  });

  it("names the public item in every call of a production publish, from a pushed prod-* tag, and says it was taken", async () => {
    const output = join(scratch, "production-output");
    writeFileSync(output, "");
    const { fetcher, calls } = scripted([{ body: { access_token: "short-lived" } }, { body: {} }, { body: { uploadState: "SUCCEEDED" } }, { body: {} }]);
    const path = zipFile("production-submitted.zip", storeZip("production"));
    expect(await publishAndReport(path, { soft: false, environment: "production", fetcher }, { ...CWS, ...PRODUCTION_RUN, GITHUB_OUTPUT: output })).toBe(0);
    const store = calls.filter((call) => call.url.startsWith("https://chromewebstore.googleapis.com/"));
    expect(store.map((call) => call.url.replace(/^.*\/items\//, ""))).toEqual([
      `${PUBLIC_ITEM}:fetchStatus`,
      `${PUBLIC_ITEM}:upload`,
      `${PUBLIC_ITEM}:publish`,
    ]);
    expect(readFileSync(output, "utf8")).toBe(said("published=true"));
  });

  it("names staging's item in every call of a staging publish", async () => {
    const { fetcher, calls } = scripted([
      { body: { access_token: "short-lived" } },
      { body: { publishedItemRevisionStatus: { distributionChannels: [{ crxVersion: "0.1.5" }] } } },
    ]);
    expect(await publishZip(new Uint8Array([1]), "0.1.5", credentials, { fetcher, itemId: storeItemFor("staging") })).toBe("already-published");
    expect(calls[1]?.url).toBe(`https://chromewebstore.googleapis.com/v2/publishers/pub_1/items/${STAGING_ITEM}:fetchStatus`);
  });
});

describe("the run a release is published from", () => {
  // Each refusal comes before the zip is read (the path does not exist), before a credential is read (none is set) and before any call.
  const refused = (environment: string, run: { [name: string]: string }, soft = false) =>
    publishAndReport("/nonexistent/sylo-extension.zip", { soft, environment, fetcher: never }, run);

  it("refuses production's item from main, a dispatch, the production branch, another tag or none, before reading or sending anything", async () => {
    for (const run of [
      { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/main" },
      { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/tags/prod-2026-12-02" },
      { GITHUB_EVENT_NAME: "schedule", GITHUB_REF: "refs/tags/prod-2026-12-02" },
      { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/production" },
      { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/tags/desktop-v1.2.3" },
      { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/tags/prod-1/x" },
      { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/tags/prod-" },
      { GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/heads/prod-1" },
      { GITHUB_EVENT_NAME: "push" },
      {},
    ]) {
      await expect(refused("production", run), JSON.stringify(run)).rejects.toThrow("production's item takes a release only from a pushed prod-* tag");
      await expect(refused("production", { ...run, ...CWS }), JSON.stringify(run)).rejects.toThrow("only from a pushed prod-* tag");
    }
  });

  it("refuses staging's item from a release tag, another branch or none, soft or not, before reading or sending anything", async () => {
    for (const run of [PRODUCTION_RUN, { GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/dev" }, { GITHUB_REF: "refs/heads/main-x" }, {}]) {
      for (const soft of [false, true]) {
        await expect(refused("staging", { ...run, ...CWS }, soft), JSON.stringify(run)).rejects.toThrow("staging's item takes a release only from main");
      }
    }
  });

  it("lets each environment's own release through", () => {
    expect(() => refuseRef("production", PRODUCTION_RUN)).not.toThrow();
    expect(() => refuseRef("staging", STAGING_RUN)).not.toThrow();
    expect(() => refuseRef("staging", { GITHUB_EVENT_NAME: "schedule", GITHUB_REF: "refs/heads/main" })).not.toThrow();
  });

  // A store error in production's release turns the release's extension job red; a soft release would hide it.
  it("never runs production's release soft", async () => {
    await expect(refused("production", { ...PRODUCTION_RUN, ...CWS }, true)).rejects.toThrow("production's release is never soft");
  });
});

describe("production's release, after the store answers", () => {
  const run = (name: string, answers: Array<{ status?: number; body?: unknown }>) => {
    const output = join(scratch, `${name}-output`);
    const summary = join(scratch, `${name}-summary`);
    writeFileSync(output, "");
    writeFileSync(summary, "");
    const path = zipFile(`${name}.zip`, storeZip("production"));
    const env = { ...CWS, ...PRODUCTION_RUN, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary };
    return { done: publishAndReport(path, { soft: false, environment: "production", fetcher: scripted(answers).fetcher }, env), output, summary };
  };

  it("is green with published=false and a summary line while another version is in review, and uploads nothing", async () => {
    const other = { body: { submittedItemRevisionStatus: { state: "PENDING_REVIEW", distributionChannels: [{ crxVersion: "0.0.1" }] } } };
    const { done, output, summary } = run("production-waiting", [{ body: { access_token: "t" } }, other]);
    expect(await done).toBe(0);
    expect(readFileSync(output, "utf8")).toBe(said("published=false"));
    expect(readFileSync(summary, "utf8")).toContain("another version in review on production's item");
    expect(readFileSync(summary, "utf8")).toContain("The next production release tries again.");
  });

  it("fails on a real store error", async () => {
    const { done, output } = run("production-error", [
      { body: { access_token: "t" } },
      { body: {} },
      { status: 400, body: { error: { message: "INVALID_ITEM_METADATA" } } },
    ]);
    await expect(done).rejects.toThrow("INVALID_ITEM_METADATA");
    expect(readFileSync(output, "utf8")).toBe("");
  });

  it("fails, asking nothing of the store, for a zip that is staging's store build", async () => {
    const output = join(scratch, "production-staging-zip-output");
    writeFileSync(output, "");
    const path = zipFile("production-staging.zip", storeZip("staging"));
    await expect(
      publishAndReport(path, { soft: false, environment: "production", fetcher: never }, { ...CWS, ...PRODUCTION_RUN, GITHUB_OUTPUT: output }),
    ).rejects.toThrow("the zip is not production's store build");
    expect(readFileSync(output, "utf8")).toBe("");
  });

  it("says staging's waiting is for the next native build, and production's for the next release", () => {
    expect(describeOutcome("waiting", "0.1.6", "staging").line).toContain("The next native build tries again.");
    expect(describeOutcome("waiting", "0.1.6", "production").line).toContain("The next production release tries again.");
  });
});

describe("what publishing reports", () => {
  it("tags the versions the store holds and not the one still waiting", () => {
    for (const environment of ["staging", "production"]) {
      expect(describeOutcome("submitted", "0.1.6", environment).published).toBe(true);
      expect(describeOutcome("already-submitted", "0.1.6", environment).published).toBe(true);
      expect(describeOutcome("already-published", "0.1.6", environment).published).toBe(true);
      expect(describeOutcome("waiting", "0.1.6", environment)).toMatchObject({ published: false, line: expect.stringContaining("another version in review") });
    }
  });
});

describe("verifying a store zip", () => {
  it("takes each environment's store build of the checkout's version", () => {
    expect(() => verifyStoreZip(storeZip("production"), "production", VERSION)).not.toThrow();
    expect(() => verifyStoreZip(storeZip("staging"), "staging", VERSION)).not.toThrow();
    // A file kept whole (stored) reads as one deflated does.
    const stored = zipOf([{ name: "manifest.json", content: JSON.stringify(storeManifest("production")), method: 0 }]);
    expect(() => verifyStoreZip(stored, "production", VERSION)).not.toThrow();
  });

  it("refuses staging's zip for production's item and production's for staging's", () => {
    expect(() => verifyStoreZip(storeZip("staging"), "production", VERSION)).toThrow(/its name is "Sylo Staging", not "Sylo".*externally_connectable/);
    expect(() => verifyStoreZip(storeZip("production"), "staging", VERSION)).toThrow(/its name is "Sylo", not "Sylo Staging".*externally_connectable/);
  });

  it("refuses each way a zip can be another build: its version, its name, another or an extra web app, other extensions, a host, a self-reload", () => {
    const production = (origin: string) => `${origin}/*`;
    for (const [what, zip] of [
      ["another version", storeZip("production", { version: "0.0.1" })],
      ["staging's name", storeZip("production", { name: "Sylo Staging" })],
      ["a development build's name", storeZip("production", { name: "Sylo Dev" })],
      ["staging's web app", storeZip("production", { externally_connectable: { matches: [production(STAGING_APP_ORIGIN)] } })],
      ["an extra web app", storeZip("production", { externally_connectable: { matches: [production(PRODUCTION_APP_ORIGIN), "https://example.com/*"] } })],
      ["no web app", storeZip("production", { externally_connectable: undefined })],
      ["a page under the origin", storeZip("production", { externally_connectable: { matches: [`${PRODUCTION_APP_ORIGIN}/app/*`] } })],
      ["other extensions", storeZip("production", { externally_connectable: { matches: [production(PRODUCTION_APP_ORIGIN)], ids: ["*"] } })],
      ["a host permission", storeZip("production", { host_permissions: ["https://app-api.sylo.im/*"] })],
      ["alarms", storeZip("production", { permissions: ["debugger", "nativeMessaging", "alarms"] })],
      ["build.json", storeZip("production", {}, [{ name: "build.json", content: "{}" }])],
    ] as const) {
      expect(() => verifyStoreZip(zip, "production", VERSION), what).toThrow("the zip is not production's store build");
    }
    // An empty list of hosts is no host.
    expect(() => verifyStoreZip(storeZip("production", { host_permissions: [] }), "production", VERSION)).not.toThrow();
  });

  it("refuses a zip it cannot read plainly, rather than guess which manifest the store would take", () => {
    const manifest = JSON.stringify(storeManifest("production"));
    for (const [what, zip, message] of [
      ["no manifest at its top", zipOf([{ name: "dist/manifest.json", content: manifest }]), "no manifest.json at its top"],
      [
        "two manifests",
        zipOf([
          { name: "manifest.json", content: manifest },
          { name: "manifest.json", content: manifest },
        ]),
        "listed twice",
      ],
      ["an encrypted manifest", zipOf([{ name: "manifest.json", content: manifest, flags: 1 }]), "encrypted"],
      ["a CRC that is not the data's", zipOf([{ name: "manifest.json", content: manifest, crc: 1 }]), "CRC"],
      ["no zip at all", new TextEncoder().encode(manifest), "no end of its central directory"],
      ["a manifest that is not JSON", zipOf([{ name: "manifest.json", content: "{" }]), "not JSON"],
      // The directory names the manifest; the data at its offset says it is another file, which another reader would take by its own header.
      [
        "a local header naming another file",
        zipOf([{ name: "manifest.json", content: manifest, localName: "manifest.jsom" }]),
        "its local header names another file",
      ],
    ] as const) {
      expect(() => verifyStoreZip(zip, "production", VERSION), what).toThrow(message);
    }
    expect(zipEntry(storeZip("production"), "missing.json")).toBeUndefined();
  });

  // Names another unzipper, or a filesystem that ignores case, could take for another file than the one checked: the whole zip is refused.
  it("refuses an entry whose name another reader could take another way, beside a manifest that is staging's or production's", () => {
    const manifest = JSON.stringify(storeManifest("production"));
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["icons\\icon-16.png", "has a backslash"],
      ["manifest.json\\", "has a backslash"],
      ["/manifest.json", "starts at the root"],
      ["/", "starts at the root"],
      ["", "starts at the root"],
      ["./manifest.json", "or .. segment"],
      ["icons/./icon-16.png", "or .. segment"],
      ["icons/../manifest.json", "or .. segment"],
      ["..", "or .. segment"],
      ["icons//icon-16.png", "or .. segment"],
      ["MANIFEST.JSON", "is manifest.json in another case"],
      ["Manifest.json", "is manifest.json in another case"],
    ];
    for (const [name, message] of cases) {
      const zip = zipOf([
        { name: "manifest.json", content: manifest },
        { name, content: manifest },
      ]);
      expect(() => verifyStoreZip(zip, "production", VERSION), JSON.stringify(name)).toThrow(`the entry ${JSON.stringify(name)} `);
      expect(() => verifyStoreZip(zip, "production", VERSION), JSON.stringify(name)).toThrow(message);
    }
    // A folder's own entry, a nested file and a nested manifest are names like any other.
    const plain = zipOf([
      { name: "manifest.json", content: manifest },
      { name: "icons/", content: "", method: 0 },
      { name: "icons/icon-16.png", content: "x" },
      { name: "pages/manifest.json", content: "{}" },
    ]);
    expect(() => verifyStoreZip(plain, "production", VERSION)).not.toThrow();
  });

  it("refuses an environment with no store release", () => {
    expect(() => verifyStoreZip(storeZip("staging"), "local", VERSION)).toThrow("is not an environment a store build is released for");
  });

  it("is a command of its own that needs the environment named", async () => {
    const path = zipFile("verify-production.zip", storeZip("production"));
    expect(await main(["verify", path, "--env", "production"], {})).toBe(0);
    expect(await main(["verify", path, "--env", "staging"], {})).toBe(1);
    expect(await main(["verify", path], {})).toBe(2);
    expect(verifyArguments([path, "--env", "production"])).toEqual({ zip: path, environment: "production" });
    for (const rest of [[path], [path, "--env"], [path, "production"], ["--env", "production"], [path, "--env", "production", "--soft"]]) {
      expect(verifyArguments(rest), rest.join(" ")).toBeUndefined();
    }
  });

  // The names are the build script's: a build renamed there and not here fails this before it fails a release.
  it("expects the name apps/extension/build.mjs gives each environment's build", () => {
    const line = readFileSync(join(ROOT, "apps/extension/build.mjs"), "utf8")
      .split("\n")
      .find((text) => text.startsWith("const extensionName ="));
    const named = Object.fromEntries([...(line ?? "").matchAll(/(\w+): "([^"]+)"/g)].map((found) => [found[1], found[2]]));
    for (const environment of ["staging", "production"] as const) {
      expect(named[environment], environment).toBeDefined();
      expect(() => verifyStoreZip(storeZip(environment, { name: named[environment] }), environment, VERSION), environment).not.toThrow();
    }
  });
});

describe("release-order holds", () => {
  const text = [
    "- a rule",
    "<!-- extension-hold 0.1.6: wait for the edge to carry box minor 26 -->",
    "<!-- extension-hold 0.2.0:   -->",
    "    <!-- extension-hold 0.1.7: indented, not a note -->",
  ].join("\n");

  it("holds the version it names, with its reason", () => {
    expect(holdFor(text, "0.1.6")).toBe("wait for the edge to carry box minor 26");
  });

  it("lapses for any other version, so a bump releases it", () => {
    expect(holdFor(text, "0.1.5")).toBeUndefined();
    expect(holdFor(text, "0.1.7")).toBeUndefined();
    expect(holdFor("no notes here", "0.1.6")).toBeUndefined();
  });

  it("still holds when a note gives no reason", () => {
    expect(holdFor(text, "0.2.0")).toBe("no reason given");
  });

  it("cannot carry a line break into the workflow's output", () => {
    expect(holdFor("<!-- extension-hold 0.1.6: a\u0007b -->", "0.1.6")).toBe("ab");
  });
});
