/**
 * The scripted host: a pretend Mac that runs coding sessions, for renders, tests and a first look. It is a `CodeSource` (./source.ts) like the live one,
 * so every screen, press and word goes through the code a real session's does. Its lines are the host's own short words (device-host spec, rule 45); it
 * answers the way the wire does (an open question holds the run until it is answered, an interrupt ends the turn, a start in a folder makes a run), and it
 * never starts a program; the files it holds are a few of its own (./fixture-files.ts).
 *
 *   const source = createFixture("approval", { pace: 1 });
 *
 * Scenarios, by name: picker (three computers: Bison, a MacBook Pro that needs access, a Studio that is idle; `pickeroff` is the same with Remote off on the Pro) · none (no Mac linked) · remoteoff (Remote is off on the Mac) · twooff (off on one of two) · nofolders (on, nothing to start in yet) · access (a session in Documents) · empty · few · many · streaming · approval · question · interrupted · finished · offline · signedout · signedouttwo · mixed · files
 * (Claude Code and Codex sessions side by side, on two Macs, the sort of everyday work a person hands them besides code).
 * `pace` scales every pause in a script (0.4 is quick); `hold` freezes the script where the scenario leaves it, for a still picture.
 */

import { kindOfMime } from "@sylo/protocol/client/attachments";
import { ATTACHED_ALONE, NOTE_HEAD } from "@sylo/protocol/client/remote-said";
import type { WorkSource } from "@sylo/protocol/client/work-source";

import { arrivalText, sameLine } from "@/features/chat/dev/talk-text";

import { filePartOf, listingOf } from "./fixture-files";
import { createPictureHost } from "./fixture-pictures";
import type { HarnessId } from "./harness";
import type { CodeState, Host, Session } from "./model";
import type { CameBack } from "./send-row";
import type { Ask, Change, CodeSource, CodeTask, FilePart, Folder, Listing, ModelChoice, Outcome, ReadAnswer, ReadResult, Snapshot, StartArgs } from "./source";

export const SCENARIOS = [
  "none",
  "chips",
  "empty",
  "few",
  "many",
  "streaming",
  "approval",
  "question",
  "interrupted",
  "finished",
  "offline",
  "signedout",
  "signedouttwo",
  "mixed",
  "resumed",
  "files",
  "bysylo",
  "gaps",
  "two",
  "long",
  "big",
  "huge",
  "twin",
  "twintasks",
  "background",
  "backgroundlong",
  "backgroundlongdone",
  "backgroundstep",
  "remoteoff",
  "twooff",
  "picker",
  "pickeroff",
  "states",
  "nofolders",
  "access",
  "pictures",
  "gallery",
  "invisible",
] as const;
export type Scenario = (typeof SCENARIOS)[number];

export function isScenario(name: string | undefined): name is Scenario {
  return SCENARIOS.some((each) => each === name);
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const MAC = "host-bison";
const STUDIO = "host-studio";
const PRO = "host-pro";
const AIR = "host-air";
const MINI = "host-mini";
const IMAC = "host-imac";
const OFFICE = "host-office";
const hex = (n: number) => `r${n.toString(16).padStart(16, "0")}`;
const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

interface Beat {
  /** Pause before it (ms, times pace). */
  readonly wait: number;
  readonly lines?: readonly string[];
  readonly state?: CodeState;
  readonly ask?: { readonly tool: string; readonly input: string };
  /** The other program that was writing the session stops: the next list no longer marks it. */
  readonly stopsElsewhere?: true;
}

/** A background task of a scripted session, with the lines it would read as (a sub-agent's transcript, or what a command printed). */
interface FixtureTask extends Omit<CodeTask, "facts"> {
  readonly lines: readonly string[];
  /** What the Mac's records would add up to: when it started (ms before the fixture was made), how long it ran if it has ended, and what it spent. */
  readonly spent?: { readonly model?: string; readonly ago: number; readonly ran?: number; readonly tokens: number; readonly uses: number };
}

interface Rec {
  session: Session;
  lines: string[];
  beats: Beat[];
  onAllow: Beat[];
  onDeny: Beat[];
  tasks?: readonly FixtureTask[];
  /** The model a session started at the computer last answered with, as the Mac names it in a read (capability `remote_model`). */
  model?: string;
  /** The lines (by index in `lines`) your Sylo sent, as the edge marks them for a connection that speaks `remote_by_sylo`. */
  bySylo?: readonly { at: number; from?: WorkSource }[];
  /** How long before the fixture was made each line (by index in `lines`) was said, as the Mac's records say when (capability `remote_line_times`); 0 or none: the record says none. */
  ago?: readonly number[];
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The words of the transcripts

const started = (model = FIXTURE_OWN_MODEL) => `started: model ${model}, session 7c1b2a90-4d5e-4f60-8a71-0b9c3d2e1f40, permissions bypassPermissions`;
/** What the pretend Mac's program offers (rule 1044): the sort of list Claude Code gives, a one-million-token Opus among it. */
export const FIXTURE_MODELS: readonly ModelChoice[] = [
  { value: "default", name: "Default (recommended)", description: "Use the default model (currently Opus 5.5) \u00b7 $4/$20 per Mtok" },
  { value: "opus", name: "Opus", description: "Opus 5.5 \u00b7 Best for everyday, complex tasks \u00b7 $4/$20 per Mtok" },
  { value: "opus[1m]", name: "Opus (1M context)", description: "Opus 5.5 with 1M context \u00b7 Best for a very long session or a very large codebase" },
  { value: "sonnet", name: "Sonnet", description: "Sonnet 5.5 \u00b7 Efficient for routine tasks \u00b7 $2/$10 per Mtok" },
  { value: "haiku", name: "Haiku", description: "Haiku 5.5 \u00b7 Fastest for quick answers \u00b7 $0.10/$0.50 per Mtok" },
];
/** The model the pretend Mac's sessions start on, as the program names it in full: what Default is. */
export const FIXTURE_OWN_MODEL = "claude-opus-5-5";
/** What each listed name starts a session on, as the program reports it in full (a started line names the model in full, rule 45). */
const FIXTURE_FULL: Readonly<Record<string, string>> = {
  opus: "claude-opus-5-5",
  "opus[1m]": "claude-opus-5-5[1m]",
  sonnet: "claude-sonnet-5-5",
  haiku: "claude-haiku-5-5",
};
const fullModel = (model: string | undefined): string => (model === undefined ? FIXTURE_OWN_MODEL : (FIXTURE_FULL[model] ?? `claude-${model}`));

const says = (text: string) => `says: ${text}`;
const uses = (tool: string, detail: string) => `uses ${tool}: ${detail}`;
const returned = (text: string) => `tool returned: ${text}`;
const failed = (text: string) => `tool failed: ${text}`;
const finished = (text: string, turns: number, seconds: number) => `finished (success): ${text}; ${turns} turns, ${seconds}s`;

const SYNC_BUG: readonly string[] = [
  started(),
  says("I’ll start by finding where the offline queue is flushed and why a second device can replay it."),
  `${uses("Grep", "flushQueue")}\n${uses("Read", "src/sync/queue.ts")}`,
  returned("src/sync/queue.ts:42 export async function flushQueue(db, send) {"),
  returned(
    "export async function flushQueue(db: Db, send: Send) { const rows = await db.pending(); for (const row of rows) { await send(row); await db.clear(row.id); } }",
  ),
  says(
    "Found it. `flushQueue` sends a row and clears it afterwards, so a crash between the two replays that row on the next launch. The fix is to mark the row sent in the same transaction as the send’s receipt.",
  ),
  uses("Edit", "src/sync/queue.ts"),
  returned("The file src/sync/queue.ts has been updated."),
  says("Now a test that kills the process between the send and the clear."),
  uses("Write", "src/sync/queue.replay.test.ts"),
  returned("File created successfully at src/sync/queue.replay.test.ts"),
];

// A session you carried on from here: the conversation as it stood (its own transcript) and what the run that carries it on has done since
const SYNC_BUG_BEFORE: readonly string[] = [`you said: Fix the sync bug in the offline queue`, ...SYNC_BUG.slice(1)];
const SYNC_BUG_CARRIED: readonly string[] = [
  says("Ran the new test: it fails without the fix and passes with it."),
  uses("Bash", "pnpm test -- src/sync/queue.replay.test.ts"),
  returned("1 passed"),
  says("The replay test is in and green. Nothing else in the queue changed."),
  finished("The replay test passes with the fix in.", 2, 41),
];

const THEME_TOGGLE: readonly string[] = [
  started("claude-sonnet-4-5"),
  says("Looking at how Appearance stores its choice before I add the toggle."),
  `${uses("Glob", "src/**/Appearance*.tsx")}\n${uses("Read", "src/features/settings/AppearanceScreen.tsx")}`,
  returned("src/features/settings/AppearanceScreen.tsx"),
  returned("export function AppearanceScreen() { const scheme = useLook((s) => s.scheme); ... }"),
  says("The look store already has a `scheme` of light, dark or system. I’ll add the row to Appearance and read it where the theme is chosen."),
  uses("Edit", "src/features/settings/AppearanceScreen.tsx"),
];

const USAGE_REFACTOR: readonly string[] = [
  "you said: Refactor the usage windows into one hook",
  says("Three screens each read the usage windows and format them. I’ll move that into `useUsageWindows` and have the screens call it."),
  `${uses("Read", "src/usage/WindowsCard.tsx")}\n${uses("Read", "src/usage/Header.tsx")}`,
  returned("WindowsCard.tsx 84 lines"),
  returned("Header.tsx 61 lines"),
  uses("Write", "src/usage/useUsageWindows.ts"),
  returned("File created successfully at src/usage/useUsageWindows.ts"),
  says("Done. The three screens now call `useUsageWindows`, and the formatting lives in one place. The typecheck passes. Want me to open a pull request?"),
  finished("Done. The three screens now call useUsageWindows.", 3, 48),
];

const PR_SUMMARY: readonly string[] = [
  started("claude-haiku-4-5"),
  uses("Bash", "gh pr list --state open --json number,title"),
  returned('[{"number":1175,"title":"Relay bridge: look at a connection’s port again at every sweep"}]'),
  says("There are nine open pull requests. Four are ready, three are drafts, and two wait on a security pass."),
  finished("Nine open: four ready, three drafts, two waiting on a security pass.", 2, 19),
];

const FILES_TALK: readonly string[] = [
  started(),
  says("Fix the replayed queue rows, and write down what changed."),
  `${uses("Read", "src/sync/queue.ts")}\n${uses("Write", "docs/sync-fix.md")}\n${uses("Write", "/Users/maya/Evidence/owner-proxy/report.md")}`,
  returned("File created successfully at docs/sync-fix.md"),
  says(
    "Done. The write-up is in [sync-fix.md](docs/sync-fix.md), with the latency chart in [queue-latency.png](docs/queue-latency.png) and the plan in [test-plan.pdf](docs/test-plan.pdf). The change itself is in [queue.ts](src/sync/queue.ts:6). The notes at [.env](.env) were not read. Everything else is under [src/](src/) and [docs](docs); the old copy is in [archive/](../archive/). The owner pass is in [owner-proxy](~/Evidence/owner-proxy), and its report is in [report.md](report.md).",
  ),
  finished("Done. The write-up is in docs/sync-fix.md.", 2, 41),
];

// The "pictures" scenario: a session whose transcript holds pictures of every kind the host lists (device-host spec, rule 45): a typed turn's two, the Sylo Pod's relay,
// a tool result's, and a turn whose pictures are gone, will not load, are too big, or load on the second try. The host's line for a picture is `picture: <line> <n> <type> <name>`.
const PICTURES_TALK: readonly string[] = [
  started(),
  "you said: [picture] [picture] What do these two screenshots show?",
  "picture: 21 1 image/png Screenshot 2026-11-10 at 01.48.25.png",
  "picture: 21 2 image/png checker.png",
  says("The first is a sunset gradient, the second a green checker."),
  "you said: Here is the one I sent from Sylo.",
  "picture: 32 1 image/png Pasted image 2026-11-10 01.48.25.png",
  says("Got it: orange stripes."),
  uses("Read", "docs/queue-latency.png"),
  returned(""),
  "picture: 41 1 image/png queue-latency.png",
  says("That is the latency chart: flat after the fix."),
  "you said: [picture] [picture] [picture] [picture] [picture] Five more, and they do not all come.",
  "picture: 50 1 image/png gone.png",
  "picture: 50 2 image/png broken.png",
  "picture: 50 3 image/png huge.png",
  "picture: 50 4 image/png checker.png",
  "picture: 50 5 image/png contact-sheet-landscape.png",
  says("One is gone, one never loads, one is too big, and two are here, one of them a contact sheet."),
  "you said: [picture] This one fails once, then comes when you tap it.",
  "picture: 51 1 image/png retry.png",
  says("Tap it to try again."),
];

// The "gallery" scenario: what a session hands over with SendUserFile (device-host spec, rule 45): a `sent:` block for each call (which of the record's pictures are its, and
// the words it sent), then a `picture:` block for each file. Seven pictures and a caption, then two with none; the viewer pages across just one call's pictures.
const GALLERY_TALK: readonly string[] = [
  started(),
  "you said: Send me the drawings and the four renders.",
  says("On it."),
  uses("SendUserFile", ""),
  "sent: 1 7 Site plan, ground floor and elevation at 300 dpi, then four concept renders: street entrance, lobby, private car gate, tower from the street.",
  "picture: 63 1 image/png site-plan.png",
  "picture: 63 2 image/png ground-floor.png",
  "picture: 63 3 image/png elevation.png",
  "picture: 63 4 image/png street-entrance.png",
  "picture: 63 5 image/png lobby.png",
  "picture: 63 6 image/png car-gate.png",
  "picture: 63 7 image/png tower.png",
  returned("7 files delivered to user."),
  says(
    "Yes. The penthouse tower replaces Central Park Tower on its real site. I have sent you the site plan, ground floor and elevation, plus four of the generated images.",
  ),
  "you said: And the two section cuts?",
  uses("SendUserFile", ""),
  "sent: 1 2",
  "picture: 66 1 image/png section-a.png",
  "picture: 66 2 image/png section-b.PNG",
  returned("2 files delivered to user."),
  says("Both cuts are with you."),
];

const POD_TRACE: readonly string[] = [
  "you said: Trace why the Pod restarts at night",
  says("The restarts line up with the 03:10 log rotation. I’m reading the unit file to see what it does on a signal."),
  uses("Bash", "systemctl cat sylo-pod"),
  returned("[Service] ExecReload=/bin/kill -HUP $MAINPID  Restart=on-failure"),
];

// The "mixed" scenario: a Codex run tidying a folder, a Codex run renaming photos, a Claude Code session turning notes into a team update, and a few more.
// A Codex run's lines are the host's own, as a Claude Code run's are (rule 70): its commands show as Bash, a change of files as Edit.
// A session with background tasks: two going (a sub-agent that audits the spec and a dev server) and one that finished (a sub-agent that read the tests).
const BACKGROUND_TALK: readonly string[] = [
  started(),
  `you said: Run the dev server, then have one helper audit the spec and another read the tests`,
  says("On it. The dev server is up in the background, and two helpers are reading the spec and the tests."),
  uses("Bash", "pnpm dev --port 4310 (in the background)"),
  returned("Output is being written to a file"),
  uses("Task", "Audit docs/specs/device-host/v1.md against the code"),
  returned("Task started"),
  uses("Task", "Read the remote tests and list what they cover"),
  returned("Task started"),
  says("Everything is going. I’ll report when the helpers are back."),
];
const BACKGROUND_TASKS: readonly FixtureTask[] = [
  {
    id: "a7f3c91e2b",
    kind: "agent",
    state: "running",
    text: "Audit the device host spec against the code",
    spent: { model: "claude-sonnet-5-5", ago: 14 * MIN + 17_000, tokens: 477_600, uses: 192 },
    lines: [
      "you said: Audit docs/specs/device-host/v1.md against the code and list every rule the code does not keep. Read the spec first, rule by rule, and note each rule that names a function or a file. Find that function or file in apps/desktop/src-tauri and read it, then say whether the code keeps the rule, with the line that does or does not. Do not change any file; this is a read only pass. Give the list in the order the spec has the rules, two lines to each.",
      says("Reading the spec first, then the host code it describes."),
      uses("Read", "docs/specs/device-host/v1.md"),
      returned("v1.md 1204 lines"),
      says("Rules 1 to 120 read. The host keeps them. Rule 45 says a run’s lines are described by one function; the code does that."),
      ...Array.from({ length: 13 }, (_, i) => [
        uses("Read", `/Users/me/Developer/sylo-cloud/apps/desktop/src-tauri/host-core/src/code/part${i + 1}.rs`),
        returned(`part${i + 1}.rs 212 lines`),
      ]).flat(),
      uses("Grep", "fn describe in apps/desktop/src-tauri/host-core"),
      returned("harness.rs:412 pub fn describe(line: &str) -> Option<String>"),
    ],
  },
  {
    id: "bn62g2bmx",
    kind: "shell",
    state: "running",
    text: "pnpm dev --port 4310",
    spent: { ago: 3 * MIN + 23_000, tokens: 0, uses: 0 },
    lines: [
      "output: > sylo@0.0.0 dev /Users/me/Developer/sylo-cloud",
      "output: > vite --port 4310",
      "output:   VITE v7.1.2  ready in 612 ms",
      "output:   Local:   http://localhost:4310/",
      "output: 12:04:31 [vite] hmr update /src/app.tsx",
    ],
  },
  {
    id: "a1d08c44f6",
    kind: "agent",
    state: "finished",
    text: "Read the remote tests and list what they cover",
    spent: { model: "claude-opus-5-5", ago: 9 * MIN, ran: 2 * MIN + 41_000, tokens: 41_200, uses: 12 },
    lines: [
      `you said: Read the remote tests and list what they cover`,
      uses("Read", "apps/app/src/apps/code/store.test.ts"),
      returned("store.test.ts 474 lines"),
      says(
        "They cover opening a session at its end, paging up, the poll slowing down when quiet, sends that fail and are tried again, and the approval cards.",
      ),
      finished("Read the tests: 6 groups.", 2, 41),
    ],
  },
];

// A sub-agent whose transcript is far longer than a page (the host reads 60 lines at a time): its brief, then rounds of its words with the calls it made under
// them (one host line carries both, as the Mac writes them) and what each returned. It opens at its newest page and the pages above come as the top is reached.
const LONG_TASK: FixtureTask = {
  id: "c4e9b05d71",
  kind: "agent",
  state: "running",
  text: "Walk the offline queue and list every race",
  spent: { model: "claude-opus-5-5", ago: 41 * MIN, tokens: 1_480_000, uses: 640 },
  lines: [
    "you said: Walk the offline queue from enqueue to flush and list every place two writers can race. Read each file in src/sync in order, say what you found after every few files, and keep a running list of the races with the line that shows each one. Do not change any file.",
    ...Array.from({ length: 150 }, (_, i) => [
      `${says(`Round ${i + 1}: reading the next part of the queue before I say what races there.`)}\n${uses("Read", `src/sync/part${i + 1}.ts`)}`,
      returned(`part${i + 1}.ts 212 lines`),
      uses("Grep", `lock in src/sync/part${i + 1}.ts`),
      returned(`part${i + 1}.ts:${40 + (i % 90)} const lock = acquire(queue)`),
    ]).flat(),
    says("That is every file in src/sync read. Two writers can race at flush and at the retry timer; the list is above."),
  ],
};

// A sub-agent that made call after call and said nothing: its newest page folds to its brief and one row of steps, which fits the screen with lines still above it.
const CALLS_TASK: FixtureTask = {
  id: "e1a6d93f48",
  kind: "agent",
  state: "running",
  text: "Find every caller of the queue lock",
  spent: { model: "claude-sonnet-5-5", ago: 9 * MIN, tokens: 310_000, uses: 150 },
  lines: [
    "you said: Find every caller of acquire(queue) in the repository and list the file and line of each. Do not change any file.",
    ...Array.from({ length: 75 }, (_, i) => [
      uses("Grep", `acquire(queue) in src/part${i + 1}`),
      returned(`src/part${i + 1}.ts:${10 + i} acquire(queue)`),
    ]).flat(),
  ],
};

// A sub-agent that finished with one call: its page is longer than a screen and ends on a run of a single step ("Worked · 1 step") under its last words.
const STEP_TASK: FixtureTask = {
  id: "f2b7e1a903",
  kind: "agent",
  state: "finished",
  text: "Read the queue and name the one lock",
  spent: { model: "claude-sonnet-5-5", ago: 12 * MIN, ran: 5 * MIN, tokens: 96_000, uses: 41 },
  lines: [
    "you said: Read the offline queue and tell me which single lock the flush and the retry timer both take. Do not change any file.",
    ...Array.from({ length: 12 }, (_, i) => [
      `${says(`Round ${i + 1}: reading the next part of the queue before I say which lock it takes.`)}\n${uses("Read", `src/sync/part${i + 1}.ts`)}`,
      returned(`part${i + 1}.ts 212 lines`),
    ]).flat(),
    says("Both take the queue lock. I will check the flush path once more to be sure of the line."),
    uses("Grep", "acquire(queue) in src/sync/flush.ts"),
    returned("flush.ts:88 const lock = acquire(queue)"),
  ],
};

// The same, short: its page fits the screen, and its last row is the run of one step.
const STEP_SHORT: FixtureTask = {
  id: "f3c8a2b014",
  kind: "agent",
  state: "finished",
  text: "Find where the retry timer is set",
  spent: { model: "claude-sonnet-5-5", ago: 6 * MIN, ran: 40_000, tokens: 12_000, uses: 3 },
  lines: [
    "you said: Find where the retry timer is set. Do not change any file.",
    says("I will search the sync folder for it."),
    uses("Grep", "retryTimer in src/sync"),
    returned("src/sync/retry.ts:21 const retryTimer = setTimeout(flush, 5000)"),
  ],
};

// A command that printed far more than a page (the host reads 60 lines at a time): its page opens at the newest output and reads the older as it is scrolled up.
const LONG_SHELL: FixtureTask = {
  id: "d5f81a22c0",
  kind: "shell",
  state: "running",
  text: "pnpm test --watch",
  spent: { ago: 22 * MIN, tokens: 0, uses: 0 },
  lines: Array.from({ length: 500 }, (_, i) => `output: ${String(i + 1).padStart(3, "0")} PASS src/sync/part${i + 1}.test.ts (${(i % 9) + 1} tests)`),
};

const CODEX_DOWNLOADS_COMMAND =
  "mkdir -p ~/Documents/Receipts && find ~/Downloads -maxdepth 1 -name '*.pdf' -mtime +7 -exec mv -n {} ~/Documents/Receipts/ \\;";

const CODEX_DOWNLOADS: readonly string[] = [
  "you said: Sort my Downloads into Receipts and Photos. Leave anything from this week where it is.",
  started("gpt-5-codex"),
  says("I’ll look at what’s in Downloads before I move anything."),
  `${uses("Bash", "ls -1 ~/Downloads | wc -l")}\n${uses("Bash", "find ~/Downloads -maxdepth 1 -type f -mtime +7 | sed 's/.*\\.//' | sort | uniq -c")}`,
  returned("312"),
  returned("64 pdf, 91 jpg, 38 png, 9 heic"),
  says(
    "There are 312 files, and 202 are older than a week: 64 PDFs, mostly receipts and statements, and 138 photos and screenshots. I’ll move the old PDFs into Documents/Receipts first and leave this week’s files alone. That step needs your yes.",
  ),
  uses("Bash", CODEX_DOWNLOADS_COMMAND),
];

const CODEX_PHOTOS: readonly string[] = [
  "you said: Rename the photos in this folder by the day they were taken, like “2026-10-12 Alfama 03.jpg”. Keep the originals in an Originals folder.",
  started("gpt-5-codex"),
  says("I’ll check what the files are called now and whether they carry a date."),
  `${uses("Bash", "ls | head -8")}\n${uses("Bash", "mdls -name kMDItemContentCreationDate IMG_4021.HEIC")}`,
  returned("IMG_4021.HEIC IMG_4022.HEIC IMG_4023.HEIC IMG_4024.jpg IMG_4025.jpg IMG_4026.jpg IMG_4027.jpg IMG_4028.HEIC"),
  returned("kMDItemContentCreationDate = 2026-10-12 16:41:08 +0000"),
  says("There are 212 photos and every one has a date. I’ll copy the originals aside first, then rename the copies."),
  uses("Bash", "mkdir Originals && cp *.HEIC *.jpg Originals/"),
];

const CODEX_NOTES: readonly string[] = [
  "you said: Draft the Friday release notes from this week’s commits",
  started("gpt-5-codex"),
  says("I’ll read the week’s commit messages and group them by what a person would notice."),
  uses("Bash", "git log --since=monday --pretty=%s"),
  returned("31 commits"),
  uses("Write", "RELEASE-NOTES-DRAFT.md"),
  returned("applied"),
  says("The draft is in RELEASE-NOTES-DRAFT.md: five things people will notice and two fixes, in plain words."),
  finished("The draft is written.", 2, 44),
];

const CLAUDE_TEAM_UPDATE: readonly string[] = [
  "you said: Turn my meeting notes from this week into a short update I can send the team. Plain words, no bullet soup.",
  started("claude-opus-4-1"),
  says("I’ll read this week’s notes first."),
  `${uses("Glob", "meetings/2026-10-2*.md")}\n${uses("Read", "meetings/2026-10-21 Pricing review.md")}\n${uses("Read", "meetings/2026-10-22 Support sync.md")}\n${uses("Read", "meetings/2026-10-23 Launch check-in.md")}`,
  returned("3 files"),
  returned("Pricing review: yearly plan stays, monthly plan +$1 from December"),
  returned("Support sync: 4 open tickets, none urgent"),
  returned("Launch check-in: 4th moves to the 11th, Android needs one more pass"),
  says(
    "Three things happened this week. Pricing is settled: the yearly plan stays as it is and the monthly plan goes up by a dollar in December. The launch moved from the 4th to the 11th because the Android build needs one more pass. Support is down to four open tickets, and none are urgent.",
  ),
  uses("Write", "Team update, week 43.md"),
  returned("File created successfully at Team update, week 43.md"),
  says("Saved as “Team update, week 43.md”. It’s about 130 words, in the order pricing, launch, support. Want me to say who owns the Android pass?"),
  finished("Saved the update.", 3, 38),
  "you said: Yes, Sam owns it. And keep the whole thing under 120 words.",
  says("Trimming it now."),
  uses("Edit", "Team update, week 43.md"),
  returned("The file Team update, week 43.md has been updated."),
  says("Done. It’s 112 words now. It says Sam owns the Android pass and the launch is on the 11th, and it’s in your Notes folder, ready to paste."),
  finished("Updated, 112 words.", 2, 21),
];

// A run with words your Sylo sent into it, one of each place the work can have come from: the main chat, a side chat, a task, nothing the edge can say, and a long one
const SYLO_SENT: readonly string[] = [
  started(),
  says("On it. I’ll read the queue first."),
  "you said: [From your Sylo] Tell it to run the tests again once the fix is in",
  says("Understood. Running them after the fix."),
  "you said: [From your Sylo] Also check the replay path, my notes say it double sends after a restore",
  says("Checking the replay path now."),
  "you said: [From your Sylo] Use the same retry window the usage hook has",
  says("Using the hook’s window."),
  "you said: [From your Sylo] Tell me when the tests pass, and list every file you touched, with one line each on why. If a test had to change, say which and what it checked before, so I can decide whether the change is a fix or a loosened check.",
  says("Will do."),
  "you said: [From your Sylo] Thanks, that looks right",
  says("Glad it works. Anything else?"),
  "you said: [From your Sylo] Yes, ship it when it is green",
  says("Will do."),
];
const SYLO_SENT_FROM: Rec["bySylo"] = [
  { at: 2, from: { app: "chat", by: "sylo", seq: 41 } },
  { at: 4, from: { app: "chat", by: "sylo", seq: 12, thread: "side-1" } },
  { at: 6, from: { app: "tasks", by: "sylo", run: "r0123456789abcdef" } },
  { at: 8, from: { app: "chat", by: "sylo", seq: 44 } },
  { at: 10 },
];

// A session read from its transcript across a day, for the time between messages: the lines in the same few minutes, then hours apart, then a day. The times are
// `GAPS_AGO` (ms before the fixture was made, by line); the lines are the words.
/** A turn whose first reply is only a zero-width space (an assistant text with nothing to show): no empty bubble stands between the question and the real answer. */
const INVISIBLE: readonly string[] = [
  started(),
  "you said: Did the tests pass?",
  says("\u200b"),
  says("\u200b \u2060"),
  says("All 212 pass. The two that covered the restore now cover it once."),
];

const GAPS: readonly string[] = [
  started(),
  "you said: Why does the offline queue flush twice after a restore?",
  says("The flusher and the retry timer both take the lock, so a restore wakes both."),
  "you said: Show me where the timer is set",
  says("In queue/retry.ts, line 41, when the app returns to the front."),
  "you said: Fix it so only one of them runs",
  says("Done: the timer now waits for the flusher's turn to end."),
  "you said: Did the tests pass?",
  says("All 212 pass. The two that covered the restore now cover it once."),
  "you said: Good. Ship it when it is green.",
  says("It is green and merged. The fix is live."),
  "you said: Thanks, one more thing: the retry window",
  says("Same as the usage hook's: 30 seconds, doubling to 5 minutes."),
];
const GAPS_AGO: readonly number[] = [
  0,
  30 * HOUR,
  30 * HOUR - 1.5 * MIN,
  30 * HOUR - 4 * MIN,
  30 * HOUR - 5 * MIN,
  27 * HOUR,
  27 * HOUR - 3 * MIN,
  27 * HOUR - 6 * MIN,
  27 * HOUR - 8 * MIN,
  4 * HOUR,
  4 * HOUR - 2 * MIN,
  3 * HOUR - 20 * MIN,
  3 * HOUR - 21 * MIN,
];

// A long conversation, for a picture of words passing under the header.
/** 100 turns of the person asking and the program answering, four lines each: 400 lines, the newest saying so. */
const BIG_TALK: readonly string[] = Array.from({ length: 100 }, (_, i) => [
  `you said: Question ${i + 1}: what does the offline queue do in step ${i + 1}?`,
  says(`Step ${i + 1}: it keeps the row, sends it, and clears it once the receipt is stored, so a crash in between replays nothing.`),
  `${uses("Read", `src/sync/step-${i + 1}.ts`)}\n${returned(`step-${i + 1}.ts 120 lines`)}`,
  i === 99 ? says("That is the newest line: the last step is done and the replay test passes.") : says(`The test for step ${i + 1} passes.`),
]).flat();

/** The most lines the `huge` scenario (and `big` with `?size=`) holds: a stand-in, on this side, for a session of hundreds of megabytes. */
const HUGE_LINES = 20_000;

/**
 * `count` lines of a long working session, from a fixed seed: short answers, a long tool output of dozens of lines, code, and a table, in turn.
 * The newest line says so.
 */
function hugeTalk(count: number): string[] {
  let seed = 11;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const lines: string[] = [];
  for (let i = 0; lines.length < count; i++) {
    lines.push(`you said: Question ${i + 1}: what does step ${i + 1} of the offline queue do, and why is it there?`);
    const kind = Math.floor(random() * 5);
    if (kind === 0) {
      lines.push(says(`Step ${i + 1}: it keeps the row, sends it, and clears it once the receipt is stored.`));
    } else if (kind === 1) {
      const out = Array.from(
        { length: 30 + Math.floor(random() * 60) },
        (_, n) => `src/sync/step-${i + 1}.ts:${n + 1}: const row${n} = await db.pending(${n}); // ${random().toString(36).slice(2)}`,
      );
      lines.push(`${uses("Bash", `grep -n pending src/sync/step-${i + 1}.ts`)}\n${returned(out.join("\n"))}`);
    } else if (kind === 2) {
      lines.push(
        says(
          `Here is step ${i + 1} as code:\n\n\`\`\`ts\nexport async function step${i + 1}(db: Db, send: Send) {\n  const rows = await db.pending();\n  for (const row of rows) {\n    await send(row);\n    await db.clear(row.id);\n  }\n}\n\`\`\`\n\nIt clears a row only after the send returns.`,
        ),
      );
    } else if (kind === 3) {
      lines.push(
        says(
          `What step ${i + 1} touches:\n\n| table | reads | writes |\n| --- | --- | --- |\n| pending | ${Math.floor(random() * 90)} | ${Math.floor(random() * 9)} |\n| receipts | ${Math.floor(random() * 90)} | ${Math.floor(random() * 9)} |\n| devices | ${Math.floor(random() * 9)} | 0 |`,
        ),
      );
    } else {
      lines.push(says(`${"The queue keeps the row, sends it, and clears it once the receipt is stored. ".repeat(3 + Math.floor(random() * 8))}`));
    }
    lines.push(says(`The test for step ${i + 1} passes.`));
  }
  const out = lines.slice(0, count);
  out[out.length - 1] = says("That is the newest line: the last step is done and the replay test passes.");
  return out;
}

const sizeOf = (search: string): number => Number(new URLSearchParams(search).get("size")) || 0;

/** The `?size=` the current address holds, else the one the page was first opened with (the router drops the query as it opens a session); 0 for none. */
export function sizeFrom(search: string, opened: string | undefined): number {
  const now = sizeOf(search);
  if (now > 0 || opened === undefined) return now;
  const at = opened.indexOf("?");
  return at < 0 ? 0 : sizeOf(opened.slice(at).split("#")[0] ?? "");
}

/** The performance entry type of the page's first address (spelled apart: a quoted word that is also an icon name is read as an icon). */
const NAVIGATION_ENTRY = ["navi", "gation"].join("");

function sizeInAddress(): number {
  const here = globalThis as { location?: { search?: string }; performance?: { getEntriesByType?: (type: string) => readonly { name?: string }[] } };
  return sizeFrom(here.location?.search ?? "", here.performance?.getEntriesByType?.(NAVIGATION_ENTRY)[0]?.name);
}

/**
 * The size the address asked for, kept: it is read when this file is loaded (the page's own first address) and whenever the host is made, because the router
 * drops the query from the address as it opens a session, and the scripted host is made after that.
 */
let askedSize = sizeInAddress();

/** `?same=1` (dev only): the thread holds the main chat's own `?state=long-history&same=1` texts, one line each, so both screens draw the same words. */
function sameAsked(): boolean {
  const here = globalThis as { location?: { search?: string }; performance?: { getEntriesByType?: (type: string) => readonly { name?: string }[] } };
  const is = (query: string) => new URLSearchParams(query).get("same") === "1";
  const opened = here.performance?.getEntriesByType?.(NAVIGATION_ENTRY)[0]?.name;
  return (
    is(here.location?.search ?? "") ||
    (opened !== undefined && is(opened.slice(opened.indexOf("?") < 0 ? opened.length : opened.indexOf("?")).split("#")[0] ?? ""))
  );
}

const talks = new Map<number, readonly string[]>();

/**
 * The lines of the `big` scenario: its 400, or `?size=N` (the web's address; dev only) of them, served in pages of 60 as the Mac does (`readTail` with
 * `before` gives the page that ends before that line, so a reader can page up through all of them); the `huge` scenario's are the most.
 */
function bigTalk(scenario: Scenario, fewer = 0): readonly string[] {
  if (scenario === "huge") return talkOf(HUGE_LINES - fewer);
  const asked = sizeInAddress();
  if (asked > 0) askedSize = asked;
  if (askedSize > 0 && sameAsked()) return sameTalkOf(Math.max(40, Math.min(HUGE_LINES, Math.floor(askedSize)) - fewer));
  return askedSize > 0 ? talkOf(Math.max(40, Math.min(HUGE_LINES, Math.floor(askedSize)) - fewer)) : BIG_TALK;
}

/**
 * `talk` with the summary Claude Code writes when it compacts a session standing 40 lines from its end, in the place of the question there (the host hands it
 * over as the person's words, cut at its prose cap and with its line breaks as U+2028): the thread shows it as one small "Compacted" line.
 */
function compactedNearEnd(talk: readonly string[]): readonly string[] {
  const at = talk.length - 40;
  if (at < 1) return talk;
  const summary = [
    "This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.",
    "",
    "Summary:",
    "1. Primary Request and Intent: walk through the offline queue, step by step.",
    "2. Key Technical Concepts: a local table, a flusher, idempotency keys.",
  ].join("\u2028");
  return talk.map((line, index) => (index === at ? `you said: ${summary}` : line));
}

/** `count` lines of the shared conversation (the main chat's `?same=1`): your words and the program's, nothing else. */
function sameTalkOf(count: number): readonly string[] {
  return Array.from({ length: count }, (_, index) => {
    const { from, text } = sameLine(index);
    return from === "person" ? `you said: ${text}` : says(text);
  });
}

/** A long working session of `count` lines, made once for a run. */
function talkOf(count: number): readonly string[] {
  let made = talks.get(count);
  if (made === undefined) {
    made = hugeTalk(count);
    talks.set(count, made);
  }
  return made;
}

const LONG_TALK: readonly string[] = [
  started("claude-sonnet-4-5"),
  "you said: Walk me through how the offline queue works, start to finish.",
  says(
    "Rows are written to a local table first, each with a client id and a state of pending. A flusher wakes on a timer and on network return, takes the oldest pending rows in batches of fifty, and sends them in order.",
  ),
  says(
    "The server answers with the ids it kept. The flusher marks those rows sent in the same transaction that clears their receipts, so a crash between the two leaves the row pending and it goes again.",
  ),
  "you said: And a second device replaying the same rows?",
  says(
    "That is the bug. Two devices that share an account both hold the same pending rows after a restore, and each sends them. The server has no key to tell the second send from a new row.",
  ),
  says(
    "There are two fixes and they stack. Give every row an idempotency key made on the device that wrote it, and have the server drop a key it has already seen. Then mark rows sent in one transaction so a crash cannot send twice.",
  ),
  "you said: Which one first?",
  says(
    "The key, because it protects against every cause of a double send, not only the crash. It is a small column, one index, and a check at the top of the receiving route.",
  ),
  uses("Read", "src/sync/queue.ts"),
  returned("src/sync/queue.ts 118 lines"),
  says(
    "The flusher is forty lines and the table has no key column yet. I would add the column with a default made from the row id and the device id, so old rows get one without a migration pass.",
  ),
  "you said: Do it, and keep the test small.",
  uses("Edit", "src/sync/queue.ts"),
  returned("The file src/sync/queue.ts has been updated."),
  says("Added the key column and the check. The replay test sends the same row twice from two devices and expects one row on the server. It passes."),
  says(
    "One more thing worth knowing: rows written before this change get their key from the row id and the device id, so a replay of an old row is caught as well, as long as the same device sends it.",
  ),
  finished("Added the key and the test.", 3, 58),
];

const CLAUDE_NIGHTLY: readonly string[] = [
  started("claude-sonnet-4-5"),
  uses("Bash", "gh run view --log-failed"),
  returned("FAIL src/usage/windows.test.ts: expected 5h window, got 4h"),
  says("The nightly failed on one test: the usage window test assumes a five hour window and the code now returns four. The test is stale, not the code."),
  finished("One stale test, no code bug.", 2, 27),
];

const CODEX_ASK = {
  tool: "codex.command",
  input: JSON.stringify({
    command: CODEX_DOWNLOADS_COMMAND,
    cwd: "/Users/maya/Downloads",
    reason: "Move the 64 older PDFs out of Downloads",
  }),
};

const CODEX_AFTER_ALLOW: readonly Beat[] = [
  { wait: 800, lines: [returned("64 files moved")], state: "working" },
  {
    wait: 1000,
    lines: [
      says("The 64 old PDFs are in Documents/Receipts. I haven’t touched the photos yet; say the word and I’ll move those next."),
      finished("The PDFs are sorted.", 3, 42),
    ],
    state: "waiting",
  },
];

const CODEX_AFTER_DENY: readonly Beat[] = [
  {
    wait: 700,
    lines: [failed("not run: the person said no"), says("Understood, nothing was moved. Tell me if you’d like the receipts in a different folder.")],
    state: "waiting",
  },
];

const BASH_ASK = {
  tool: "Bash",
  input: JSON.stringify({
    command: "pnpm test -- src/sync/queue.replay.test.ts && git diff --stat",
    description: "Run the replay test, then show what changed",
  }),
};

const QUESTION_ASK = {
  tool: "AskUserQuestion",
  input: JSON.stringify({
    questions: [
      {
        header: "Fix",
        question: "How should a replayed row be handled?",
        multiSelect: false,
        options: [
          { label: "Mark it sent in the same transaction", description: "A crash between the send and the clear can no longer replay it." },
          { label: "Give each row an idempotency key", description: "The server drops a row it has already seen." },
          { label: "Both", description: "Belt and braces; a little more code." },
        ],
      },
    ],
  }),
};

const FOLLOW_UP: readonly Beat[] = [
  { wait: 700, lines: [says("On it.")] },
  { wait: 900, lines: [uses("Read", "src/sync/queue.ts"), returned("src/sync/queue.ts 118 lines")] },
  {
    wait: 1100,
    lines: [says("Updated. I kept the change small: one transaction, and the test covers the crash between the two steps."), finished("Updated.", 2, 14)],
    state: "waiting",
  },
];

const AFTER_ALLOW: readonly Beat[] = [
  { wait: 800, lines: [returned("PASS src/sync/queue.replay.test.ts (3 tests)\n 1 file changed, 31 insertions(+), 4 deletions(-)")], state: "working" },
  {
    wait: 1000,
    lines: [says("The replay test passes: a row is marked sent in the same transaction as its receipt, so a crash between the two no longer sends it twice.")],
  },
  { wait: 800, lines: [finished("The replay test passes.", 4, 71)], state: "waiting" },
];

const AFTER_DENY: readonly Beat[] = [
  {
    wait: 700,
    lines: [
      failed("The person said no from their device."),
      says("Understood, I won’t run it. The change is in place and untested; tell me if you’d like me to try a different check."),
    ],
    state: "waiting",
  },
];

const STREAM_ON: readonly Beat[] = [
  { wait: 1500, lines: [returned("The file src/features/settings/AppearanceScreen.tsx has been updated.")] },
  { wait: 1300, lines: [says("The row is in. Now I’ll make the theme provider read it.")] },
  { wait: 1100, lines: [uses("Read", "src/design/theme.ts"), returned("src/design/theme.ts 212 lines")] },
  { wait: 1700, lines: [uses("Edit", "src/design/theme.ts")] },
  {
    wait: 1200,
    lines: [
      returned("The file src/design/theme.ts has been updated."),
      says("Done. Appearance has a Dark mode row with Light, Dark and System, and the app follows it at once."),
    ],
  },
  { wait: 900, lines: [finished("Appearance has a Dark mode row.", 3, 52)], state: "waiting" },
];

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The worlds

function run(n: number, title: string, folder: string, state: CodeState, agoMs: number, now: number, harness: HarnessId = "claude"): Session {
  return { key: hex(n), hostId: MAC, run: hex(n), session: undefined, resumes: undefined, folder, title, state, at: now - agoMs, harness };
}

function own(n: number, title: string, folder: string, state: CodeState, agoMs: number, now: number): Session {
  return { key: uuid(n), hostId: MAC, run: undefined, session: uuid(n), folder, title, state, at: now - agoMs, harness: "claude" };
}

const FOLDERS = ["~/Developer/sylo-cloud", "~/Developer/sylo-app", "~/Developer/pods", "~/Developer/quoll", "~/Developer/site", "~/Notes"] as const;

const MANY_TITLES = [
  "Fix the sync bug in the offline queue",
  "Add a dark mode toggle to settings",
  "Refactor the usage windows into one hook",
  "Summarise open pull requests",
  "Trace why the Pod restarts at night",
  "Rename the Drive tab to Files, move its filters and keep the old links working",
  "Why is the web build 400 KB bigger",
  "Write a migration for the apps record",
  "Draft release notes for 1.91",
  "Make the Mac card show its folders",
  "Speed up the first paint of Tasks",
  "Port the recorder bar to Android",
  "Check the copy lint on the new screens",
  "Upgrade expo-audio",
  "Find dead code in features/chat",
  "Why does the call mini card flicker",
  "Add tests for the clip mask",
  "Clean up the Hub seed",
  "Read the failing nightly and say why",
  "Stop the composer jumping on web",
  "Document the host_code frame",
  "Compare two bundle sizes",
  "Fix the empty state of Ideas",
  "Tidy the settings tabs table",
] as const;

interface World {
  hosts: Host[];
  recs: Rec[];
  focus: string | undefined;
  /** Computers where Remote is off: they list their sessions, read none and have no folders (they say `off`). */
  off?: readonly string[];
  /** Computers that are on and have no folder to offer yet. */
  bare?: readonly string[];
}

/** A session the computer lists and does not read. */
function unread<T extends Session>(session: T, access?: Session["access"]): T {
  return { ...session, readable: false as const, ...(access === undefined ? {} : { access }) };
}

function claudeReady(): Host["harnesses"] {
  return [{ id: "claude" }];
}

const BOTH: Host["harnesses"] = [{ id: "claude" }, { id: "codex" }];

function worldFor(scenario: Scenario, now: number): World {
  const mac = (online = true): Host => ({ id: MAC, label: "Bison", online, harnesses: claudeReady() });
  const rec = (session: Session, lines: readonly string[], beats: readonly Beat[] = [], extra: Partial<Rec> = {}): Rec => ({
    session,
    lines: [...lines],
    beats: [...beats],
    onAllow: [],
    onDeny: [],
    ...extra,
  });
  const sync = (state: CodeState, lines: readonly string[]) => rec(run(1, "Fix the sync bug in the offline queue", FOLDERS[0], state, 2 * MIN, now), lines);
  const theme = (state: CodeState, lines: readonly string[], beats: readonly Beat[]) =>
    rec(run(2, "Add a dark mode toggle to settings", FOLDERS[1], state, 40_000, now), lines, beats);
  const usage = rec(own(3, "Refactor the usage windows into one hook", FOLDERS[0], "waiting", HOUR + 5 * MIN, now), USAGE_REFACTOR, [], {
    model: "claude-opus-5-5",
  });
  const prs = rec(run(4, "Summarise open pull requests", FOLDERS[0], "ended", 3 * HOUR, now), PR_SUMMARY);
  const pod = rec(own(5, "Trace why the Pod restarts at night", FOLDERS[2], "needs_computer", 25 * MIN, now), POD_TRACE);
  switch (scenario) {
    case "none":
      return { hosts: [], recs: [], focus: undefined };
    case "empty":
      return { hosts: [mac()], recs: [], focus: undefined };
    case "signedout":
      return { hosts: [mac(true)], recs: [], focus: undefined };
    case "signedouttwo":
      // two computers that are both on and neither has anyone signed in: a new session shows one banner for each, above the composer
      return {
        hosts: [mac(true), { id: PRO, label: "Jack’s MacBook Pro", online: true, harnesses: claudeReady() }],
        recs: [],
        focus: undefined,
      };
    case "few":
      return { hosts: [mac()], recs: [sync("asking", SYNC_BUG), theme("working", THEME_TOGGLE, STREAM_ON), usage, prs, pod], focus: hex(1) };
    case "many": {
      const rest = MANY_TITLES.slice(3).map((title, j) => {
        const i = j + 3;
        const n = 10 + i;
        const state: CodeState = i % 5 === 3 ? "ended" : "waiting";
        const when = i * 4 * HOUR + 20 * MIN;
        const folder = FOLDERS[i % FOLDERS.length] ?? FOLDERS[0];
        const session = i % 3 === 2 ? own(n, title, folder, state, when, now) : run(n, title, folder, state, when, now);
        return rec(session, [
          started(),
          says("I’ve read through the code around this and have a plan. The change is small and stays inside one screen."),
          uses("Read", "src/features/settings/SettingsScreen.tsx"),
          returned("SettingsScreen.tsx 212 lines"),
          says("Done. The change is in and the typecheck passes. Tell me if you want it changed."),
          finished("Done. The change is in and the typecheck passes.", 2, 30),
        ]);
      });
      const recs = [sync("asking", SYNC_BUG), theme("working", THEME_TOGGLE, STREAM_ON), pod, ...rest];
      return { hosts: [mac()], recs, focus: recs[0]?.session.key };
    }
    case "streaming":
      return { hosts: [mac()], recs: [theme("working", THEME_TOGGLE, STREAM_ON), sync("waiting", SYNC_BUG), usage, prs], focus: hex(2) };
    case "approval":
      return { hosts: [mac()], recs: [sync("asking", SYNC_BUG), usage, prs], focus: hex(1) };
    case "question":
      return { hosts: [mac()], recs: [sync("asking", SYNC_BUG), usage, prs], focus: hex(1) };
    case "interrupted":
      return { hosts: [mac()], recs: [theme("waiting", THEME_TOGGLE, []), usage, prs], focus: hex(2) };
    case "finished":
      return { hosts: [mac()], recs: [prs, usage, sync("waiting", SYNC_BUG)], focus: hex(4) };
    case "chips": {
      // one of each thing the chips are shown for: a run (set to Ask before changes on Opus), a session of your own that has ended (carried on in what the chips say), one that is live
      const running = rec(run(1, "Fix the sync bug in the offline queue", FOLDERS[0], "waiting", 2 * MIN, now), SYNC_BUG);
      const ended = rec(own(6, "Refactor the usage windows into one hook", FOLDERS[0], "ended", 5 * HOUR, now), SYNC_BUG_BEFORE);
      return { hosts: [mac()], recs: [running, ended, usage, prs], focus: hex(1) };
    }
    case "bysylo":
      return {
        hosts: [mac()],
        recs: [
          rec(run(8, "Fix the sync bug in the offline queue", FOLDERS[0], "waiting", 3 * MIN, now), SYLO_SENT, [], { bySylo: SYLO_SENT_FROM }),
          usage,
          prs,
        ],
        focus: hex(8),
      };
    case "invisible":
      return { hosts: [mac()], recs: [rec(own(9, "Did the tests pass?", FOLDERS[0], "waiting", 3 * MIN, now), INVISIBLE), usage, prs], focus: uuid(9) };
    case "gaps":
      // a session of yours read from its transcript, whose lines were said hours apart: each stretch of the conversation gets its time, as the main chat's does
      return {
        hosts: [mac()],
        recs: [rec(own(9, "Fix the offline queue double flush", FOLDERS[0], "waiting", 3 * HOUR - 21 * MIN, now), GAPS, [], { ago: GAPS_AGO }), usage, prs],
        focus: uuid(9),
      };
    case "files":
      return { hosts: [mac()], recs: [rec(run(7, "Write up the queue fix", FOLDERS[0], "waiting", 3 * MIN, now), FILES_TALK), usage, prs], focus: hex(7) };
    case "mixed": {
      // two Macs, two programs: the one that is online has Claude Code and Codex sessions side by side, the other is idle with one
      const hosts: Host[] = [
        { id: MAC, label: "MacBook", online: true, harnesses: BOTH },
        { id: STUDIO, label: "Studio", online: false, harnesses: BOTH },
      ];
      const downloads = rec(run(1, "Sort my Downloads into Receipts and Photos", "~/Downloads", "asking", 2 * MIN, now, "codex"), CODEX_DOWNLOADS);
      const photos = rec(run(41, "Rename the Lisbon photos by the day they were taken", "~/Pictures/Lisbon", "working", 30_000, now, "codex"), CODEX_PHOTOS);
      const update = rec(own(42, "Turn this week’s meeting notes into a team update", "~/Notes", "waiting", 6 * MIN, now), CLAUDE_TEAM_UPDATE);
      const syncBug = rec(run(43, "Fix the sync bug in the offline queue", FOLDERS[0], "waiting", HOUR + 12 * MIN, now), SYNC_BUG);
      const notes = rec(run(44, "Draft the Friday release notes", FOLDERS[0], "ended", 3 * HOUR, now, "codex"), CODEX_NOTES);
      const nightly = rec(run(45, "Read the failing nightly and say why", FOLDERS[0], "ended", 26 * HOUR, now), CLAUDE_NIGHTLY);
      const idleRec = rec({ ...own(46, "Trace why the Pod restarts at night", FOLDERS[2], "offline", 5 * HOUR, now), hostId: STUDIO }, POD_TRACE);
      return { hosts, recs: [downloads, photos, update, syncBug, notes, nightly, idleRec], focus: hex(1) };
    }
    case "two": {
      // two computers that are both on: Bison, with its folders, and Jack's MacBook Pro, with its own
      const hosts: Host[] = [
        { id: MAC, label: "Bison", online: true, harnesses: claudeReady() },
        { id: PRO, label: "MacBook Pro", online: true, harnesses: claudeReady() },
      ];
      const update = rec(
        { ...own(42, "Turn this week’s meeting notes into a team update", "~/Notes", "waiting", 6 * MIN, now), hostId: PRO },
        CLAUDE_TEAM_UPDATE,
      );
      const nightly = rec({ ...run(45, "Read the failing nightly and say why", "~/Developer/site", "ended", 26 * HOUR, now), hostId: PRO }, CLAUDE_NIGHTLY);
      return { hosts, recs: [sync("asking", SYNC_BUG), theme("working", THEME_TOGGLE, STREAM_ON), update, usage, prs, nightly], focus: hex(1) };
    }
    case "picker":
    case "pickeroff": {
      // three computers for the machine picker: Bison is fine, the MacBook Pro has a session in a guarded place (needs access), the Studio is idle
      const hosts: Host[] = [
        { id: MAC, label: "Bison", online: true, harnesses: claudeReady() },
        { id: PRO, label: "MacBook Pro", online: true, harnesses: claudeReady() },
        { id: STUDIO, label: "Studio", online: false, harnesses: claudeReady() },
      ];
      const update = rec(
        { ...own(42, "Turn this week’s meeting notes into a team update", "~/Notes", "waiting", 6 * MIN, now), hostId: PRO },
        CLAUDE_TEAM_UPDATE,
      );
      const invoices = rec(
        { ...unread(own(71, "Sort the invoices from last quarter", "~/Documents/Invoices", "waiting", 20 * MIN, now), "documents"), hostId: PRO },
        [],
      );
      const idle = rec({ ...own(46, "Trace why the Pod restarts at night", FOLDERS[2], "offline", 5 * HOUR, now), hostId: STUDIO }, POD_TRACE);
      const recs = [sync("asking", SYNC_BUG), theme("working", THEME_TOGGLE, STREAM_ON), update, invoices, usage, idle, prs];
      return {
        hosts,
        recs: scenario === "pickeroff" ? recs.map((r) => (r.session.hostId === PRO ? { ...r, session: unread(r.session) } : r)) : recs,
        focus: hex(1),
        ...(scenario === "pickeroff" ? { off: [PRO] } : {}),
      };
    }
    case "states": {
      // every way a computer can stand, one computer each: Bison is ready, the MacBook Pro is asleep, the Studio is offline, the person turned Remote off on the Mac mini,
      // Claude Code is signed out on the Work iMac, the MacBook Air hit its usage limit and the Office Mac needs Full Disk Access
      const reset = new Date(now);
      reset.setHours(15, 0, 0, 0);
      if (reset.getTime() < now) reset.setTime(reset.getTime() + 24 * HOUR);
      const hosts: Host[] = [
        { id: MAC, label: "Bison", online: true, harnesses: claudeReady(), remote: { state: "ready" } },
        { id: PRO, label: "MacBook Pro", online: false, harnesses: claudeReady(), asleep: true, since: now - 40 * MIN },
        { id: STUDIO, label: "Studio", online: false, harnesses: claudeReady(), since: now - 26 * HOUR },
        { id: MINI, label: "Mac mini", online: true, harnesses: claudeReady(), remote: { state: "remote_off" } },
        { id: IMAC, label: "Work iMac", online: true, harnesses: claudeReady(), remote: { state: "signed_out" } },
        { id: AIR, label: "MacBook Air", online: true, harnesses: claudeReady(), remote: { state: "limit", until: reset.toISOString() } },
        { id: OFFICE, label: "Office Mac", online: true, harnesses: claudeReady(), remote: { state: "needs_access" } },
      ];
      const notes = rec(
        { ...own(42, "Turn this week’s meeting notes into a team update", "~/Notes", "waiting", 50 * MIN, now), hostId: PRO },
        CLAUDE_TEAM_UPDATE,
      );
      const idle = rec({ ...own(46, "Trace why the Pod restarts at night", FOLDERS[2], "waiting", 27 * HOUR, now), hostId: STUDIO }, POD_TRACE);
      const mini = rec({ ...unread(own(47, "Clean up the photo library script", "~/Developer/photos", "waiting", 3 * HOUR, now)), hostId: MINI }, []);
      const invoices = rec(
        { ...unread(own(71, "Sort the invoices from last quarter", "~/Documents/Invoices", "waiting", 20 * MIN, now), "documents"), hostId: OFFICE },
        [],
      );
      // live in another program on Bison: the usage refactor runs in the person's Terminal, and the onboarding copy has just stopped in the Claude app
      // (the thread of a session learns that it ran elsewhere from the list, so the one that stopped is told once as it did)
      const running = { ...usage, session: { ...usage.session, elsewhere: { program: "terminal" as const } } };
      const copy = rec(own(72, "Tighten the onboarding copy", FOLDERS[1], "waiting", 4 * MIN, now), THEME_TOGGLE, [{ wait: 1500, stopsElsewhere: true }]);
      copy.session = { ...copy.session, elsewhere: { program: "claude_app" } };
      const launch = rec({ ...own(48, "Draft the launch post", "~/Developer/site", "waiting", 12 * MIN, now), hostId: AIR }, CLAUDE_NIGHTLY);
      return {
        hosts,
        recs: [sync("asking", SYNC_BUG), theme("working", THEME_TOGGLE, STREAM_ON), launch, copy, invoices, notes, running, mini, idle],
        focus: undefined,
        off: [MINI],
      };
    }
    case "remoteoff": {
      // Remote is off on Bison: its sessions are listed and none can be read, and it offers no folders
      const unreadable = [sync("waiting", SYNC_BUG), theme("waiting", THEME_TOGGLE, []), usage, prs].map((r) => ({ ...r, session: unread(r.session) }));
      return { hosts: [mac()], recs: unreadable, focus: hex(1), off: [MAC] };
    }
    case "twooff": {
      // Bison has Remote off, the MacBook Pro has it on
      const hosts: Host[] = [
        { id: MAC, label: "Bison", online: true, harnesses: claudeReady() },
        { id: PRO, label: "MacBook Pro", online: true, harnesses: claudeReady() },
      ];
      const bison = [sync("waiting", SYNC_BUG), usage].map((r) => ({ ...r, session: unread(r.session) }));
      const update = rec(
        { ...own(42, "Turn this week’s meeting notes into a team update", "~/Notes", "waiting", 6 * MIN, now), hostId: PRO },
        CLAUDE_TEAM_UPDATE,
      );
      return { hosts, recs: [...bison, update], focus: undefined, off: [MAC] };
    }
    case "nofolders":
      // Remote is on and the computer has no folder to offer yet: no sessions, no projects
      return { hosts: [mac()], recs: [], focus: undefined, bare: [MAC] };
    case "access": {
      // Remote is on; two sessions are in places macOS guards, which Sylo there may not read without Full Disk Access
      const guarded = [
        rec(unread(own(71, "Sort the invoices from last quarter", "~/Documents/Invoices", "waiting", 20 * MIN, now), "documents"), []),
        rec(unread(own(72, "Rename the screenshots by date", "~/Desktop", "waiting", 3 * HOUR, now), "desktop"), []),
      ];
      return { hosts: [mac()], recs: [sync("waiting", SYNC_BUG), ...guarded, usage], focus: guarded[0]?.session.key };
    }
    case "pictures": {
      const talk = rec(own(91, "Look at the screenshots", FOLDERS[0], "waiting", 4 * MIN, now), PICTURES_TALK);
      return { hosts: [mac()], recs: [talk, usage, prs], focus: talk.session.key };
    }
    case "gallery": {
      const talk = rec(own(92, "Send me the drawings", FOLDERS[0], "waiting", 4 * MIN, now), GALLERY_TALK);
      return { hosts: [mac()], recs: [talk, usage, prs], focus: talk.session.key };
    }
    case "long": {
      const talk = rec(run(51, "Explain the offline queue, then fix the replay", FOLDERS[0], "waiting", 4 * MIN, now), LONG_TALK);
      return { hosts: [mac()], recs: [talk, usage, prs], focus: hex(51) };
    }
    case "big":
    case "huge": {
      // a session of your own with a transcript far longer than a screen: it opens at its newest line, and the lines above come as the top is reached
      const talk = rec(own(81, "Walk me through the offline queue", FOLDERS[0], "waiting", 4 * MIN, now), bigTalk(scenario));
      return { hosts: [mac()], recs: [talk, usage, prs], focus: talk.session.key };
    }
    case "twin": {
      // two sessions of your own, each far longer than a screen (`?size=N` lines in the first, 777 fewer in the second): the one switches to the other and back
      // (a phone has no address to carry `?size=`: the sessions are then the `huge` one's 20,000 lines)
      const kind = sizeInAddress() > 0 ? "big" : "huge";
      // the first is at work, a line every two seconds, as a coordinator session is: what is read of it is newer each time it is come back to
      const same = sameAsked();
      const live: Beat[] = Array.from({ length: 400 }, (_, i) => ({
        wait: 2000,
        lines: [says(same ? arrivalText(askedSize + i + 1) : `Coordinator note ${i + 1}: the lanes are still going.`)],
      }));
      const first = rec(own(81, "Quoll Coordinator", FOLDERS[3], "working", 4 * MIN, now), bigTalk(kind), live);
      const second = rec(own(82, "Sylo 4", FOLDERS[0], "waiting", 6 * MIN, now), compactedNearEnd(bigTalk(kind, 777)));
      return { hosts: [mac()], recs: [first, second, usage, prs], focus: first.session.key };
    }
    case "twintasks": {
      // the long thread of `twin` (a phone has no address to carry `?size=`: the `huge` one's 20,000 lines) with a sub-agent under it whose lines run to several pages: a task detail
      // opens over a thread that is itself far longer than a screen, and closing it must leave the thread's keys as they were. Nothing is going (as `backgroundlongdone`): a
      // spinner keeps a device's tree from ever being idle, and no tree can then be read
      const talk = rec(own(81, "Quoll Coordinator", FOLDERS[3], "waiting", 4 * MIN, now), bigTalk("huge"), [], {
        tasks: [{ ...LONG_TASK, state: "finished", spent: { model: "claude-opus-5-5", ago: 41 * MIN, ran: 40 * MIN, tokens: 1_480_000, uses: 640 } }],
      });
      return { hosts: [mac()], recs: [talk, usage, prs], focus: talk.session.key };
    }
    case "background": {
      const talk = rec(own(61, "Run the dev server and audit the spec", FOLDERS[0], "working", 3 * MIN, now), BACKGROUND_TALK, [], { tasks: BACKGROUND_TASKS });
      return { hosts: [mac()], recs: [talk, usage, prs], focus: talk.session.key };
    }
    case "backgroundlong": {
      // the "background" session with one more sub-agent whose lines run to several pages
      const talk = rec(own(61, "Run the dev server and audit the spec", FOLDERS[0], "working", 3 * MIN, now), BACKGROUND_TALK, [], {
        tasks: [...BACKGROUND_TASKS, LONG_TASK, LONG_SHELL, CALLS_TASK],
      });
      return { hosts: [mac()], recs: [talk, usage, prs], focus: talk.session.key };
    }
    case "backgroundlongdone": {
      // the same long sub-agent after it finished, and nothing else running: a screen with no clock ticking on it (a still frame for a device's tree)
      const talk = rec(own(61, "Run the dev server and audit the spec", FOLDERS[0], "waiting", 3 * MIN, now), BACKGROUND_TALK, [], {
        tasks: [
          { ...LONG_TASK, state: "finished", spent: { model: "claude-opus-5-5", ago: 41 * MIN, ran: 40 * MIN, tokens: 1_480_000, uses: 640 } },
          { ...CALLS_TASK, state: "finished", spent: { model: "claude-sonnet-5-5", ago: 9 * MIN, ran: 8 * MIN, tokens: 310_000, uses: 150 } },
        ],
      });
      return { hosts: [mac()], recs: [talk, usage, prs], focus: talk.session.key };
    }
    case "backgroundstep": {
      // finished sub-agents whose pages end on a run of one step, and nothing running: the page the jump-to-latest circle must not sit over
      const talk = rec(own(61, "Run the dev server and audit the spec", FOLDERS[0], "waiting", 3 * MIN, now), BACKGROUND_TALK, [], {
        tasks: [STEP_TASK, STEP_SHORT],
      });
      return { hosts: [mac()], recs: [talk, usage, prs], focus: talk.session.key };
    }
    case "resumed": {
      // you wrote to a session that had ended: the run that carries it on names it, and the thread opens on the conversation as it stood
      const before = rec(own(6, "Fix the sync bug in the offline queue", FOLDERS[0], "ended", 5 * HOUR, now), SYNC_BUG_BEFORE);
      const carried = rec({ ...run(7, "Fix the sync bug in the offline queue", FOLDERS[0], "waiting", 3 * MIN, now), resumes: uuid(6) }, SYNC_BUG_CARRIED);
      return { hosts: [mac()], recs: [carried, before, usage, prs], focus: hex(7) };
    }
    case "offline":
      return {
        hosts: [mac(false)],
        recs: [sync("offline", SYNC_BUG), theme("offline", THEME_TOGGLE, []), usage, prs].map((r) => ({
          ...r,
          session: { ...r.session, state: "offline" as const },
        })),
        focus: hex(1),
      };
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------------------
// The host

export interface FixtureOptions {
  readonly pace?: number;
  readonly hold?: boolean;
  readonly now?: () => number;
  /** The first this many sends are not answered (the connection dropped), so the words fail and can be tried again. */
  readonly failSends?: number;
  /** Every read of a session answers this refusal (`offline`: the computer is idle), so the thread has nothing to show but why. */
  readonly refuse?: string;
  /** The first this many sends reach the session and are written into its transcript, and the answer is the one that says the call may have run (`failed`). */
  readonly lostAnswers?: number;
  /** The scripted computer carries a live session of the person's own on as a new session on a model picked for it (capability `remote_fork_live`). */
  readonly forks?: boolean;
  /** The scripted computer's program lists no models (an older Mac, a first ask that missed): the sheets show what they show with no list. */
  readonly noModels?: boolean;
  /**
   * An older computer, which keeps no record of keys: a check of a key says `unsupported`, and a send that is not answered (`failSends`) takes the computer
   * away with it, so the check waits for its return.
   */
  readonly older?: boolean;
  /**
   * The scripted computer lists one more session, owned by Sylo RS and taking words through it (capability `remote_deliver`), and the owner answers each send this way:
   * took it, queued it, holds it for approval, declined it, or has nowhere to hold it (`noplace`).
   */
  readonly deliverAs?: "taken" | "queued" | "held" | "refused" | "noplace";
  /**
   * The scripted computer lists one more session, owned by Sylo RS and taking no words, and can move it here (capability `remote_move`): it works, with `tasks` background
   * tasks open. `now` carries it on as a run that resumes it, `when_idle` queues the move, and `refuse` is the computer's refusal (the program is not Sylo's own, say).
   */
  readonly moves?: { readonly tasks: number; readonly refuse?: string };
}

/** The key of the session `FixtureOptions.moves` lists, and the moves the scripted computer was asked for, in order. */
export const FIXTURE_MOVABLE = uuid(91);
/** The takeover prompt's numbered lines, one per task the move stopped. */
const movedBrief = (tasks: number): string =>
  tasks === 0 ? "" : ` These were running and were stopped by the move:\n${Array.from({ length: tasks }, (_, i) => `${i + 1}. a shell: sleep 120`).join("\n")}`;

/** The model the scripted program turns down when a run is switched to it, as one that needs a plan the person is not on would be. */
export const FIXTURE_DECLINED_MODEL = "opus[1m]";

/** The folders each scripted computer says it can start in, most recently used first as the computer lists them: its sessions’ folders (a folder last used long ago too), then the projects in the folders its person chose. */
function foldersOf(hostId: string): readonly Folder[] {
  const at = Date.now();
  if (hostId === PRO) {
    return [
      { path: "~/Notes", name: "Notes", at: at - 6 * MIN, kind: "session" },
      { path: "~/Developer/site", name: "site", at: at - 26 * HOUR, kind: "session" },
      { path: "~/Developer/portfolio", name: "portfolio", kind: "project" },
    ];
  }
  return [
    { path: "~/Developer/sylo-app", name: "sylo-app", at: at - 40_000, kind: "session" },
    { path: "~/Developer/sylo-cloud", name: "sylo-cloud", at: at - 2 * MIN, kind: "session" },
    { path: "~/Developer/pods", name: "pods", at: at - 25 * MIN, kind: "session" },
    { path: "~/Developer/quoll", name: "quoll", at: at - 9 * 24 * HOUR, kind: "session" },
    { path: "~/Developer/scratch", name: "scratch", kind: "project" },
  ];
}

export function createFixture(
  scenario: Scenario,
  options: FixtureOptions = {},
): CodeSource & {
  readonly focus: string | undefined;
  readonly changes: readonly { key: string; model?: Change["model"] }[];
  /** The moves the scripted computer was asked for, in order (`FixtureOptions.moves`). */
  readonly movesAsked: readonly { key: string; mode: "now" | "when_idle" | "cancel" }[];
  /** The attachments each send carried, by the session it went to: the scripted host takes them as the real one does and answers ok. */
  readonly attached: readonly { key: string; ids: readonly string[] }[];
  /** A scripted computer drops or comes back, as a Mac that restarts does: its sessions stay listed, words to it are refused as `offline`, and its return is told. */
  readonly setHostOnline: (hostId: string, online: boolean) => void;
} {
  const pace = options.pace ?? 1;
  const hold = options.hold === true;
  const clock = options.now ?? Date.now;
  const world = worldFor(scenario, clock());
  // the scripted computers take a start by session id, as a current Sylo does; `older` is one that predates it (the app says to update it)
  if (options.older !== true) world.hosts = world.hosts.map((h) => ({ ...h, first: true as const }));
  const recs = new Map(world.recs.map((r) => [r.session.key, r]));
  if (options.deliverAs !== undefined) {
    const owned = {
      ...own(90, "Plan the release notes", FOLDERS[0], "waiting", 5 * MIN, clock()),
      elsewhere: { program: "rs" as const },
      deliver: true as const,
    };
    recs.set(owned.key, {
      session: owned,
      lines: ["you said: Start the release notes", "Sylo said: I have the list of changes. Say which to lead with."],
      beats: [],
      onAllow: [],
      onDeny: [],
    });
  }
  if (options.moves !== undefined) {
    // as the real host lists a session its owner can release: it takes words (`deliver`) and releases (`release`) together
    const owned = {
      ...own(91, "Wire up the export", FOLDERS[0], "working", 2 * MIN, clock()),
      elsewhere: { program: "rs" as const },
      deliver: true as const,
      release: true as const,
    };
    recs.set(owned.key, {
      session: owned,
      lines: ["you said: Wire up the export", "Sylo said: Running the export in the background."],
      beats: [],
      onAllow: [],
      onDeny: [],
    });
  }
  const movesAsked: { key: string; mode: "now" | "when_idle" | "cancel" }[] = [];
  let asks: Ask[] = [];
  const listeners = new Set<() => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const pictures = createPictureHost();
  let snap: Snapshot;
  let next = 100;
  let signedOut = scenario === "signedout" || scenario === "signedouttwo";
  let failures = options.failSends ?? 0;
  let lost = options.lostAnswers ?? 0;
  /** The keys the scripted Mac has written words under, with their session (`session/key`). */
  const wrote = new Set<string>();
  const refused = (): ReadAnswer => ({ ok: false, code: options.refuse ?? "offline" });
  const changes: { key: string; model?: Change["model"] }[] = [];
  const attached: { key: string; ids: readonly string[] }[] = [];
  // what each upload turned out to be, to word the note the host adds about it
  const mimes = new Map<string, string>();
  /** The words a real host hands the session after the person's own when files went with them (attach.rs `words`), as its transcript line says them (a break is U+2028). */
  const noteFor = (session: string, ids: readonly string[]): string =>
    [
      `\n\n${NOTE_HEAD}`,
      ...ids.map((id) => {
        const mime = mimes.get(id) ?? "image/webp";
        const what = kindOfMime(mime) === "image" ? "picture" : mime === "application/pdf" ? "PDF" : "file";
        return `\n- /Users/you/work/.sylo-attachments/${session}/${id}.${what === "picture" ? "webp" : what === "PDF" ? "pdf" : "txt"} (${what})`;
      }),
    ]
      .join("")
      .replaceAll("\n", "\u2028");

  // the open question of the scenarios that start with one (the list scenarios show the same session waiting on you)
  if (scenario === "approval" || scenario === "question" || scenario === "few" || scenario === "many" || scenario === "mixed" || scenario === "two") {
    const target = recs.get(hex(1));
    if (target) {
      const ask = scenario === "question" ? QUESTION_ASK : scenario === "mixed" ? CODEX_ASK : BASH_ASK;
      asks = [
        {
          cardId: `card-${target.session.key}`,
          run: target.session.key,
          request: "AAAAAAAAAAAAAAAAAAAAAA",
          tool: ask.tool,
          input: ask.input,
          expiresAt: clock() + 9 * MIN,
        },
      ];
      target.onAllow = [...(scenario === "mixed" ? CODEX_AFTER_ALLOW : AFTER_ALLOW)];
      target.onDeny = [...(scenario === "mixed" ? CODEX_AFTER_DENY : AFTER_DENY)];
    }
  }

  const build = (): Snapshot => ({
    hosts: world.hosts,
    sessions: [...recs.values()].map((r) => r.session),
    asks,
    loaded: true,
    unavailable: false,
  });
  snap = build();
  const emit = () => {
    snap = build();
    for (const l of listeners) l();
  };
  const returns = new Set<(came: CameBack) => void>();
  const setHostOnline = (hostId: string, online: boolean): void => {
    if (!world.hosts.some((h) => h.id === hostId && h.online !== online)) return;
    world.hosts = world.hosts.map((h) => (h.id === hostId ? { ...h, online } : h));
    emit();
    if (online) for (const l of [...returns]) l({ host: hostId });
  };

  const set = (rec: Rec, state: CodeState) => {
    rec.session = { ...rec.session, state, at: clock() };
  };

  const play = (rec: Rec): void => {
    if (hold) return;
    const beat = rec.beats.shift();
    if (!beat) return;
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (beat.lines) rec.lines.push(...beat.lines);
      if (beat.state) set(rec, beat.state);
      else rec.session = { ...rec.session, at: clock() };
      if (beat.stopsElsewhere) rec.session = { ...rec.session, elsewhere: undefined };
      emit();
      play(rec);
    }, beat.wait * pace);
    timers.add(timer);
  };

  const ok = <T extends Outcome>(value: T): Promise<T> => Promise.resolve(value);
  /** The tasks a read names, as the Mac names them: without the lines they read as. A session that has none says none. */
  const born = clock();
  // the marks of the lines from `start` up to `end` (by index in the transcript), as the page that holds them counts them
  const syloOf = (rec: Rec, start: number, end: number): { readonly bySylo?: readonly { readonly at: number; readonly from?: WorkSource }[] } => {
    const marks = (rec.bySylo ?? []).filter((m) => m.at >= start && m.at < end).map((m) => ({ ...m, at: m.at - start }));
    return marks.length === 0 ? {} : { bySylo: marks };
  };
  // when each of the lines from `start` up to `end` was said, as the Mac's records give it (0: none)
  const timesOf = (rec: Rec, start: number, end: number): { readonly times?: readonly number[] } =>
    rec.ago === undefined ? {} : { times: rec.lines.slice(start, end).map((_, i) => (rec.ago?.[start + i] ? born - (rec.ago[start + i] as number) : 0)) };
  const tasksOf = (rec: Rec): { readonly tasks?: readonly CodeTask[] } =>
    rec.tasks === undefined
      ? {}
      : {
          tasks: rec.tasks.map(({ id, kind, state, text, spent }) => ({
            id,
            kind,
            state: rec.session.state === "ended" && state === "running" ? "stopped" : state,
            text,
            ...(spent === undefined
              ? {}
              : {
                  facts: {
                    ...(spent.model === undefined ? {} : { model: spent.model }),
                    startedMs: born - spent.ago,
                    ...(spent.ran === undefined ? {} : { endedMs: born - spent.ago + spent.ran }),
                    tokens: spent.tokens,
                    uses: spent.uses,
                  },
                }),
          })),
        };

  // the scenarios that play: a run mid-stream goes on
  for (const rec of recs.values()) if (rec.session.state === "working" || rec.beats.some((b) => b.stopsElsewhere)) play(rec);

  return {
    kind: "sample",
    focus: world.focus,
    changes,
    attached,
    takesAttachments: () => true,
    takesSessionAttachments: () => true,
    takesAttachmentsAlone: () => true,
    // no network: each part is taken a beat later, the last is kept and found to be a picture or a file by its type, as the real events say it
    putAttachment: (part, hear) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        const last = part.part >= part.parts;
        if (last) mimes.set(part.attach, part.mime);
        hear(
          last
            ? {
                kind: "attach_result",
                opId: part.opId,
                attach: part.attach,
                outcome: "done",
                what: kindOfMime(part.mime),
                mime: part.mime,
                size: part.total,
              }
            : { kind: "attach_result", opId: part.opId, attach: part.attach, outcome: "part", received: part.part },
        );
      }, 40 * pace);
      timers.add(timer);
    },
    takesFork: () => options.forks === true,
    takesMove: () => options.moves !== undefined,
    movesAsked,
    move: (session, mode) => {
      const rec = recs.get(session.key);
      movesAsked.push({ key: session.key, mode });
      if (options.moves === undefined || rec === undefined) return Promise.resolve({ ok: false, code: "unsupported", refused: true });
      if (options.moves.refuse !== undefined) return Promise.resolve({ ok: false, code: "not_allowed", detail: options.moves.refuse, refused: true });
      if (mode !== "now") return Promise.resolve({ ok: true });
      // the session keeps its id: a run of this computer resumes it, which the list folds it into, so it is one row
      next += 1;
      const carried = run(next, rec.session.title, rec.session.folder, "working", 0, clock());
      rec.session = { ...rec.session, elsewhere: undefined, deliver: undefined, release: undefined, state: "ended" };
      recs.set(carried.key, {
        session: { ...carried, resumes: rec.session.session as string },
        lines: [...rec.lines, `you said: You were moved from Sylo RS at 10:00.${movedBrief(options.moves.tasks)}`],
        beats: FOLLOW_UP.map((b) => ({ ...b })),
        onAllow: [],
        onDeny: [],
      });
      emit();
      play(recs.get(carried.key) as Rec);
      return Promise.resolve({ ok: true, runId: carried.key });
    },
    snapshot: () => snap,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh: () => Promise.resolve(),
    read: (session, after): Promise<ReadAnswer> => {
      const rec = recs.get(session.key);
      if (!rec) return Promise.resolve({ ok: false, code: "not_found" });
      if (options.refuse !== undefined) return Promise.resolve(refused());
      const lines = rec.lines.slice(after, after + 60);
      return Promise.resolve({
        lines,
        cursor: after + lines.length,
        state: rec.session.state,
        more: after + lines.length < rec.lines.length,
        ...syloOf(rec, after, after + lines.length),
        ...timesOf(rec, after, after + lines.length),
        ...tasksOf(rec),
        ...(rec.model === undefined ? {} : { model: rec.model }),
      });
    },
    readTask: (session, task, place): Promise<ReadResult | undefined> => {
      const rec = recs.get(session.key);
      const found = rec?.tasks?.find((t) => t.id === task);
      if (!rec || !found) return Promise.resolve(undefined);
      // as the Mac does: a page of 60 lines that ends at the end, just before the line asked for, or the lines after one
      if ("after" in place) {
        const lines = found.lines.slice(place.after, place.after + 60);
        return Promise.resolve({ lines, cursor: place.after + lines.length, state: rec.session.state, more: place.after + lines.length < found.lines.length });
      }
      const end = "before" in place ? Math.min(found.lines.length, place.before - 1) : found.lines.length;
      const start = Math.max(0, end - 60);
      return Promise.resolve({
        lines: found.lines.slice(start, end),
        cursor: "before" in place ? end : found.lines.length,
        state: rec.session.state,
        more: false,
        first: start + 1,
        earlier: start > 0,
      });
    },
    folders: (hostId) => {
      if (world.off?.includes(hostId) === true) return Promise.resolve({ folders: [], off: true as const });
      if (world.bare?.includes(hostId) === true) return Promise.resolve({ folders: [] });
      return Promise.resolve({ folders: foldersOf(hostId) });
    },
    readTail: (session, place): Promise<ReadAnswer | undefined> => {
      const rec = recs.get(session.key);
      if (!rec || rec.session.session === undefined || rec.session.run !== undefined) return Promise.resolve(undefined);
      if (options.refuse !== undefined) return Promise.resolve(refused());
      // as the Mac does: a page of 60 lines that ends at the end, or just before the line asked for, and where the page above begins
      const end = "before" in place ? Math.min(rec.lines.length, place.before - 1) : rec.lines.length;
      const start = Math.max(0, end - 60);
      return Promise.resolve({
        lines: rec.lines.slice(start, end),
        cursor: "before" in place ? end : rec.lines.length,
        state: rec.session.state,
        more: false,
        first: start + 1,
        earlier: start > 0,
        ...syloOf(rec, start, end),
        ...timesOf(rec, start, end),
        ...tasksOf(rec),
        ...(rec.model === undefined ? {} : { model: rec.model }),
      });
    },
    send: (session, text, change?: Change, attachments?: readonly string[], key?: string, again?: "send" | "check") => {
      const rec = recs.get(session.key);
      if (!rec) return ok({ ok: false, code: "not_found", refused: true as const });
      // as the Mac does: a key it has written answers a check with yes and a send with yes (it writes nothing twice), and a check of a key it has none of says so
      const under = key === undefined ? undefined : `${session.key}/${key}`;
      if (again === "check" && options.older === true) return ok({ ok: false, code: "unsupported", refused: true as const });
      if (again === "check") return ok(under !== undefined && wrote.has(under) ? { ok: true } : { ok: false, code: "not_sent" });
      if (under !== undefined && wrote.has(under)) return ok({ ok: true });
      // a computer that is away takes nothing: the edge refuses the call before it is made
      if (!world.hosts.some((h) => h.id === session.hostId && h.online)) return ok({ ok: false, code: "offline", refused: true as const });
      // pictures and files go to a run or a session of Claude Code: not to a program that takes none (Codex)
      if (attachments !== undefined && attachments.length > 0 && rec.session.harness === "codex")
        return ok({ ok: false, code: "unsupported", refused: true as const });
      if (failures > 0) {
        failures -= 1;
        if (options.older === true) setHostOnline(session.hostId, false);
        return ok({ ok: false, code: "no_answer" });
      }
      if (rec.session.state === "offline") return ok({ ok: false, code: "offline", refused: true as const });
      // a session another program owns: the owner decides, and only words it took are in the transcript
      if (rec.session.deliver === true) {
        const as = options.deliverAs ?? "taken";
        if (attachments !== undefined && attachments.length > 0) return ok({ ok: false, code: "unsupported", detail: "attach", refused: true as const });
        if (as === "refused") return ok({ ok: false, code: "not_allowed", detail: "declined", refused: true as const });
        if (as === "noplace") return ok({ ok: false, code: "not_allowed", detail: "no_approval_place" });
        if (as === "taken") rec.lines.push(`you said: ${text.replaceAll("\n", "\u2028")}`);
        if (under !== undefined) wrote.add(under);
        emit();
        return ok({ ok: true, ...(as === "taken" ? {} : { delivery: as }) });
      }
      // a run of Claude Code that has ended goes on as the same run and the same thread, in the mode and model it ran in (device-host spec, rule 57): the words
      // below take it from there, as they take a run that waits
      const goesOn = rec.session.state === "ended" && rec.session.session === undefined && rec.session.harness === "claude";
      if (rec.session.state === "ended" && !goesOn) {
        if (rec.session.session === undefined) return ok({ ok: false, code: "not_allowed", detail: "ended", refused: true as const });
        // words to a session of yours that has ended carry it on as a run of its own, on the model they came with
        changes.push({ key: session.key, ...(change ?? {}) });
        next += 1;
        const carried = run(next, rec.session.title, rec.session.folder, "working", 0, clock());
        recs.set(carried.key, {
          session: { ...carried, resumes: rec.session.session },
          lines: [started(fullModel(change?.model))],
          beats: FOLLOW_UP.map((b) => ({ ...b })),
          onAllow: [],
          onDeny: [],
        });
        emit();
        play(recs.get(carried.key) as Rec);
        return ok({ ok: true, runId: carried.key });
      }
      if (change) {
        // a live session of your own takes neither (client protocol, rule 844): a model picked for it, where the computer can, carries it on as a new session while the
        // one there keeps going (capability `remote_fork_live`), and its own words never name a model.
        if (rec.session.run === undefined) {
          if (options.forks !== true || change.model === undefined) return ok({ ok: false, code: "unsupported" });
          changes.push({ key: session.key, ...change });
          next += 1;
          const copy = run(next, rec.session.title, rec.session.folder, "working", 0, clock());
          recs.set(copy.key, {
            session: { ...copy, resumes: rec.session.session as string },
            lines: [started(fullModel(change.model))],
            beats: FOLLOW_UP.map((b) => ({ ...b })),
            onAllow: [],
            onDeny: [],
          });
          emit();
          play(recs.get(copy.key) as Rec);
          return ok({ ok: true, runId: copy.key });
        }
        // the change goes to the program, which answers; what it applied is said in its lines, and the words go only once it was
        if (change.model !== undefined) {
          if (change.model === FIXTURE_DECLINED_MODEL) {
            emit();
            return ok({ ok: false, code: "not_allowed", detail: "model_declined", refused: true as const });
          }
          rec.lines.push(`now: model ${change.model}`);
        }
        changes.push({ key: session.key, ...change });
      }
      if (attachments !== undefined && attachments.length > 0) attached.push({ key: session.key, ids: [...attachments] });
      // a session you started yourself shows your words in its own lines
      // with the host's note about the files, which its own reader does not take off: the thread has to
      if (rec.session.session !== undefined) {
        const note = attachments !== undefined && attachments.length > 0 ? noteFor(rec.session.session, attachments) : "";
        // no words: the edge gives the computer its one line of lead, as it does for the real one
        const said = text === "" ? ATTACHED_ALONE : text;
        rec.lines.push(`you said: ${said.replaceAll("\n", "\u2028")}${note}`);
      }
      if (under !== undefined) wrote.add(under);
      if (lost > 0) {
        // the words went in; the answer that comes back is the one that cannot say so
        lost -= 1;
        emit();
        play(rec);
        return ok({ ok: false, code: "failed" });
      }
      if (rec.session.state === "waiting" || goesOn) {
        set(rec, "working");
        rec.beats = FOLLOW_UP.map((b) => ({ ...b }));
      }
      emit();
      play(rec);
      return ok({ ok: true });
    },
    start: (args: StartArgs) => {
      if (!world.hosts.some((h) => h.id === args.hostId && h.online)) return ok({ ok: false, code: "offline" });
      // a computer that says its program can't run yet still starts: the host never gates a start on that (rule 42), and the run fails with the program's own words
      // a program that takes no pictures or files (Codex) is never handed any
      if (args.attachments !== undefined && args.attachments.length > 0 && args.harness !== "claude")
        return ok({ ok: false, code: "unsupported", refused: true as const });
      next += 1;
      const session = run(next, args.text.split("\n")[0]?.slice(0, 80) ?? "New session", args.folder, "working", 0, clock());
      if (args.attachments !== undefined && args.attachments.length > 0) attached.push({ key: session.key, ids: [...args.attachments] });
      const rec: Rec = {
        session,
        lines: [started(fullModel(args.model))],
        beats: [
          { wait: 800, lines: [says("Reading the folder first.")] },
          { wait: 1000, lines: [uses("Glob", "**/*"), returned("42 files")] },
          {
            wait: 1200,
            lines: [
              says("I have the lay of it. What I’ll do first is the smallest change that answers your request."),
              finished("Ready for your next message.", 1, 6),
            ],
            state: "waiting",
          },
        ],
        onAllow: [],
        onDeny: [],
      };
      recs.set(session.key, rec);
      emit();
      play(rec);
      return ok({ ok: true, key: session.key });
    },
    models: (hostId) => Promise.resolve(options.noModels !== true && world.hosts.some((h) => h.id === hostId && h.online) ? FIXTURE_MODELS : undefined),
    interrupt: (session) => {
      const rec = recs.get(session.key);
      if (!rec) return ok({ ok: false, code: "not_found" });
      rec.beats = [];
      asks = asks.filter((a) => a.run !== session.key);
      set(rec, "waiting");
      emit();
      return ok({ ok: true });
    },
    answer: (ask, answer) => {
      const rec = recs.get(ask.run);
      asks = asks.filter((a) => a.cardId !== ask.cardId);
      if (!rec) return ok({ ok: false, code: "not_found" });
      rec.beats = (answer === "allow" ? rec.onAllow : rec.onDeny).map((b) => ({ ...b }));
      set(rec, "working");
      emit();
      play(rec);
      return ok({ ok: true });
    },
    // a beat of waiting on the first part, so the viewer is seen open with its bones before the file fills it in
    file: (session, path, part): Promise<FilePart> =>
      part === 1
        ? new Promise((resolve) => timers.add(setTimeout(() => resolve(filePartOf(session.folder, path, part)), 1500)))
        : Promise.resolve(filePartOf(session.folder, path, part)),
    // a beat of waiting, so the listing is seen loading before it fills in
    listing: (session, path): Promise<Listing> => new Promise((resolve) => timers.add(setTimeout(() => resolve(listingOf(session.folder, path)), 900))),
    // a beat of waiting, so a tile is seen loading; the scripted host answers the picture lines of the `pictures` scenario
    picture: (_host, _session, line, n, part): Promise<FilePart> =>
      new Promise((resolve) => timers.add(setTimeout(() => resolve(pictures(line, n, part)), 350))),
    seed: (key) => {
      // the interrupted scenario opens on a turn the person ended from here
      const rec = recs.get(key);
      return scenario === "interrupted" && rec && key === hex(2)
        ? { markers: [{ id: "interrupted", text: "You ended this turn.", after: rec.lines.length, mark: "ended" as const }] }
        : {};
    },
    // the scripted Mac: the signed-out scenario has Claude Code there but nobody signed in, every other is set up
    setup: {
      status: async () => (signedOut ? "signed_out" : "ready"),
      enable: async () => (signedOut ? "signed_out" : "ready"),
      disable: async () => true,
      signIn: async () => {
        signedOut = false;
        return true;
      },
    },
    setHostOnline,
    cameBack: (listener) => {
      returns.add(listener);
      return () => returns.delete(listener);
    },
    dispose: () => {
      for (const t of timers) clearTimeout(t);
      timers.clear();
      listeners.clear();
    },
  };
}
