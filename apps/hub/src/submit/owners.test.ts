// Who may publish: a new version of an id owned by another GitHub id is refused; a login rename with the same numeric id passes.
import { describe, expect, test } from "vitest";
import { ownerProblems, sameSubmitter, UNLISTED_ID } from "./owners.ts";

const manifest = { id: "my-list", version: 2, kind: "app" } as const;
const base = { manifest, published: 1, reserved: new Set(["mail"]), unlisted: false } as const;
const codes = (input: Parameters<typeof ownerProblems>[0]): string[] => ownerProblems(input).map((each) => each.code);

describe("owners", () => {
  test("a new version by the owner passes, and the owner is the account number, not a login", () => {
    expect(codes({ ...base, submitter: { github: 42 }, owners: [{ github: 42 }] })).toEqual([]);
    // The record holds no login: a renamed account with the same number is the same owner, and a new holder of the old login is a different number.
    expect(codes({ ...base, submitter: { github: 43 }, owners: [{ github: 42 }] })).toEqual(["not-owner"]);
  });

  test("a version of an id owned by another account is refused", () => {
    expect(codes({ ...base, submitter: { github: 7 }, owners: [{ github: 42 }, { github: 43 }] })).toEqual(["not-owner"]);
    expect(sameSubmitter({ github: 42 }, { github: 42 })).toBe(true);
  });

  test("an id nobody owns passes unless a catalogue namespace or a reserved id", () => {
    expect(codes({ ...base, published: undefined, submitter: { github: 1 }, owners: undefined })).toEqual([]);
    expect(codes({ ...base, manifest: { ...manifest, id: "mail" }, published: undefined, submitter: { github: 1 }, owners: undefined })).toEqual(["id-taken"]);
  });

  test("a version not above the published one is refused", () => {
    expect(codes({ ...base, manifest: { ...manifest, version: 1 }, submitter: { github: 42 }, owners: [{ github: 42 }] })).toEqual(["version"]);
  });

  test("an unlisted id ends in a hyphen and ten random characters", () => {
    expect(codes({ ...base, unlisted: true, submitter: { github: 42 }, owners: [{ github: 42 }] })).toEqual(["unlisted-suffix"]);
    expect(
      codes({ ...base, unlisted: true, manifest: { ...manifest, id: "my-list-a1b2c3d4e5" }, submitter: { github: 42 }, owners: [{ github: 42 }] }),
    ).toEqual([]);
    expect(UNLISTED_ID.test("my-list-a1b2c3d4e")).toBe(false);
  });

  test("a submitter that is not a positive number is refused before anything else", () => {
    expect(codes({ ...base, submitter: { github: -1 }, owners: undefined })).toEqual(["bad-submitter"]);
    expect(codes({ ...base, submitter: { github: 1.5 }, owners: undefined })).toEqual(["bad-submitter"]);
  });
});
