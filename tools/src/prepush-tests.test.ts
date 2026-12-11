import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { WorkspacePackage } from "./ci/tests.ts";
import { readWorkspace } from "./ci/tests.ts";
import { prepushTests, typecheckDependents } from "./prepush-tests.ts";

const workspace: WorkspacePackage[] = [
  { dir: "apps/edge", dependsOn: ["packages/loop", "crypto/wasm"] },
  { dir: "packages/loop", dependsOn: ["packages/protocol"] },
  { dir: "packages/protocol", dependsOn: [] },
  { dir: "apps/api", dependsOn: ["packages/protocol"] },
  { dir: "crypto/wasm", dependsOn: [] },
  { dir: "tools", dependsOn: [] },
];

describe("prepushTests", () => {
  it("selects a package and its dependents, and needs the module only when one of them loads it", () => {
    const api = prepushTests(["apps/api/src/a.ts"], workspace);
    expect(api.projects).toEqual(["apps/api"]);
    expect(api.wasm).toBe(false);
    const protocol = prepushTests(["packages/protocol/src/a.ts"], workspace);
    expect(protocol.projects).toEqual(expect.arrayContaining(["apps/edge", "apps/api", "packages/loop", "packages/protocol"]));
    expect(protocol.wasm).toBe(true);
  });

  it("runs the repository checks' project only for a change under tools/", () => {
    expect(prepushTests(["tools/src/a.ts"], workspace).projects).toContain("tools");
    expect(prepushTests(["apps/api/src/a.ts"], workspace).projects).not.toContain("tools");
  });

  it("names the crypto crates whose files changed", () => {
    expect(prepushTests(["crypto/core/src/lib.rs"], workspace).crates).toEqual(["sylo-crypto-core"]);
    expect(prepushTests(["crypto/core/src/lib.rs", "crypto/wasm/src/x.rs"], workspace).crates).toEqual(["sylo-crypto-core", "sylo-crypto-wasm"]);
    expect(prepushTests(["apps/api/src/a.ts"], workspace).crates).toEqual([]);
  });

  it("names the packages depending on a changed project, however indirectly, without the changed ones or what depends on none of them", () => {
    expect(typecheckDependents(["packages/protocol"], workspace)).toEqual(["apps/api", "apps/edge", "packages/loop"]);
    expect(typecheckDependents(["packages/protocol", "packages/loop"], workspace)).toEqual(["apps/api", "apps/edge"]);
    expect(typecheckDependents(["apps/api"], workspace)).toEqual([]);
    // a project folder inside a package stands for that package; a folder in none names nothing
    expect(typecheckDependents(["packages/loop/bench"], workspace)).toEqual(["apps/edge"]);
    expect(typecheckDependents(["scratch"], workspace)).toEqual([]);
  });

  it("sees the projects that import another project's files by relative path, as the repository's workspace declares them", () => {
    const real = readWorkspace(fileURLToPath(new URL("../../", import.meta.url)));
    // apps/extension typechecks apps/app/src/core/{auth,companion,config,pairing}; apps/keys's e2e script imports tools/chat/src/sign-in.ts
    expect(typecheckDependents(["apps/app"], real)).toContain("apps/extension");
    expect(typecheckDependents(["tools/chat"], real)).toEqual(expect.arrayContaining(["apps/keys", "apps/extension"]));
    expect(prepushTests(["apps/app/src/core/pairing/backend.ts"], real).projects).toContain("apps/extension");
    expect(prepushTests(["tools/chat/src/sign-in.ts"], real).projects).toContain("apps/keys");
  });
});
