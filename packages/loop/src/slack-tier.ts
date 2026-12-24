// The tool classes of a Slack-origin turn (the Slack gateway spec, 3.3). A Slack turn is the linked person's words at reduced authority: what it may do depends on
// where the words came from, a direct message (`dm`) or a channel thread (`channel`, whose replies every member reads).
//
//   never    Vault, Personal Info, settings and keys, contacts and people, connecting or disconnecting anything, Code and the person's machines. Nowhere from Slack.
//   dm       The person's own stored data (notes, memory, to-dos, calendar, mail, files, documents, journal), starting a task, and anything that ends in a card. DM only.
//   channel  The open web, the thread's own structure (reply, react, skip), and sums and the clock that read no stored data. DM and channel.
//   (none)   A command with no entry here is refused in both: the table fails closed, so a command added next month is shut until someone classifies it.
//
// The commands of the person's own apps (a Hub app, an app installed from a bundle) are made from what they installed, so no table can name them. One that our own code
// knows only reads (`CommandLine.appReads`) is the person's stored data, `dm`; any other has no class: a `read` only the app's manifest vouches for, and a Hub app's tool that
// has saved items, files or a notice to use, are among them.
//
// The class is a fact of the catalogue's structure, `<namespace> <action>`, never of the words of a message or of a command's arguments (AGENTS.md, "No gates on
// wording"). The tool boundary (`syloAgentTool`, `ToolExtras.slack`) asks `slackBarred`; `provoked.slack.test.ts` walks every command line the product builds and
// fails on an unclassified one. Where a command could go either way it is put in the stricter class, and the comment says why.
import type { ModelError } from "@sylo/cli/output";

export type SlackClass = "never" | "dm" | "channel";

/** Where a Slack turn came from: a direct message to the person's own Sylo, or a thread in a channel. */
export type SlackTier = "dm" | "channel";

/**
 * What a host says of a turn: `dm` or `channel` for a Slack turn it placed, `unplaced` for one that came from Slack and it cannot place (every command is then refused, and the
 * prompt is a channel's), and undefined for a turn that did not come from Slack.
 */
export type SlackTurn = SlackTier | "unplaced";

const NEVER: readonly string[] = [
  // Vault: logins, cards, autonomy. Opens a card on a device; Slack text can approve nothing and never reaches the Vault.
  "vault login-add",
  "vault login-edit",
  "vault card-add",
  "vault card-edit",
  "vault details-ask",
  "vault autonomy",
  // Personal Info (details): the person's own emails, phones, addresses, ids, and their people.
  "details add",
  "details list",
  "details remove",
  // Contacts and people: a list of who they are linked with, what those people wrote, and words sent to one in the person's name.
  "people ask",
  "people inbox",
  "people list",
  "people tell",
  "people withdraw",
  // Code and the person's machines: starting or steering Code, running code, driving the Mac. `mac *` is all never: it reads their mail, messages, files and contacts
  // off their machine, which is neither a stored-data read the channel may make nor one a DM needs from Slack.
  "computer run",
  "computer exec",
  "computer read",
  "computer write",
  "computer edit",
  "computer jobs",
  "computer files",
  "computer mcp",
  "computer land",
  "remote answer",
  "remote interrupt",
  "remote list",
  "remote mark",
  "remote read",
  "remote resume",
  "remote search",
  "remote send",
  "remote start",
  "remote status",
  "remote stop",
  "mac app-launch",
  "mac calendar-add",
  "mac calendar-change",
  "mac calendar-delete",
  "mac calendar-list",
  "mac click",
  "mac code-exec",
  "mac contacts-export",
  "mac contacts-find",
  "mac do",
  "mac files-find",
  "mac files-folder",
  "mac files-list",
  "mac files-move",
  "mac files-read",
  "mac files-share",
  "mac files-trash",
  "mac files-write",
  "mac key",
  "mac look",
  "mac mail-draft",
  "mac mail-read",
  "mac mail-search",
  "mac mail-send",
  "mac menu",
  "mac messages-chats",
  "mac messages-open",
  "mac messages-read",
  "mac messages-send",
  "mac notes-add",
  "mac notes-append",
  "mac notes-delete",
  "mac notes-read",
  "mac notes-search",
  "mac obsidian-read",
  "mac obsidian-search",
  "mac obsidian-vaults",
  "mac obsidian-write",
  "mac open",
  "mac scroll",
  "mac software-check",
  "mac software-install",
  "mac software-install-file",
  "mac status",
  "mac type",
  "mac use",
  "mac wait",
  "mac whatsapp-open",
  "mac whatsapp-send",
  // Connecting or disconnecting anything: a connector, an installed app, a skill source.
  "app add",
  "app remove",
  "bundle back",
  "bundle draft",
  "bundle install",
  "bundle put",
  "bundle remove",
  "bundle use",
  // Settings: what the feed covers; the Locked folder, which the person opens on their own device.
  "feed brief-set",
  "files open-locked",
  // The browser lines (a task's own catalogue): sign-in, keys and payment on the person's Chrome and Vault, and page-driving in their signed-in browser.
  "browser act",
  "browser back",
  "browser click",
  "browser drag",
  "browser extract",
  "browser fill",
  "browser forward",
  "browser hover",
  "browser keep",
  "browser look",
  "browser observe",
  "browser open",
  "browser pay",
  "browser press",
  "browser reload",
  "browser scroll",
  "browser select",
  "browser signin",
  "browser tabs",
  "browser type",
  "browser upload",
  "browser wait",
  // Staff tools, not the person's: shut where nothing names a reason to open them.
  "hq activity",
  "hq assign",
  "hq attention",
  "hq batch",
  "hq comment",
  "hq compare",
  "hq feature",
  "hq home",
  "hq issue",
  "hq search",
  "hq snooze",
  "hq spend",
  "hq status",
  "test send",
  // A Slack reaction is not the person's tap: "do what the reaction said yes to" is approval, and Slack text approves nothing. `chat send` writes into other chats and tasks.
  "chat act",
  "chat send",
  // Work that runs later or elsewhere without this turn's tier: a task (`task start`, `task steer`) and a routine or standing hold run as a separate run that does not
  // inherit a Slack turn's tier, so a Slack turn does not start or steer them (the person does, in the app).
  // Routed commands: `task cancel`, `task peek` and `task read` are carried out as `remote stop`, `remote status` and `remote read` when their id (or, for a bare peek, the chat's
  // lanes) names a coding session, and the gate sees only the outer line, so each is classed by its strictest route target.
  "task cancel",
  "task peek",
  "task read",
  "task start",
  "task steer",
  "schedule create",
  "schedule update",
  "schedule run",
  "schedule resume",
  "ledger hold",
];

const DM: readonly string[] = [
  // Connected apps: reads, drafts, and acts that end in a card.
  "app act",
  "app draft",
  "app help",
  "app run",
  "app search",
  "bundle actions",
  "bundle check",
  "bundle find",
  "bundle glyphs",
  "bundle list",
  "bundle share",
  "bundle show",
  "bundle template",
  // About: its answer is built from the person's connected apps and what the catalogue offers them, so it is not a thing a channel may print.
  "about show",
  "calc run",
  "calendar add",
  "calendar cancel",
  "calendar change",
  "calendar list",
  "calendar read",
  "call get",
  "call start",
  // Chat: asking on a card, and the person's other chats and attachments.
  "chat ask",
  "chat file",
  "chat read",
  "chat threads",
  "doc delete",
  "doc list",
  "doc read",
  "doc show",
  "doc write",
  "feed brief",
  "feed delete",
  "feed list",
  "feed post",
  "feed refresh",
  "files folder",
  "files folders",
  "files info",
  "files list",
  "files look",
  "files move",
  "files read",
  "files save",
  "files trash",
  "files usage",
  "image make",
  "video make",
  "journal day",
  "journal list",
  "journal summary",
  "ledger again",
  "ledger ask",
  "ledger clear",
  "ledger close",
  "ledger lane",
  "ledger show",
  "mail count",
  "mail draft",
  "mail filter",
  "mail read",
  "mail search",
  "mail send",
  "mail tidy",
  "memory review",
  "memory show",
  "memory write",
  "music add",
  "music list",
  "music make",
  "music playlist",
  "note add",
  "note forget",
  "note list",
  "note profile",
  "note remove",
  "note search",
  "note subjects",
  "page correct",
  "page forget",
  "page list",
  "page read",
  "page write",
  "remind add",
  "remind cancel",
  "remind change",
  "remind list",
  "schedule cancel",
  "schedule list",
  "schedule pause",
  "skill accept",
  "skill back",
  "skill dismiss",
  "skill inspect",
  "skill made",
  "skill pin",
  "skill read",
  "skill restore",
  "skill save",
  "skill search",
  // A task's own commands and the reads of tasks. Starting and steering one is `never` from Slack, above.
  "task ask",
  "task finish",
  "task look",
  "task step",
  "task windows",
  "todo add",
  "todo done",
  "todo list",
  "todo remove",
  "todo undo",
];

const CHANNEL: readonly string[] = [
  // The open web: what anyone could read. `web places` takes an address the model writes.
  "web read",
  "web search",
  "web places",
  // The thread's own structure. A turn cannot answer without them, so they stay usable in every tier: reply to a message here, react, and skip an onboarding step.
  "chat reply",
  "chat react",
  "chat skip",
  // A sum reads nothing stored.
  "calc eval",
  // The clock. It reads the person's time zone, which their reply already says in the thread, and keeps the zone they state.
  "time now",
  "time set",
  // A forecast for a place the model names; the person's unit preference is the only thing read, and it is no more than the words of the answer.
  "weather forecast",
  // A fixed manual of how a reply is laid out, with nothing of the person's in it.
  "ui show",
  // Offers a card under the reply and reads nothing of the person's: a fixed line and a block.
  "ui ask",
];

const entries = (names: readonly string[], kind: SlackClass): [string, SlackClass][] => names.map((name) => [name, kind]);

/** `<namespace> <action>` to its class. A name in two lists is a mistake the module refuses to load with. */
export const SLACK_CLASSES: ReadonlyMap<string, SlackClass> = (() => {
  const all = new Map<string, SlackClass>();
  for (const [name, kind] of [...entries(NEVER, "never"), ...entries(DM, "dm"), ...entries(CHANNEL, "channel")]) {
    if (all.has(name)) {
      throw new Error(`slack-tier: ${name} is classified twice`);
    }
    all.set(name, kind);
  }
  return all;
})();

/** The class of one command, or undefined for one that has none: which is refused in every tier. */
export function slackClassOf(namespace: string, action: string): SlackClass | undefined {
  return SLACK_CLASSES.get(`${namespace} ${action}`);
}

/** The class of an action of one of the person's apps that only reads (`CommandLine.appReads`): it answers their stored data, which a channel's members may not see. */
export const SLACK_APP_READ: SlackClass = "dm";

/** Whether a command of class `kind` may run in a turn of tier `tier`. No class never may. */
export function slackMayRun(kind: SlackClass | undefined, tier: SlackTurn): boolean {
  return tier !== "unplaced" && (kind === "channel" || (kind === "dm" && tier === "dm"));
}

/** What a command a Slack turn may not make answers: fixed words that echo nothing of the command, and none of the thread. */
export const SLACK_REFUSAL: ModelError = Object.freeze({
  code: "not_allowed",
  message: "Nothing ran: this can't be done from Slack.",
  hint: "Say so in your reply, and tell the person they can do it in the Sylo app.",
});

const NAMESPACES: ReadonlySet<string> = new Set([...SLACK_CLASSES.keys()].map((name) => name.split(" ")[0] ?? ""));

/** Whether a namespace is one of the table's: the manual of any other (a person's Hub app, whose title the help index lists) is theirs, so a channel does not read it. */
export function slackKnowsNamespace(namespace: string | undefined): boolean {
  return namespace !== undefined && NAMESPACES.has(namespace);
}
