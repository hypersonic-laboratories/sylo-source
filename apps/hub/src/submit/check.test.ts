// The checks as a whole on real bundles: the template passes, each break is caught by the check that owns it, and the result is the one a submission reads.
import { describe, expect, test } from "vitest";
import { checkSubmission, type SubmissionInput } from "./check.ts";
import { appWithServer, bundle, gateOf } from "./fixtures.ts";

const input = (files: SubmissionInput["files"], more: Partial<SubmissionInput> = {}): SubmissionInput => ({
  files,
  submitter: { github: 1234 },
  owners: undefined,
  published: undefined,
  reserved: new Set(["mail", "vault"]),
  unlisted: false,
  gateOf,
  ...more,
});

const failed = (result: Awaited<ReturnType<typeof checkSubmission>>): string[] => result.checks.filter((each) => !each.pass).map((each) => each.name);

describe("a submission through every check", () => {
  test("the app template passes, is not sensitive, and carries its hash", async () => {
    const result = await checkSubmission(input(bundle("app")));
    expect(failed(result)).toEqual([]);
    expect(result.pass).toBe(true);
    expect(result.bundle?.hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(result.sensitivity?.sensitive).toBe(false);
  });

  test("a bundle with no manifest fails the bundle check and runs nothing else", async () => {
    const files = Object.fromEntries(Object.entries(bundle("app")).filter(([path]) => path !== "sylo.json"));
    const result = await checkSubmission(input(files));
    expect(failed(result)).toEqual(["bundle"]);
    expect(result.reach).toBeUndefined();
  });

  test("a secret in a file fails the secrets check, and the finding never carries it", async () => {
    // biome-ignore lint/security/noSecrets: a fake AWS-shaped id the scan must find
    const fake = "AKIAIOSFODNN7EXAMPLE";
    const result = await checkSubmission(input(appWithServer(`const key = '${fake}';`)));
    expect(failed(result)).toEqual(["secrets"]);
    expect(JSON.stringify(result)).not.toContain(fake);
  });

  test("a secret in a file outside the layout, in a zip or a folder, is found too", async () => {
    // biome-ignore lint/security/noSecrets: a fake token shape the scan must find
    const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const strays = {
      ".env": new TextEncoder().encode(`TOKEN=${token}`),
      "notes/x.txt": new TextEncoder().encode(`key ${token}`),
      "logo.png": new Uint8Array([0, 1, 2]),
    };
    const result = await checkSubmission({ ...input(bundle("app")), strays });
    expect(failed(result)).toEqual(["secrets"]);
    expect(
      result.checks
        .find((each) => each.name === "secrets")
        ?.findings.map((each) => each.path)
        .sort(),
    ).toEqual([".env", "notes/x.txt"]);
    expect(JSON.stringify(result)).not.toContain(token);
  });

  test("a version that is not above the published one, and an id someone else owns, fail the owner check", async () => {
    const own = await checkSubmission(input(bundle("app"), { owners: [{ github: 99 }], published: 5 }));
    expect(
      own.checks
        .find((each) => each.name === "owner")
        ?.findings.map((each) => each.rule)
        .sort(),
    ).toEqual(["not-owner", "version"]);
  });

  test("a code tripwire never fails the submission and makes it sensitive", async () => {
    const result = await checkSubmission(input(appWithServer("eval('1')")));
    expect(result.pass).toBe(true);
    expect(result.sensitivity?.reasons.map((each) => each.code)).toContain("code");
  });

  test("a file over the manifest's size is a limits finding", async () => {
    const files = bundle("skill");
    files["sylo.json"] = new Uint8Array(20000).fill(32);
    const result = await checkSubmission(input(files));
    expect(result.checks.find((each) => each.name === "limits")?.findings.map((each) => each.rule)).toContain("manifest");
  });
});
