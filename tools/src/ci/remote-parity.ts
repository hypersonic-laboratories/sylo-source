import { fileURLToPath } from "node:url";

/** The paths whose change must carry a green `remote-parity` commit status on the head: Remote's thread and data path, and the chat code it shares. */
export const PARITY_PATHS: readonly string[] = [
  "apps/app/src/apps/code/",
  "apps/app/src/features/chat/",
  "apps/app/src/nav/",
  "apps/app/src/fx/",
  "apps/edge/src/remote",
  "apps/desktop/src-tauri/host-core/src/code/stream/",
];

/** The commit status context `apps/app/scripts/remote-parity/gate.mjs --post <sha>` writes. */
export const PARITY_CONTEXT = "remote-parity";

export function parityRequired(files: readonly string[]): readonly string[] {
  return files.filter((f) => PARITY_PATHS.some((p) => f.startsWith(p)));
}

export interface CommitStatus {
  readonly context: string;
  readonly state: string;
}

/** GitHub lists a commit's statuses newest first: the newest `remote-parity` one decides, so a later failure outweighs an earlier success. */
export function parityGreen(statuses: readonly CommitStatus[]): boolean {
  return statuses.find((s) => s.context === PARITY_CONTEXT)?.state === "success";
}

export interface Api {
  readonly prFiles: (n: number) => Promise<readonly string[]>;
  readonly statuses: (sha: string) => Promise<readonly CommitStatus[]>;
}

/** The problems with a pull request's parity evidence: none when it touches no path above, or the head sha has a green `remote-parity` status. */
export async function parityProblems(api: Api, pr: number, head: string): Promise<readonly string[]> {
  const touched = parityRequired(await api.prFiles(pr));
  if (touched.length === 0) {
    return [];
  }
  if (parityGreen(await api.statuses(head))) {
    return [];
  }
  return [
    `${touched.length} changed file(s) are in Remote's parity paths (first: ${touched[0]}) and ${head.slice(0, 10)} has no green "${PARITY_CONTEXT}" status.`,
    "Run `pnpm remote:parity --pr <n>` (apps/app/scripts/remote-parity) on this head and post its status.",
  ];
}

export function gitHubApi(repo: string, token: string): Api {
  const get = async (path: string): Promise<unknown> => {
    const r = await fetch(`https://api.github.com/repos/${repo}${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
    });
    if (!r.ok) {
      throw new Error(`GitHub answered ${r.status} for ${path}`);
    }
    return r.json();
  };
  return {
    prFiles: async (n) => {
      const out: string[] = [];
      for (let page = 1; page <= 30; page++) {
        const rows = (await get(`/pulls/${n}/files?per_page=100&page=${page}`)) as { filename: string }[];
        out.push(...rows.map((x) => x.filename));
        if (rows.length < 100) {
          break;
        }
      }
      return out;
    },
    statuses: async (sha) => ((await get(`/commits/${sha}/status?per_page=100`)) as { statuses: CommitStatus[] }).statuses,
  };
}

async function main(): Promise<void> {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, PR_NUMBER: pr, HEAD_SHA: head } = process.env;
  if (!token || !repo || !pr || !head) {
    throw new Error("remote-parity: GITHUB_TOKEN, GITHUB_REPOSITORY, PR_NUMBER and HEAD_SHA are required");
  }
  const problems = await parityProblems(gitHubApi(repo, token), Number(pr), head);
  for (const p of problems) {
    console.error(`::error::${p}`);
  }
  if (problems.length > 0) {
    process.exit(1);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
