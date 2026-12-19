// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the workflow's own text, whose GitHub Actions expressions look like template strings.
// What the public repository's image workflow (tools/src/oss/public/image.yml) must hold to, read from its text: what may start it, which job may
// store an image and with what, and what reaches that job. public.test.ts runs it on the file and on breakages of it; the copy carries both.
import { asList, asObj, asStr, jobsOf, parseYaml, triggersOf, type Yaml } from "../ci/stages.ts";

/** The one job that writes to the registry, and the one that builds and tries what it stores. */
export const STORE_JOB = "store";
export const BUILD_JOB = "build";

/**
 * The build job's rows, one for each architecture the version's one image holds, each on a GitHub-hosted runner of that architecture: nothing is
 * emulated. They and the store job run on one named Ubuntu release, never ubuntu-latest, and move together: Docker's image store, which can differ
 * between releases' Docker, decides what an image's id is, and the store job compares the id a row tried with the one its archive loads as.
 */
export const RUNNERS: Readonly<Record<string, string>> = { amd64: "ubuntu-26.04", arm64: "ubuntu-26.04-arm" };
const ARCHES = Object.keys(RUNNERS);

/** The store job's runner, the build rows' release; and the build job's, each row's own. */
export const STORE_RUNNER = "ubuntu-26.04";
const ROW_RUNNER = "${{ matrix.runner }}";

/** A GitHub-hosted runner by a named Ubuntu release, x64 or arm64: its release, then `-arm` for arm64. */
const NAMED_RELEASE = /^(ubuntu-\d{2}\.\d{2})(?:-arm)?$/;

/** The hand-off of one architecture's archive: this run's own key (the run's id first, so no other run's entry answers to it) and its path. */
const KEY_PREFIX = "image-${{ github.run_id }}-${{ github.sha }}-";
const handOff = (arch: string): { readonly path: string; readonly key: string } => ({ path: `.image/sylo-server-${arch}.tar`, key: `${KEY_PREFIX}${arch}` });

/**
 * The store job's condition, exactly: a pushed version tag, never a run by hand, a branch or anything a pull request starts. It names no status
 * function, so GitHub's implied success() skips the store job when any row of the build job failed: a version is stored for both or for neither.
 */
export const STORE_IF = "github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')";

/** The tags that start it: v and a digit, as a release's version is v and its release tag's name after the prefix. */
export const VERSION_TAGS = ["v[0-9]*"];

/** A version tag's ref as the build job reads its release from it, and the release as the store job reads it again: a digit first. */
export const RELEASE_REF = "^refs/tags/v([0-9][0-9A-Za-z._-]{0,62})$";
export const RELEASE = "^[0-9][0-9A-Za-z._-]{0,62}$";

/** The condition that keeps the provenance to a public repository: an event that carries no word of it skips the step too. */
export const PUBLIC_ONLY = "toJSON(github.event.repository.private) == 'false'";

const PERMISSIONS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  [BUILD_JOB]: { contents: "read" },
  [STORE_JOB]: { packages: "write", "id-token": "write", attestations: "write" },
};

/** The actions the store job may run: the hand-off's restore and the provenance's attestation, nothing that reads the repository. */
const STORE_ACTIONS = ["actions/cache/restore", "actions/attest"];

const PINNED = /^[\w-]+\/[\w./-]+@[0-9a-f]{40}$/;

/** A command line that runs the repository's code or a package: a package manager, Node, a script of the tree, or a path into it. */
const REPOSITORY_CODE = /\b(?:pnpm|npm|npx|node|make)\b|\b(?:bash|sh) \S+\.sh\b|\.\/|\bapps\/|\btools\//;

const same = (a: Yaml | undefined, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b);

/** A value as a problem shows it, `null` for none. */
const shown = (value: unknown): string => (value === undefined ? "null" : JSON.stringify(value));

/** The command a step runs, empty for an action. */
const runOf = (step: Record<string, Yaml>): string => asStr(step.run) ?? "";

/** A build job's output for one architecture, as the store job reads it. */
const output = (kind: "archive" | "image", arch: string): string => `\${{ needs.${BUILD_JOB}.outputs.${kind}_${arch} }}`;

function triggerProblems(workflow: Record<string, Yaml>): string[] {
  const triggers = triggersOf(workflow);
  const problems = Object.keys(triggers)
    .filter((event) => event !== "push" && event !== "workflow_dispatch")
    .map((event) => `starts on ${event}: only a pushed version tag and a run by hand start it`);
  if (!same(triggers.push, { tags: VERSION_TAGS })) {
    problems.push(`starts on a push of ${shown(triggers.push)}: only of a tag v and a digit`);
  }
  if (!("workflow_dispatch" in triggers) || Object.keys(asObj(triggers.workflow_dispatch)).length > 0) {
    problems.push("has no run by hand with no inputs, its dry run");
  }
  return problems;
}

function jobProblems(id: string, job: Record<string, Yaml>): string[] {
  const problems: string[] = [];
  const wanted = PERMISSIONS[id];
  if (wanted === undefined) {
    problems.push(`has a job ${id}: only ${BUILD_JOB} and ${STORE_JOB}`);
  } else if (!same(job.permissions, wanted)) {
    problems.push(`${id} has the permissions ${shown(job.permissions)}, not ${JSON.stringify(wanted)}`);
  }
  if (id === BUILD_JOB ? job["runs-on"] !== ROW_RUNNER : job["runs-on"] !== STORE_RUNNER) {
    problems.push(`${id} runs on ${shown(job["runs-on"])}, not ${id === BUILD_JOB ? `its row's runner (${ROW_RUNNER})` : `GitHub's ${STORE_RUNNER}`}`);
  }
  if (job.environment !== undefined) {
    problems.push(`${id} enters an environment`);
  }
  return problems;
}

/** The build job's rows: one for each architecture, on a runner of it, and nothing else. */
function matrixProblems(job: Record<string, Yaml>): string[] {
  const matrix = asObj(job.strategy).matrix;
  const rows = Object.entries(RUNNERS).map(([arch, runner]) => ({ arch, runner }));
  return same(matrix, { include: rows })
    ? []
    : [`${BUILD_JOB} has the rows ${shown(matrix)}, not one for each of ${ARCHES.join(" and ")}, each on a runner of its own architecture`];
}

/** Every runner the workflow names, the store job's and each row's: a named Ubuntu release on GitHub's hosted runners, the same release for all. */
function runnerProblems(jobs: Record<string, Record<string, Yaml>>): string[] {
  const rows = asList(asObj(asObj(jobs[BUILD_JOB]?.strategy).matrix).include).map((row) => asObj(row).runner);
  const labels = [asObj(jobs[STORE_JOB])["runs-on"], ...rows];
  const named = labels.map((label) => (typeof label === "string" ? label.match(NAMED_RELEASE)?.[1] : undefined));
  const releases = [...new Set(named.filter((release) => release !== undefined))].sort();
  return [
    ...labels
      .filter((_, at) => named[at] === undefined)
      .map((label) => `runs a job on ${shown(label)}: GitHub's hosted runners by a named Ubuntu release alone, never ubuntu-latest or a runner of ours`),
    ...(releases.length > 1
      ? [`runs its jobs on more than one Ubuntu release (${releases.join(", ")}): the rows and the store job move together, as the ids they compare do`]
      : []),
  ];
}

/** A job or a step that goes on past its failure: a row whose build or trials failed would count as passed, and its version be stored. */
function failureProblems(jobs: Record<string, Record<string, Yaml>>): string[] {
  const going = Object.entries(jobs).flatMap(([id, job]) => [
    ...(job["continue-on-error"] === undefined ? [] : [id]),
    ...asList(job.steps)
      .map(asObj)
      .filter((step) => step["continue-on-error"] !== undefined)
      .map((step) => `${id}'s step ${asStr(step.name) ?? asStr(step.uses) ?? "unnamed"}`),
  ]);
  return going.map((what) => `${what} goes on past a failure (continue-on-error): a version is stored only when every row and every check passed`);
}

function storeJobProblems(job: Record<string, Yaml>): string[] {
  const problems: string[] = [];
  if (asStr(job.if) !== STORE_IF) {
    problems.push(`${STORE_JOB} runs ${job.if === undefined ? "always" : `if ${asStr(job.if)}`}, not only for a pushed version tag`);
  }
  if (!asList(job.needs).includes(BUILD_JOB) && asStr(job.needs) !== BUILD_JOB) {
    problems.push(`${STORE_JOB} doesn't wait for ${BUILD_JOB}, which tries what it stores`);
  }
  return problems;
}

/** What the store job runs: no action but the hand-off's restore and the attestation, and no command that runs the repository's code. */
function storeStepProblems(steps: readonly Record<string, Yaml>[]): string[] {
  return steps.flatMap((step) => {
    const uses = asStr(step.uses)?.split("@")[0];
    const line = runOf(step)
      .split("\n")
      .find((each) => REPOSITORY_CODE.test(each));
    return [
      ...(uses !== undefined && !STORE_ACTIONS.includes(uses)
        ? [`${STORE_JOB} runs ${uses}: it checks nothing out and runs only ${STORE_ACTIONS.join(" and ")}`]
        : []),
      ...(line === undefined ? [] : [`${STORE_JOB} runs the repository's code or a package: ${line.trim()}`]),
    ];
  });
}

/** Whether `first` stands in `text`, and before `then` when that is given. */
function before(text: string, first: string, then?: string): boolean {
  const at = text.indexOf(first);
  return at >= 0 && (then === undefined || at < text.indexOf(then));
}

/** Whether `first` stands in `text` with `then` somewhere after it. */
const followedBy = (text: string, first: string, then: string): boolean => text.includes(first) && text.indexOf(then, text.indexOf(first)) > -1;

/** Whether a step reads each architecture's archive digest and image id from the build job's outputs of that architecture, under one name each. */
function readsEachArch(step: Record<string, Yaml> | undefined, call: string): boolean {
  const env = asObj(step?.env);
  const run = runOf(step ?? {});
  return ARCHES.every((arch) => {
    const upper = arch.toUpperCase();
    const named = env[`ARCHIVE_${upper}`] === output("archive", arch) && env[`IMAGE_${upper}`] === output("image", arch);
    return named && run.includes(`\n${call} ${arch} "\${ARCHIVE_${upper}}" "\${IMAGE_${upper}}"`);
  });
}

/**
 * What the store job pushes: each architecture's archive of this run's build alone, read as words first, then checked against its digest and its
 * tried image's id before anything is pushed. A row that named nothing stops the job before anything is loaded or pushed for the other.
 */
function storeImageProblems(steps: readonly Record<string, Yaml>[]): string[] {
  const problems: string[] = [];
  const restores = steps.filter((step) => asStr(step.uses)?.startsWith("actions/cache/restore@")).map((step) => asObj(step.with));
  const handed = ARCHES.map(handOff).every(({ path, key }) =>
    restores.some((options) => options.path === path && options.key === key && options["fail-on-cache-miss"] === true),
  );
  if (!handed || restores.length !== ARCHES.length) {
    problems.push(`${STORE_JOB} takes an architecture's image from no hand-off of this run's own, or goes on without one`);
  }
  const said = runOf(steps[0] ?? {});
  if (!before(said, `\${RELEASE} =~ ${RELEASE}`, "exit 1")) {
    problems.push(`${STORE_JOB} takes the build job's release without reading it as a release (${RELEASE})`);
  }
  const words = followedBy(said, "$2 =~ ^[0-9a-f]{64}$ || ! $3 =~ ^sha256:[0-9a-f]{64}$", "exit 1");
  if (!words || !readsEachArch(steps[0], "said")) {
    problems.push(`${STORE_JOB} goes on without first reading each architecture's archive digest and image id as words`);
  }
  const loadAt = steps.findIndex((step) => /docker load/.test(runOf(step)));
  const load = runOf(steps[loadAt] ?? {});
  const pushed = steps.findIndex((step) => /docker push/.test(runOf(step)));
  if (loadAt === -1 || pushed === -1 || loadAt > pushed || !before(load, "| sha256sum --check --strict", "docker load")) {
    problems.push(`${STORE_JOB} pushes an image it didn't first check against the archive's digest`);
  }
  if (!before(load, "docker image inspect --format '{{.Id}}' sylo-server:candidate", '!= "${image}"')) {
    problems.push(`${STORE_JOB} pushes an image it didn't first check against the id of the image the build job tried`);
  }
  if (!readsEachArch(steps[loadAt], "load")) {
    problems.push(`${STORE_JOB} doesn't load and check each architecture's archive by what that architecture's build named`);
  }
  return problems;
}

/** The `case` arm for every other answer, ending the step: `*)`, then its lines, `exit 1` among them, up to its `;;`. */
const OTHER_ANSWER_STOPS = /\n\s*\*\)\n(?:(?!\s*;;)[^\n]*\n)*?\s*exit 1\n\s*;;/;

/** A step's command with its continued lines joined, as the shell reads it. */
const joined = (step: Record<string, Yaml>): string => runOf(step).replace(/\\\n\s*/g, " ");

/** The labels of the `case` arms each line of a command holding `line` sits in: the nearest line above it that ends a pattern with `)`. */
function armsOf(text: string, line: string): (string | undefined)[] {
  const lines = text.split("\n");
  return lines.flatMap((each, at) =>
    each.includes(line)
      ? [
          lines
            .slice(0, at)
            .reverse()
            .map((above) => above.trim())
            .find((above) => /^[^\s()]+(?: \| [^\s()]+)*\)$/.test(above)),
        ]
      : [],
  );
}

/** Whether every line holding `line` (one at least) sits in the arm `arm`. */
const onlyIn = (text: string, line: string, arm: string): boolean => {
  const arms = armsOf(text, line);
  return arms.length > 0 && arms.every((each) => each === arm);
};

/** The list the store job makes under the version, from the two architectures' names alone. */
const LIST = `docker buildx imagetools create --tag "\${name}:\${RELEASE}" ${ARCHES.map((arch) => `"\${name}:${arch}-\${RELEASE}"`).join(" ")}`;

/**
 * What the push step holds to: whether a name is stored asked with a token for pull and push, a push only for a 404 and any other answer stopping it,
 * an architecture's name or a version holding another image refused, the version's list made only from the two names judged, and that list judged
 * against the tried images after it is made: exactly Linux on each architecture, each the image its row tried.
 */
function storePushProblems(steps: readonly Record<string, Yaml>[]): string[] {
  const step = steps.find((each) => /docker push/.test(runOf(each))) ?? {};
  const push = joined(step);
  const problems: string[] = [];
  const answers = [...push.matchAll(/\bcase \$\{status\} in\n([\s\S]*?)\n\s*esac\b/g)].map((match) => match[1] ?? "");
  const stops = answers.length > 0 && answers.every((arms) => OTHER_ANSWER_STOPS.test(arms));
  const only404 = onlyIn(push, "docker push", "404)") && ARCHES.every((arch) => onlyIn(push, `put ${arch}`, "404)"));
  if (!before(push, 'scope="repository:${repository}:pull,push"', "docker push") || !only404 || !stops) {
    problems.push(`${STORE_JOB} pushes on an answer other than a 404 to a token for pull and push, which alone says a name isn't stored`);
  }
  if (!onlyIn(push, "if ! whole; then", "200)")) {
    problems.push(`${STORE_JOB} pushes a version without first refusing one the registry holds as another image`);
  }
  // biome-ignore lint/security/noSecrets: the workflow's own command, which only looks random to the check.
  if (!followedBy(push, 'docker push "${part}"', 'if ! tried "${part}" "${image[${arch}]}"; then')) {
    problems.push(`${STORE_JOB} pushes an architecture's image without refusing a name the registry holds as another image`);
  }
  const made = ARCHES.every((arch) => before(push, `put ${arch}\n`, LIST));
  if (!onlyIn(push, LIST, "404)") || !made || push.split("imagetools create").length !== 2) {
    problems.push(`${STORE_JOB} makes the version's list from anything but the two architectures' names it judged, or for a version already stored`);
  }
  const images = `declare -A image=(${ARCHES.map((arch) => `[${arch}]="\${IMAGE_${arch.toUpperCase()}}"`).join(" ")})`;
  const named = ARCHES.every((arch) => asObj(step.env)[`IMAGE_${arch.toUpperCase()}`] === output("image", arch));
  const whole =
    before(push, images) &&
    named &&
    before(push, `[[ \${platforms} == "${ARCHES.map((arch) => `linux/${arch}`).join(" ")}" ]] || return 1`) &&
    before(push, `for arch in ${ARCHES.join(" ")}; do`) &&
    // biome-ignore lint/security/noSecrets: the workflow's own command, which only looks random to the check.
    before(push, 'tried "${name}:${arch}-${RELEASE}" "${image[${arch}]}" || return 1') &&
    before(push, '[[ ${entry} =~ ^sha256:[0-9a-f]{64}$ && ${entry} == "$(image_for "${name}:${arch}-${RELEASE}" "${arch}")" ]] || return 1');
  if (!whole) {
    problems.push(`${STORE_JOB} judges the version's list by less than exactly Linux on ${ARCHES.join(" and ")}, each the image its row tried`);
  }
  // After the last answer's `case`, where the list was made or found, and before the step names its digest.
  if (!before(push.slice(push.lastIndexOf("esac")), "|| ! whole; then", 'echo "digest=${digest}"')) {
    problems.push(`${STORE_JOB} doesn't judge the registry's list against the tried images after making it`);
  }
  return problems;
}

/** What moves latest: one step, after comparing the version with every version stored, in one store at a time across tags. */
function latestProblems(job: Record<string, Yaml>, steps: readonly Record<string, Yaml>[]): string[] {
  const problems: string[] = [];
  const moving = steps.filter((step) => runOf(step).includes(":latest"));
  const move = joined(moving[0] ?? {});
  const compared = before(move, "sort -V", "--tag") && before(move, 'if [[ ${newest} != "${RELEASE}" ]]; then', "--tag");
  if (moving.length !== 1 || !compared) {
    problems.push(`${STORE_JOB} moves latest without first comparing the version with every version stored`);
  }
  // biome-ignore lint/security/noSecrets: the workflow's own command, which only looks random to the check.
  if (!before(move, "grep -E '^[0-9][0-9A-Za-z._-]{0,62}$' <<<\"${tags}\"", "sort -V")) {
    problems.push(`${STORE_JOB} compares the release with tags that aren't versions (a version starts with a digit)`);
  }
  const paged = before(move, "if ((page > 20)); then", "--tag") && before(move, "[[ -n ${next} ]] || break", "sort -V");
  const lines = move.split("\n").filter((line) => line.includes("curl "));
  if (!paged || lines.length === 0 || lines.some((line) => !line.includes("--fail"))) {
    problems.push(`${STORE_JOB} could decide latest on part of the registry's list: every page followed, a bounded number, each ask failing on an error`);
  }
  const concurrency = asObj(job.concurrency);
  if (!/^[\w-]+$/.test(asStr(concurrency.group) ?? "") || concurrency["cancel-in-progress"] !== false) {
    problems.push(`${STORE_JOB} stores beside another tag's store, or cuts one off, so latest could be moved back`);
  }
  return problems;
}

/** The registry's login: before the push, kept for the provenance, which reads it from Docker's config, and signed out by the last step alone. */
function loginProblems(steps: readonly Record<string, Yaml>[]): string[] {
  const problems: string[] = [];
  const login = steps.findIndex((step) => runOf(step).includes("docker login ghcr.io"));
  const pushed = steps.findIndex((step) => /docker push/.test(runOf(step)));
  const attest = steps.findIndex((step) => asStr(step.uses)?.startsWith("actions/attest@"));
  const logouts = steps.flatMap((step, at) => (runOf(step).includes("docker logout") ? [at] : []));
  const last = steps.at(-1) ?? {};
  if (login === -1 || login > pushed) {
    problems.push(`${STORE_JOB} pushes before it signs in`);
  }
  const outLast = logouts.length === 1 && logouts[0] === steps.length - 1 && asStr(last.if) === "always()";
  if (!outLast || (attest !== -1 && attest > (logouts[0] ?? -1))) {
    problems.push(`${STORE_JOB} signs out anywhere but its last step, which runs whatever happened, after the provenance that needs the login`);
  }
  if (attest !== -1 && asStr(steps[attest]?.if) !== PUBLIC_ONLY) {
    problems.push(`${STORE_JOB} attests whatever the repository's visibility, which GitHub refuses on a private one below Enterprise Cloud`);
  }
  return problems;
}

/** The build job's outputs: the release, and each architecture's archive digest and image id under that architecture's name. */
const BUILD_OUTPUTS = {
  release: "${{ steps.release.outputs.release }}",
  ...Object.fromEntries(ARCHES.flatMap((arch) => ["archive", "image"].map((kind) => [`${kind}_${arch}`, `\${{ steps.saved.outputs.${kind}_${arch} }}`]))),
};

/** The command the build job checks its row's image with: Docker builds for the machine it runs on, so this names the runner's architecture. */
const ROW_ARCH = `built="$(docker image inspect --format '{{.Os}}/{{.Architecture}}' sylo-server:candidate)"\nif [[ \${built} != "linux/\${ARCH}" ]]; then`;

function buildProblems(job: Record<string, Yaml>, steps: readonly Record<string, Yaml>[]): string[] {
  const problems: string[] = [];
  if (!steps.some((step) => runOf(step).includes(RELEASE_REF))) {
    problems.push(`${BUILD_JOB} takes a release from a tag that isn't v and a digit (${RELEASE_REF})`);
  }
  const installs = steps.filter((step) => runOf(step).includes("pnpm install"));
  if (installs.length === 0 || installs.some((step) => !runOf(step).includes("--frozen-lockfile") || !runOf(step).includes("--ignore-scripts"))) {
    problems.push(`${BUILD_JOB} installs other than exactly from the lockfile with no install script`);
  }
  const tried = steps.findIndex((step) => /apps\/selfhost\/check-image\.sh /.test(runOf(step)));
  const saved = steps.findIndex((step) => /docker save/.test(runOf(step)));
  if (tried === -1 || saved === -1 || saved < tried) {
    problems.push(`${BUILD_JOB} hands on an image the trials haven't tried`);
  }
  const checked = steps.findIndex((step) => runOf(step).includes(ROW_ARCH) && asObj(step.env).ARCH === "${{ matrix.arch }}");
  if (checked === -1 || checked < tried || checked > saved || !followedBy(runOf(steps[checked] ?? {}), ROW_ARCH, "exit 1")) {
    problems.push(`${BUILD_JOB} hands on an image it didn't check is of its row's architecture`);
  }
  const handing = steps.filter((step) => /docker save/.test(runOf(step)) || asStr(step.uses)?.startsWith("actions/cache/save@"));
  if (handing.some((step) => asStr(step.if) !== "github.event_name == 'push'")) {
    problems.push(`${BUILD_JOB} hands on an image for a run by hand, which stores nothing`);
  }
  const save = steps.filter((step) => asStr(step.uses)?.startsWith("actions/cache/save@")).map((step) => asObj(step.with));
  const row = handOff("${{ matrix.arch }}");
  if (save.length !== 1 || save[0]?.path !== row.path || save[0]?.key !== row.key) {
    problems.push(`${BUILD_JOB} hands the image on under a key or path that isn't this run's own and its row's architecture's`);
  }
  const named = runOf(steps[saved] ?? {});
  const byArch = asObj(steps[saved]?.env).ARCH === "${{ matrix.arch }}" && named.includes('echo "archive_${ARCH}=') && named.includes('echo "image_${ARCH}=');
  if (!same(job.outputs, BUILD_OUTPUTS) || !byArch) {
    problems.push(`${BUILD_JOB} names an image's outputs other than by its row's architecture, so one row's could replace the other's`);
  }
  return problems;
}

/** One step's own problems: an action not pinned by its commit, a checkout token kept, setup-node's cache, an expression inside a command. */
function stepProblems(step: Record<string, Yaml>): string[] {
  const uses = asStr(step.uses) ?? "";
  const options = asObj(step.with);
  return [
    ...(uses !== "" && !PINNED.test(uses) ? [`takes ${uses}, not pinned by its full commit`] : []),
    ...(uses.startsWith("actions/checkout@") && options["persist-credentials"] !== false ? ["keeps the checkout's token in the work tree"] : []),
    ...(uses.startsWith("actions/setup-node@") && options["package-manager-cache"] !== false
      ? ["takes setup-node's package cache, which a pull request's run of another workflow could have written"]
      : []),
    ...(runOf(step).includes("${{") ? [`expands an expression inside a command (${asStr(step.name) ?? "a step"}): values go through the environment`] : []),
  ];
}

/** Every way the workflow's text strays from what it must hold to, each said once; none, for a workflow that holds. */
export function imageWorkflowProblems(text: string): string[] {
  const workflow = asObj(parseYaml(text));
  const jobs = jobsOf(workflow);
  const stepsOf = (id: string) => asList(asObj(jobs[id]).steps).map(asObj);
  const store = stepsOf(STORE_JOB);
  return [
    ...triggerProblems(workflow),
    ...(workflow.permissions === "{}" ? [] : [`grants ${shown(workflow.permissions)} to every job: the workflow grants nothing, each job its own`]),
    ...(asObj(workflow.concurrency)["cancel-in-progress"] === false
      ? []
      : ["cuts a run off for a newer one: a store stopped half-way leaves its version half done"]),
    ...Object.entries(jobs).flatMap(([id, job]) => jobProblems(id, job)),
    ...matrixProblems(asObj(jobs[BUILD_JOB])),
    ...runnerProblems(jobs),
    ...failureProblems(jobs),
    ...storeJobProblems(asObj(jobs[STORE_JOB])),
    ...storeStepProblems(store),
    ...storeImageProblems(store),
    ...storePushProblems(store),
    ...latestProblems(asObj(jobs[STORE_JOB]), store),
    ...loginProblems(store),
    ...buildProblems(asObj(jobs[BUILD_JOB]), stepsOf(BUILD_JOB)),
    ...Object.keys(jobs).flatMap(stepsOf).flatMap(stepProblems),
    ...(/\b(?:secrets|vars)\.|self-hosted|cache-from|cache-to|type=gha/.test(text)
      ? ["names a secret, a variable, a runner of ours or a shared build cache"]
      : []),
    ...(/curl[^\n]*(?:--user |\s-u |--header "Authorization|-H "Authorization)/.test(text)
      ? ["puts a token on curl's command line, where the runner's other processes can read it: it goes on curl's input"]
      : []),
  ];
}
