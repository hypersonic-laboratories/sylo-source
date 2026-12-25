// What a client keeps it reads back as its own build read it live (client protocol, rule 172; `rereadOwn`). A kept frame is written with the build's full
// speech: a bare minor speaks no capability, so reading a kept frame through one strips every member a capability added (`turn` and `opener` of a run's message,
// `leftOff`, `holder`...), and a relaunch would draw what the live chat did not. Also the capability `reply_opener`: the message that opened the reply a task was
// started in, on its run and its messages, lowered away for a connection that did not say it.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAP_NAMES, CAPS, INSTALL_CAPS } from "./caps.ts";
import { decodeServerFrame, encodeServerFrame, OWN_SPEECH, rereadOwn } from "./codec.ts";
import { CAP_LOWERINGS, forCaps, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 10, 7, 12, 0, 0);

const start: ServerFrame = { type: "run_start", runId: "run-1", title: "Standing desks", at: AT, turn: "t-1", opener: "m-8" };
const reply: ServerFrame = {
  type: "message",
  seq: 9,
  at: AT,
  from: "sylo",
  text: "The Flexispot wins.",
  messageId: "reply-run-1",
  runId: "run-1",
  turn: "t-1",
  opener: "m-8",
};
const detail: ServerFrame = {
  type: "run_detail",
  opId: "op-1",
  runId: "run-1",
  title: "Standing desks",
  steps: [],
  outcome: "done",
  startedAt: AT,
  endedAt: AT,
  turn: "t-1",
  opener: "m-8",
};
const page: ServerFrame = {
  type: "messages_page",
  requestId: "r-1",
  messages: [
    { seq: 8, at: AT, from: "sylo", text: "I'll look up desks.", messageId: "m-8", turn: "t-1" },
    { seq: 9, at: AT, from: "sylo", text: "The Flexispot wins.", messageId: "reply-run-1", runId: "run-1", turn: "t-1", opener: "m-8" },
  ],
  found: true,
  moreBefore: false,
  moreAfter: false,
};
const SPEAKS = { minor: PROTOCOL_MINOR, caps: new Set(["reply_opener", "reply_tasks", "page_turns"]) };
const NO_OPENER = { minor: PROTOCOL_MINOR, caps: new Set(["reply_tasks", "page_turns"]) };

/** For each capability that has a lowering, a frame its lowering changes: what a kept frame of that capability looks like. */
const VECTORS: Readonly<Record<string, ServerFrame>> = {
  // a person's message of 8 attachments: a connection that did not say attach_eight is sent the first 6
  // a file in an app's folder and one saved from an app: a connection that did not say app_folders is sent the file without whose it is
  app_folders: {
    type: "file",
    file: {
      id: "fAAAAAAAAAAAAAAAAAAAAA",
      name: "prices.csv",
      media: "text/csv",
      size: 120,
      sha256: "A".repeat(43),
      source: { kind: "output" },
      at: new Date(AT).toISOString(),
      waiting: false,
      words: false,
      app: "price-watch",
      appFolder: true,
      fromApp: "price-watch",
    },
  },
  attach_eight: {
    type: "message",
    seq: 10,
    at: AT,
    from: "person",
    text: "",
    clientMessageId: "c-8",
    attachments: Array.from({ length: 8 }, (_, at) => ({
      id: `a${at + 1}`,
      kind: "image" as const,
      name: `shot-${at + 1}.jpg`,
      mime: "image/webp",
      size: 1000,
      w: 10,
      h: 10,
    })),
  },
  // its lowering refuses the frame for a connection that lacks the name (a view of pictures has no older form)
  box_window_view: {
    type: "view_offer",
    requestId: "rq-1",
    runId: "run-1",
    view: "view-1",
    session: "s".repeat(43),
    expires: AT,
    ice: [],
    iceExpires: AT,
    pictures: true,
  },
  // its lowering refuses the frame for a connection that lacks the name (a replace cannot be written as an append)
  delta_replace: { type: "delta", messageId: "m-1", text: "", replace: true },
  card_left_off: { type: "card", cardId: "card-1", kind: "approval", state: "open", action: "AAAA", expires: 1_000, leftOff: ["chadsan@example.org"] },
  catalogue_connect: { type: "connectors", connectors: [], catalogue: { access: ["managed"], off: [] } },
  connector_names: { type: "connectors", connectors: [{ id: "keep", offered: false, move: "off", name: "Keep" }] },
  routine_resign: {
    type: "card",
    cardId: "card-1",
    kind: "routine",
    state: "open",
    schedule: { tz: "UTC", at: [480], days: [1, 2, 3, 4, 5] },
    scopes: ["core"],
    expires: 1_000,
    resign: { why: "ends", ends: 2_000 },
  },
  // a folder made: a connection that did not say drive_folders is sent the result without the id and name it made
  // a page of locked items: a connection that did not say drive_locked is sent no such frame
  drive_locked: { type: "locked_page", requestId: "r-1", items: [] },
  // an upload's credit: a connection that did not say drive_big_files is sent no such frame
  drive_big_files: { type: "file_put_ack", opId: "o-1", stored: 1_048_576 },
  drive_folders: { type: "files_result", opId: "o-1", outcome: "done", id: "dAAAAAAAAAAAAAAAAAAAAA", name: "Wedding" },
  // a video's length on a file's thumbnail reference: a connection that did not say drive_media is sent the reference without it
  drive_media: {
    type: "file",
    file: {
      id: "fAAAAAAAAAAAAAAAAAAAAA",
      name: "clip.mp4",
      media: "video/mp4",
      size: 10,
      sha256: "A".repeat(43),
      source: { kind: "device" },
      at: "2026-12-01T00:00:00.000Z",
      waiting: false,
      words: false,
      thumb: { of: "A".repeat(43), r: 4, kind: "image", size: 100, ms: 42_000 },
    },
  },
  // a document in Trash: a connection that did not say doc_trash is told it is gone
  doc_trash: {
    type: "artifact",
    artifact: {
      id: "D".repeat(22),
      kind: "document",
      format: "md",
      title: "Weekly report",
      version: 1,
      state: "ready",
      excerpt: "Six things happened.",
      bytes: 20,
      at: "2026-10-16T09:00:00.000Z",
      changedAt: "2026-10-16T09:04:12.000Z",
      kept: false,
      trashed: 5,
    },
  },
  // the bytes in Trash: a connection that did not say drive_trash is sent the usage without them
  drive_trash: { type: "usage", requestId: "u-1", used: 10, limit: 100, trash: 4 },
  drive_places: {
    type: "usage",
    requestId: "u-1",
    used: 10,
    limit: 100,
    places: [{ id: "bk-1", kind: "s3", role: "store", used: 4, capacity: 50, state: "leaving", name: "Photos" }],
  },
  fact_day: { type: "note", note: 7, version: 1, at: AT, by: "import", text: "Owns a 2005 Porsche", day: "2024-07-14" },
  // the cloud's word to the computer that left: a connection that did not say home_back_counts is sent when the package was made and when it came back
  home_back_counts: { type: "home_back", from: AT - 60_000, at: AT, package: "BQUFBQUFBQUFBQUFBQUFBQ", left: 18, aside: 697 },
  // a partial word: a connection that did not say home_back_partial is sent it without its package, which no window takes as whole
  home_back_partial: { type: "home_back", from: AT - 60_000, at: AT, package: "BQUFBQUFBQUFBQUFBQUFBQ", left: 0, aside: 0, partial: true },
  // the cloud's steps of a move back: a connection that did not say home_back_progress is never sent one
  home_back_progress: { type: "home_back_progress", stage: "putting_back", at: AT, taken: "move", left: 312, aside: 0, asked: ["files"] },
  // the place step of the guided start: a connection that did not say opening_place is sent the marker without it
  opening_place: { type: "onboarding", email: "open", import: "open", place: "asked" },
  history_import: {
    type: "source",
    source: "AAECAwQFBgcICQoLDA0OEQ",
    kind: "import",
    at: AT,
    version: 2,
    state: "kept",
    facts: 40,
    from: "chatgpt",
    recognised: "sure",
    hasBody: true,
    extraction: {
      state: "reading",
      chunks: 881,
      done: 120,
      facts: 40,
      same: 0,
      leftOut: 0,
      dropped: 0,
      skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
      history: { phase: "reading", from: "2023-01-13", to: "2026-09-24", day: "2023-06-02", messages: 15126, read: 1800 },
    },
  },
  import_forgotten: {
    type: "source",
    source: "AAECAwQFBgcICQoLDA0OEQ",
    kind: "import",
    at: AT,
    version: 3,
    state: "forgotten",
    deletedAt: AT,
    facts: 0,
    from: "chatgpt",
    recognised: "sure",
    extraction: {
      state: "done",
      chunks: 881,
      done: 881,
      facts: 0,
      same: 0,
      leftOut: 0,
      dropped: 0,
      skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
      history: { phase: "done", from: "2023-01-13", to: "2026-09-24", messages: 15126, read: 15126, known: 1200, knownAt: AT, knownGone: 300 },
    },
  },
  // the feed's marker with how its last update ended: a connection that did not say feed_end is sent it without
  feed_end: { type: "feed", store: "AAECAwQFBgcICQoLDA0OEQ", count: 5, changed: AT, generating: false, lastAt: AT, ended: "nothing" },
  hub_live: { type: "hub_state", unchanged: true },
  hub_says: {
    type: "apps",
    apps: [{ app: "chat", place: "tab" }],
    saved: ["audit"],
    hub: { "meeting-notes": { state: "paused", manifest: "c".repeat(64), says: "Waiting for notes" } },
    at: AT,
  },
  import_known: {
    type: "source",
    source: "AAECAwQFBgcICQoLDA0OEQ",
    kind: "import",
    at: AT,
    version: 2,
    state: "kept",
    facts: 40,
    from: "chatgpt",
    recognised: "sure",
    hasBody: true,
    extraction: {
      state: "reading",
      chunks: 881,
      done: 120,
      facts: 40,
      same: 0,
      leftOut: 0,
      dropped: 0,
      skipped: { not_about_you: 0, instruction: 0, question: 0, chatter: 0 },
      history: { phase: "reading", from: "2023-01-13", to: "2026-09-24", day: "2023-06-02", messages: 15126, read: 1800, known: 1200, knownAt: AT },
    },
  },
  import_status: {
    type: "source",
    source: "AAECAwQFBgcICQoLDA0OEQ",
    kind: "import",
    at: AT,
    version: 4,
    state: "kept",
    facts: 23,
    from: "chatgpt",
    recognised: "sure",
    status: {
      phase: "brought",
      title: "Imported your ChatGPT history",
      line: "23 new facts",
      counts: { facts: 23, again: 2 },
      reading: { began: AT - 36_000, ended: AT },
    },
  },
  journal_today: {
    type: "journal_items",
    opId: "op-1",
    day: "2026-11-09",
    items: [],
    more: false,
    live: [{ group: "chat", line: "Plan the trip", since: AT, over: true }],
  },
  custom_connectors: { type: "custom_consent", connectId: "c1", url: "https://auth.example.com/a", expires: 1 },
  ghost: { type: "ghost_reply", ghost: "ghost-aB3dE5gH", id: "msg-aB3dE5gH", text: "Hello.", final: true },
  know_how_told: { type: "know_how", opId: "op-1", lines: [], told: [{ id: 3, text: "Never book flights before 9am.", at: "2026-10-22T09:00:00.000Z" }] },
  look_recipe: { type: "look_recipe_result", ask: "a1B2c3", ok: true, recipe: { v: 1, dark: 640, note: "A little dimmer." } },
  music: { type: "playlist_gone", id: "pAAAAAAAAAAAAAAAAAAAAA" },
  music_limit: { type: "music_result", ref: "op-1", outcome: "refused", code: "limit_reached", limit: "sparks_week" },
  sparks_music: {
    type: "sparks",
    requestId: "sparks-1",
    plan: "free",
    used: 300,
    limit: 250_000_000,
    renews: 1_791_892_800_000,
    breakdown: [
      { category: "music", sparks: 200 },
      { category: "chat", sparks: 100 },
    ],
  },
  uncensored: {
    type: "sparks",
    requestId: "sparks-1",
    plan: "free",
    used: 300,
    limit: 250_000_000,
    renews: 1_791_892_800_000,
    breakdown: [
      { category: "uncensored", sparks: 200 },
      { category: "chat", sparks: 100 },
    ],
  },
  page_turns: {
    type: "messages_page",
    requestId: "r-1",
    messages: [{ seq: 8, at: AT, from: "sylo", text: "I'll look up desks.", messageId: "m-8", turn: "t-1" }],
    found: true,
    moreBefore: false,
    moreAfter: false,
  },
  remote_by_sylo: {
    type: "remote_lines",
    requestId: "rq-1",
    lines: ["you said: run the tests again"],
    cursor: 1,
    state: "waiting",
    more: false,
    bySylo: [{ at: 0, from: { app: "chat", by: "sylo", seq: 4 } }],
  },
  remote_follow: { type: "remote_moved", hostId: "host-1", session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f" },
  remote_line_times: {
    type: "remote_lines",
    requestId: "rq-1",
    lines: ["you said: run the tests", "says: done"],
    cursor: 2,
    state: "waiting",
    more: false,
    times: [1_794_013_200_000, 1_794_016_800_000],
  },
  remote_list_away: {
    type: "remote_sessions",
    requestId: "rq-1",
    sessions: [],
    away: [
      { hostId: "host-1", why: "offline" },
      { hostId: "host-2", why: "no_answer" },
    ],
  },
  remote_deliver: {
    type: "remote_sessions",
    requestId: "rq-1",
    sessions: [
      {
        hostId: "host-1",
        session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f",
        folder: "~/proj",
        title: "Fix",
        state: "ended",
        at: 1_794_013_200_000,
        deliver: true,
      },
    ],
  },
  remote_elsewhere: {
    type: "remote_sessions",
    requestId: "rq-1",
    sessions: [
      {
        hostId: "host-1",
        session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f",
        folder: "~/proj",
        title: "Fix",
        state: "ended",
        at: 1_794_013_200_000,
        elsewhere: { program: "terminal" },
      },
    ],
  },
  remote_grant: {
    type: "apps",
    saved: [],
    at: 1_794_013_200_000,
    apps: [
      { app: "chat", place: "tab" },
      { app: "remote", place: "tab", grant: { on: true, seq: 3, signer: "dev-1" } },
    ],
  },
  remote_readiness: {
    type: "hosts",
    hosts: [{ hostId: "host-1", platform: "macos", state: "offline", since: 1_794_013_200_000, linkedAt: 1_794_013_200_000, away: "asleep" }],
  },
  // a computer that lists the session-first start: a connection that did not say code_session_first is sent the entry without `first`
  code_session_first: {
    type: "hosts",
    hosts: [{ hostId: "host-1", platform: "macos", state: "ready", since: 1_794_013_200_000, linkedAt: 1_794_013_100_000, first: true }],
  },
  remote_machine: { type: "remote_folder_list", requestId: "rq-1", hostId: "host-1", folders: [], off: true },
  builtin_skills: { type: "builtin_skills", on: true, items: [] },
  chat_turns: { type: "presence", state: "thinking", since: AT, turns: [{}, { thread: "side-1" }] },
  // its lowering refuses the frame for a connection that lacks the name: it is sent `thread` instead
  chats: { type: "chat", kind: "side", id: "side-1", made: AT, last: AT, pinned: false, archived: false, at: AT },
  companion_where: {
    type: "devices",
    devices: [],
    logins: [
      { grant: "A".repeat(43), device: "A".repeat(22), exp: 1_794_013_200_000, first: 1_794_013_100_000, open: 1, machine: "Mac_Bison-1", computer: "Bison" },
    ],
  },
  remote_file_find: { type: "remote_file_found", requestId: "rq-1", name: "notes.md", paths: ["/work/notes.md"], more: 0, cut: false },
  remote_folder_list: { type: "remote_folder", requestId: "rq-1", path: "~/proj", name: "proj", entries: [], more: 0, truncated: false },
  pod_app_numbers: { type: "app_result", call: "c-1", ok: true, result: { temperature: 12.3 } },
  pod_app_routines: { type: "app_routines", app: "usage", items: [{ run: "fetch", state: "kept" }] },
  pod_app_server: { type: "app_secrets", app: "usage", items: [{ name: "claude", set: true, at: 1_794_013_200_000, tail: "abcd" }] },
  pod_app_update: {
    type: "bundles",
    on: true,
    items: [
      {
        id: "usage",
        kind: "app",
        title: "Usage",
        subtitle: "Limits at a glance",
        source: "hub",
        label: "From the Hub",
        version: 1,
        hash: "a".repeat(64),
        outside: true,
        update: { version: 2, adds: [{ kind: "reach", what: "https://example.com" }] },
      },
    ],
  },
  pod_bundles: { type: "bundles", on: true, items: [] },
  vault_pod: { type: "pod_logins", on: true, logins: [] },
  contacts: { type: "contacts", blocked: 0, muted: 0, contacts: 0, waiting: [], openable: 0, notOpened: 0 },
  requests: { type: "request_answer", id: "D".repeat(22), text: "Yes, since noon" },
  remote_marks: {
    type: "remote_marks",
    marks: [{ hostId: "host-1", key: "r0000000000000001", name: "Billing fix", archived: 1_794_013_200_000, at: 1_794_013_200_000 }],
  },
  remote_read: {
    type: "remote_marks",
    marks: [{ hostId: "host-1", key: "r0000000000000001", name: "Billing fix", read: 1_794_013_200_000, at: 1_794_013_200_000 }],
  },
  remote_task_facts: {
    type: "remote_lines",
    requestId: "rq-1",
    lines: ["a"],
    cursor: 1,
    state: "working",
    more: false,
    tasks: [
      {
        id: "a7f3c91e2b",
        kind: "agent",
        state: "running",
        text: "Audit",
        facts: { model: "claude-sonnet-5-5", startedMs: 1_794_013_200_000, tokens: 477_600, uses: 192 },
      },
    ],
  },
  remote_model: { type: "remote_lines", requestId: "rq-1", lines: ["a"], cursor: 1, state: "working", more: false, model: "claude-opus-5-5" },
  remote_move: {
    type: "remote_sessions",
    requestId: "rq-1",
    sessions: [{ hostId: "host-1", session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", folder: "~/proj", title: "Fix", state: "working", at: 1, release: true }],
  },
  remote_prose: { type: "remote_lines", requestId: "rq-1", lines: ["one two"], cursor: 4003, state: "working", more: false },
  reply_opener: reply,
  reply_tasks: { type: "run_start", runId: "run-2", title: "Hotels", at: AT, turn: "t-2" },
  routine_ran_now: {
    type: "routines",
    routines: [
      {
        routine: "r".repeat(22),
        schedule: { tz: "UTC", at: [60] },
        scopes: [{ scope: "core", epoch: 1 }],
        root: "a".repeat(43),
        intent: "a".repeat(43),
        exp: AT,
        state: "active",
        ranNow: AT,
      },
    ],
  },
  routine_run_end: { type: "routine_run_end", routine: "AAECAwQFBgcICQoLDA0ODw", ended: "done", said: true },
  profile_person: { type: "profile", name: "", character: "", personName: "Mira", at: 1 } as ServerFrame,
  step_code: { type: "step", stepId: "s-1", state: "failed", kind: "memory", label: "Noting that down", code: "not_asked" },
  run_app: { type: "run_update", runId: "run-1", state: "running", app: { id: "a-habits", state: "building" } },
  run_end_limit: { type: "run_end", runId: "run-1", outcome: "failed", at: AT, reason: "sparks_out" },
  run_page: { type: "run_start", runId: "run-1", title: "Writing the Lisbon plan", at: AT, page: "p".repeat(22) },
  run_title: { type: "run_update", runId: "run-1", state: "running", title: "Invite Hyper-Kali to the org" },
  screen_holds: { type: "run_update", runId: "run-1", state: "waiting", control: "person", heldBy: "1".repeat(22) },
  signin_code_ask: { type: "run_update", runId: "run-1", state: "waiting", handover: true, vault: true, codeAsk: "texted" },
  signin_hold: { type: "run_update", runId: "run-1", state: "waiting", handover: true, vault: true, hold: { state: "waiting" } },
  signin_username: {
    type: "signin",
    requestId: "req-1",
    state: "open",
    runId: "run-1",
    fill: "AAECAwQFBgcICQoLDA0ODw",
    key: "a2V5".repeat(43).slice(0, 86),
    origin: "https://login.example.com",
    top: "https://www.example.com",
    field: "username",
    username: false,
    expires: AT + 60_000,
  },
  signin_vault_unreadable: {
    type: "run_update",
    runId: "run-1",
    state: "waiting",
    handover: true,
    vault: true,
    hold: { state: "needs_you", why: "vault_unreadable" },
  },
  slack_via: { type: "message", seq: 1, at: AT, from: "person", text: "hi", clientMessageId: "c-1", via: "slack" },
  docs_in_drive: { type: "usage", requestId: "req-1", used: 6, limit: 7, docsInDrive: true },
  sylo_began: { type: "routines", routines: [], began: AT },
  storage_overage: { type: "usage", requestId: "req-1", used: 6, limit: 5, overage: { bytes: 1, monthly: 8, balance: 0, held: true } },
  task_kept: {
    type: "run_detail",
    opId: "op-1",
    runId: "run-1",
    title: "Standing desks",
    steps: [],
    outcome: "done",
    startedAt: AT,
    endedAt: AT,
    kept: { files: 3, bytes: 12_000_000 },
  },
  task_record: {
    type: "run_detail",
    opId: "op-1",
    runId: "run-1",
    title: "Standing desks",
    steps: [],
    outcome: "done",
    startedAt: AT,
    endedAt: AT,
    record: { calls: 12, steps: 30, input: 5000, cached: 40000, output: 900, sparks: 2000000 },
  },
  vault_holder: { type: "run_update", runId: "run-1", state: "waiting", handover: true, vault: true, holder: false },
  vault_login_choices: {
    type: "vault_request",
    requestId: "AAAAAAAAAAAAAAAA",
    state: "open",
    ask: { what: "login", op: "add", site: "google.com", method: "social", provider: "Google", fills: "own" },
    expires: 1,
  },
  // its lowering refuses the frame for a connection that lacks the name (the frame has no older form)
  pod_made: { type: "pod_logins", on: true, makes: true, logins: [] },
  vault_make: { type: "vault_request", requestId: "AAAAAAAAAAAAAAAA", state: "open", ask: { what: "login", op: "make", site: "example.com" }, expires: 1 },
  // its lowering refuses the frame for a connection that lacks the name (the frame has no older form)
  web_vault: { type: "vault_refused", code: "not_allowed" },
  // its lowering refuses the frame for a connection that lacks the name (the frame has no older form)
  data_plane: { type: "data_end", chan: 1 },
  // its lowering refuses the frame for a connection that lacks the name (the code has no older form)
  send_not_kept: { type: "error", code: "not_kept", version: "1.273", clientMessageId: "msg-1" },
  server_proof: { type: "rekey", activationKey: "activation", serverProof: "proof" },
  windows_host: { type: "hosts", hosts: [{ hostId: "pc-1", platform: "windows", state: "offline", since: AT, linkedAt: AT }] },
};

describe("a kept frame read back (rereadOwn)", () => {
  it("is written with this build's newest minor and every capability it says in its hello, an install's own among them", () => {
    expect(OWN_SPEECH.minor).toBe(PROTOCOL_MINOR);
    expect([...OWN_SPEECH.caps].sort()).toEqual([...ADVERTISED_CAPS, ...INSTALL_CAPS].sort());
  });

  it("keeps the turn and the opener of a run's message and of a run's start, which a bare minor strips", () => {
    for (const frame of [reply, start, detail, page]) {
      expect(rereadOwn(frame)).toEqual({ ok: true, frame });
      // red with the round trip the keepers made: a bare minor lowers every capability's member away
      const bare = decodeServerFrame(encodeServerFrame(frame));
      expect(bare).not.toEqual({ ok: true, frame });
    }
    expect(decodeServerFrame(encodeServerFrame(reply))).toMatchObject({ ok: true, frame: { runId: "run-1" } });
    expect(decodeServerFrame(encodeServerFrame(reply))).not.toMatchObject({ frame: { turn: "t-1" } });
  });

  it("changes no frame any capability's lowering changes: a kept frame is the frame this build was sent", () => {
    // every lowering has a vector, so a lowering added without one fails here
    expect(CAP_LOWERINGS.map(([cap]) => cap).sort()).toEqual(Object.keys(VECTORS).sort());
    for (const [cap, lower] of CAP_LOWERINGS) {
      const frame = VECTORS[cap] as ServerFrame;
      if (
        cap === "web_vault" ||
        cap === "data_plane" ||
        cap === "delta_replace" ||
        cap === "box_window_view" ||
        cap === "home_back_progress" ||
        cap === "remote_follow" ||
        cap === "remote_marks" ||
        cap === "routine_run_end" ||
        cap === "pod_bundles" ||
        cap === "pod_app_routines" ||
        cap === "builtin_skills" ||
        cap === "hub_live" ||
        cap === "chats" ||
        cap === "contacts" ||
        cap === "requests" ||
        cap === "remote_folder_list" ||
        cap === "remote_file_find" ||
        cap === "vault_pod" ||
        cap === "vault_make" ||
        cap === "drive_locked" ||
        cap === "drive_big_files" ||
        cap === "pod_app_server" ||
        cap === "profile_person" ||
        cap === "ghost" ||
        cap === "look_recipe" ||
        cap === "custom_connectors" ||
        cap === "music" ||
        cap === "send_not_kept"
      ) {
        expect(() => lower(frame)).toThrow();
      } else {
        expect(lower(frame), `${cap} lowers its vector`).not.toEqual(frame);
      }
      expect(rereadOwn(frame), `${cap} is kept whole`).toEqual({ ok: true, frame });
    }
  });

  it("is a named capability each lowering is for, and every one is said: by a build, or by an install", () => {
    for (const [cap] of CAP_LOWERINGS) {
      expect(CAPS[cap]).not.toHaveProperty("minor");
      expect([...ADVERTISED_CAPS, ...INSTALL_CAPS]).toContain(cap);
      expect(CAP_NAMES).toContain(cap);
    }
  });
});

describe("reply_opener", () => {
  it("is a named capability with a lowering and no minor", () => {
    expect(CAPS.reply_opener).not.toHaveProperty("minor");
    expect(CAP_LOWERINGS.map(([cap]) => cap)).toContain("reply_opener");
  });

  it("names the opener on a run, its detail and its messages for a connection that speaks it, and round-trips", () => {
    for (const frame of [start, reply, detail, page]) {
      const wire = encodeServerFrame(frame, SPEAKS);
      expect(wire).toContain('"opener":"m-8"');
      expect(decodeServerFrame(wire)).toEqual({ ok: true, frame });
    }
  });

  it("leaves it off all of them for a connection that does not, keeping the turn it said reply_tasks for", () => {
    for (const frame of [start, reply, detail]) {
      const wire = encodeServerFrame(frame, NO_OPENER);
      expect(wire).not.toContain('"opener"');
      expect(wire).toContain('"turn":"t-1"');
      expect(decodeServerFrame(wire).ok).toBe(true);
    }
    const lowered = JSON.parse(encodeServerFrame(page, NO_OPENER));
    expect(lowered.messages.map((message: { opener?: string }) => message.opener)).toEqual([undefined, undefined]);
    expect(lowered.messages[1]).toMatchObject({ runId: "run-1", turn: "t-1" });
  });

  it("lowers a run's frames and messages, and leaves every other frame as it was", () => {
    expect(forCaps(start, new Set(["reply_tasks"]))).not.toHaveProperty("opener");
    const plain: ServerFrame = { type: "run_start", runId: "run-2", title: "Routine", at: AT };
    expect(forCaps(plain, new Set())).toBe(plain);
    const person: ServerFrame = { type: "message", seq: 1, at: AT, from: "person", text: "hi", clientMessageId: "c-1" };
    expect(forCaps(person, new Set())).toBe(person);
    const opening: ServerFrame = { type: "message", seq: 8, at: AT, from: "sylo", text: "On it.", messageId: "m-8", turn: "t-1" };
    expect(forCaps(opening, new Set(["reply_tasks"]))).toBe(opening);
  });

  it("is refused where a client that did not say it would meet it", () => {
    const wire = JSON.stringify({ v: 1, type: "message", seq: 1, at: AT, from: "person", text: "hi", clientMessageId: "c-1", opener: "m-8" });
    expect(decodeServerFrame(wire).ok).toBe(false);
  });
});

describe("the clients' session and a run's opener", () => {
  const feed = (chat: ChatSession, speech: { minor: number; caps: ReadonlySet<string> }, ...frames: ServerFrame[]) =>
    frames.flatMap((frame) => chat.received(encodeServerFrame(frame, speech)).events);
  const open = (caps: readonly string[]) => {
    const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    chat.connected();
    const speech = { minor: SESSION_MINOR, caps: new Set(caps) };
    feed(
      chat,
      speech,
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
      { type: "presence", state: "idle", since: AT },
      { type: "pong" },
    );
    return { chat, speech };
  };

  it("keeps the opener a run's start named, and has none when the server did not say reply_opener", () => {
    for (const [caps, opener] of [
      [["reply_tasks", "reply_opener"], "m-8"],
      [["reply_tasks"], undefined],
    ] as const) {
      const { chat, speech } = open(caps);
      const [started] = feed(chat, speech, start);
      expect((started as { run: { turn?: string; opener?: string } }).run.opener).toBe(opener);
      expect((started as { run: { turn?: string } }).run.turn).toBe("t-1");
    }
  });

  it("draws a kept run as it was live: the turn and the opener survive a relaunch", () => {
    const { chat, speech } = open(["reply_tasks", "reply_opener"]);
    feed(chat, speech, start);
    const kept = JSON.parse(JSON.stringify(chat.keepableOpen)) as unknown[];
    expect(kept).toContainEqual(expect.objectContaining({ type: "run_start", turn: "t-1", opener: "m-8" }));
    const next = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
    const step = next.restoreOpen(kept);
    expect(step.events).toContainEqual(
      expect.objectContaining({ kind: "run_start", run: expect.objectContaining({ runId: "run-1", turn: "t-1", opener: "m-8" }) }),
    );
    expect(next.runs.get("run-1")).toMatchObject({ turn: "t-1", opener: "m-8" });
  });
});
