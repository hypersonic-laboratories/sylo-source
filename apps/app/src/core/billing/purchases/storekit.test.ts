// The local StoreKit configuration (apps/app/storekit/Sylo.storekit) sells the products a local build asks for, and only a local run on a Mac
// takes it: scripts/storekit-scheme.mjs writes it into the Run action of the scheme prebuild generates, and nothing a store build runs names either.
import { describe, expect, it } from "vitest";
// @ts-expect-error: a plain ES module run with node, with no declaration file.
import { STOREKIT_FILE, schemesIn, storeKitIdentifier, withStoreKit } from "../../../../scripts/storekit-scheme.mjs";
import { storeProductIds } from "./product-ids.ts";

// the app's tests have no Node types: the few calls this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: string | URL, encoding: "utf8"): string;
  mkdtempSync(prefix: string): string;
  mkdirSync(path: string, options: { recursive: true }): void;
  writeFileSync(path: string, text: string): void;
  rmSync(path: string, options: { recursive: true; force: true }): void;
};
const { join } = node.getBuiltinModule("node:path") as { join(...parts: string[]): string };
const { tmpdir } = node.getBuiltinModule("node:os") as { tmpdir(): string };
const { spawnSync } = node.getBuiltinModule("node:child_process") as {
  spawnSync(command: string, args: readonly string[], options: { cwd: URL; encoding: "utf8" }): { status: number | null; stdout: string };
};

const ROOT = new URL("../../../../../../", import.meta.url);
const read = (path: string): string => fs.readFileSync(new URL(path, ROOT), "utf8");

// biome-ignore lint/style/useNamingConvention: Xcode's own key in a StoreKit configuration.
type Subscription = { productID: string; groupNumber: number; displayPrice: string; recurringSubscriptionPeriod: string; type: string };
type Configuration = { subscriptionGroups: { name: string; subscriptions: Subscription[] }[]; products: unknown[] };

const SCHEME = `<?xml version="1.0" encoding="UTF-8"?>
<Scheme
   LastUpgradeVersion = "1130"
   version = "1.3">
   <TestAction
      buildConfiguration = "Debug"
      shouldUseLaunchSchemeArgsEnv = "YES">
   </TestAction>
   <LaunchAction
      buildConfiguration = "Debug"
      launchStyle = "0"
      allowLocationSimulation = "YES">
      <BuildableProductRunnable
         runnableDebuggingMode = "0">
         <BuildableReference
            BuildableIdentifier = "primary"
            BuildableName = "Sylo.app"
            BlueprintName = "Sylo"
            ReferencedContainer = "container:Sylo.xcodeproj">
         </BuildableReference>
      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction
      buildConfiguration = "Release">
   </ProfileAction>
</Scheme>
`;

describe("the local StoreKit configuration", () => {
  it("sells the two monthly plans a local build with no profile asks for, in one group, Pro above Plus", () => {
    const configuration = JSON.parse(fs.readFileSync(STOREKIT_FILE, "utf8")) as Configuration;
    expect(configuration.products).toEqual([]);
    expect(configuration.subscriptionGroups.map((group) => group.name)).toEqual(["Sylo plans"]);
    const plans = configuration.subscriptionGroups[0]?.subscriptions ?? [];
    expect(plans.map((plan) => plan.productID).sort()).toEqual([...storeProductIds("im.sylo.app")].sort());
    expect(plans.map((plan) => [plan.productID, plan.groupNumber, plan.displayPrice, plan.recurringSubscriptionPeriod, plan.type])).toEqual([
      ["im.sylo.app.pro.monthly", 1, "114.99", "P1M", "RecurringSubscription"],
      ["im.sylo.app.plus.monthly", 2, "22.99", "P1M", "RecurringSubscription"],
    ]);
  });

  it("is written into the Run action alone, in place of any file named before, leaving the rest of the scheme as it was", () => {
    const attached = withStoreKit(SCHEME, "../../storekit/Sylo.storekit");
    expect(attached).toBe(
      SCHEME.replace(
        "      </BuildableProductRunnable>\n   </LaunchAction>",
        '      </BuildableProductRunnable>\n      <StoreKitConfigurationFileReference\n         identifier = "../../storekit/Sylo.storekit">\n      </StoreKitConfigurationFileReference>\n   </LaunchAction>',
      ),
    );
    expect(withStoreKit(attached, "../../storekit/Sylo.storekit")).toBe(attached);
    expect(withStoreKit(attached, "../Other.storekit")).toBe(attached.replace("../../storekit/Sylo.storekit", "../Other.storekit"));
    expect(() => withStoreKit(SCHEME.replace(/<LaunchAction[\s\S]*<\/LaunchAction>\n/, ""), "x.storekit")).toThrow(/no Run action/);
  });

  it("names the file from the .xcodeproj folder the scheme is shared in, as Xcode reads it", () => {
    const project = STOREKIT_FILE.replace(/storekit[\\/]Sylo\.storekit$/, "ios/Sylo.xcodeproj");
    expect(storeKitIdentifier(project)).toBe("../../storekit/Sylo.storekit");
  });

  it("finds the shared schemes of each project prebuild wrote", () => {
    const ios = fs.mkdtempSync(join(tmpdir(), "storekit-scheme-"));
    try {
      fs.mkdirSync(join(ios, "Sylo.xcodeproj", "xcshareddata", "xcschemes"), { recursive: true });
      fs.writeFileSync(join(ios, "Sylo.xcodeproj", "xcshareddata", "xcschemes", "Sylo.xcscheme"), SCHEME);
      fs.mkdirSync(join(ios, "Pods.xcodeproj"), { recursive: true });
      fs.mkdirSync(join(ios, "Sylo.xcworkspace"), { recursive: true });
      expect(schemesIn(ios)).toEqual([
        { xcodeproj: join(ios, "Sylo.xcodeproj"), scheme: join(ios, "Sylo.xcodeproj", "xcshareddata", "xcschemes", "Sylo.xcscheme") },
      ]);
    } finally {
      fs.rmSync(ios, { recursive: true, force: true });
    }
  });

  it("never reaches a store build: only the script and this test name it, and the scheme it edits is generated, never committed or uploaded", () => {
    const named = spawnSync("git", ["grep", "--untracked", "-l", "-F", "-e", "Sylo.storekit", "-e", "storekit-scheme", "-e", "storekit/Sylo"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(named.status).toBe(0);
    const files = named.stdout.split("\n").filter((file) => file !== "" && !file.endsWith(".md"));
    expect(files.sort()).toEqual(["apps/app/scripts/storekit-scheme.mjs", "apps/app/src/core/billing/purchases/storekit.test.ts"]);
    expect(read("apps/app/.gitignore").split("\n")).toContain("ios/");
    expect(read(".easignore").split("\n")).toContain("/apps/app/**/ios/");
    for (const config of ["apps/app/fingerprint.config.js", "apps/app/metro.config.js", "apps/app/app.config.ts", "apps/app/app.json"]) {
      expect(read(config), config).not.toMatch(/\.storekit|storekit\//i);
    }
  });
});
