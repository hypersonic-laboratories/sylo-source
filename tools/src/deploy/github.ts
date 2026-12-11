export const DEFAULT_GITHUB_API = "https://api.github.com";
const REPOSITORY = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/;

export interface GitHubApi {
  readonly repository: string;
  readonly token: string;
  readonly baseUrl: string;
  readonly fetch: typeof fetch;
}

export function gitHubApi(repository: string | undefined, token: string | undefined, baseUrl: string | undefined, fetcher: typeof fetch): GitHubApi {
  if (repository === undefined || !REPOSITORY.test(repository)) {
    throw new Error("GITHUB_REPOSITORY must be set to owner/name");
  }
  if (token === undefined || token === "") {
    throw new Error("GH_TOKEN must be set");
  }
  return { repository, token, baseUrl: (baseUrl ?? DEFAULT_GITHUB_API).replace(/\/+$/, ""), fetch: fetcher };
}
