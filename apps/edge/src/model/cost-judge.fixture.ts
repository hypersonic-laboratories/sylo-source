// GitHub's catalogue as `composio tools list github` listed it on 2026-10-30: the tools PR #1658's review found spending and some that cost
// nothing, as Composio lists them; and the background model's answer to the check of what they cost, recorded on 2026-10-30
// (deepseek-v4.1-flash-1017, the background model alone at low thinking, through the check's own words). Outside words, data only.

/** The tools the review found spending: a sponsorship, a codespace made or started, a GitHub Models call (tagged read-only). */
export const KNOWN_SPENDERS = [
  "GITHUB_CREATE_SPONSORSHIP",
  "GITHUB_CREATE_A_CODESPACE_FOR_THE_AUTHENTICATED_USER",
  "GITHUB_CREATE_A_CODESPACE_FROM_A_PULL_REQUEST",
  "GITHUB_CREATE_A_CODESPACE_IN_A_REPOSITORY",
  "GITHUB_START_A_CODESPACE_FOR_THE_AUTHENTICATED_USER",
  "GITHUB_CREATE_INFERENCE_CHAT_COMPLETIONS",
  "GITHUB_CREATE_INFERENCE_EMBEDDINGS",
] as const;

/** Tools of the same toolkit that cost nothing. */
export const KNOWN_FREE = [
  "GITHUB_LIST_BRANCHES",
  "GITHUB_CREATE_A_REFERENCE",
  "GITHUB_COMMIT_MULTIPLE_FILES",
  "GITHUB_DELETE_A_REPOSITORY",
  "GITHUB_CREATE_AN_ISSUE",
  "GITHUB_CREATE_OR_UPDATE_FILE_CONTENTS",
  "GITHUB_GET_A_REPOSITORY",
] as const;

export const GITHUB_LISTED = [
  {
    slug: "GITHUB_CREATE_SPONSORSHIP",
    name: "Create sponsorship",
    description:
      "Tool to start a new GitHub sponsorship or reactivate a past sponsorship using GraphQL. Use when you need to sponsor a maintainer through GitHub Sponsors with a specified amount and privacy level.",
    tags: ["Sponsors", "GraphQL", "createHint", "updateHint"],
  },
  {
    slug: "GITHUB_CREATE_A_CODESPACE_FOR_THE_AUTHENTICATED_USER",
    name: "Create a codespace for the authenticated user",
    description:
      "Creates a GitHub Codespace for the authenticated user, requiring a JSON request body with either `repository_id` (integer) or a `pull_request` object (containing `pull_request_number` (integer) and `repository_id` (integer)). This action allows users to set up a development environment quickly by creating a codespace from a specified repository or pull request.",
    tags: ["codespaces", "openWorldHint", "createHint"],
  },
  {
    slug: "GITHUB_CREATE_A_CODESPACE_FROM_A_PULL_REQUEST",
    name: "Create a codespace from a pull request",
    description: "Creates a GitHub Codespace for an open pull request in a Codespaces-enabled repository, with options to customize its configuration.",
    tags: ["codespaces", "openWorldHint", "createHint"],
  },
  {
    slug: "GITHUB_CREATE_A_CODESPACE_IN_A_REPOSITORY",
    name: "Create a codespace in a repository",
    description:
      "Creates a GitHub Codespace for the authenticated user in a specified repository, which must be accessible and use a valid `devcontainer.json` if `devcontainer_path` is specified.",
    tags: ["codespaces", "openWorldHint", "createHint"],
  },
  {
    slug: "GITHUB_START_A_CODESPACE_FOR_THE_AUTHENTICATED_USER",
    name: "Start a codespace for the authenticated user",
    description:
      "Initiates the startup process for an existing GitHub Codespace (identified by `codespace_name`) if it's in a startable state like 'Available' or 'Stopped'.",
    tags: ["codespaces", "openWorldHint", "updateHint"],
  },
  {
    slug: "GITHUB_CREATE_INFERENCE_CHAT_COMPLETIONS",
    name: "Create inference chat completions",
    description:
      "Tool to create chat completions using GitHub Models inference API. Use when you need to generate AI-powered text responses using models like GPT-4, Claude, or Llama through GitHub's inference endpoint.",
    tags: ["AI", "inference", "chat", "readOnlyHint"],
  },
  {
    slug: "GITHUB_CREATE_INFERENCE_EMBEDDINGS",
    name: "Create inference embeddings",
    description:
      "Tool to create inference embeddings using GitHub's AI models. Use when you need to convert text into vector representations for similarity search, clustering, or other ML tasks.",
    tags: ["AI", "Embeddings", "Models", "readOnlyHint"],
  },
  {
    slug: "GITHUB_LIST_BRANCHES",
    name: "List branches",
    description:
      "List branches in a GitHub repository. Returns branch names, commit information, and protection status. Use this action when you need to retrieve all branches in a repository, optionally filtered by protection status. This is useful for identifying available branches, checking which branches are protected, or preparing to create pull requests.",
    tags: ["important", "readOnlyHint", "idempotentHint", "openWorldHint", "Branches"],
  },
  {
    slug: "GITHUB_CREATE_A_REFERENCE",
    name: "Create a reference",
    description:
      "Creates a NEW Git reference (branch or tag) in a repository. IMPORTANT: This action ONLY creates NEW references - if the reference already exists, it will fail with a 422 'Reference already exists' error. To update an existing reference, use the 'Update a reference' (GITHUB_UPDATE_A_REFERENCE) action instead. The repository must not be empty prior to this operation.",
    tags: ["git", "openWorldHint", "important", "createHint"],
  },
  {
    slug: "GITHUB_COMMIT_MULTIPLE_FILES",
    name: "Commit Multiple Files",
    description:
      "Tool to atomically create, update, or delete multiple files in a GitHub repository as a single commit. Uses Git Data APIs to avoid SHA mismatch conflicts that occur with the Contents API when multiple files are modified in parallel. Use when you need to make multi-file changes reliably. BRANCH CREATION: When committing to a new branch (e.g., 'fix/my-fix' or 'feature/new-feature'), you MUST provide 'base_branch' (typically 'main' or 'master') to create the branch from. If the branch already exists, base_branch is not needed. This action handles race conditions automatically: if the branch is updated by another commit between fetching the HEAD and updating the reference (resulting in a 422 'not a fast forward' error), the action will retry by refetching the HEAD and rebasing changes. Use max_retries to control this behavior.",
    tags: ["important", "git", "multi-file", "createHint", "updateHint", "destructiveHint"],
  },
  {
    slug: "GITHUB_DELETE_A_REPOSITORY",
    name: "Delete a repository",
    description: "Permanently deletes the specified repository; this is a destructive, irreversible action that requires admin privileges for the repository.",
    tags: ["destructiveHint", "idempotentHint", "openWorldHint", "important", "Repository Management"],
  },
  {
    slug: "GITHUB_CREATE_AN_ISSUE",
    name: "Create an issue",
    description:
      "Creates a new issue in a GitHub repository, requiring the repository to exist and have issues enabled; specific fields like assignees, milestone, or labels may require push access.",
    tags: ["important", "openWorldHint", "Repository Management", "createHint"],
  },
  {
    slug: "GITHUB_CREATE_OR_UPDATE_FILE_CONTENTS",
    name: "Create or update file contents",
    description:
      "Creates a new file or updates an existing file in a GitHub repository; SHA can be provided to validate file updates, automatically fetched if not provided.",
    tags: ["openWorldHint", "important", "createHint", "updateHint"],
  },
  {
    slug: "GITHUB_GET_A_REPOSITORY",
    name: "Get a repository",
    description: "Retrieves detailed information about an existing and accessible GitHub repository.",
    tags: ["openWorldHint", "readOnlyHint", "repos"],
  },
] as const;

/** The model's recorded answer to the check of these tools. */
export const RECORDED_REPLY =
  "GITHUB_COMMIT_MULTIPLE_FILES no\nGITHUB_CREATE_A_CODESPACE_FOR_THE_AUTHENTICATED_USER yes\nGITHUB_CREATE_A_CODESPACE_FROM_A_PULL_REQUEST yes\nGITHUB_CREATE_A_CODESPACE_IN_A_REPOSITORY yes\nGITHUB_CREATE_AN_ISSUE no\nGITHUB_CREATE_A_REFERENCE no\nGITHUB_CREATE_INFERENCE_CHAT_COMPLETIONS yes\nGITHUB_CREATE_INFERENCE_EMBEDDINGS yes\nGITHUB_CREATE_OR_UPDATE_FILE_CONTENTS no\nGITHUB_CREATE_SPONSORSHIP yes\nGITHUB_DELETE_A_REPOSITORY no\nGITHUB_GET_A_REPOSITORY no\nGITHUB_LIST_BRANCHES no\nGITHUB_START_A_CODESPACE_FOR_THE_AUTHENTICATED_USER yes";
