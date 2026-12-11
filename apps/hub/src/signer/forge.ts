// GitHub as the publish check sees it (publish.ts `Forge`): who merged the pull request that made a commit of `main`, and who authored it. Read-only, one repository, through the
// REST API with an optional read token. A merge is immutable, so an answer is kept for the life of the process.

import type { Forge, Pull } from "./publish.ts";

export interface GithubConfig {
  /** `owner/name` of the public repository. */
  readonly repository: string;
  readonly token?: string;
  readonly fetcher?: typeof fetch;
}

interface PullJson {
  number: number;
  merged_at: string | null;
  merge_commit_sha: string | null;
  merged_by: { id: number } | null;
  user: { id: number; login: string };
  head: { sha: string };
}

interface CommitJson {
  committer: { id: number; login: string } | null;
  commit: { verification?: { verified?: boolean; reason?: string } };
}

export function github(config: GithubConfig): Forge {
  const fetcher = config.fetcher ?? fetch;
  const kept = new Map<string, unknown>();
  const Pages = 5;
  const Sha = /^[0-9a-f]{40}$/u;

  async function get<T>(path: string): Promise<T> {
    const held = kept.get(path);
    if (held !== undefined) {
      return held as T;
    }
    const response = await fetcher(`https://api.github.com/repos/${config.repository}/${path}`, {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "sylo-hub-signer",
        "x-github-api-version": "2022-11-28",
        ...(config.token === undefined ? {} : { authorization: `Bearer ${config.token}` }),
      },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      throw new Error(`GitHub answered ${response.status} to ${path.split("/")[0]}`);
    }
    const body = (await response.json()) as T;
    kept.set(path, body);
    return body;
  }

  return {
    async pullsOf(sha) {
      if (!Sha.test(sha)) {
        return [];
      }
      // Anyone can open a pull request that contains a commit of `main`, so every page is read (a commit in more than PAGES * 100 pull requests is refused, not guessed at).
      const listed: { number: number; merge_commit_sha: string | null }[] = [];
      for (let page = 1; ; page++) {
        const part = await get<{ number: number; merge_commit_sha: string | null }[]>(`commits/${sha}/pulls?per_page=100&page=${page}`);
        listed.push(...part);
        if (part.length < 100) {
          break;
        }
        if (page === Pages) {
          throw new Error("a commit is in too many pull requests to read");
        }
      }
      const pulls: Pull[] = [];
      // `merged_by` and the head are only on a pull request's own page, never in the list; only a pull request that made this commit can be the merge, so only those are read.
      for (const item of listed.filter((each) => each.merge_commit_sha === sha)) {
        const one = await get<PullJson>(`pulls/${item.number}`);
        pulls.push({
          number: one.number,
          merged: one.merged_at !== null,
          mergeCommit: one.merge_commit_sha,
          mergedById: one.merged_by?.id ?? null,
          authorId: one.user.id,
          authorLogin: one.user.login,
          headSha: one.head.sha,
        });
      }
      return pulls;
    },
    async commitAuthor(sha) {
      if (!Sha.test(sha)) {
        return undefined;
      }
      const commit = await get<CommitJson>(`commits/${sha}`);
      // A commit's author is only a name and an address anyone can write: a push to `main` counts as a person's only when GitHub verified its signature, and then by its committer.
      const verified = commit.commit.verification?.verified === true && commit.commit.verification.reason === "valid";
      return verified && commit.committer !== null ? { id: commit.committer.id, login: commit.committer.login } : undefined;
    },
  };
}
