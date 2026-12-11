// Slack's curated tool under `sylo app`, at the toolkit version its connector entry pins: the one the entry needs. Every other Slack tool is
// found on demand in the toolkit's own catalogue. What a workspace's members wrote is outside content, read as any is (one line
// each, ids shown only when they look like ids).
import type { AppTools, ArgValues, Json } from "./app-tool.ts";
import { count, idOf, items, member, oneLine, text } from "./app-tool.ts";

/** A Slack channel's, group's or direct message's id: what `sylo app run --tool slack.channels` lists. */
const CHANNEL_ID = /^[CGD][A-Z0-9]{6,20}$/;

function channelKind(channel: Json): string {
  if (member(channel, "is_im") === true) {
    return "direct message";
  }
  return member(channel, "is_private") === true ? "private" : "public";
}

/** A channel Slack names: its name, kind and the line it is for. */
function channelWords(channel: Json, index: number): string {
  const name = text(member(channel, "name")) ?? "";
  const purpose = text(member(member(channel, "purpose"), "value")) ?? "";
  const kind = channelKind(channel);
  const members = count(member(channel, "num_members"));
  const facts = [
    kind,
    ...(member(channel, "is_archived") === true ? ["archived"] : []),
    ...(members === undefined ? [] : [`${members} ${members === 1 ? "member" : "members"}`]),
  ];
  const id = idOf(member(channel, "id"), CHANNEL_ID);
  return [
    `${index + 1}. ${name === "" ? "(no name)" : `#${oneLine(name, 80)}`} (${facts.join(", ")})${id === undefined ? "" : `\n   Id ${id}`}`,
    ...(purpose.trim() === "" ? [] : [`   ${oneLine(purpose, 200)}`]),
  ].join("\n");
}

/**
 * Conversations asked of Slack in one call. Slack's channel search reads a page of conversations and keeps those whose name, topic or purpose
 * match (it has no search of its own), so the page is as large as the app takes: a small page misses what a big workspace holds past it.
 */
const PAGE_SIZE = 500;
/** Calls one search makes at the most, so the first 4000 conversations of a workspace; each is a request of the person's minute. */
const MAX_CALLS = 8;
/** What Slack's cursor looks like: a base64 text. Anything else is never sent back. */
const CURSOR = /^[A-Za-z0-9+/=_-]{1,500}$/;

/** The cursor Slack handed over for the next page: none at the end. */
function cursorOf(data: Json): string | undefined {
  const next = text(member(member(data, "response_metadata"), "next_cursor"));
  return next === undefined || next === "" ? undefined : next;
}

/** How well a channel's name answers the words asked: its whole name, its start, any part of it, or only its topic or purpose. */
function nameRank(channel: Json, query: string): number {
  const asked = query.replace(/^#/, "").trim().toLowerCase();
  const name = (text(member(channel, "name")) ?? "").toLowerCase();
  if (asked === "") {
    return 3;
  }
  if (name === asked) {
    return 0;
  }
  if (name.startsWith(asked)) {
    return 1;
  }
  return name.includes(asked) ? 2 : 3;
}

function channelsWords(data: Json, values: ArgValues): string {
  const query = typeof values.query === "string" ? values.query : "";
  // The pages come in Slack's order; the channels named for the words come first, in that order within each kind.
  const ranked = items(member(data, "channels"))
    .map((channel, index) => ({ channel, index, rank: nameRank(channel, query) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index);
  const limit = typeof values.limit === "number" ? values.limit : 10;
  const shown = ranked.slice(0, limit).map((each) => each.channel);
  const partial = cursorOf(data) !== undefined;
  const notes = [
    ranked.length > shown.length ? `Showing ${shown.length} of ${ranked.length} matches. Use more exact words, or raise limit (30 at the most).` : "",
    partial ? "Not every channel of the workspace was searched, so more may match. Use more exact words, such as the start of the name." : "",
  ].filter((note) => note !== "");
  if (shown.length === 0) {
    return partial ? `No channel matches in the part of the workspace searched. ${notes.join(" ")}` : "No channel matches.";
  }
  return [...shown.map((channel, index) => channelWords(channel, index)), ...(notes.length === 0 ? [] : ["", ...notes])].join("\n");
}

/** The one search of the arguments: Slack lists public and private channels, without the archived, a page at a time. */
function searchArguments(values: ArgValues): Readonly<Record<string, unknown>> {
  return { query: values.query, limit: PAGE_SIZE, types: "public_channel,private_channel", exclude_archived: true };
}

export const SLACK_TOOLS: AppTools = {
  app: "slack",
  name: "Slack",
  version: "20261101_00",
  tools: [
    {
      name: "slack.channels",
      class: "read",
      summary: "Find the person's Slack channels by name, topic or purpose; gives each channel's id.",
      args: [
        { name: "query", type: "string", description: "Words in the channel's name or purpose, such as design.", required: true, maxLength: 100 },
        { name: "limit", type: "integer", description: "Most channels to list.", min: 1, max: 30, default: 10 },
      ],
      output: { maxChars: 4000 },
      examples: [{ command: "sylo app run --tool slack.channels --arg query=design", description: "Find the design channels." }],
      mapper: "slack.channels@2",
      arguments: searchArguments,
      pages: {
        max: MAX_CALLS,
        next: cursorOf,
        // A cursor not of Slack's form is not sent back: the reading ends there, and the words say the list is partial.
        arguments: (values, cursor) => {
          if (!CURSOR.test(cursor)) {
            throw new RangeError("not a Slack cursor");
          }
          return { ...searchArguments(values), cursor };
        },
        join: (pages, rest) => ({
          ok: true,
          channels: pages.flatMap((page) => items(member(page, "channels"))),
          response_metadata: { next_cursor: rest ?? "" },
        }),
      },
      map: channelsWords,
    },
  ],
};
