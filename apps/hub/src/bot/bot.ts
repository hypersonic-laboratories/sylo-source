// The Hub bot's one pass (`tick`): look at the open pull requests of the public repository as data, check each new head, say what came of it, merge the clean ones at exactly the
// audited head, leave the sensitive ones to a maintainer, and, once a version is on `main`, commit its report beside it and tell the signer. The signer, not this bot, decides
// what is published (apps/hub/src/signer/publish.ts): a bot that is wrong or hostile can only comment, label, merge and commit to the public repository.

import { baseKeyOf, type Deps, type Examined, examine } from "./examine.ts";
import { GithubError, type PullInfo } from "./github.ts";
import type { Event } from "./log.ts";
import { classify, type InScope, type Scope } from "./scope.ts";
import { readEntryFolder } from "./source.ts";
import type { PrRecord, Status, Store } from "./state.ts";

export const MARKER = "<!-- hub-bot -->";
export const LABELS = { outOfScope: "out-of-scope", changes: "changes-needed", maintainer: "needs-maintainer", queued: "queued" } as const;
const MANAGED: readonly string[] = Object.values(LABELS);
const COMMENT_CAP = 60_000;
const MINUTE = 60_000;
/** Attempts at one head that end in an error before it is left alone until a new commit. */
const MAX_ATTEMPTS = 5;
const backoff = (attempts: number): number => Math.min(5 * MINUTE * 2 ** Math.max(0, attempts - 1), 60 * MINUTE);
const RETRIED: readonly Status[] = ["queued", "stale", "error", "capped"];

export interface Limits {
  /** Open pull requests of one author that are looked at; the rest wait with a comment. */
  readonly openPerOwner: number;
  /** Heads examined in one pass, so a burst is worked off over several. */
  readonly perTick: number;
}

export const DEFAULT_LIMITS: Limits = { openPerOwner: 5, perTick: 5 };

export interface BotDeps extends Deps {
  readonly repository: string;
  readonly store: Store;
  /** Tells the signer `community main moved`; never throws. */
  readonly ping: () => Promise<void>;
  readonly log: (event: Event) => void;
  readonly limits?: Limits;
}

const say = (lines: readonly string[]): string => lines.join("\n");

function cap(body: string): string {
  return body.length <= COMMENT_CAP ? body : `${body.slice(0, COMMENT_CAP)}\n\n(the rest is in the report once it is merged)`;
}

export function createBot(deps: BotDeps): { tick(): Promise<void> } {
  const { gh, store, log } = deps;
  const limits = deps.limits ?? DEFAULT_LIMITS;
  let open: readonly PullInfo[] = [];
  let pausedUntil = 0;

  const remember = (state: ReturnType<Store["load"]>, pull: PullInfo, status: Status, extra: Partial<PrRecord> = {}): void => {
    state.prs[String(pull.number)] = { head: pull.headSha, status, retryAt: 0, ...extra };
  };

  async function refuse(pull: PullInfo, scope: Exclude<Scope, InScope>, state: ReturnType<Store["load"]>): Promise<void> {
    const withdrawal = scope.code === "withdrawal";
    await gh.comment(
      pull.number,
      MARKER,
      say([
        `This pull request was not checked: ${scope.says}.`,
        withdrawal ? "A maintainer reads it." : "Open a new pull request that only adds one new version folder.",
      ]),
    );
    await gh.label(pull.number, MANAGED, withdrawal ? LABELS.maintainer : LABELS.outOfScope);
    await gh.status(pull.headSha, withdrawal ? "success" : "failure", withdrawal ? "A maintainer merges a withdrawal" : "Outside what a submission may change");
    remember(state, pull, "refused");
    log({ event: "refused", pr: pull.number, head: pull.headSha, code: scope.code });
  }

  async function handle(pull: PullInfo, state: ReturnType<Store["load"]>): Promise<void> {
    const changed = await gh.files(pull.number);
    const scope = classify(changed.files, changed.truncated);
    if (!scope.ok) {
      await refuse(pull, scope, state);
      return;
    }
    await gh.status(pull.headSha, "pending", "Checking");
    const main = await gh.main();
    const previous = state.prs[String(pull.number)];
    const examined = await examine(deps, {
      scope,
      sourceTree: await gh.commitTree(pull.headSha),
      mainTree: main.tree,
      pr: pull.number,
      submitter: { id: pull.authorId, login: pull.authorLogin },
      head: pull.headSha,
      review: { kind: "automatic" },
      reuse: previous?.head === pull.headSha && previous.hashes !== undefined ? { hashes: previous.hashes, audit: previous.audit } : undefined,
    });
    await act(pull, scope, examined, state);
  }

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one branch per outcome, each its comment, label, status and record
  async function act(pull: PullInfo, scope: InScope, examined: Examined, state: ReturnType<Store["load"]>): Promise<void> {
    const base = { pr: pull.number, head: pull.headSha, entry: scope.id, version: scope.version };
    if (examined.status === "unreadable") {
      await gh.comment(
        pull.number,
        MARKER,
        say([`This version was not checked: ${examined.says}.`, "Fix it and push; it is checked again on each new commit."]),
      );
      await gh.label(pull.number, MANAGED, LABELS.changes);
      await gh.status(pull.headSha, "failure", "Not a readable submission");
      remember(state, pull, "unreadable");
      log({ event: "unreadable", ...base });
      return;
    }
    if (examined.status === "queued") {
      await gh.comment(
        pull.number,
        MARKER,
        say(["The automatic reader has reached its limit for today, so this waits and is read again later. Nothing is lost; you do not need to push."]),
      );
      await gh.label(pull.number, MANAGED, LABELS.queued);
      await gh.status(pull.headSha, "pending", "Waiting for the automatic reader");
      remember(state, pull, "queued", { retryAt: Date.now() + 30 * MINUTE });
      log({ event: "queued", ...base, code: examined.why === "owner_count" ? "owner-count" : "day-budget" });
      return;
    }
    const kept = { hashes: examined.hashes, audit: examined.audit };
    const report = cap(examined.md);
    if (!examined.pass) {
      await gh.comment(
        pull.number,
        MARKER,
        say([report, "", "The checks above did not pass. Fix what they name and push; it is checked again on each new commit."]),
      );
      await gh.label(pull.number, MANAGED, LABELS.changes);
      await gh.status(pull.headSha, "failure", "A check failed");
      remember(state, pull, "failed", kept);
      log({ event: "failed", ...base });
      return;
    }
    if (examined.sensitive) {
      await gh.comment(pull.number, MARKER, say([report, "", "A maintainer reads this before it is listed, so it is not merged automatically."]));
      await gh.label(pull.number, MANAGED, LABELS.maintainer);
      await gh.status(pull.headSha, "success", "Checks passed; a maintainer reads it");
      remember(state, pull, "needs-maintainer", kept);
      log({ event: "needs-maintainer", ...base });
      return;
    }
    // Clean. The owner and version checks read `main` when they ran: if `main` has moved under them since, they are made again before anything is merged.
    const now = await gh.main();
    const folder = await readEntryFolder(gh, now.tree, scope.kind, scope.id);
    const current = baseKeyOf(folder);
    if (examined.baseKey !== current) {
      remember(state, pull, "stale", { retryAt: Date.now() });
      log({ event: "stale", ...base });
      return;
    }
    // Versions are on `main` but their owners record is not yet (the first one's report is still to be committed): whoever submits now could take the id, so this waits for it.
    if (folder !== undefined && folder.versions.length > 0 && folder.owners === undefined) {
      await gh.comment(
        pull.number,
        MARKER,
        say([
          "An earlier version of this entry is merged and its record is still being written, so this waits and is read again shortly. You do not need to push.",
        ]),
      );
      await gh.label(pull.number, MANAGED, LABELS.queued);
      await gh.status(pull.headSha, "pending", "Waiting for the entry's owners record");
      remember(state, pull, "queued", { ...kept, retryAt: Date.now() + 2 * MINUTE });
      log({ event: "queued", ...base, code: "owners-pending" });
      return;
    }
    await gh.label(pull.number, MANAGED, null);
    await gh.status(pull.headSha, "success", "Checks passed");
    // The merge names the audited head: GitHub refuses it when the pull request has a newer commit.
    const result = await gh.merge(
      pull.number,
      pull.headSha,
      `${scope.kind[0]?.toUpperCase()}${scope.kind.slice(1)} ${scope.id}, version ${scope.version}`,
      `Merged automatically after its checks passed at ${pull.headSha}.`,
    );
    if (result === "merged") {
      remember(state, pull, "merged", kept);
      log({ event: "merged", ...base });
      // Said only once it is true: a merge that did not happen claims nothing.
      await gh
        .comment(
          pull.number,
          MARKER,
          say([
            report,
            "",
            `The checks passed and nothing here needed a person first, so this was merged automatically, at exactly the commit read above (\`${pull.headSha}\`). A later push is checked again, and this report does not cover it.`,
          ]),
        )
        .catch(() => undefined);
      const self = await gh.self();
      await finalise({ ...pull, merged: true, state: "closed", mergedById: self.id, mergedByLogin: self.login }, state);
    } else if (result === "head-changed") {
      remember(state, pull, "stale", { retryAt: Date.now() });
      log({ event: "head-changed", ...base });
    } else {
      await gh.comment(pull.number, MARKER, say([report, "", "It could not be merged (a conflict, or a rule of the repository), so a maintainer looks."]));
      await gh.label(pull.number, MANAGED, LABELS.maintainer);
      remember(state, pull, "blocked", kept);
      log({ event: "blocked", ...base });
    }
  }

  /** A merged pull request's report onto `main`, once. Only the version the pull request added, only when `main` holds it and has no report for it yet. */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the steps of one report, each able to end it
  async function finalise(pull: PullInfo, state: ReturnType<Store["load"]>): Promise<void> {
    if (state.finalised.includes(pull.number) || (state.finalising[String(pull.number)] ?? 0) > Date.now()) {
      return;
    }
    const done = (code: string, found?: InScope): void => {
      state.finalised.push(pull.number);
      delete state.finalising[String(pull.number)];
      delete state.finaliseFailures[String(pull.number)];
      log({ event: "finalised", pr: pull.number, code, entry: found?.id, version: found?.version });
    };
    const changed = await gh.files(pull.number);
    const scope = classify(changed.files, changed.truncated);
    if (!scope.ok) {
      done("no-version");
      return;
    }
    const main = await gh.main();
    const folder = await readEntryFolder(gh, main.tree, scope.kind, scope.id, scope.version);
    if (folder?.files === undefined || folder.reported) {
      done(folder?.files === undefined ? "not-on-main" : "has-report", scope);
      return;
    }
    const self = await gh.self();
    const previous = state.prs[String(pull.number)];
    const examined = await examine(deps, {
      scope,
      sourceTree: main.tree,
      mainTree: main.tree,
      pr: pull.number,
      submitter: { id: pull.authorId, login: pull.authorLogin },
      head: pull.headSha,
      review: pull.mergedById === self.id ? { kind: "automatic" } : { kind: "human", by: pull.mergedByLogin ?? "a maintainer" },
      reuse: previous?.head === pull.headSha && previous.hashes !== undefined ? { hashes: previous.hashes, audit: previous.audit } : undefined,
    });
    if (examined.status === "queued") {
      state.finalising[String(pull.number)] = Date.now() + 30 * MINUTE;
      log({ event: "queued", pr: pull.number, code: "finalise" });
      return;
    }
    if (examined.status === "unreadable") {
      done("unreadable", scope);
      return;
    }
    const files = [
      { path: `${scope.versionPath}/report.md`, bytes: new TextEncoder().encode(examined.md) },
      { path: `${scope.versionPath}/report.json`, bytes: new TextEncoder().encode(examined.json) },
      ...(examined.firstPublish && folder.versions[0] === scope.version
        ? [{ path: `${scope.entryPath}/owners.json`, bytes: new TextEncoder().encode(`${JSON.stringify([{ github: pull.authorId }])}\n`) }]
        : []),
    ];
    const result = await gh.commit(main.commit, files, `Report for ${scope.kind} ${scope.id}, version ${scope.version}`);
    if (result === "moved") {
      log({ event: "main-moved", pr: pull.number });
      return;
    }
    done("committed", scope);
    await deps.ping();
  }

  return {
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the pass: three loops and their guards
    async tick() {
      if (Date.now() < pausedUntil) {
        return;
      }
      const state = store.load();
      try {
        const listed = await gh.listOpen();
        if (listed !== "unchanged") {
          open = listed;
        }
        const per = new Map<number, number>();
        let examined = 0;
        for (const pull of [...open].sort((a, b) => a.number - b.number)) {
          if (pull.draft || pull.baseRef !== "main" || pull.baseRepo !== deps.repository) {
            continue;
          }
          per.set(pull.authorId, (per.get(pull.authorId) ?? 0) + 1);
          const record = state.prs[String(pull.number)];
          if ((per.get(pull.authorId) ?? 0) > limits.openPerOwner) {
            if (record?.status !== "capped") {
              await gh.comment(
                pull.number,
                MARKER,
                "This account has more open pull requests than are checked at once. It is checked when the others are merged or closed.",
              );
              remember(state, pull, "capped");
            }
            continue;
          }
          const settled = record?.head === pull.headSha && (RETRIED.includes(record.status) ? record.retryAt > Date.now() : true);
          if (settled || examined >= limits.perTick) {
            continue;
          }
          examined++;
          try {
            await handle(pull, state);
          } catch (error) {
            if (error instanceof GithubError && error.retryAt !== undefined) {
              throw error;
            }
            const attempts = (record?.head === pull.headSha ? (record.attempts ?? 0) : 0) + 1;
            const gaveUp = attempts >= MAX_ATTEMPTS;
            remember(state, pull, "error", { retryAt: gaveUp ? Number.MAX_SAFE_INTEGER : Date.now() + backoff(attempts), attempts });
            log({ event: "error", pr: pull.number, head: pull.headSha, code: error instanceof GithubError ? "github" : "check" });
            if (gaveUp) {
              await gh.status(pull.headSha, "failure", "The bot could not check this; a maintainer looks").catch(() => undefined);
            }
          }
        }
        // Oldest first: the first merged version's author is the entry's owner.
        const merged = (await gh.listMerged())
          .filter((each) => each.baseRef === "main" && each.baseRepo === deps.repository)
          .sort((a, b) => a.number - b.number);
        for (const pull of merged) {
          try {
            await finalise(pull, state);
          } catch (error) {
            if (error instanceof GithubError && error.retryAt !== undefined) {
              throw error;
            }
            const failures = (state.finaliseFailures[String(pull.number)] ?? 0) + 1;
            state.finaliseFailures[String(pull.number)] = failures;
            state.finalising[String(pull.number)] = Date.now() + backoff(failures);
            log({ event: "error", pr: pull.number, code: "finalise" });
          }
        }
        // Closed pull requests are forgotten once they are neither open nor in the merged window the pass still reads.
        const keep = new Set([...open.map((each) => each.number), ...merged.map((each) => each.number)].map(String));
        for (const key of Object.keys(state.prs)) {
          if (!keep.has(key)) {
            delete state.prs[key];
          }
        }
        for (const key of Object.keys(state.finaliseFailures)) {
          if (!keep.has(key)) {
            delete state.finaliseFailures[key];
          }
        }
      } catch (error) {
        if (error instanceof GithubError && error.retryAt !== undefined) {
          pausedUntil = error.retryAt;
          log({ event: "rate-limited", count: Math.ceil((error.retryAt - Date.now()) / MINUTE) });
        } else {
          log({ event: "halt", code: "tick" });
        }
      } finally {
        store.save(state);
      }
    },
  };
}
