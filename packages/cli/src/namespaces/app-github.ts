// GitHub's tools under `sylo app`, at the toolkit version its connector entry pins. Opening an issue or commenting is public to everyone who
// sees the repository and notifies its watchers, so both are consequential, approved as `app` actions whose fields the card shows.
import { CommandError } from "../command.ts";
import type { AppTools, ArgValues, Json } from "./app-tool.ts";
import { count, dayOf, idOf, items, lines, member, momentOf, oneLine, text } from "./app-tool.ts";

/** A GitHub login or repository name: what `owner/repo` is made of. */
const GITHUB_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})$/;
const ISSUE_URL = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9._-]*)\/([A-Za-z0-9._-]+)\/(?:issues|pull)\/[0-9]+$/;

/** A name that goes into a search query: one GitHub login or repository name, never several terms. */
function named(argument: string, value: ArgValues[string]): string {
  const given = String(value);
  if (!GITHUB_NAME.test(given)) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: `The argument ${argument} is not a GitHub name.`,
      hint: "Use letters, digits, dots, dashes and underscores, as in example/garden.",
    });
  }
  return given;
}

/** `owner/repo#12` from an issue's web address, when it is one. */
function issueRef(issue: Json): string | undefined {
  const match = text(member(issue, "html_url"))?.match(ISSUE_URL);
  const number = count(member(issue, "number"));
  return match === null || match === undefined || number === undefined ? undefined : `${match[1]}/${match[2]}#${number}`;
}

function login(user: Json): string | undefined {
  return idOf(member(user, "login"), GITHUB_NAME);
}

function reposWords(data: Json, _values: ArgValues): string {
  const found = items(member(data, "repositories") ?? data).slice(0, 50);
  if (found.length === 0) {
    return "The person has no repositories.";
  }
  return found
    .map((repo, index) => {
      const owner = login(member(repo, "owner"));
      const name = idOf(member(repo, "name"), GITHUB_NAME);
      const description = text(member(repo, "description")) ?? "";
      const updated = dayOf(member(repo, "pushed_at") ?? member(repo, "updated_at"));
      const facts = [member(repo, "private") === true ? "private" : "public", ...(updated === undefined ? [] : [`updated ${updated}`])];
      return [
        `${index + 1}. ${owner ?? "?"}/${name ?? "?"} (${facts.join(", ")})`,
        ...(description.trim() === "" ? [] : [`   ${oneLine(description, 200)}`]),
      ].join("\n");
    })
    .join("\n");
}

const firstListed = (shown: number): string => (shown === 1 ? "the first is listed" : `the first ${shown} are listed`);

/** A list of issues or pull requests, headed by how many GitHub says match: the search shows 30 at most, the total is not capped. */
function listed(data: Json, limit: number, heading: (total: number | undefined, shown: number) => string): string {
  const total = count(member(data, "total_count"));
  const found = items(member(data, "items")).slice(0, limit);
  if (found.length === 0) {
    return total === undefined || total === 0 ? "Nothing matches." : `${total} match, but none came back to list.`;
  }
  const rows = found
    .map((issue, index) => {
      const title = text(member(issue, "title")) ?? "";
      const kind = member(issue, "pull_request") === undefined ? "issue" : "pull request";
      const state = member(issue, "state") === "closed" ? "closed" : "open";
      const author = login(member(issue, "user"));
      const created = dayOf(member(issue, "created_at"));
      const updated = dayOf(member(issue, "updated_at"));
      const facts = [
        kind,
        state,
        ...(author === undefined ? [] : [`by ${author}`]),
        ...(created === undefined ? [] : [`opened ${created}`]),
        ...(updated === undefined ? [] : [`updated ${updated}`]),
      ];
      return `${index + 1}. ${oneLine(title, 200) || "(no title)"}\n   ${issueRef(issue) ?? "?"}, ${facts.join(", ")}`;
    })
    .join("\n\n");
  return `${heading(total, found.length)}\n\n${rows}`;
}

function searchWords(data: Json, values: ArgValues): string {
  return listed(data, typeof values.limit === "number" ? values.limit : 30, (total, shown) =>
    total === undefined ? `${shown} shown.` : `${total} ${total === 1 ? "match" : "matches"}${shown < total ? `; ${firstListed(shown)}` : ""}.`,
  );
}

const PULL_STATES: Readonly<Record<string, string>> = { open: "is:open", closed: "is:closed", merged: "is:merged", all: "" };

function pullsWords(data: Json, values: ArgValues): string {
  const state = String(values.state);
  const where = `${String(values.owner)}/${String(values.repo)}`;
  const words = state === "all" ? "" : `${state} `;
  return listed(data, typeof values.limit === "number" ? values.limit : 10, (total, shown) =>
    total === undefined
      ? `${shown} ${words}pull requests in ${where} shown.`
      : `${total} ${words}pull request${total === 1 ? "" : "s"} in ${where}${shown < total ? `; ${firstListed(shown)}, newest activity first` : ""}.`,
  );
}

/** The commits of a branch, newest first, as a list answers them: the array itself, or inside a member the tool wraps it in. */
function commitList(data: Json): readonly Json[] {
  if (Array.isArray(data)) {
    return data;
  }
  for (const name of ["commits", "details", "data", "items", "results"]) {
    const inner = member(data, name);
    if (Array.isArray(inner)) {
      return inner;
    }
  }
  return [];
}

function commitsWords(data: Json, values: ArgValues): string {
  const found = commitList(data).slice(0, typeof values.limit === "number" ? values.limit : 10);
  if (found.length === 0) {
    return "No commits match.";
  }
  const where = `${String(values.owner)}/${String(values.repo)}${values.branch === undefined ? "" : ` on ${oneLine(String(values.branch), 100)}`}`;
  const rows = found.map((commit, index) => {
    const inner = member(commit, "commit");
    const message = lines(text(member(inner, "message")) ?? "");
    const [first = ""] = message.split("\n");
    const sha = idOf(member(commit, "sha"), /^[0-9a-f]{7,64}$/i);
    const name = text(member(member(inner, "author"), "name")) ?? "";
    const by = login(member(commit, "author")) ?? (name === "" ? undefined : oneLine(name, 100));
    const when = momentOf(member(member(inner, "author"), "date"));
    const facts = [...(sha === undefined ? [] : [sha.slice(0, 7)]), ...(by === undefined ? [] : [`by ${by}`]), ...(when === undefined ? [] : [when])];
    return `${index + 1}. ${oneLine(first, 200) || "(no message)"}\n   ${facts.join(", ")}`;
  });
  return `Latest commits of ${where}, newest first:\n\n${rows.join("\n\n")}`;
}

/** A date or a time as GitHub's `since` takes it, or a refusal. */
function sinceOf(raw: string): string {
  const match: RegExpExecArray | null = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2})?Z?)?$/.exec(raw.trim());
  if (match === null || Number.isNaN(Date.parse(`${match[1]}T00:00:00Z`))) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: "The argument since takes a date such as 2026-10-20.",
      hint: "A time works too: 2026-10-20T09:30.",
    });
  }
  return `${match[1]}T${match[2] ?? "00:00"}:00Z`;
}

function issueWords(data: Json, values: ArgValues): string {
  const title = text(member(data, "title")) ?? "";
  const body = lines(text(member(data, "body")) ?? "");
  const author = login(member(data, "user"));
  const opened = dayOf(member(data, "created_at"));
  const closed = dayOf(member(data, "closed_at"));
  const labels = items(member(data, "labels"))
    .map((label) => text(member(label, "name")) ?? "")
    .filter((name) => name !== "")
    .map((name) => oneLine(name, 50));
  const assigned = items(member(data, "assignees"))
    .map(login)
    .filter((name) => name !== undefined);
  const kind = member(data, "pull_request") === undefined ? "Issue" : "Pull request";
  const head = [
    `${String(values.owner)}/${String(values.repo)}#${String(values.number)}: ${oneLine(title, 300) || "(no title)"}`,
    `${kind}, ${member(data, "state") === "closed" ? "closed" : "open"}${author === undefined ? "" : `, opened by ${author}`}${opened === undefined ? "" : ` on ${opened}`}${closed === undefined ? "" : `, closed ${closed}`}, ${count(member(data, "comments")) ?? 0} comments`,
    ...(assigned.length === 0 ? [] : [`Assigned to: ${assigned.join(", ")}`]),
    ...(labels.length === 0 ? [] : [`Labels: ${labels.join(", ")}`]),
  ];
  return `${head.join("\n")}\n\n${body === "" ? "The issue has no text." : body}`;
}

const OWNER = {
  name: "owner",
  type: "string",
  description: "The repository's owner, a user or an organization.",
  required: true,
  maxLength: 100,
  label: "Owner",
} as const;
const REPO = { name: "repo", type: "string", description: "The repository's name.", required: true, maxLength: 100, label: "Repository" } as const;
const OWNER_READ = {
  name: "owner",
  type: "string",
  description: "The repository's owner, a user or an organization.",
  required: true,
  maxLength: 100,
} as const;
const REPO_READ = { name: "repo", type: "string", description: "The repository's name.", required: true, maxLength: 100 } as const;
const NUMBER = { name: "number", type: "integer", description: "The issue's or pull request's number.", required: true, min: 1, label: "Number" } as const;
const NOT_FOUND = {
  code: "not_found",
  message: "GitHub has no such issue the person can see.",
  hint: "Check the owner, the repository and the number.",
} as const;

export const GITHUB_TOOLS: AppTools = {
  app: "github",
  name: "GitHub",
  version: "20261023_00",
  tools: [
    {
      name: "github.repos",
      class: "read",
      summary: "List the person's GitHub repositories, newest work first.",
      args: [{ name: "limit", type: "integer", description: "Most repositories to list.", min: 1, max: 50, default: 20 }],
      output: { maxChars: 4000 },
      examples: [{ command: "sylo app run --tool github.repos", description: "The person's repositories." }],
      mapper: "github.repos@1",
      arguments: (values) => ({ sort: "pushed", direction: "desc", per_page: values.limit }),
      map: reposWords,
    },
    {
      name: "github.search",
      class: "read",
      summary: "Search GitHub issues and pull requests the person can see; says how many match in all.",
      description: "The query is GitHub's search syntax; @me is the person. Such as is:issue is:open, is:pr, repo:owner/name, author:login.",
      args: [
        { name: "query", type: "string", description: "Such as is:issue is:open assignee:@me, or repo:owner/name crash.", required: true, maxLength: 256 },
        { name: "limit", type: "integer", description: "Most results to list; the count covers them all.", min: 1, max: 30, default: 10 },
      ],
      output: { maxChars: 5000 },
      examples: [{ command: 'sylo app run --tool github.search --arg "query=is:open assignee:@me"', description: "What's open and assigned to the person." }],
      mapper: "github.search@2",
      arguments: (values) => ({ q: values.query, per_page: values.limit, response_detail: "full" }),
      map: searchWords,
      failed: {
        code: "invalid_flag_value",
        message: "GitHub couldn't read that search.",
        hint: "Use GitHub's search syntax, such as is:issue is:open repo:owner/name.",
      },
    },
    {
      name: "github.pulls",
      class: "read",
      summary: "List a repository's pull requests by state, newest activity first, with how many there are in all.",
      args: [
        OWNER_READ,
        REPO_READ,
        { name: "state", type: "string", description: "Which pull requests.", values: ["open", "closed", "merged", "all"], default: "open" },
        { name: "author", type: "string", description: "Only those opened by this login.", maxLength: 100 },
        { name: "limit", type: "integer", description: "Most to list; the count covers them all.", min: 1, max: 30, default: 10 },
      ],
      output: { maxChars: 5000 },
      examples: [
        {
          command: "sylo app run --tool github.pulls --arg owner=example --arg repo=garden --arg state=open",
          description: "The open pull requests and how many.",
        },
      ],
      mapper: "github.pulls@1",
      arguments: (values) => ({
        q: [
          "is:pr",
          `repo:${named("owner", values.owner)}/${named("repo", values.repo)}`,
          PULL_STATES[String(values.state)] ?? "",
          values.author === undefined ? "" : `author:${named("author", values.author)}`,
        ]
          .filter((part) => part !== "")
          .join(" "),
        per_page: values.limit,
        sort: "updated",
        order: "desc",
        response_detail: "full",
      }),
      map: pullsWords,
      failed: { code: "not_found", message: "GitHub has no such repository the person can see.", hint: "Check the owner and the repository." },
    },
    {
      name: "github.commits",
      class: "read",
      summary: "List a repository's latest commits, newest first: message, author and time.",
      description: "Without branch it reads the default branch.",
      args: [
        OWNER_READ,
        REPO_READ,
        { name: "branch", type: "string", description: "A branch, tag or commit; the default branch if left out.", maxLength: 200 },
        { name: "author", type: "string", description: "Only commits by this login or email.", maxLength: 200 },
        { name: "since", type: "string", description: "Only commits from this date on, such as 2026-10-20.", maxLength: 30 },
        { name: "limit", type: "integer", description: "Most commits to list.", min: 1, max: 30, default: 10 },
      ],
      output: { maxChars: 5000 },
      examples: [{ command: "sylo app run --tool github.commits --arg owner=example --arg repo=garden --arg limit=1", description: "The latest commit." }],
      mapper: "github.commits@1",
      arguments: (values) => ({
        owner: values.owner,
        repo: values.repo,
        per_page: values.limit,
        ...(values.branch === undefined ? {} : { sha: values.branch }),
        ...(values.author === undefined ? {} : { author: values.author }),
        ...(values.since === undefined ? {} : { since: sinceOf(String(values.since)) }),
      }),
      map: commitsWords,
      failed: {
        code: "not_found",
        message: "GitHub has no such repository, branch or author the person can see.",
        hint: "Check the owner, the repository and the branch.",
      },
    },
    {
      name: "github.read-issue",
      class: "read",
      summary: "Read one issue or pull request by number: who opened it and when, its state, labels and text.",
      args: [OWNER, REPO, NUMBER].map(({ label: _, ...arg }) => arg),
      output: { maxChars: 8000 },
      examples: [{ command: "sylo app run --tool github.read-issue --arg owner=example --arg repo=garden --arg number=12", description: "Read issue 12." }],
      mapper: "github.read-issue@2",
      arguments: (values) => ({ owner: values.owner, repo: values.repo, issue_number: values.number }),
      map: issueWords,
      failed: NOT_FOUND,
    },
    {
      name: "github.create-issue",
      class: "act",
      summary: "Open an issue in a GitHub repository, as the person.",
      description: "Everyone who sees the repository sees it, and its watchers are told; it waits for the person's approval on their device.",
      args: [
        OWNER,
        REPO,
        { name: "title", type: "string", description: "The issue's title.", required: true, maxLength: 256, label: "Title" },
        { name: "body", type: "string", description: "The issue's text, as Markdown.", maxLength: 20000, label: "Text" },
      ],
      output: { maxChars: 500 },
      examples: [
        {
          command: 'sylo app act --tool github.create-issue --arg owner=example --arg repo=garden --arg "title=Water the tomatoes"',
          description: "Ask to open an issue.",
        },
      ],
      mapper: "github.create-issue@1",
      approval: { kind: "app", reaches: "others", pays: false },
      arguments: (values) => ({ owner: values.owner, repo: values.repo, title: values.title, ...(values.body === undefined ? {} : { body: values.body }) }),
      map: (data, values) => {
        const number = count(member(data, "number"));
        return `Opened ${number === undefined ? "an issue" : `issue #${number}`} in ${String(values.owner)}/${String(values.repo)}: ${oneLine(String(values.title), 200)}.`;
      },
      failed: { code: "not_found", message: "GitHub couldn't open the issue there.", hint: "Check the owner and the repository, and that it takes issues." },
    },
    {
      name: "github.comment",
      class: "act",
      summary: "Comment on a GitHub issue or pull request, as the person.",
      description: "Everyone who sees the issue sees it, and its watchers are told; it waits for the person's approval on their device.",
      args: [
        OWNER,
        REPO,
        NUMBER,
        { name: "body", type: "string", description: "The comment, as Markdown.", required: true, maxLength: 20000, label: "Comment" },
      ],
      output: { maxChars: 500 },
      examples: [
        {
          command: 'sylo app act --tool github.comment --arg owner=example --arg repo=garden --arg number=12 --arg "body=Done today."',
          description: "Ask to comment on issue 12.",
        },
      ],
      mapper: "github.comment@1",
      approval: { kind: "app", reaches: "others", pays: false },
      arguments: (values) => ({ owner: values.owner, repo: values.repo, issue_number: values.number, body: values.body }),
      map: (_data, values) => `Commented on ${String(values.owner)}/${String(values.repo)}#${String(values.number)}.`,
      failed: NOT_FOUND,
    },
  ],
};
