// The app API: the one table the device bridge, the pod's app-call desk and the create-an-app guide all read, so none of them can drift from the others.
// A method is `own` (the app's rows and state, no capability), `ui` (drawn by the device, never leaves it) or needs the named capability.

export const CAPABILITIES = [
  "ai",
  "ai.image",
  "ai.video",
  "ai.see",
  "ai.transcribe",
  "ai.embed",
  "web.search",
  "web.news",
  "memory.read",
  "memory.propose",
  "files",
  "notify",
  "net",
  "host.files",
  "host.fetch",
  "host.exec",
  "background",
  "task",
  "chat.post",
  "apps.call",
  "mepedia.read",
  "journal.read",
  "journal.write",
  "drive.read",
  "drive.write",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** `host.list` needs any one of the `host.*` capabilities. */
export type Need = "own" | "ui" | "host.any" | Capability;

export interface ApiMethod {
  readonly method: string;
  readonly need: Need;
  /** The shape of the one argument: the app writes `await sylo.call(method, args)`. */
  readonly args: string;
  readonly about: string;
}

export const API: readonly ApiMethod[] = [
  { method: "db.list", need: "own", args: "{table, query?: {limit?, after?}}", about: "Rows of one of the app's tables, newest first." },
  { method: "db.get", need: "own", args: "{table, id}", about: "One row, or null." },
  { method: "db.add", need: "own", args: "{table, row}", about: "Adds a row; answers it with its id." },
  { method: "db.update", need: "own", args: "{table, id, changes}", about: "Changes the named fields of a row." },
  { method: "db.remove", need: "own", args: "{table, id}", about: "Deletes a row." },
  { method: "db.query", need: "own", args: "{table, where?, order?, limit?, after?}", about: "Rows that match, ordered." },
  { method: "kv.get", need: "own", args: "{key}", about: "A small saved value, or null." },
  { method: "kv.set", need: "own", args: "{key, value}", about: "Saves a small value (at most 16 KiB)." },
  { method: "kv.delete", need: "own", args: "{key}", about: "Deletes a saved value." },
  { method: "kv.list", need: "own", args: "{prefix?}", about: "Keys that start with the prefix." },
  {
    method: "app.call",
    need: "own",
    args: "{action, args}",
    about: "Runs one of the app's actions, the same one your Sylo runs: list, get, add, update, remove or search on a declared table.",
  },
  {
    method: "context",
    need: "own",
    args: "{}",
    about: "The person's day: {timeZone, today: YYYY-MM-DD, now}; store day keys as `today`.",
  },
  {
    method: "view.report",
    need: "own",
    args: "{kind: exception|rejection|blocked|stalled, message?}",
    about: "The frame reports a screen's problem by itself; the kind and 160 characters of the message are kept.",
  },
  { method: "secrets.status", need: "own", args: "{}", about: "Which of the app's keys are set and when: names and dates, never a value." },
  { method: "secrets.ask", need: "ui", args: "{name}", about: "Opens the Keys sheet on the device so the person can type the key in." },
  { method: "ui.haptic", need: "ui", args: "{kind}", about: "A tap felt on the device." },
  { method: "ui.share", need: "ui", args: "{text}", about: "Opens the device's share sheet." },
  { method: "ui.toast", need: "ui", args: "{text}", about: "A short message over the screen." },
  { method: "ui.setTitle", need: "ui", args: "{text}", about: "The title in the app's header." },
  { method: "ai.ask", need: "ai", args: "{prompt, schema?}", about: "One question to the model; answers text or JSON. Metered." },
  { method: "ai.chat", need: "ai", args: "{messages: [{role, content}]}", about: "A short conversation with the model. Metered." },
  {
    method: "ai.image",
    need: "ai.image",
    args: "{prompt, shape?: square|wide|tall}",
    about: "Draws a picture and saves it as one of the app's files; answers its file id. Metered.",
  },
  {
    method: "ai.video",
    need: "ai.video",
    args: "{prompt, shape?: wide|tall|square, style?}",
    about: "Starts a short clip; answers a job id at once. Poll ai.job. Metered, a few a day.",
  },
  { method: "ai.job", need: "ai.video", args: "{id}", about: "Where a clip is: running, or done with its file id, or failed." },
  { method: "ai.see", need: "ai.see", args: "{file, prompt}", about: "Looks at one of the app's picture files and answers the question about it. Metered." },
  {
    method: "ai.transcribe",
    need: "ai.transcribe",
    args: "{file, words?: [up to 50], language?}",
    about: "The words said in one of the app's audio files; the person's own custom words always apply. Metered.",
  },
  { method: "ai.embed", need: "ai.embed", args: "{texts: [up to 32]}", about: "A vector for each text. Metered." },
  { method: "web.search", need: "web.search", args: "{q, limit?}", about: "Web search: titles, addresses and snippets. Metered." },
  { method: "web.news", need: "web.news", args: "{q, limit?}", about: "Recent news stories on a topic. Metered." },
  { method: "memory.search", need: "memory.read", args: "{q}", about: "Up to 20 notes that match." },
  { method: "memory.facts", need: "memory.read", args: "{about}", about: "Up to 20 facts about a subject." },
  {
    method: "memory.propose",
    need: "memory.propose",
    args: "{fact}",
    about: "A fact filed in the person's notes in this app's name, with no card; they can see and remove it.",
  },
  { method: "files.put", need: "files", args: "{name, type, data}", about: "Saves a file of the app's own." },
  { method: "files.read", need: "files", args: "{id}", about: "Reads one of the app's files." },
  { method: "files.list", need: "files", args: "{}", about: "The app's files." },
  { method: "files.remove", need: "files", args: "{id}", about: "Deletes one of the app's files." },
  { method: "notify", need: "notify", args: "{title, body}", about: "A push to the person's devices (at most 10 a day)." },
  { method: "remind", need: "notify", args: "{at, text}", about: "A reminder at a time." },
  {
    method: "net.fetch",
    need: "net",
    args: "{url, method?, headers?, body?}",
    about: "A web request from the cloud to a listed origin; public addresses only.",
  },
  {
    method: "sylo.task",
    need: "task",
    args: "{brief, title?}",
    about: "Starts a background task for your Sylo, like one the person asked for, but limited as work from outside. Answers its id; at most 20 a day.",
  },
  { method: "task.status", need: "task", args: "{id}", about: "Where a task this app started is: running, waiting, done, failed or stopped." },
  {
    method: "chat.post",
    need: "chat.post",
    args: "{text}",
    about: "A message in the person's chat, from your Sylo and labelled with the app (at most 10 a day).",
  },
  {
    method: "apps.call",
    need: "apps.call",
    args: "{app, action, args}",
    about: "Runs a declared action of another installed app the person has allowed, the same one that app's own screen and your Sylo run.",
  },
  { method: "mepedia.list", need: "mepedia.read", args: "{limit?}", about: "The person's Mepedia pages: address and title, newest first." },
  { method: "mepedia.get", need: "mepedia.read", args: "{address}", about: "One Mepedia page's article, by its address such as person/you." },
  { method: "journal.list", need: "journal.read", args: "{from, to, limit?}", about: "Journal items of the days from..to (YYYY-MM-DD), newest first." },
  {
    method: "journal.write",
    need: "journal.write",
    args: "{ask, done}",
    about: "One line in the person's journal, shown as written by this app (at most 20 a day).",
  },
  { method: "drive.list", need: "drive.read", args: "{path?, query?, limit?}", about: "Files in the person's Drive, in the folders the person allowed." },
  { method: "drive.search", need: "drive.read", args: "{q, limit?}", about: "Drive files whose name or folder matches, in the folders the person allowed." },
  {
    method: "drive.read",
    need: "drive.read",
    args: "{id, from?, max?}",
    about: "The words read from a Drive file, or with {id, bytes: true} its bytes (at most 150 KiB).",
  },
  {
    method: "drive.write",
    need: "drive.write",
    args: "{name, type, data, path?}",
    about: "Saves a real file in the person's Drive, shown as made by this app.",
  },
  {
    method: "drive.mkdir",
    need: "drive.write",
    args: "{path}",
    about: "Checks a folder path is one the app may write in; a Drive folder exists once a file is in it.",
  },
  { method: "drive.move", need: "drive.write", args: "{id, name?, path?}", about: "Renames a Drive file or moves it to another allowed folder." },
  { method: "host.list", need: "host.any", args: "{}", about: "The computers linked to the person and what each can do." },
  { method: "host.files.list", need: "host.files", args: "{path, host?}", about: "Folders and files on the person's Mac." },
  { method: "host.files.find", need: "host.files", args: "{path, name, host?}", about: "Finds files on the Mac by name." },
  { method: "host.files.read", need: "host.files", args: "{path, host?}", about: "Reads a file on the Mac." },
  {
    method: "host.fetch",
    need: "host.fetch",
    args: "{url, pick?: [paths], host?}",
    about: "A GET request made from the Mac, so http://127.0.0.1 is the Mac itself. The whole body, up to 120 KiB.",
  },
  {
    method: "host.exec",
    need: "host.exec",
    args: "{language, code, seconds, changes?, host?}",
    about: "Runs a program on the Mac as the person, within what that Mac allows. Without changes it only looks: no writes, no network.",
  },
] as const;

const BY_METHOD: ReadonlyMap<string, ApiMethod> = new Map(API.map((entry) => [entry.method, entry]));

export function apiMethod(method: string): ApiMethod | undefined {
  return BY_METHOD.get(method);
}

/** Methods an app may call with no capability, and those the device answers itself. */
export const OWN_METHODS: readonly string[] = API.filter((entry) => entry.need === "own").map((entry) => entry.method);
export const UI_METHODS: readonly string[] = API.filter((entry) => entry.need === "ui").map((entry) => entry.method);

/** The capability each capability-gated method needs, as the bridge's allow-list reads it (`host.list` takes any `host.*`, so it is not here). */
export const CAPABILITY_OF: Readonly<Record<string, Capability>> = Object.fromEntries(
  API.filter((entry): entry is ApiMethod & { need: Capability } => (CAPABILITIES as readonly string[]).includes(entry.need)).map((entry) => [
    entry.method,
    entry.need,
  ]),
);

/** Whether a method may run for an app holding `granted`. `false` for a method the table does not know. */
export function methodAllowed(method: string, granted: readonly string[]): boolean {
  const entry = BY_METHOD.get(method);
  if (entry === undefined) {
    return false;
  }
  if (entry.need === "own" || entry.need === "ui") {
    return true;
  }
  if (entry.need === "host.any") {
    return granted.some((name) => name.startsWith("host."));
  }
  return granted.includes(entry.need);
}

/** The reference table the create-an-app guide carries, from the same rows. */
export function apiReference(): string {
  const need = (entry: ApiMethod): string => {
    if (entry.need === "own" || entry.need === "ui") {
      return "none";
    }
    return entry.need === "host.any" ? "any host.*" : entry.need;
  };
  return [
    "| Method | Arguments | Needs | What it does |",
    "|---|---|---|---|",
    ...API.map((entry) => `| \`${entry.method}\` | \`${entry.args}\` | ${need(entry)} | ${entry.about}|`),
  ].join("\n");
}
