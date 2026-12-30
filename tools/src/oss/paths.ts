// Which tracked files of this repository go into the public copy. A file goes when its path starts with one of the roots and matches none of the
// denied entries; everything else stays here. Each entry says why, so a reviewer can argue with the reason rather than guess it.

export interface PathRule {
  readonly prefix: string;
  readonly reason: string;
}

/** A kind of file wherever it lies: every path whose file name ends with `suffix`, which starts with a dot so it ends a name, never splits a word. */
export interface SuffixRule {
  readonly suffix: string;
  readonly reason: string;
}

export type DeniedRule = PathRule | SuffixRule;

/** How an entry is written in the dry run and the tests: its prefix, or `*` and its suffix. */
export const ruleName = (rule: DeniedRule): string => ("suffix" in rule ? `*${rule.suffix}` : rule.prefix);

export const OSS_ROOTS: readonly PathRule[] = [
  { prefix: "apps/", reason: "the Workers, the backend, the apps and the desktop app" },
  { prefix: "packages/", reason: "the loop, the command line, the protocol and the shared logic" },
  { prefix: "crypto/", reason: "the Rust crypto core and its bindings" },
  { prefix: "tools/", reason: "the repository's checks and the terminal client" },
  { prefix: "docs/", reason: "the specs, the architecture and the security docs" },
  { prefix: "assets/", reason: "the brand files the apps and the site build from" },
  { prefix: "patches/", reason: "the dependency patches the lockfile names" },
  { prefix: "scripts/", reason: "the fast gate and the glyph pack's maker" },
  { prefix: ".editorconfig", reason: "editor settings" },
  { prefix: ".gitattributes", reason: "line endings" },
  { prefix: ".gitignore", reason: "what git leaves out" },
  { prefix: ".gitleaks.toml", reason: "the secret scan's rules, which the public CI runs too" },
  { prefix: ".nvmrc", reason: "the Node version" },
  { prefix: ".easignore", reason: "what the phone builds leave out" },
  { prefix: ".dockerignore", reason: "what the box image build leaves out" },
  { prefix: "biome.json", reason: "the formatter and linter settings" },
  { prefix: "package.json", reason: "the workspace's scripts" },
  { prefix: "pnpm-lock.yaml", reason: "the exact dependency versions" },
  { prefix: "pnpm-workspace.yaml", reason: "the workspace's packages and catalog" },
  { prefix: "tsconfig.base.json", reason: "the TypeScript settings" },
  { prefix: "tsconfig.json", reason: "the TypeScript project list" },
  { prefix: "vitest.config.ts", reason: "the test projects" },
];

export const OSS_DENIED: readonly DeniedRule[] = [
  { prefix: "docs/plan/", reason: "internal plans, launch checks and account details" },
  {
    prefix: "docs/ops/",
    reason: "runbooks for the company's own accounts (Cloudflare, Railway, stores, phone numbers, secrets) and the maintainers' machines",
  },
  { prefix: "docs/agents/", reason: "the maintainers' own Slack agents" },
  { prefix: "docs/lanes.md", reason: "the team's internal way of working: lanes, worktrees on the maintainers' machines, the tracker" },
  { prefix: "docs/OWNERSHIP.md", reason: "who in the team owns which lane" },
  { prefix: "docs/security/home.md", reason: "the threat model and its open security notes, which stay here until they are closed" },
  {
    prefix: "docs/security/threat-model.md",
    reason: "the threat model of a Sylo in the cloud, which lists open gaps: whether it is published, and when, is the owner's decision",
  },
  {
    prefix: "docs/security/computer-use.md",
    reason: "the account of what leaves a linked computer, which lists open gaps: whether it is published, and when, is the owner's decision",
  },
  { prefix: "docs/security/open-notes.md", reason: "the open security notes of the designs, which stay here until the security pass closes them" },
  { prefix: "apps/dash-gate/", reason: "the team's counts dashboard gate, which reaches Metabase on the company's private Railway network" },
  { prefix: "apps/bench/", reason: "the team's benchmark page behind the company's Cloudflare Access" },
  { prefix: "apps/evalgate/", reason: "the Worker that lends the company's model key to its CI's eval runs, for its own workflows' identity alone" },
  { prefix: "apps/review/", reason: "the company's staff page for reports about a person, behind the company's Cloudflare Access, as the bench's page is" },
  { prefix: "apps/signin-lab/", reason: "the fixture site of the bench's sign-in tier (tools/src/bench/), which stays here, on the company's dev environment" },
  { prefix: "apps/site/", reason: "the place of the company's marketing site, which holds only a note that it comes later" },
  { prefix: "apps/hub/host/", reason: "the unit files and installers of the Hub's signer and bot on the company's own signer host" },
  {
    prefix: "apps/hub/SIGNING.md",
    reason: "the custody of the company's Hub keys, its signer host and the runbook for a compromise; the spec and the signer's code say what a head proves",
  },
  {
    prefix: "apps/app/scripts/android-build.",
    reason: "the Android build on the company's build fleet, its source and APK through the company's storage bucket, and its test",
  },
  { prefix: "apps/app/scripts/android-hint.mjs", reason: "the note `pnpm android` prints first, which sends an APK build to the company's build fleet" },
  { prefix: "apps/app/scripts/android-render.mjs", reason: "the Android render job on an emulator worker of the company's build fleet" },
  { prefix: "apps/app/scripts/avatar-motion/", reason: "the avatar's motion check, run as a job on the company's build fleet" },
  { prefix: "apps/app/scripts/bench/", reason: "the app's speed bench and cold-start runs, on the company's build fleet and device pool" },
  { prefix: "apps/app/scripts/call-layout/", reason: "the call screen's layout checks, against the company's device pool and a running web app" },
  { prefix: "apps/app/scripts/chat-stress/", reason: "the chat's stress builds and nightly gates, on the company's build fleet and device pool" },
  { prefix: "apps/app/scripts/history-stress/", reason: "the long history's stress runs, on the company's build fleet and device pool" },
  { prefix: "apps/app/scripts/remote-parity/", reason: "the remote view's parity rig and its nightly job, on the company's build fleet" },
  { prefix: "apps/app/scripts/web-nav/", reason: "the web's tab and history check, run as a job on the company's build fleet" },
  // The extension's real-edge rig goes, and runs on a machine of one's own (run-local.sh); its job on the company's build fleet stays.
  { prefix: "apps/extension/test/real-edge/job.sh", reason: "the real-edge rig's job on a worker of the company's build fleet" },
  { prefix: "apps/extension/test/real-edge/entry.mjs", reason: "the build fleet's entry to the real-edge rig's job (job.sh), which nothing else runs" },
  {
    prefix: "apps/extension/test/real-edge/submit.sh",
    reason: "the submit of the real-edge rig to the company's build fleet, from a maintainer's machine and through its staging checkout",
  },
  {
    prefix: "apps/desktop/src-tauri/macos/profiles/",
    reason: "the provisioning profiles of the company's Developer ID builds, which name its Apple team; a copy without them builds unsigned and ad hoc",
  },
  {
    prefix: "apps/api/src/commercial/",
    reason: "the backend's commercial edition (billing, its sign-in code limits, the counts roll-up), its entry and tests; the open edition stands without it",
  },
  {
    prefix: "apps/api/src/ops/releases-app.test.ts",
    reason: "the backend's test of the release timeline's role, which loads the counts dashboard gate's own module (apps/dash-gate)",
  },
  {
    prefix: "apps/api/src/v1/review-page.test.ts",
    reason: "the backend's test of the staff review page through the page's own modules (apps/review), which stay here",
  },
  {
    prefix: "apps/app/src/core/platform/one-clipboard-writer-scan.test.ts",
    reason: "the scan for clipboard writers, whose exceptions name the bench's and the dashboard gate's pages, which stay here",
  },
  { prefix: "packages/bench/", reason: "the contract of the team's benchmark of the product against others: its prompts, runs and batches" },
  {
    prefix: "packages/cli/src/namespaces/catalog-lanes.test.ts",
    reason: "the test of each namespace's lane against the team's lane table (docs/OWNERSHIP.md)",
  },
  { prefix: "tools/bench/", reason: "the side-by-side benchmark harness, run on a maintainer's machine and accounts" },
  { prefix: "tools/slack-agent/", reason: "the maintainers' own Slack agents" },
  { prefix: "tools/src/slack-agent/", reason: "the maintainers' own Slack agents" },
  { prefix: "tools/store-smoke/", reason: "the app-store reviewer account's smoke run" },
  {
    prefix: "tools/src/bench/",
    reason: "the team's benchmark of the product against others, run on a maintainer's machine and accounts, the lab bridge on their real mail included",
  },
  { prefix: "tools/src/deploy/bench-config.test.ts", reason: "the test of the team's benchmark page's Worker configuration (apps/bench), which stays here" },
  // The deploy tool goes only as far as the CI tools the copy keeps import it (changes.ts, deploys.ts, github.ts).
  { prefix: "tools/src/deploy/main.ts", reason: "the deploy of the company's staging from its workflow" },
  { prefix: "tools/src/deploy/link.", reason: "the deploy's check of the company's link Worker and its downloads, and its test" },
  { prefix: "tools/src/deploy/migrations.", reason: "the deploy's check of the company's Durable Object migrations against what is live, and its test" },
  { prefix: "tools/src/deploy/origins.", reason: "the deploy's check of the company's backend's allowed origins, and its test" },
  { prefix: "tools/src/deploy/production.", reason: "what the company's production deploy refuses before it builds and deploys, and its test" },
  { prefix: "tools/src/deploy/review-config.test.ts", reason: "the test of the staff review page's Worker configuration (apps/review), which stays here" },
  { prefix: "tools/src/dev-env/", reason: "the deploy of a maintainer's own dev environment and lane stacks on the company's accounts" },
  { prefix: "tools/dev-qa/", reason: "the rigs that drive the company's dev environment with its test accounts and a maintainer's devices" },
  {
    prefix: "apps/app/src/core/chats/chats-boundary-dev-runs.test.ts",
    reason: "the test that pins the chats' dev runs (tools/dev-qa/), which stay here, file by file; the boundary itself goes",
  },
  { prefix: "tools/src/rig-lock.test.ts", reason: "the test of the dev environment's rig lock (tools/dev-qa/), which stays here" },
  { prefix: "tools/src/rig-processes.test.ts", reason: "the test of the dev environment's rig processes (tools/dev-qa/), which stays here" },
  { prefix: "tools/src/lane/", reason: "the maintainers' lane worktrees and their shared folders" },
  { prefix: "tools/src/about-sweep/", reason: "the sweep that opens pull requests on the company's repository from its workflow" },
  // Tests that read or name what stays here; where a test's other cases matter to the copy, those stayed in a sibling that goes.
  { prefix: "tools/src/agents-pipeline-rules.test.ts", reason: "the test of the review and merge rules in the team's working rules (AGENTS.md)" },
  { prefix: "tools/src/app-builds-workflow.test.ts", reason: "the test of the app workflow's native, review and store builds (.github/workflows/app.yml)" },
  {
    prefix: "tools/src/app-paths.test.ts",
    reason: "the test that the staging deploy's inputs for the phones' update cover what the app runs, all but the deploy workflow's own (.github/)",
  },
  { prefix: "tools/src/bench-metrics.test.ts", reason: "the test of the side-by-side benchmark harness's metrics (tools/bench/)" },
  {
    prefix: "tools/src/call-staging/vars.test.ts",
    reason: "the test of the company's staging phone line as apps/edge/wrangler.jsonc holds it, numbers included, which the copy writes without them",
  },
  { prefix: "tools/src/ci/batch-head.test.ts", reason: "the test of the checks a batch into main must pass, read from the workflows (.github/)" },
  { prefix: "tools/src/ci/canary-safety.test.ts", reason: "the test that a canary run releases nothing, read from the workflows (.github/)" },
  { prefix: "tools/src/ci/changes.test.ts", reason: "the test of what each CI job checks and builds, read from gate.yml and the bench's paths" },
  { prefix: "tools/src/ci/deploy-workflows.test.ts", reason: "the guards of what reaches staging and production, read from the deploy workflows (.github/)" },
  {
    prefix: "tools/src/ci/frontend-performance.ts",
    reason: "the private merge gate's frontend runner and classifier cover private applications and configuration",
  },
  {
    prefix: "tools/src/ci/frontend-performance.test.ts",
    reason: "the test of the private frontend gate (.github/workflows/gate.yml) and its application paths",
  },
  {
    prefix: "tools/src/ci/app-production-workflow.test.ts",
    reason: "the test of the production phone builds' workflow (.github/workflows/app-production.yml)",
  },
  {
    prefix: "tools/src/ci/extension-production-workflow.test.ts",
    reason: "the test of production's extension release workflow and its call from the deploy (.github/workflows/)",
  },
  {
    prefix: "tools/src/ci/module.test.ts",
    reason: "the test of the release module's build script, which needs this repository's origin branches and image pin",
  },
  { prefix: "tools/src/ci/production-variables.test.ts", reason: "the test of production's variables in the release workflows (.github/)" },
  { prefix: "tools/src/ci/selfhost-image.test.ts", reason: "the test of the server image's test build on this repository's runners (.github/workflows/)" },
  {
    prefix: "tools/src/ci/release-review.ts",
    reason: "what the release review reads under production's environment, from the workflows (.github/) and the Railway project",
  },
  {
    prefix: "tools/src/ci/release-review.test.ts",
    reason: "the test of what runs under production's tokens, read from the workflows (.github/) and the Railway project",
  },
  { prefix: "tools/src/ci/main-red.test.ts", reason: "the test of the red main alarm and its reverts, whose cases are the team's own workflows" },
  { prefix: "tools/src/ci/stages.test.ts", reason: "the test of the pipeline's stage registry against the workflows (.github/)" },
  {
    prefix: "tools/src/ci/tests.test.ts",
    reason: "the test of the gate's test selection, against this repository's workflows, runbooks, bench and Railway project",
  },
  { prefix: "tools/src/ci/toolchain.test.ts", reason: "the test of the CI toolchain against the runner image (tools/ci/runner/) and the workflows (.github/)" },
  { prefix: "tools/src/ci/workflow-matrix.test.ts", reason: "the test of which jobs each trigger starts, read from the workflows (.github/)" },
  { prefix: "tools/src/ci/workflows.test.ts", reason: "the test of the gate's workflows and the runner pools they name (.github/, tools/ci/runner/)" },
  { prefix: "tools/src/deploy/changes.test.ts", reason: "the test of what starts each staging deploy job, read from deploy.yml and the bench's paths" },
  {
    prefix: "tools/src/deployments-left-out.test.ts",
    reason: "the deployment table's copies in the Railway project, the store smoke, the dev tooling and the staff review page, which stay here",
  },
  { prefix: "tools/src/edge-box-config-bench.test.ts", reason: "the bench image's ignore file against the root's .dockerignore (apps/bench/container/)" },
  { prefix: "tools/src/extension-release-zip.test.ts", reason: "the extension store zip's case whose examples include a runbook (docs/ops/)" },
  { prefix: "tools/src/metro-cap-deploy.test.ts", reason: "the Metro cap of the staging web build, read from the deploy workflow (.github/)" },
  { prefix: "tools/src/oss/paths.test.ts", reason: "the copy-out's path lists, checked against this repository's own tree" },
  { prefix: "tools/src/oss/standalone.test.ts", reason: "the guard that the copy this repository writes stands alone, read from this repository's own tree" },
  { prefix: "tools/src/paid-calls-lab.test.ts", reason: "the paid-call check of the bench's agent lab (tools/src/bench/lab/)" },
  { prefix: "tools/src/production-never-runbook.test.ts", reason: "the test that the Cloudflare runbook lists what production never carries (docs/ops/)" },
  { prefix: "tools/src/prepush.test.ts", reason: "the fast gate's tests, whose examples are the runbooks (docs/ops/)" },
  { prefix: "tools/src/prepush-guards-docs.test.ts", reason: "the fast gate's guard selection's case whose example is a runbook (docs/ops/)" },
  { prefix: "tools/src/prepush-tests-docs.test.ts", reason: "the fast gate's test selection's case whose example is a runbook (docs/ops/)" },
  {
    prefix: "tools/src/railway-api.test.ts",
    reason: "the test of the backend's services' start command, pre-deploy step and edition in the company's Railway project (.railway/)",
  },
  { prefix: "tools/src/railway-metabase.test.ts", reason: "the test of the counts dashboard's service in the company's Railway project (.railway/)" },
  { prefix: "tools/src/railway-upload.test.ts", reason: "the test of what the company's own `railway up` of its backend leaves out (.railwayignore)" },
  {
    prefix: "tools/src/recall-forms.eval.test.ts",
    reason: "the eval of recall's other forms of a word, run over the bench's suites (tools/src/bench/suite/), which stay here",
  },
  {
    prefix: "tools/src/recall-forms/",
    reason: "the corpus reader and the frozen old word rule of recall's forms eval (tools/src/recall-forms.eval.test.ts), which nothing else loads",
  },
  { prefix: "tools/src/store-smoke.test.ts", reason: "the test that runs the app-store reviewer smoke's own test (tools/store-smoke/)" },
  { prefix: "tools/src/workspace-hooks.test.ts", reason: "the test of the maintainers' worktree hooks (.workspace/)" },
  { prefix: "tools/src/signin-pilot/", reason: "the sign-in pilot, run in a maintainer's own Sylo on staging" },
  { prefix: "tools/src/vault-real/", reason: "the login suite on a maintainer's real logins" },
  { prefix: "tools/ci/runner/", reason: "the company's own CI runner hosts and how they are installed" },
  // The rest of tools/ci/ goes, as the copy runs, copies or reads it: the Rust gate and what it calls, the secret scan, the toolchain, the module's
  // reproducible build, the desktop release its test runs, CI's timings (pruned) and the data the CI tools it keeps read.
  { prefix: "tools/ci/android-ndk.sh", reason: "the NDK set-up of the company's CI runners" },
  { prefix: "tools/ci/android-sdk.sh", reason: "the JDK and Android SDK set-up of the company's CI runners" },
  { prefix: "tools/ci/attribute.sh", reason: "the attribution of each test failing on dev to the merge that broke it, in the company's pipeline" },
  { prefix: "tools/ci/bisect.sh", reason: "the bisect of a red batch on dev, in the company's pipeline" },
  { prefix: "tools/ci/failing-ids.mjs", reason: "the failing tests' ids the company's pipeline bisects and attributes by" },
  { prefix: "tools/src/ci/attribute.test.ts", reason: "the test of the pipeline's attribution (tools/ci/attribute.sh), which stays here" },
  { prefix: "tools/src/ci/bisect.test.ts", reason: "the test of the pipeline's bisect (tools/ci/bisect.sh), which stays here" },
  { prefix: "tools/ci/handoff.sh", reason: "the hand-off between jobs of the company's workflows through its CI bucket" },
  { prefix: "tools/src/handoff.test.ts", reason: "the test of the hand-off through the CI bucket (tools/ci/handoff.sh), which stays here" },
  { prefix: "tools/ci/health-check.sh", reason: "the company's staging deploy's wait for its Workers' health" },
  { prefix: "tools/ci/hub-mirror.sh", reason: "the sync of the Hub's source to the company's public mirror repository" },
  { prefix: "tools/src/hub-mirror.test.ts", reason: "the test of the sync to the company's Hub mirror (tools/ci/hub-mirror.sh), which stays here" },
  { prefix: "tools/src/hub-signer-install.test.ts", reason: "the test of the installer of the company's Hub signer (apps/hub/host/), which stays here" },
  { prefix: "tools/ci/mac-keychain.sh", reason: "the Developer ID certificate's keychain on the company's Mac runners" },
  {
    prefix: "tools/ci/apple-developer-id-g2-ca.pem",
    reason: "the certificate authority the Mac runners' keychain (tools/ci/mac-keychain.sh) checks the certificate by",
  },
  { prefix: "tools/src/mac-keychain.test.ts", reason: "the test of the Mac runners' keychain (tools/ci/mac-keychain.sh), which stays here" },
  {
    prefix: "tools/src/mac-profile-signature.test.ts",
    reason: "the check of the company's committed Mac provisioning profiles and its Apple team (apps/desktop/src-tauri/macos/profiles/)",
  },
  { prefix: "tools/ci/railway-deploy.sh", reason: "the deploy of the company's backend to its Railway project" },
  {
    prefix: "tools/src/railway-deploy.test.ts",
    reason: "the test of the deploy to the company's Railway project (tools/ci/railway-deploy.sh), which stays here",
  },
  {
    prefix: "tools/src/oss/internal/",
    reason: "the names the copy-out looks for (other products, team members, the company's machines) and the record of who agreed to the contributor agreement",
  },
  {
    prefix: "tools/src/oss/publish.",
    reason: "the push of the copy to its own repository with this repository's deploy key, and its test, which reads the workflow that runs it (.github/)",
  },
  { prefix: "scripts/device-pool.", reason: "the team's pool of Android devices and its hosts" },
  { prefix: "scripts/test_device_pool_tunnel.py", reason: "the test of the device pool's tunnel, which loads scripts/device-pool.py, which stays here" },
  // The live model evals, wherever they lie, and what only they load. Last, so a folder denied above keeps its own reason for the evals in it.
  { suffix: ".live.test.ts", reason: "the live model evals, which call a real model with the company's key and are skipped without one" },
  { suffix: ".live.ts", reason: "the live model evals run by hand, which call a real model with the company's key and refuse to start without one" },
  {
    prefix: "tools/eval/people-memory/driver.mjs",
    reason: "the people-memory eval's browser script, run on the company's staging with throwaway accounts under the build fleet's browser rig",
  },
  {
    prefix: "packages/loop/src/browser-cache-eval.look.ts",
    reason: "the page the browser cache's live eval reads (browser-cache-eval.live.test.ts), which nothing else loads",
  },
  { prefix: "packages/loop/src/map-eval.fixtures.ts", reason: "the cases of the map's live eval (map-eval.live.test.ts), which nothing else loads" },
  {
    prefix: "packages/loop/src/details-eval-boarding-pass.png",
    reason: "the boarding pass the details' live eval shows the model (details-where-eval.live.test.ts), which nothing else reads",
  },
];

// Top-level files and folders left out on purpose (not under any root), listed so the dry run can say why rather than "not a root".
export const OSS_LEFT_OUT: readonly PathRule[] = [
  { prefix: "AGENTS.md", reason: "the team's working rules, naming the tracker, staging accounts and the deploy process; the public copy writes its own" },
  { prefix: "CLAUDE.md", reason: "points at AGENTS.md" },
  {
    prefix: "README.md",
    reason: "the team's setup page, naming AGENTS.md, docs/ops and the lanes; the copy writes its own front page (tools/src/oss/public/README.md)",
  },
  {
    prefix: ".github/",
    reason: "CI on the company's own runner pools, the deploy and store-release workflows and CODEOWNERS; the copy carries its own CI (tools/src/oss/public/)",
  },
  { prefix: ".railway/", reason: "the company's Railway project as code, with its private hostnames" },
  { prefix: ".railwayignore", reason: "what the backend's upload to the company's Railway project leaves out" },
  { prefix: ".workspace/", reason: "the maintainers' worktree tooling" },
  { prefix: ".gitleaksignore", reason: "fingerprints of this repository's history, which the fresh history doesn't carry" },
];

export type PathVerdict = { readonly included: true; readonly reason: string } | { readonly included: false; readonly reason: string };

// A folder, or a prefix ending in "." such as "scripts/device-pool.", matches every path it starts; any other names one file exactly. A suffix
// matches every path it ends, in any folder.
export function matchesRule(path: string, rule: DeniedRule): boolean {
  if ("suffix" in rule) {
    return path.endsWith(rule.suffix);
  }
  return rule.prefix.endsWith("/") || rule.prefix.endsWith(".") ? path.startsWith(rule.prefix) : path === rule.prefix;
}

export function classifyPath(path: string): PathVerdict {
  const denied = OSS_DENIED.find((rule) => matchesRule(path, rule));
  if (denied !== undefined) {
    return { included: false, reason: denied.reason };
  }
  const root = OSS_ROOTS.find((rule) => matchesRule(path, rule));
  if (root !== undefined) {
    return { included: true, reason: root.reason };
  }
  const leftOut = OSS_LEFT_OUT.find((rule) => matchesRule(path, rule));
  return { included: false, reason: leftOut?.reason ?? "not under a public root" };
}
