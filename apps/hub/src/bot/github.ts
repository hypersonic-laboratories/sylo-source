// GitHub as the bot sees it: pull requests, trees and blobs read as data by SHA, one comment, one status, one label, one merge pinned to a SHA, and one commit to `main`.
// Nothing here checks anything out, clones or runs a byte of a pull request: the repository is only ever read through this API, and the token it holds can touch only the one
// public repository. The rest of the bot takes a `Github`, so a test is the same code against a fake.

import { createHash } from "node:crypto";

export interface PullInfo {
  readonly number: number;
  readonly state: "open" | "closed";
  readonly draft: boolean;
  readonly headSha: string;
  readonly baseRef: string;
  /** `owner/name` of the repository the pull request is against. */
  readonly baseRepo: string;
  readonly authorId: number;
  readonly authorLogin: string;
  readonly merged: boolean;
  readonly mergedById: number | null;
  readonly mergedByLogin: string | null;
}

export interface PullFile {
  readonly path: string;
  readonly status: string;
}

export interface TreeEntry {
  readonly name: string;
  readonly type: "blob" | "tree" | "other";
  readonly sha: string;
  /** Bytes, for a blob. */
  readonly size: number;
  /** A regular file (100644 or 100755); a link or a submodule is something else. */
  readonly regular: boolean;
}

export type MergeResult = "merged" | "head-changed" | "blocked";
export type CommitResult = "committed" | "moved";

export interface CommitFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface Github {
  /** The account the token belongs to. */
  self(): Promise<{ readonly id: number; readonly login: string }>;
  /** The open pull requests, or `unchanged` when GitHub says nothing moved since the last call (an ETag request, which costs nothing). */
  listOpen(): Promise<readonly PullInfo[] | "unchanged">;
  /** The pull requests merged lately, newest first. */
  listMerged(): Promise<readonly PullInfo[]>;
  /** The files a pull request changes, or `truncated` when it changes more than GitHub lists. */
  files(pr: number): Promise<{ readonly files: readonly PullFile[]; readonly truncated: boolean }>;
  /** The root tree of a commit. */
  commitTree(sha: string): Promise<string>;
  tree(sha: string): Promise<readonly TreeEntry[]>;
  /** A blob by its SHA, at most `max` bytes (refused before the bytes are read when the API says more), and checked against its own SHA. */
  blob(sha: string, max: number): Promise<Uint8Array>;
  /** The head of `main`: the commit and its root tree. */
  main(): Promise<{ readonly commit: string; readonly tree: string }>;
  /** Writes or edits the one comment that carries `marker` (an HTML comment) on the pull request. */
  comment(pr: number, marker: string, body: string): Promise<void>;
  status(sha: string, state: "pending" | "success" | "failure", description: string): Promise<void>;
  /** Sets which of `managed` labels the pull request carries: `label`, or none. Other labels are left alone. */
  label(pr: number, managed: readonly string[], label: string | null): Promise<void>;
  /** Squash-merges at exactly `sha`: GitHub refuses when the head has moved since. */
  merge(pr: number, sha: string, title: string, message: string): Promise<MergeResult>;
  /** One commit on `main` adding or replacing `files`, on top of `onto`: `moved` when `main` is no longer at `onto`. */
  commit(onto: string, files: readonly CommitFile[], message: string): Promise<CommitResult>;
}

export class GithubError extends Error {
  readonly status: number;
  /** Epoch milliseconds when the limit lifts, for a rate limit. */
  readonly retryAt: number | undefined;
  constructor(message: string, status: number, retryAt?: number) {
    super(message);
    this.status = status;
    this.retryAt = retryAt;
  }
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string | undefined }) => Promise<Response>;

const API = "https://api.github.com";
const PAGE = 100;
const MAX_PAGES = 3;
const TIMEOUT_MS = 30_000;
const RESPONSE_CAP = 8 * 1024 * 1024;

/** The SHA-1 git names a blob by: a blob that does not hash to the SHA it was asked by is refused. */
export const gitBlobSha = (bytes: Uint8Array): string => createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

const kindOf = (type: unknown): TreeEntry["type"] => (type === "blob" || type === "tree" ? type : "other");
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const num = (value: unknown): number => (typeof value === "number" && Number.isSafeInteger(value) ? value : 0);

function pullOf(raw: unknown): PullInfo | undefined {
  if (!isRecord(raw) || !isRecord(raw.head) || !isRecord(raw.base) || !isRecord(raw.user) || !isRecord(raw.base.repo)) {
    return undefined;
  }
  const by = isRecord(raw.merged_by) ? raw.merged_by : undefined;
  const info: PullInfo = {
    number: num(raw.number),
    state: raw.state === "open" ? "open" : "closed",
    draft: raw.draft === true,
    headSha: str(raw.head.sha),
    baseRef: str(raw.base.ref),
    baseRepo: str(raw.base.repo.full_name),
    authorId: num(raw.user.id),
    authorLogin: str(raw.user.login),
    merged: typeof raw.merged_at === "string",
    mergedById: by === undefined ? null : num(by.id),
    mergedByLogin: by === undefined ? null : str(by.login),
  };
  return info.number > 0 && /^[0-9a-f]{40}$/u.test(info.headSha) && info.authorId > 0 ? info : undefined;
}

/** The GitHub API over `fetch`, for one repository. The token is read once by the caller from the unit's credentials and never logged or put in an error. */
export function githubApi(options: { repository: string; token: string; fetch?: Fetch; now?: () => number }): Github {
  const { repository, token } = options;
  const doFetch: Fetch =
    options.fetch ??
    ((url, init) =>
      fetch(url, {
        method: init.method,
        headers: init.headers,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        ...(init.body === undefined ? {} : { body: init.body }),
      }));
  const now = options.now ?? Date.now;
  const etags = new Map<string, { etag: string; body: unknown }>();

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one request: headers, the conditional read, the rate limit, the body
  async function call(method: string, path: string, body?: unknown, conditional = false): Promise<{ status: number; json: unknown }> {
    const headers: Record<string, string> = {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${token}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "sylo-hub-bot",
    };
    const known = conditional ? etags.get(path) : undefined;
    if (known !== undefined) {
      headers["if-none-match"] = known.etag;
    }
    if (body !== undefined) {
      headers["content-type"] = "application/json";
    }
    const response = await doFetch(`${API}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (response.status === 304 && known !== undefined) {
      return { status: 304, json: known.body };
    }
    const limited = response.status === 429 || (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
    if (limited) {
      const reset = Number(response.headers.get("x-ratelimit-reset") ?? "0") * 1000;
      const after = Number(response.headers.get("retry-after") ?? "0") * 1000;
      throw new GithubError("rate limited", response.status, Math.max(reset, now() + after, now() + 60_000));
    }
    const text = await response.text();
    if (text.length > RESPONSE_CAP) {
      throw new GithubError("response too large", response.status);
    }
    let json: unknown = null;
    try {
      json = text === "" ? null : JSON.parse(text);
    } catch {
      json = null;
    }
    const etag = response.headers.get("etag");
    if (conditional && response.ok && etag !== null) {
      etags.set(path, { etag, body: json });
    }
    return { status: response.status, json };
  }

  async function ok(method: string, path: string, body?: unknown): Promise<unknown> {
    const { status, json } = await call(method, path, body);
    if (status < 200 || status >= 300) {
      throw new GithubError(`${method} ${path.split("?")[0]} answered ${status}`, status);
    }
    return json;
  }

  const repo = `/repos/${repository}`;
  let account: { id: number; login: string } | undefined;
  const pulls = (raw: unknown): PullInfo[] => (Array.isArray(raw) ? raw.map(pullOf).filter((each): each is PullInfo => each !== undefined) : []);

  return {
    async self() {
      if (account === undefined) {
        const user = await ok("GET", "/user");
        if (!isRecord(user) || num(user.id) === 0) {
          throw new GithubError("no account", 0);
        }
        account = { id: num(user.id), login: str(user.login) };
      }
      return account;
    },
    async listOpen() {
      // Most recently updated first, so a push to any pull request changes page 1 and the one conditional read tells whether anything moved; deeper pages are read only then.
      const path = `${repo}/pulls?state=open&sort=updated&direction=desc&per_page=${PAGE}`;
      const first = await call("GET", path, undefined, true);
      if (first.status === 304) {
        return "unchanged";
      }
      if (first.status !== 200) {
        throw new GithubError(`list of pull requests answered ${first.status}`, first.status);
      }
      const out = pulls(first.json);
      for (let page = 2; page <= MAX_PAGES && Array.isArray(first.json) && out.length >= (page - 1) * PAGE; page++) {
        const next = await ok("GET", `${path}&page=${page}`);
        const more = pulls(next);
        out.push(...more);
        if (!Array.isArray(next) || next.length < PAGE) {
          break;
        }
      }
      return out.filter((each) => each.state === "open");
    },
    async listMerged() {
      const json = await ok("GET", `${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=30`);
      return pulls(json).filter((each) => each.merged);
    },
    // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: paging, and one rename counted as two paths
    async files(pr) {
      const out: PullFile[] = [];
      for (let page = 1; page <= MAX_PAGES; page++) {
        const json = await ok("GET", `${repo}/pulls/${pr}/files?per_page=${PAGE}&page=${page}`);
        const list = Array.isArray(json) ? json : [];
        for (const item of list) {
          if (isRecord(item)) {
            out.push({ path: str(item.filename), status: str(item.status) });
            // A renamed file also has a previous name: it counts as a change to that path too.
            if (typeof item.previous_filename === "string") {
              out.push({ path: item.previous_filename, status: "removed" });
            }
          }
        }
        if (list.length < PAGE) {
          return { files: out, truncated: false };
        }
      }
      return { files: out, truncated: true };
    },
    async commitTree(sha) {
      const json = await ok("GET", `${repo}/git/commits/${sha}`);
      const tree = isRecord(json) && isRecord(json.tree) ? str(json.tree.sha) : "";
      if (!/^[0-9a-f]{40}$/u.test(tree)) {
        throw new GithubError("a commit with no tree", 0);
      }
      return tree;
    },
    async tree(sha) {
      const json = await ok("GET", `${repo}/git/trees/${sha}`);
      if (!isRecord(json) || !Array.isArray(json.tree) || json.truncated === true) {
        throw new GithubError("a tree that is not whole", 0);
      }
      return json.tree.filter(isRecord).map(
        (item): TreeEntry => ({
          name: str(item.path),
          type: kindOf(item.type),
          sha: str(item.sha),
          size: num(item.size),
          regular: item.mode === "100644" || item.mode === "100755",
        }),
      );
    },
    async blob(sha, max) {
      const json = await ok("GET", `${repo}/git/blobs/${sha}`);
      if (!isRecord(json) || json.encoding !== "base64" || typeof json.content !== "string" || num(json.size) > max) {
        throw new GithubError("a blob that is not readable within its cap", 0);
      }
      const bytes = new Uint8Array(Buffer.from(json.content, "base64"));
      if (bytes.length > max || gitBlobSha(bytes) !== sha) {
        throw new GithubError("a blob that is not the one its SHA names", 0);
      }
      return bytes;
    },
    async main() {
      const json = await ok("GET", `${repo}/git/ref/heads/main`);
      const commit = isRecord(json) && isRecord(json.object) ? str(json.object.sha) : "";
      if (!/^[0-9a-f]{40}$/u.test(commit)) {
        throw new GithubError("no main", 0);
      }
      return { commit, tree: await this.commitTree(commit) };
    },
    async comment(pr, marker, body) {
      const self = await this.self();
      let found = 0;
      for (let page = 1; page <= MAX_PAGES && found === 0; page++) {
        const list = await ok("GET", `${repo}/issues/${pr}/comments?per_page=${PAGE}&page=${page}`);
        const items = Array.isArray(list) ? list : [];
        const mine = items.filter(isRecord).find((each) => isRecord(each.user) && num(each.user.id) === self.id && str(each.body).startsWith(marker));
        found = mine === undefined ? 0 : num(mine.id);
        if (items.length < PAGE) {
          break;
        }
      }
      if (found === 0) {
        await ok("POST", `${repo}/issues/${pr}/comments`, { body: `${marker}\n${body}` });
      } else {
        await ok("PATCH", `${repo}/issues/comments/${found}`, { body: `${marker}\n${body}` });
      }
    },
    async status(sha, state, description) {
      await ok("POST", `${repo}/statuses/${sha}`, { state, context: "hub/checks", description: description.slice(0, 140) });
    },
    async label(pr, managed, label) {
      for (const each of managed) {
        if (each !== label) {
          const { status } = await call("DELETE", `${repo}/issues/${pr}/labels/${encodeURIComponent(each)}`);
          if (status !== 200 && status !== 404) {
            throw new GithubError(`label removal answered ${status}`, status);
          }
        }
      }
      if (label !== null) {
        await ok("POST", `${repo}/issues/${pr}/labels`, { labels: [label] });
      }
    },
    async merge(pr, sha, title, message) {
      const { status } = await call("PUT", `${repo}/pulls/${pr}/merge`, { merge_method: "squash", sha, commit_title: title, commit_message: message });
      if (status === 200) {
        return "merged";
      }
      // 409: the head is not the SHA given (a push since the audit). 405: not mergeable (a conflict, a rule, a draft).
      if (status === 409) {
        return "head-changed";
      }
      if (status === 405 || status === 422) {
        return "blocked";
      }
      throw new GithubError(`merge answered ${status}`, status);
    },
    async commit(onto, files, message) {
      const base = await this.commitTree(onto);
      const entries: { path: string; mode: string; type: string; sha: string }[] = [];
      for (const file of files) {
        const blob = await ok("POST", `${repo}/git/blobs`, { content: Buffer.from(file.bytes).toString("base64"), encoding: "base64" });
        entries.push({ path: file.path, mode: "100644", type: "blob", sha: isRecord(blob) ? str(blob.sha) : "" });
      }
      const tree = await ok("POST", `${repo}/git/trees`, { base_tree: base, tree: entries });
      const made = await ok("POST", `${repo}/git/commits`, { message, tree: isRecord(tree) ? str(tree.sha) : "", parents: [onto] });
      const sha = isRecord(made) ? str(made.sha) : "";
      // Not forced: the update is a fast-forward of `main` from `onto` or it is refused, so a push that landed meanwhile is never overwritten.
      const { status } = await call("PATCH", `${repo}/git/refs/heads/main`, { sha, force: false });
      if (status === 200) {
        return "committed";
      }
      if (status === 422) {
        return "moved";
      }
      throw new GithubError(`ref update answered ${status}`, status);
    },
  };
}
