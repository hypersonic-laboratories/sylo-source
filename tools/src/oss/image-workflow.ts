// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the workflow's own text, whose GitHub Actions expressions look like template strings.
// What the public repository's image workflow (tools/src/oss/public/image.yml) must hold to, read from its text: what may start it, which job may
// store an image and with what, and what reaches that job. public.test.ts runs it on the file and on breakages of it; the copy carries both.
import { asList, asObj, asStr, jobsOf, parseYaml, triggersOf, type Yaml } from "../ci/stages.ts";

/** The one job that writes to the registry, and the one that builds and tries what it stores. */
export const STORE_JOB = "store";
export const BUILD_JOB = "build";

/** The store job's condition, exactly: a pushed version tag, never a run by hand, a branch or anything a pull request starts. */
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

/** Whether a cache step's key is this run's own: the run's id first, so no other run's entry answers to it. */
const ownKey = (step: Record<string, Yaml> | undefined): boolean => asStr(asObj(step?.with).key)?.startsWith("image-${{ github.run_id }}-") === true;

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
  if (job["runs-on"] !== "ubuntu-latest") {
    problems.push(`${id} runs on ${shown(job["runs-on"])}, not GitHub's ubuntu-latest`);
  }
  if (job.environment !== undefined) {
    problems.push(`${id} enters an environment`);
  }
  return problems;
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

/** What the store job pushes: the archive of this run's build alone, checked against its digest and the tried image's id before anything is pushed. */
function storeImageProblems(steps: readonly Record<string, Yaml>[]): string[] {
  const problems: string[] = [];
  const restore = steps.find((step) => asStr(step.uses)?.startsWith("actions/cache/restore@"));
  if (asObj(restore?.with)["fail-on-cache-miss"] !== true || !ownKey(restore)) {
    problems.push(`${STORE_JOB} takes the image from no hand-off of this run's own, or goes on without one`);
  }
  const loaded = steps.findIndex((step) => /sha256sum --check --strict/.test(runOf(step)) && /docker load/.test(runOf(step)));
  const pushed = steps.findIndex((step) => /docker push/.test(runOf(step)));
  if (loaded === -1 || pushed === -1 || loaded > pushed) {
    problems.push(`${STORE_JOB} pushes an image it didn't first check against the archive's digest`);
  }
  const load = runOf(steps.find((step) => /docker load/.test(runOf(step))) ?? {});
  if (!before(load, "docker image inspect --format '{{.Id}}' sylo-server:candidate", '!= "${IMAGE}"')) {
    problems.push(`${STORE_JOB} pushes an image it didn't first check against the id of the image the build job tried`);
  }
  if (!before(runOf(steps[0] ?? {}), `\${RELEASE} =~ ${RELEASE}`, "exit 1")) {
    problems.push(`${STORE_JOB} takes the build job's release without reading it as a release (${RELEASE})`);
  }
  return problems;
}

/** The `case` arm for every other answer, ending the step: `*)`, then its lines, `exit 1` among them, up to its `;;`. */
const OTHER_ANSWER_STOPS = /\n\s*\*\)\n(?:(?!\s*;;)[^\n]*\n)*?\s*exit 1\n\s*;;/;

/** A step's command with its continued lines joined, as the shell reads it. */
const joined = (step: Record<string, Yaml>): string => runOf(step).replace(/\\\n\s*/g, " ");

/** The label of the `case` arm a line of a command sits in: the nearest line above it that ends a pattern with `)`. */
function armOf(text: string, line: string): string | undefined {
  const lines = text.split("\n");
  const at = lines.findIndex((each) => each.includes(line));
  return lines
    .slice(0, Math.max(at, 0))
    .reverse()
    .map((each) => each.trim())
    .find((each) => /^[^\s()]+(?: \| [^\s()]+)*\)$/.test(each));
}

/**
 * What the push step holds to: whether the version is stored asked with a token for pull and push, the push only for a 404 and any other answer
 * stopping it, a version holding another image refused, and the registry's copy judged against the tried image after the push.
 */
function storePushProblems(steps: readonly Record<string, Yaml>[]): string[] {
  const push = joined(steps.find((step) => /docker push/.test(runOf(step))) ?? {});
  const problems: string[] = [];
  if (!before(push, 'scope="repository:${repository}:pull,push"', "docker push") || armOf(push, "docker push") !== "404)" || !OTHER_ANSWER_STOPS.test(push)) {
    problems.push(`${STORE_JOB} pushes on an answer other than a 404 to a token for pull and push, which alone says the version isn't stored`);
  }
  if (!before(push, 'if ! tried "${name}:${RELEASE}"; then', "docker push") || armOf(push, 'if ! tried "${name}:${RELEASE}"; then') !== "200)") {
    problems.push(`${STORE_JOB} pushes a version without first refusing one the registry holds as another image`);
  }
  if (!before(push.slice(push.indexOf("docker push")), '|| ! tried "${name}:${RELEASE}"; then')) {
    problems.push(`${STORE_JOB} doesn't judge the registry's copy against the tried image after the push`);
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

function buildProblems(steps: readonly Record<string, Yaml>[]): string[] {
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
  const handing = steps.filter((step) => /docker save/.test(runOf(step)) || asStr(step.uses)?.startsWith("actions/cache/save@"));
  if (handing.some((step) => asStr(step.if) !== "github.event_name == 'push'")) {
    problems.push(`${BUILD_JOB} hands on an image for a run by hand, which stores nothing`);
  }
  if (!ownKey(steps.find((step) => asStr(step.uses)?.startsWith("actions/cache/save@")))) {
    problems.push(`${BUILD_JOB} hands the image on under a key that isn't this run's own`);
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
    ...storeJobProblems(asObj(jobs[STORE_JOB])),
    ...storeStepProblems(store),
    ...storeImageProblems(store),
    ...storePushProblems(store),
    ...latestProblems(asObj(jobs[STORE_JOB]), store),
    ...loginProblems(store),
    ...buildProblems(stepsOf(BUILD_JOB)),
    ...Object.keys(jobs).flatMap(stepsOf).flatMap(stepProblems),
    ...(/\b(?:secrets|vars)\.|self-hosted|cache-from|cache-to|type=gha/.test(text)
      ? ["names a secret, a variable, a runner of ours or a shared build cache"]
      : []),
    ...(/curl[^\n]*(?:--user |\s-u |--header "Authorization|-H "Authorization)/.test(text)
      ? ["puts a token on curl's command line, where the runner's other processes can read it: it goes on curl's input"]
      : []),
  ];
}
