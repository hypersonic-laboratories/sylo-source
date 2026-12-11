// biome-ignore-all lint/security/noSecrets: run and call ids and sample words of the cases, no secret among them.
// What the vectors can't express: properties of the whole op table, arguments that aren't JSON, budgets, and the command codes.
import { describe, expect, test } from "vitest";
import { hostHelloFrameSchema, MAX_FRAME_BYTES, MAX_HOST_OPS } from "../client/frames.ts";
import {
  type ArgValue,
  ASK_ALLOWANCE_MS,
  ATTACH_KIND_BYTES,
  CODE_HOST_OPS,
  callBudgetMs,
  checkArgs,
  classify,
  commandCode,
  type DeviceHostCode,
  deviceHostCodes,
  deviceHostOps,
  FILE_PART_BYTES,
  fitsArg,
  fitText,
  type HostCommandCode,
  MAX_ARGS_TEXT,
  MAX_ATTACH_BYTES,
  MAX_ATTACH_PARTS,
  MAX_ATTACHED,
  MAX_ATTACHED_BEFORE_EIGHT,
  MAX_CALL_BUDGET_MS,
  MAX_CODE_FILE_BYTES,
  MAX_CODE_FILE_PARTS,
  opEntry,
  origins,
  summarize,
} from "./ops.ts";

const PHONE = "+15555550100";
const entries = deviceHostOps.map((op) => {
  const entry = opEntry(op);
  if (entry === undefined) {
    throw new Error(`no entry for ${op}`);
  }
  return { op, ...entry };
});

// One valid call of every op, with every member it can hold where its rule allows.
const SAMPLES: Readonly<Record<string, Readonly<Record<string, ArgValue>>>> = {
  status: {},
  look: { app: "Notes", find: "Send", ocr: true },
  click: { app: "Safari", x: 10, y: 20, double: true, right: true },
  type: { app: "Notes", text: "eggs", ref: "e2" },
  key: { app: "Notes", keys: "cmd+n", times: 2 },
  scroll: { app: "Safari", direction: "down", amount: 3, ref: "e1" },
  open: { url: "https://example.com/" },
  menu: { app: "Notes", path: "File > New Note" },
  notes_search: { query: "groceries", limit: 5 },
  notes_read: { id: "note-1" },
  notes_add: { title: "Groceries", text: "eggs", folder: "Home" },
  notes_append: { id: "note-1", text: "milk" },
  notes_delete: { id: "note-1" },
  calendar_list: { from: "2026-10-12", days: 7, calendar: "Home" },
  calendar_add: { title: "Dentist", start: "2026-10-14T09:30", minutes: 45, place: "Clinic", note: "Form", calendar: "Home" },
  calendar_change: { id: "event-1", title: "Dentist", start: "2026-10-14T10:00", minutes: 30, place: "Clinic", note: "Form" },
  calendar_delete: { id: "event-1" },
  mail_search: { query: "invoice", mailbox: "inbox", days: 30, limit: 10 },
  mail_read: { id: "183" },
  mail_draft: { to: ["ana@example.com"], cc: ["bo@example.org"], subject: "Lunch", body: "At 1?" },
  mail_send: { to: ["ana@example.com"], cc: ["bo@example.org"], subject: "Lunch", body: "At 1?" },
  messages_chats: { limit: 10 },
  messages_read: { chat: "chat-1", limit: 10 },
  messages_open: { chat: "chat-1" },
  messages_send: { to: PHONE, text: "Hi" },
  contacts_find: { name: "Ana" },
  contacts_export: {},
  whatsapp_open: { chat: "Family" },
  whatsapp_send: { phone: PHONE, text: "Hi" },
  files_list: { folder: "~/Sylo", limit: 10 },
  files_find: { query: "lease", folder: "~/Sylo" },
  files_read: { path: "~/Sylo/a.txt" },
  files_read_bytes: { path: "~/Sylo/a.pdf", part: 1 },
  files_write: { path: "~/Sylo/a.txt", text: "a", replace: true },
  files_move: { from: "~/Sylo/a.txt", to: "~/Sylo/b.txt" },
  files_folder: { path: "~/Sylo/Trips" },
  files_trash: { path: "~/Sylo/a.txt" },
  obsidian_vaults: {},
  obsidian_search: { query: "shed #diy", folder: "~/Documents/Field Notes", limit: 10 },
  obsidian_read: { path: "~/Documents/Field Notes/Home.md" },
  obsidian_write: { path: "~/Documents/Field Notes/Daily/2026-10-27.md", text: "Called Carla.", append: true },
  tabs_list: { browser: "safari" },
  tabs_read: { tab: "1.1" },
  tabs_open: { url: "https://example.com/", browser: "chrome" },
  tabs_show: { tab: "1.1" },
  tabs_close: { tab: "1.1" },
  code_status: {},
  code_start: { folder: "~/Projects/app", text: "Fix the failing test.", mode: "acceptEdits", resume: "00000000-0000-4000-8000-000000000001" },
  code_events: { run: "r0000000000000001", after: 3, wait: 10 },
  code_stop: { run: "r0000000000000001" },
  app_launch: { app: "Numbers" },
  software_check: { manager: "npm", name: "@scope/tool" },
  software_install: { manager: "brew", name: "python@3.12" },
  software_install_file: { path: "~/Downloads/Tool.pkg" },
  code_run: {
    folder: "~/Projects/app",
    text: "Fix the failing test.",
    mode: "acceptEdits",
    program: "claude",
    model: "sonnet",
    resume: "00000000-0000-4000-8000-000000000001",
    key: "retry-0001",
  },
  code_send: { run: "r0000000000000001", folder: "~/Projects/app", text: "Also run the linter." },
  code_interrupt: { run: "r0000000000000001" },
  code_answer: { run: "r0000000000000001", request: "AAAAAAAAAAAAAAAAAAAAAA", answer: "allow" },
  code_sessions: { folder: "~/Projects/app", limit: 20 },
  code_session_read: { session: "00000000-0000-4000-8000-000000000001", after: 3, wait: 10 },
  code_session_send: { session: "00000000-0000-4000-8000-000000000001", folder: "~/Projects/app", text: "Also run the linter." },
  code_exec: { language: "python", code: "print(6 * 7)", folder: "~/Sylo", seconds: 30, changes: true },
  code_command_result: { run: "r0000000000000001", call: "AAAAAAAAAAAAAAAAAAAAAA", text: "The time is 9:41." },
  code_search: { query: "migration", folder: "~/Projects/app", from: "2026-11-01", to: "2026-11-04", limit: 10 },
  code_file_read: { run: "r0000000000000001", path: "~/Projects/app/docs/plan.md", part: 1 },
  code_models: {},
  code_setup: { do: "enable" },
  code_folders: {},
  code_attach: {
    run: "r0000000000000001",
    folder: "~/Projects/app",
    attach: "pic_1-A",
    kind: "image",
    name: "shot.png",
    part: 1,
    parts: 2,
    total: 20000,
    data: "AAAA",
  },
  code_session_follow: { session: "00000000-0000-4000-8000-000000000001" },
  code_session_type: { session: "00000000-0000-4000-8000-000000000001", folder: "~/Projects/app", text: "Also run the linter." },
  code_session_attach: {
    session: "00000000-0000-4000-8000-000000000001",
    folder: "~/Projects/app",
    attach: "pic_1-A",
    kind: "image",
    name: "shot.png",
    part: 1,
    parts: 2,
    total: 20000,
    data: "AAAA",
  },
  code_session_fork: { session: "00000000-0000-4000-8000-000000000001", folder: "~/Projects/app", text: "Go on." },
  code_ask: { run: "r0123456789abcdef" },
  code_session_picture: { session: "00000000-0000-4000-8000-000000000001", line: 320678, n: 1, part: 1 },
  code_attach_eight: {},
  code_session_once: {},
  code_folder_list: { session: "00000000-0000-4000-8000-000000000001", path: "~/Projects/app/src", limit: 200 },
  code_session_resume: { session: "00000000-0000-4000-8000-000000000001", folder: "~/Projects/app", text: "Go on." },
  code_session_name: { session: "00000000-0000-4000-8000-000000000001", folder: "~/Projects/app", name: "Plan the move" },
  code_session_first: {},
  code_peer_allow: { confirmed: "passkey" },
  code_session_release: { session: "00000000-0000-4000-8000-000000000001", folder: "~/Projects/app", force: true },
  code_session_runs: {},
  code_session_title: { session: "00000000-0000-4000-8000-000000000001", folder: "~/Projects/app", name: "Plan the move" },
  code_attach_window: {},
  code_attach_wide: {},
  code_file_find: { session: "00000000-0000-4000-8000-000000000001", name: "plan.md" },
};
// The fixed names a summary may hold that no argument gave: what a delete removes.
const FIXED_NAMES = ["note", "event", "file"];

// A summary field's value is one of the arguments given, a list holding one, or the fixed name of what a delete removes.
function fromArguments(name: string, value: ArgValue, given: readonly string[]): boolean {
  const unwrapped = Array.isArray(value) && value.length === 1 ? JSON.stringify(value[0]) : undefined;
  const fixed = name === "what" && typeof value === "string" && FIXED_NAMES.includes(value);
  return given.includes(JSON.stringify(value)) || (unwrapped !== undefined && given.includes(unwrapped)) || fixed;
}

describe("the op table", () => {
  // Installing software changes the Mac for good and runs code from the internet, so no setting and no task grant ever stands in for the person's yes.
  // A send or a delete asks only after the work read content from outside (a dynamic floor), the file Trash included.
  test("gives the floor Ask to the two installs alone, and a dynamic floor to every send and delete op", () => {
    for (const { op, class: opClass, floor } of entries) {
      expect(floor === "ask", op).toBe(op === "software_install" || op === "software_install_file");
      if (opClass === "send" || opClass === "delete") {
        expect(floor, op).toBe("dynamic");
      }
    }
  });

  // Typing never commits by itself: its text holds no line break, and Return, clicks and menus have floors of their own.
  test("gives a dynamic floor only to the ops the host reads facts for, and none to typing", () => {
    const dynamic = entries.filter(({ floor }) => floor === "dynamic").map(({ op }) => op);
    expect(dynamic).toEqual([
      "click",
      "key",
      "menu",
      "notes_delete",
      "calendar_delete",
      "mail_send",
      "messages_send",
      "whatsapp_send",
      "files_read_bytes",
      "files_write",
      "files_move",
      "files_trash",
    ]);
    expect(classify("type")?.floor).toBe("none");
    expect(checkArgs("type", { app: "Messages", text: "See you\nat 8" })).toEqual({ ok: false, code: "invalid_args" });
  });

  // The coding ops run the person's own coding program in a folder they chose; no op takes a path to a program, a script or a command line from the call (`program` of `code_run` is one of two fixed names).
  // `code_run` is `code_start` with an input that stays open, and `code_answer` answers a question of such a run on the person's device (device-host
  // rule 59), never an Ask of the host: both are in the spec's table (rules 56 and 59) and named here so any other such name still fails.
  test("names no op that deletes for good, runs a script or a command the model wrote, touches settings or answers an Ask", () => {
    const forbidden = /forever|permanent|purge|erase|empty|run|exec|script|shell|command|setting|policy|config|pref|answer|approve|password|keychain/;
    // `code_exec` (rules 100 to 105) is the one op that runs what the call wrote: a program of a fixed language, on the Mac, in a time and output
    // it cannot raise, that only looks unless the call says it changes things. Any other op with such a name still fails.
    // `code_command_result` (rule 56, item 5) hands your Sylo's words to the helper of a run that waits on them; the host runs none of them.
    // `code_session_runs` is a marker that reads nothing and runs nothing (change host-runs-by-session).
    const codingRun = ["code_run", "code_answer", "code_exec", "code_command_result", "code_session_runs"];
    expect(deviceHostOps.filter((op) => forbidden.test(op) && !codingRun.includes(op))).toEqual([]);
  });

  test("maps sends onto the send kind and deletes onto the delete kind", () => {
    for (const { op, class: opClass, kind } of entries) {
      if (opClass === "send" || opClass === "delete") {
        expect(kind, op).toBe(opClass);
      } else {
        expect(kind === null || kind === "event", op).toBe(true);
      }
    }
  });

  test("builds summaries only from the op's own arguments", () => {
    for (const { op, args, summary } of entries) {
      const sources = summary.flatMap((source) => source.from ?? []);
      expect(
        sources.filter((name) => !args.includes(name)),
        op,
      ).toEqual([]);
      expect(
        summary.filter((source) => source.from === undefined && !FIXED_NAMES.includes(source.value ?? "")),
        op,
      ).toEqual([]);
    }
  });

  test("takes every summary value from an argument, unchanged or as a list of one", () => {
    for (const op of deviceHostOps) {
      const args = SAMPLES[op];
      const summarized = summarize(op, args);
      if (!summarized.ok || args === undefined) {
        throw new Error(`no summary of ${op}`);
      }
      const given = Object.values(args).map((value) => JSON.stringify(value));
      for (const { name, value } of summarized.summary.fields) {
        expect(fromArguments(name, value, given), `${op} ${name}`).toBe(true);
      }
    }
  });

  test("has a sample call for every op, which passes", () => {
    expect(Object.keys(SAMPLES)).toEqual([...deviceHostOps]);
    for (const op of deviceHostOps) {
      expect(checkArgs(op, SAMPLES[op]), op).toEqual({ ok: true });
    }
  });

  test("keeps the largest call's arguments well inside a frame", () => {
    // A code point takes at most 4 bytes of UTF-8, and no allowed character is escaped longer than that; 16 members' names and punctuation
    // take far less than the room left.
    expect(MAX_ARGS_TEXT * 4 + 16 * 64).toBeLessThan(MAX_FRAME_BYTES - 1024);
  });
});

// `program`, `model` and `key` of `code_run` (device-host rules 67 and 73): the op checks only the forms; which program takes which model is the host's.
describe("the arguments of code_run that name a program, a model and a retry", () => {
  const run = { folder: "~/Projects/app", text: "Fix it." };
  const accepts = (more: Record<string, unknown>) => checkArgs("code_run", { ...run, ...more }).ok;

  test("takes the two programs and no other", () => {
    expect(accepts({ program: "claude" })).toBe(true);
    expect(accepts({ program: "codex" })).toBe(true);
    for (const program of ["gemini", "opencode", "Codex", "", "/usr/local/bin/codex", "codex --yolo", 1, null]) {
      expect(accepts({ program }), JSON.stringify(program)).toBe(false);
    }
  });

  test("takes a model name of 1 to 64 characters, the three tokens and the names Claude Code lists among them, whichever the program", () => {
    for (const model of [
      "opus",
      "sonnet",
      "haiku",
      "gpt-5-codex",
      "o3",
      "gpt-5.1-codex-max",
      "a",
      "0".repeat(64),
      "a_b-c.d",
      "opus[1m]",
      "Opus",
      "anthropic/claude-sonnet-4:beta",
    ]) {
      expect(accepts({ model }), model).toBe(true);
      expect(accepts({ model, program: "codex" }), model).toBe(true);
      expect(accepts({ model, program: "claude" }), model).toBe(true);
    }
    for (const model of ["x y", "", "-opus", ".x", "_x", "[x", "/x", ":x", "a".repeat(65), "gpt\n5", 'a"b', "a;b", "a\\b", "é", 5]) {
      expect(accepts({ model }), JSON.stringify(model)).toBe(false);
    }
  });

  test("takes a key of 8 to 64 characters from A to Z, a to z, 0 to 9, underscore and hyphen", () => {
    for (const key of ["abcdefgh", "A_b-C_d-0123", "k".repeat(64), "12345678"]) {
      expect(accepts({ key }), key).toBe(true);
    }
    for (const key of ["short", "abcdefg", "has space1", "k".repeat(65), "", "key.with.dots", "key/slash12", "kéy12345", "key\n1234", 12_345_678]) {
      expect(accepts({ key }), JSON.stringify(key)).toBe(false);
    }
  });

  test("keeps the op's class, floor, lock and budget, and the other ops' arguments", () => {
    expect(classify("code_run")).toEqual({ class: "change", floor: "none", locked: "works", budgetMs: 30_000 });
    expect(checkArgs("code_start", { ...run, model: "sonnet" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("code_start", { ...run, program: "codex" })).toEqual({ ok: false, code: "invalid_args" });
    const idempotency = "k-0123456789";
    expect(checkArgs("code_start", { ...run, key: idempotency })).toEqual({ ok: false, code: "invalid_args" });
  });

  test("lists them in table order, which the summary follows", () => {
    expect(opEntry("code_run")?.args).toEqual(["folder", "text", "mode", "program", "model", "resume", "key", "attached", "session", "words-key"]);
    expect(opEntry("code_run")?.required).toEqual(["folder", "text"]);
  });
});

// The modes of a run (device-host rule 43): `bypassPermissions` is the program's own word for asking nothing, and only `code_run` takes it.
describe("the modes a run may be started in", () => {
  const run = { folder: "~/Projects/app", text: "Fix it." };

  test("code_run takes default, acceptEdits and bypassPermissions, and no other word", () => {
    for (const mode of ["default", "acceptEdits", "bypassPermissions"]) {
      expect(checkArgs("code_run", { ...run, mode }).ok, mode).toBe(true);
    }
    for (const mode of ["dontAsk", "auto", "plan", "bypass", "dangerously-skip-permissions", "BypassPermissions", "", 1, null]) {
      expect(checkArgs("code_run", { ...run, mode }), JSON.stringify(mode)).toEqual({ ok: false, code: "invalid_args" });
    }
  });

  test("the mode that asks nothing is Claude Code's alone: with Codex it is no call", () => {
    expect(checkArgs("code_run", { ...run, mode: "bypassPermissions", program: "codex" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("code_run", { ...run, mode: "bypassPermissions", program: "claude" }).ok).toBe(true);
    expect(checkArgs("code_run", { ...run, mode: "acceptEdits", program: "codex" }).ok).toBe(true);
  });

  test("code_start never takes the mode that asks nothing", () => {
    expect(checkArgs("code_start", { ...run, mode: "bypassPermissions" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("code_start", { ...run, mode: "acceptEdits" }).ok).toBe(true);
  });
});

// `code_exec` (device-host rules 100 to 105): one program the call carries, in one of two languages, for a time of 1 to 3600 seconds (change `host-unpaced`).
describe("the arguments of code_session_read that read a session from its end", () => {
  const session = "00000000-0000-4000-8000-000000000001";
  const accepts = (args: Record<string, unknown>) => checkArgs("code_session_read", { session, ...args }).ok;

  test("takes `last` or `before` with the session and nothing else", () => {
    expect(accepts({ last: true })).toBe(true);
    expect(accepts({ before: 4001 })).toBe(true);
    expect(accepts({ after: 3, wait: 10 })).toBe(true);
    expect(accepts({ last: true, after: 0 })).toBe(false);
    expect(accepts({ last: true, wait: 5 })).toBe(false);
    expect(accepts({ last: true, before: 9 })).toBe(false);
    expect(accepts({ before: 9, after: 3 })).toBe(false);
    expect(accepts({ before: 9, wait: 1 })).toBe(false);
  });

  test("holds `last` to the flag and `before` to a line number of 1 to 1000000", () => {
    expect(accepts({ last: false })).toBe(false);
    expect(accepts({ last: "yes" })).toBe(false);
    expect(accepts({ before: 0 })).toBe(false);
    expect(accepts({ before: 1_000_001 })).toBe(false);
    expect(accepts({ before: 1_000_000 })).toBe(true);
    expect(accepts({ before: 2.5 })).toBe(false);
  });
});

describe("the arguments of code_exec", () => {
  const exec = { language: "shell", code: "ls -la" };
  const accepts = (more: Record<string, unknown>) => checkArgs("code_exec", { ...exec, ...more }).ok;

  test("takes the two languages and no other, and needs both the language and the code", () => {
    expect(accepts({ language: "python" })).toBe(true);
    for (const language of ["ruby", "Shell", "zsh", "bash", "node", "", "python3", "shell; rm -rf ~", 1, null]) {
      expect(accepts({ language }), JSON.stringify(language)).toBe(false);
    }
    expect(checkArgs("code_exec", { language: "shell" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("code_exec", { code: "ls" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("code_exec", { ...exec, program: "/bin/sh" })).toEqual({ ok: false, code: "invalid_args" });
  });

  test("takes a program of 1 to 12000 code points, with line breaks and tabs, and refuses what a program could not be read as it runs", () => {
    expect(accepts({ code: 'for f in *; do\n\techo "$f"\ndone' })).toBe(true);
    expect(accepts({ code: "x".repeat(12_000) })).toBe(true);
    expect(accepts({ code: "x".repeat(12_001) })).toBe(false);
    for (const code of ["", "echo \u202e hi", "echo a\u200bb", "echo a\u0000b", 5, null]) {
      expect(accepts({ code }), JSON.stringify(code)).toBe(false);
    }
  });

  test("takes a time of 1 to 3600 whole seconds", () => {
    for (const seconds of [1, 30, 120, 121, 3600]) {
      expect(accepts({ seconds }), String(seconds)).toBe(true);
    }
    for (const seconds of [0, -1, 3601, 1.5, "30", null]) {
      expect(accepts({ seconds }), JSON.stringify(seconds)).toBe(false);
    }
  });

  test("takes a folder as any path is written, and none that climbs out", () => {
    for (const folder of ["~/Sylo", "~/Developer/app", "~"]) {
      expect(accepts({ folder }), folder).toBe(true);
    }
    for (const folder of ["../x", "~/../x", "~//x", "~/a/./b", "", 5]) {
      expect(accepts({ folder }), JSON.stringify(folder)).toBe(false);
    }
  });

  test("takes the flag that says it changes things as a true and nothing else", () => {
    expect(accepts({ changes: true })).toBe(true);
    for (const changes of [false, "true", 1, null]) {
      expect(accepts({ changes }), JSON.stringify(changes)).toBe(false);
    }
  });

  test("is a change with no floor (the Mac's sandbox is what holds a program that only looks), the room for a time of two minutes, and no target", () => {
    expect(classify("code_exec")).toEqual({ class: "change", floor: "none", locked: "works", budgetMs: 150_000 });
    expect(opEntry("code_exec")?.args).toEqual(["language", "code", "folder", "seconds", "changes"]);
    expect(opEntry("code_exec")?.required).toEqual(["language", "code"]);
    expect(callBudgetMs("code_exec", "turn")).toBe(150_000 + ASK_ALLOWANCE_MS.turn);
    expect(callBudgetMs("code_exec", "routine")).toBe(150_000);
  });

  test("shows the language, the program, the folder and the time, in table order, and nothing else", () => {
    expect(summarize("code_exec", { language: "python", code: "print(6 * 7)", folder: "~/Sylo", seconds: 30, changes: true })).toEqual({
      ok: true,
      summary: {
        kind: null,
        fields: [
          { name: "language", value: "python" },
          { name: "code", value: "print(6 * 7)" },
          { name: "folder", value: "~/Sylo" },
          { name: "seconds", value: 30 },
          { name: "changes", value: true },
        ],
      },
    });
  });
});

describe("arguments that aren't JSON objects", () => {
  test("refuses a map, a date and an object with another prototype", () => {
    expect(checkArgs("status", new Map())).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("status", new Date(0))).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("status", Object.create({ app: "Notes" }))).toEqual({ ok: false, code: "invalid_args" });
  });

  test("takes an object without a prototype", () => {
    expect(checkArgs("look", Object.assign(Object.create(null), { app: "Notes" }))).toEqual({ ok: true });
  });

  test("refuses an integer that isn't safe, and a fraction", () => {
    expect(checkArgs("notes_search", { query: "x", limit: 2.5 })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("click", { app: "Notes", x: Number.NaN, y: 1 })).toEqual({ ok: false, code: "invalid_args" });
  });

  test("refuses text with a lone surrogate, which a strict frame can't hold", () => {
    expect(checkArgs("look", { app: "Notes", find: String.fromCharCode(0xd83e) })).toEqual({ ok: false, code: "invalid_args" });
  });
});

describe("one argument on its own", () => {
  test("fits exactly when a call holding it would pass on its account", () => {
    for (const { op } of entries) {
      for (const [name, value] of Object.entries(SAMPLES[op] ?? {})) {
        expect(fitsArg(op, name, value), `${op} ${name}`).toBe(true);
      }
    }
    expect(fitsArg("calendar_list", "from", "next Friday")).toBe(false);
    expect(fitsArg("notes_add", "title", "two\nlines")).toBe(false);
    expect(fitsArg("notes_add", "text", "two\nlines")).toBe(true);
    expect(fitsArg("notes_read", "id", "has a space")).toBe(false);
    expect(fitsArg("look", "ocr", false)).toBe(false);
  });

  test("doesn't fit an op or an argument the spec doesn't define, inherited names included", () => {
    expect(fitsArg("notes_shred", "id", "note-1")).toBe(false);
    expect(fitsArg("notes_read", "title", "Groceries")).toBe(false);
    expect(fitsArg("notes_read", "toString", "x")).toBe(false);
    expect(fitsArg("constructor", "id", "x")).toBe(false);
  });

  // A rule across members is `checkArgs`'s to refuse: each member here is fine alone.
  test("leaves a rule across arguments to the whole call's check", () => {
    const both = { title: "Dentist", start: "2026-10-14T09:30", minutes: 45, "all-day": true };
    expect(Object.entries(both).every(([name, value]) => fitsArg("calendar_add", name, value))).toBe(true);
    expect(checkArgs("calendar_add", both)).toEqual({ ok: false, code: "invalid_args" });
  });
});

describe("the software ops", () => {
  const check = (op: string, manager: string, name: string) => checkArgs(op, { manager, name }).ok;

  test("takes a Homebrew name of lowercase letters, digits and @ + . _ - and nothing that names a place", () => {
    for (const op of ["software_check", "software_install"]) {
      for (const manager of ["brew", "brew-cask"]) {
        for (const name of ["wget", "python@3.12", "g++", "a", "0ad", "visual-studio-code", "font_x.y", "a".repeat(64)]) {
          expect(check(op, manager, name), `${op} ${manager} ${name}`).toBe(true);
        }
        for (const name of [
          "",
          "Wget",
          "-wget",
          ".wget",
          "@wget",
          "homebrew/core/wget",
          "../wget",
          "a..b",
          "wget ",
          "wget\n",
          "a".repeat(65),
          "wget;rm",
          "wgét",
        ]) {
          expect(check(op, manager, name), `${op} ${manager} ${name}`).toBe(false);
        }
      }
    }
  });

  test("takes an npm name with an optional scope and no version, tag, address or path", () => {
    for (const name of ["typescript", "@types/node", "left-pad", "a.b_c", `@${"a".repeat(64)}/${"b".repeat(64)}`]) {
      expect(check("software_install", "npm", name), name).toBe(true);
    }
    for (const name of [
      "",
      "pkg@1.0",
      "typescript@latest",
      "@types/node@1",
      "@types",
      "@/node",
      "@types/",
      "@types/node/x",
      "types/node",
      "../x",
      "./x",
      "/tmp/x",
      "git+https://example.com/x.git",
      "https://example.com/x.tgz",
      "file:x",
      "Typescript",
      "a".repeat(65),
    ]) {
      expect(check("software_install", "npm", name), name).toBe(false);
    }
  });

  test("ties the name to its manager: a scoped name is no Homebrew formula, and a Homebrew @ is no npm version", () => {
    expect(check("software_install", "brew", "@types/node")).toBe(false);
    expect(check("software_install", "brew-cask", "@types/node")).toBe(false);
    expect(check("software_install", "npm", "python@3.12")).toBe(false);
    expect(check("software_check", "npm", "python@3.12")).toBe(false);
  });

  test("takes only the three managers, exactly, and both members", () => {
    for (const manager of ["", "pip", "BREW", "Brew", "brew ", "cask", "yarn", "pnpm"]) {
      expect(check("software_install", manager, "wget"), manager).toBe(false);
    }
    expect(checkArgs("software_install", { manager: "brew" }).ok).toBe(false);
    expect(checkArgs("software_install", { name: "wget" }).ok).toBe(false);
    expect(checkArgs("software_install", { manager: "brew", name: "wget", extra: "x" }).ok).toBe(false);
    expect(checkArgs("software_check", { manager: "brew", name: "wget", version: "1" }).ok).toBe(false);
  });

  test("lets each member pass on its own, and leaves the pairing to the whole call", () => {
    expect(fitsArg("software_install", "name", "@types/node")).toBe(true);
    expect(fitsArg("software_install", "name", "pkg@1.0")).toBe(true);
    expect(fitsArg("software_install", "name", "has space")).toBe(false);
    expect(fitsArg("software_install", "manager", "pip")).toBe(false);
  });

  test("shows the package and the manager, in table order, and the installer file by its path", () => {
    expect(summarize("software_install", { manager: "npm", name: "typescript" })).toEqual({
      ok: true,
      summary: {
        kind: null,
        fields: [
          { name: "manager", value: "npm" },
          { name: "name", value: "typescript" },
        ],
      },
    });
    expect(summarize("software_install_file", { path: "~/Downloads/Tool.pkg" })).toEqual({
      ok: true,
      summary: { kind: null, fields: [{ name: "path", value: "~/Downloads/Tool.pkg" }] },
    });
  });

  test("checks the installer's path as any path and leaves its extension to the host", () => {
    expect(checkArgs("software_install_file", { path: "~/Downloads/x.dmg" }).ok).toBe(true);
    expect(checkArgs("software_install_file", { path: "~/Downloads/../x.dmg" }).ok).toBe(false);
    expect(checkArgs("software_install_file", { path: "Downloads/x.dmg" }).ok).toBe(false);
    expect(checkArgs("software_install_file", {}).ok).toBe(false);
  });

  test("launches an app by name, with nothing else", () => {
    expect(checkArgs("app_launch", { app: "Numbers" }).ok).toBe(true);
    expect(checkArgs("app_launch", {}).ok).toBe(false);
    expect(checkArgs("app_launch", { app: "Numbers", url: "https://example.com/" }).ok).toBe(false);
    expect(classify("app_launch")).toEqual({ class: "change", floor: "none", locked: "refused", budgetMs: 15_000 });
    expect(classify("software_check")).toEqual({ class: "see", floor: "none", locked: "works", budgetMs: 30_000 });
    expect(classify("software_install")).toEqual({ class: "change", floor: "ask", locked: "refused", budgetMs: 900_000 });
    expect(classify("software_install_file")).toEqual({ class: "change", floor: "ask", locked: "refused", budgetMs: 600_000 });
  });
});

describe("budgets", () => {
  test("adds the Ask allowance of the origin to the op's base budget", () => {
    expect(callBudgetMs("notes_add", "turn")).toBe(150_000);
    expect(callBudgetMs("notes_add", "task")).toBe(630_000);
    expect(callBudgetMs("notes_search", "routine")).toBe(30_000);
    expect(callBudgetMs("look", "outside")).toBe(15_000);
    expect(callBudgetMs("files_erase", "turn")).toBeUndefined();
  });

  test("never gives an unattended call time to be asked", () => {
    expect(ASK_ALLOWANCE_MS.routine).toBe(0);
    expect(ASK_ALLOWANCE_MS.outside).toBe(0);
  });

  test("fits every call's budget into host_call's range", () => {
    for (const op of deviceHostOps) {
      for (const origin of origins) {
        const budget = callBudgetMs(op, origin) ?? 0;
        expect(budget >= 1000 && budget <= MAX_CALL_BUDGET_MS, `${op} ${origin}`).toBe(true);
      }
    }
  });

  test("never sends more than a frame carries, for the long installs", () => {
    expect(callBudgetMs("software_install", "turn")).toBe(MAX_CALL_BUDGET_MS);
    expect(callBudgetMs("software_install", "routine")).toBe(MAX_CALL_BUDGET_MS);
    expect(callBudgetMs("software_install_file", "turn")).toBe(720_000);
    expect(callBudgetMs("software_install_file", "task")).toBe(MAX_CALL_BUDGET_MS);
  });

  test("matches classify's base budget", () => {
    expect(callBudgetMs("mail_search", "routine")).toBe(classify("mail_search")?.budgetMs);
  });
});

// The spec's table of codes and command codes (rule 41), row by row.
const SPEC_COMMAND_CODES: Readonly<Record<DeviceHostCode, HostCommandCode>> = {
  unsupported: "unavailable",
  invalid_args: "internal_error",
  paused: "not_allowed",
  budget: "unavailable",
  not_allowed: "not_allowed",
  app_missing: "not_found",
  protected_app: "not_allowed",
  locked: "unavailable",
  outside_folders: "not_allowed",
  secure_field: "not_allowed",
  rate_limited: "limit_reached",
  held: "not_allowed",
  ask_cooldown: "declined",
  declined: "declined",
  ask_expired: "declined",
  needs_permission: "needs_permission",
  not_found: "not_found",
  stale_ref: "not_found",
  look_first: "not_found",
  too_large: "limit_reached",
  exists: "not_allowed",
  person_active: "unavailable",
  obscured: "unavailable",
  failed: "unavailable",
  cannot_sign: "unavailable",
  not_prepared: "unavailable",
  mismatch: "unavailable",
  folder_access: "needs_permission",
};

describe("command codes", () => {
  test("maps every code as the spec's table does", () => {
    expect(Object.keys(SPEC_COMMAND_CODES)).toEqual([...deviceHostCodes]);
    for (const code of deviceHostCodes) {
      expect(commandCode("refused", code, "change"), code).toBe(SPEC_COMMAND_CODES[code]);
    }
  });

  test("says what the person did, and what the arguments did", () => {
    expect(commandCode("refused", "declined", "send")).toBe("declined");
    expect(commandCode("refused", "ask_expired", "send")).toBe("declined");
    expect(commandCode("refused", "ask_cooldown", "change")).toBe("declined");
    expect(commandCode("refused", "invalid_args", "change")).toBe("internal_error");
    expect(commandCode("refused", "needs_permission", "see")).toBe("needs_permission");
    expect(commandCode("refused", "stale_ref", "change")).toBe("not_found");
    expect(commandCode("refused", "rate_limited", "send")).toBe("limit_reached");
    // Held for the person's word in the chat: nobody said no, so it is no `declined`.
    expect(commandCode("refused", "held", "send")).toBe("not_allowed");
  });

  test("calls a failed change interrupted, since it may have passed a commit point", () => {
    expect(commandCode("failed", "person_active", "change")).toBe("interrupted");
    expect(commandCode("failed", "budget", "send")).toBe("interrupted");
    expect(commandCode("failed", "budget", "see")).toBe("unavailable");
    expect(commandCode("refused", "budget", "change")).toBe("unavailable");
  });

  test("treats a code it doesn't know as unavailable", () => {
    expect(commandCode("refused", "solar_flare", "see")).toBe("unavailable");
  });
});

// The answer to a command the model of a run wrote with the `sylo` tool (device-host rule 56, item 5): words from your Sylo, handed to the helper that waits.
describe("code_command_result", () => {
  const call = "AAAAAAAAAAAAAAAAAAAAAA";
  const text = "Here is the page.";

  test("is a change with no floor, no folder and no Ask, and sits just before code_search, code_models and code_folders in the table", () => {
    expect(classify("code_command_result")).toEqual({ class: "change", floor: "none", locked: "works", budgetMs: 10_000 });
    expect(deviceHostOps.slice(-26, -15)).toEqual([
      "code_command_result",
      "code_search",
      "code_file_read",
      "code_models",
      "code_setup",
      "code_folders",
      "code_attach",
      "code_session_follow",
      "code_session_type",
      "code_session_attach",
      "code_session_fork",
    ]);
    expect(deviceHostOps.indexOf("code_command_result")).toBeGreaterThan(deviceHostOps.indexOf("code_exec"));
    expect(opEntry("code_command_result")?.kind).toBeNull();
  });

  test("names the call and exactly one of a run and a session", () => {
    expect(checkArgs("code_command_result", { run: "r0123456789abcdef", call, text })).toEqual({ ok: true });
    expect(checkArgs("code_command_result", { session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", call, text })).toEqual({ ok: true });
    for (const args of [
      { call, text },
      { run: "r0123456789abcdef", session: "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f", call, text },
      { run: "r0123456789abcdef", text },
      { run: "r0123456789abcdef", call: "short", text },
      { run: "r0123456789abcdef", call, text: "" },
      { run: "r0123456789abcdef", call, text: "x".repeat(20_001) },
      { run: "r0123456789abcdef", call, text, folder: "~/Projects" },
    ]) {
      expect(checkArgs("code_command_result", args), JSON.stringify(args).slice(0, 80)).toEqual({ ok: false, code: "invalid_args" });
    }
  });

  test("takes the words of a page once fitText has left out what the grammar refuses, and not before", () => {
    const page = "Title\u200b\r\nBody\u0000 \u202eevil\ufe0f text\ud800";
    expect(checkArgs("code_command_result", { run: "r0123456789abcdef", call, text: page })).toEqual({ ok: false, code: "invalid_args" });
    const fit = fitText(page, 20_000, "(nothing)");
    expect(fit).toBe("Title\nBody evil text\ufffd");
    expect(checkArgs("code_command_result", { run: "r0123456789abcdef", call, text: fit })).toEqual({ ok: true });
  });

  test("is never empty and never longer than the argument holds", () => {
    expect(fitText("\u200b\u0000", 20_000, "(nothing)")).toBe("(nothing)");
    expect(fitText("   ", 20_000, "(nothing)")).toBe("(nothing)");
    expect([...fitText("é".repeat(25_000), 20_000, "(nothing)")]).toHaveLength(20_000);
    expect(fitText("a\tb\nc", 20_000, "x")).toBe("a\tb\nc");
  });
});

// The folders a new session can start in (device-host rule 117) and the mode and model that go with the words of `code_send`.
describe("code_attach (change host-attachments)", () => {
  const base = { run: "r0123456789abcdef", folder: "~/a", attach: "pic_1-A", kind: "image", name: "shot.png", part: 1, parts: 2, total: 20_000, data: "AAAA" };

  test("is a change in the run's folder, appended after code_folders, and a send may name what it held", () => {
    expect(classify("code_attach")).toEqual({ class: "change", floor: "none", locked: "works", budgetMs: 15_000 });
    expect(deviceHostOps.at(-20)).toBe("code_attach");
    expect(opEntry("code_attach")?.args).toEqual(["run", "folder", "attach", "kind", "name", "part", "parts", "total", "data"]);
    expect(CODE_HOST_OPS).toContain("code_attach");
    expect(checkArgs("code_attach", base)).toEqual({ ok: true });
    const send = { run: "r0123456789abcdef", folder: "~/a", text: "look" };
    expect(checkArgs("code_send", { ...send, attached: "pic_1-A,doc-2" })).toEqual({ ok: true });
  });

  test("refuses what is not an id, a kind, a part or base64url, and a list of five or with a repeat", () => {
    for (const bad of [
      { attach: "" },
      { attach: "a/b" },
      { attach: "x".repeat(65) },
      { kind: "zip" },
      { name: "a\nb" },
      { part: 0 },
      { part: 296 },
      { total: 4_194_305 },
      { data: "" },
      { data: "AA==" },
      { data: "A".repeat(19_001) },
      { data: "../etc" },
    ]) {
      expect(checkArgs("code_attach", { ...base, ...bad }), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
    const send = { run: "r0123456789abcdef", folder: "~/a", text: "look" };
    for (const attached of ["", "a,a", "a,b,c,d,e,f,g,h,i", "a b", "a,", ",a", "a;b", 1]) {
      expect(checkArgs("code_send", { ...send, attached }), String(attached)).toEqual({ ok: false, code: "invalid_args" });
    }
  });

  test("a part of the most data fits a call's text with the other arguments", () => {
    expect(ATTACH_KIND_BYTES.pdf).toBe(MAX_ATTACH_BYTES);
    expect(MAX_ATTACH_PARTS).toBe(295);
    expect(checkArgs("code_attach", { ...base, data: "A".repeat(19_000) })).toEqual({ ok: true });
    expect(19_000 + 1024 + 400).toBeLessThan(MAX_ARGS_TEXT);
  });
});

describe("code_folders", () => {
  test("is a see op with no floor, no folder argument and no Ask, appended before code_attach, code_session_follow, code_session_type and code_session_fork", () => {
    expect(classify("code_folders")).toEqual({ class: "see", floor: "none", locked: "works", budgetMs: 20_000 });
    expect(deviceHostOps.at(-21)).toBe("code_folders");
    expect(opEntry("code_folders")?.args).toEqual([]);
    expect(opEntry("code_folders")?.kind).toBeNull();
  });

  test("takes nothing: no folder says where to look, and no limit changes the 80", () => {
    expect(checkArgs("code_folders", {})).toEqual({ ok: true });
    for (const args of [{ folder: "~/Projects/app" }, { limit: 10 }, { query: "x" }, null, "x"]) {
      expect(checkArgs("code_folders", args), JSON.stringify(args)).toEqual({ ok: false, code: "invalid_args" });
    }
  });
});

describe("the mode and model of code_send", () => {
  const send = { run: "r0123456789abcdef", folder: "~/Projects/app", text: "Go on." };

  test("are optional, each alone or both, and a mode is one a start takes: never a bypass", () => {
    for (const extra of [{}, { mode: "default" }, { mode: "acceptEdits" }, { model: "opus" }, { model: "haiku" }, { mode: "acceptEdits", model: "sonnet" }]) {
      expect(checkArgs("code_send", { ...send, ...extra }), JSON.stringify(extra)).toEqual({ ok: true });
    }
    for (const extra of [
      { mode: "bypassPermissions" },
      { mode: "plan" },
      { mode: "" },
      { mode: 1 },
      { model: "-opus" },
      { model: "a b" },
      { model: "" },
      { model: 5 },
    ]) {
      expect(checkArgs("code_send", { ...send, ...extra }), JSON.stringify(extra)).toEqual({ ok: false, code: "invalid_args" });
    }
  });

  test("keep the order of the row in the summary: the words, then the mode and model", () => {
    expect(opEntry("code_send")?.args).toEqual(["run", "folder", "text", "mode", "model", "attached", "key", "check"]);
  });
});

// `code_file_read` (device-host rule 116): one part of a file inside the folders a run or a session works in, for a preview on the person's own device.
describe("the arguments of code_file_read", () => {
  const session = "00000000-0000-4000-8000-000000000001";
  const run = "r0123456789abcdef";

  test("is a look with no floor and no Ask, just before the last seven of the table, with the budget of a file's part", () => {
    expect(classify("code_file_read")).toEqual({ class: "see", floor: "none", locked: "works", budgetMs: 20_000 });
    expect(deviceHostOps.at(-24)).toBe("code_file_read");
    expect(opEntry("code_file_read")?.args).toEqual(["run", "session", "path", "part"]);
    expect(MAX_CODE_FILE_PARTS).toBe(295);
    expect(MAX_CODE_FILE_BYTES).toBe(4_194_304);
    expect(MAX_CODE_FILE_PARTS * FILE_PART_BYTES).toBeGreaterThanOrEqual(MAX_CODE_FILE_BYTES);
    expect((MAX_CODE_FILE_PARTS - 1) * FILE_PART_BYTES).toBeLessThan(MAX_CODE_FILE_BYTES);
  });

  test("names exactly one of a run and a session, a path that is absolute or starts with ~/, and a part of 1 to 295", () => {
    for (const args of [
      { run, path: "/Users/ana/Projects/app/a.png", part: 1 },
      { session, path: "~/Projects/app/README.md", part: 295 },
    ]) {
      expect(checkArgs("code_file_read", args), JSON.stringify(args)).toEqual({ ok: true });
    }
    for (const args of [
      { path: "~/a.png", part: 1 },
      { run, session, path: "~/a.png", part: 1 },
      { run, part: 1 },
      { run, path: "~/a.png" },
      { run, path: "~/a.png", part: 0 },
      { run, path: "~/a.png", part: 296 },
      { run, path: "~/a.png", part: 1.5 },
      { run, path: "~/../a.png", part: 1 },
      { run, path: "~/a/./b.png", part: 1 },
      { run, path: "a.png", part: 1 },
      { run, path: "~/a.png", part: 1, ask: true },
      { run, path: "~/a.png", part: 1, folder: "~/Projects" },
      { run, path: "~/a.png", part: 1, folders: true },
      { run, path: "~/a.png", part: 1, to: "example.com" },
    ]) {
      expect(checkArgs("code_file_read", args as Record<string, ArgValue>), JSON.stringify(args)).toEqual({ ok: false, code: "invalid_args" });
    }
  });

  test("has the budget of a look and the allowance of its origin", () => {
    expect(callBudgetMs("code_file_read", "turn")).toBe(20_000 + ASK_ALLOWANCE_MS.turn);
    expect(callBudgetMs("code_file_read", "routine")).toBe(20_000 + ASK_ALLOWANCE_MS.routine);
  });

  test("is no op of the box's code host, which has no folder of the person's to show a file from", () => {
    expect(CODE_HOST_OPS).not.toContain("code_file_read");
  });
});

// `code_setup` (device-host rule 114): Sylo in the person's own Claude Code, looked at, set up, taken out, or the program's sign-in opened.
describe("the arguments of code_setup", () => {
  test("takes the four acts and no other, and no member besides", () => {
    for (const act of ["look", "enable", "disable", "sign_in"]) {
      expect(checkArgs("code_setup", { do: act }), act).toEqual({ ok: true });
    }
    for (const act of ["reinstall", "Look", "", "sign-in", 1, null]) {
      expect(checkArgs("code_setup", { do: act }), JSON.stringify(act)).toEqual({ ok: false, code: "invalid_args" });
    }
    expect(checkArgs("code_setup", {})).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("code_setup", { do: "look", folder: "~/Projects" })).toEqual({ ok: false, code: "invalid_args" });
  });

  test("is a change with no floor and no target, the room of a few commands of the program, and the person's own turn only", () => {
    expect(classify("code_setup")).toEqual({ class: "change", floor: "none", locked: "works", budgetMs: 180_000, personOnly: true });
    expect(opEntry("code_setup")?.args).toEqual(["do"]);
    expect(callBudgetMs("code_setup", "turn")).toBe(180_000 + ASK_ALLOWANCE_MS.turn);
    expect(callBudgetMs("code_setup", "routine")).toBe(180_000);
  });

  test("is no op of the box's code host, which finds no program of the person's to set Sylo up in", () => {
    expect(CODE_HOST_OPS).not.toContain("code_setup");
  });
});

// The `personOnly` member of an op's row (device-host rule 8): the one definition that keeps a model, a routine and a companion from an op, which `Hosts` reads.
describe("the ops that are the person's own word", () => {
  test("are exactly code_setup, code_session_type, the files that go with it (code_session_attach) and the passkey-confirmed peer allow, in both the row and the entry, and no other op carries the member", () => {
    const own = ["code_setup", "code_session_type", "code_session_attach", "code_peer_allow", "code_session_release"];
    expect(deviceHostOps.filter((op) => classify(op)?.personOnly === true).sort()).toEqual([...own].sort());
    expect(deviceHostOps.filter((op) => opEntry(op)?.personOnly === true).sort()).toEqual([...own].sort());
    for (const op of deviceHostOps.filter((name) => !own.includes(name))) {
      expect(Object.hasOwn(classify(op) ?? {}, "personOnly"), op).toBe(false);
    }
  });
});

// A host's `ops` list holds at most `MAX_HOST_OPS` (client protocol, rule 77), and a host that lists more is refused whole: this ties the real table to the
// limit, which the spec's row and the vectors at the limit and over it give, so adding an op past it fails here and not on every person's computer.
describe("the op table and the limit of a host_hello", () => {
  test("fits the most a host may list, with every name a token of the form a host_hello takes", () => {
    expect(deviceHostOps.length).toBeLessThanOrEqual(MAX_HOST_OPS);
    const hello = {
      type: "host_hello",
      hostId: "mac-1",
      secret: "A".repeat(43),
      platform: "macos",
      label: "Studio Mac",
      app: "sylo-mac/0.1.0",
      ops: [...deviceHostOps],
      state: "ready",
    };
    expect(hostHelloFrameSchema.safeParse(hello).success).toBe(true);
    expect(hostHelloFrameSchema.safeParse({ ...hello, ops: Array.from({ length: MAX_HOST_OPS + 1 }, (_, n) => `op-${n}`) }).success).toBe(false);
  });
});

// A session's transcript that can be followed (device-host change `host-follow`, rules 63 and 65): a read in everything but its answer.
describe("code_session_follow (change host-follow)", () => {
  const session = "00000000-0000-4000-8000-000000000001";

  test("is a see in the session's folder with the session alone, appended after code_attach, and the box's code host does not list it", () => {
    expect(classify("code_session_follow")).toEqual({ class: "see", floor: "none", locked: "works", budgetMs: 15_000 });
    expect(deviceHostOps.at(-19)).toBe("code_session_follow");
    expect(opEntry("code_session_follow")?.args).toEqual(["session"]);
    expect(CODE_HOST_OPS).not.toContain("code_session_follow");
    expect(checkArgs("code_session_follow", { session })).toEqual({ ok: true });
  });

  test("refuses a call that names anything but the session", () => {
    for (const bad of [{}, { session: "x" }, { session, after: 1 }, { session, folder: "~/a" }]) {
      expect(checkArgs("code_session_follow", bad), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
  });
});

// The person's own typed words (device-host change `host-person-typed-words`, rule 64): `code_session_send`'s send, for a device's own frame alone.
describe("code_session_type (change host-person-typed-words)", () => {
  const session = "00000000-0000-4000-8000-000000000001";

  test("allow goes only with key, person and the passkey confirmation, never with check or attached; confirmed only with allow", () => {
    const base = { session, folder: "~/Projects/app", text: "go" };
    const full = { ...base, person: true, key: "send-key-0001", allow: true, confirmed: "passkey" };
    expect(checkArgs("code_session_type", full)).toEqual({ ok: true });
    for (const bad of [
      { ...full, confirmed: undefined },
      { ...full, person: undefined },
      { ...full, key: undefined },
      { ...full, check: true },
      { ...full, confirmed: "yes" },
      { ...base, person: true, key: "send-key-0001", confirmed: "passkey" },
    ]) {
      const args = Object.fromEntries(Object.entries(bad).filter(([, value]) => value !== undefined));
      expect(checkArgs("code_session_type", args), JSON.stringify(args)).toEqual({ ok: false, code: "invalid_args" });
    }
  });

  test("is code_session_send's row and arguments, the person's own word, appended after the follow, and the box's code host does not list it", () => {
    expect(deviceHostOps.at(-18)).toBe("code_session_type");
    expect(classify("code_session_type")).toEqual({ ...classify("code_session_send"), personOnly: true });
    expect(classify("code_session_send")?.personOnly).toBeUndefined();
    // A send has `asked` (change host-send-asked) and the typed words `person` (change host-words-by-person): each its own, last.
    const shared = (name: string): boolean => name !== "asked" && name !== "person" && name !== "allow" && name !== "confirmed";
    expect(opEntry("code_session_type")?.args?.filter(shared)).toEqual(opEntry("code_session_send")?.args?.filter(shared));
    expect(opEntry("code_session_type")?.args?.slice(-3)).toEqual(["person", "allow", "confirmed"]);
    expect(opEntry("code_session_type")?.required).toEqual(opEntry("code_session_send")?.required);
    expect(opEntry("code_session_type")?.kind).toEqual(opEntry("code_session_send")?.kind);
    expect(opEntry("code_session_type")?.summary?.filter((field) => shared(field.name))).toEqual(
      opEntry("code_session_send")?.summary?.filter((field) => shared(field.name)),
    );
    expect(CODE_HOST_OPS).not.toContain("code_session_type");
  });

  test("takes the checks of a send's arguments and no other member", () => {
    const base = { session, folder: "~/a", text: "go" };
    for (const args of [base, { ...base, text: "x".repeat(12_000) }]) {
      expect(checkArgs("code_session_type", args)).toEqual(checkArgs("code_session_send", args));
      expect(checkArgs("code_session_type", args)).toEqual({ ok: true });
    }
    for (const args of [
      {},
      { session, folder: "~/a" },
      { ...base, text: "x".repeat(12_001) },
      { ...base, session: "x" },
      { ...base, folder: "relative" },
      { ...base, after: 1 },
      { ...base, person: false },
    ]) {
      expect(checkArgs("code_session_type", args), JSON.stringify(args)).toEqual({ ok: false, code: "invalid_args" });
      expect(checkArgs("code_session_send", args), JSON.stringify(args)).toEqual({ ok: false, code: "invalid_args" });
    }
  });
});

// The words the person typed (device-host change `host-words-by-person`): `code_session_type` with `person`, a flag, last; a send takes none.
describe("code_session_type person (change host-words-by-person)", () => {
  const base = { session: "00000000-0000-4000-8000-000000000001", folder: "~/a", text: "go" };

  test("is a flag of the typed words alone: true, with a key, or left out", () => {
    expect(checkArgs("code_session_type", { ...base, person: true })).toEqual({ ok: true });
    expect(checkArgs("code_session_type", { ...base, key: "once-key-0001", person: true })).toEqual({ ok: true });
    expect(checkArgs("code_session_type", { ...base, person: "yes" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("code_session_send", { ...base, person: true })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("code_send", { run: "r0123456789abcdef", folder: "~/a", text: "go", person: true })).toEqual({ ok: false, code: "invalid_args" });
  });
});

// The send the person asked for (device-host change `host-send-asked`, rule 64): `code_session_send` with `asked`, a flag, last.
describe("code_session_send asked (change host-send-asked)", () => {
  const session = "00000000-0000-4000-8000-000000000001";
  const base = { session, folder: "~/a", text: "go" };

  test("is the last argument of a send, after key and check, so no position moves", () => {
    expect(opEntry("code_session_send")?.args).toEqual(["session", "folder", "text", "attached", "key", "check", "asked"]);
  });

  test("is a flag: true or left out, with a key, and no other op takes it", () => {
    expect(checkArgs("code_session_send", { ...base, asked: true })).toEqual({ ok: true });
    expect(checkArgs("code_session_send", { ...base, key: "once-key-0001", asked: true })).toEqual({ ok: true });
    expect(checkArgs("code_session_send", base)).toEqual({ ok: true });
    for (const [op, args] of [
      ["code_session_send", { ...base, asked: false }],
      ["code_session_send", { ...base, asked: "yes" }],
      ["code_session_type", { ...base, asked: true }],
      ["code_send", { run: "r0123456789abcdef", folder: "~/a", text: "go", asked: true }],
    ] as const) {
      expect(checkArgs(op, args), `${op} ${JSON.stringify(args)}`).toEqual({ ok: false, code: "invalid_args" });
    }
  });

  test("is not a person-only member: the row of a send is the same", () => {
    expect(classify("code_session_send")).toEqual({ class: "change", floor: "none", locked: "works", budgetMs: 15_000 });
  });
});

// Pictures and files to a session of the person's own, or to the start of one (device-host change `host-session-attach`).
describe("code_session_attach (change host-session-attach)", () => {
  const session = "00000000-0000-4000-8000-000000000001";
  const part = { folder: "~/Projects/app", attach: "pic_1-A", kind: "image", name: "shot.png", part: 1, parts: 2, total: 20000, data: "AAAA" };

  test("is a change in the session's folder, appended after code_session_type, and the box's code host does not list it", () => {
    expect(classify("code_session_attach")).toEqual({ class: "change", floor: "none", locked: "works", budgetMs: 15_000, personOnly: true });
    expect(deviceHostOps.at(-17)).toBe("code_session_attach");
    expect(CODE_HOST_OPS).not.toContain("code_session_attach");
    expect(opEntry("code_session_attach")?.args).toEqual([
      "session",
      "key",
      "folder",
      "attach",
      "kind",
      "name",
      "part",
      "parts",
      "total",
      "data",
      "drop",
      "each",
    ]);
  });

  test("names exactly one of a session and a start's key, with the parts of code_attach", () => {
    expect(checkArgs("code_session_attach", { ...part, session })).toEqual({ ok: true });
    expect(checkArgs("code_session_attach", { ...part, key: "start-key-0001" })).toEqual({ ok: true });
    for (const bad of [
      part,
      { ...part, session, key: "start-key-0001" },
      { ...part, session: "x" },
      { ...part, key: "short" },
      { ...part, session, data: "AAAA==" },
    ]) {
      expect(checkArgs("code_session_attach", bad), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
    const { folder: _folder, ...folderless } = { ...part, session };
    expect(checkArgs("code_session_attach", folderless)).toEqual({ ok: false, code: "invalid_args" });
  });

  test("a send to a session and a start name the attachments held for them, last and optional", () => {
    expect(opEntry("code_session_send")?.args.at(-4)).toBe("attached"); // then key, check and (change host-send-asked) asked
    expect(opEntry("code_run")?.args.at(-3)).toBe("attached"); // then (change host-sessions-are-claudes) session
    const send = { session, folder: "~/Projects/app", text: "What is this?" };
    expect(checkArgs("code_session_send", send)).toEqual({ ok: true });
    expect(checkArgs("code_session_send", { ...send, attached: "pic_1-A,doc-2" })).toEqual({ ok: true });
    for (const attached of ["", "pic_1-A,pic_1-A", "a,b,c,d,e,f,g,h,i", "a b"]) {
      expect(checkArgs("code_session_send", { ...send, attached }), attached).toEqual({ ok: false, code: "invalid_args" });
    }
    expect(checkArgs("code_run", { folder: "~/Projects/app", text: "Look", key: "start-key-0001", attached: "pic_1-A" })).toEqual({ ok: true });
    // The files of a start are held under its key: with none there is nothing they could have been held for.
    expect(checkArgs("code_run", { folder: "~/Projects/app", text: "Look", attached: "pic_1-A" })).toEqual({ ok: false, code: "invalid_args" });
    // The person's own typed words name them the same way.
    expect(checkArgs("code_session_type", { ...send, attached: "pic_1-A,doc-2" })).toEqual({ ok: true });
    expect(checkArgs("code_session_type", { ...send, attached: "a,a" })).toEqual({ ok: false, code: "invalid_args" });
  });
});

// A session of the person's own carried on as a run of its own (device-host change `host-fork-session`, rules 43 and 109): a start, in the session's folder.
describe("code_session_fork (change host-fork-session)", () => {
  const session = "00000000-0000-4000-8000-000000000001";
  const base = { session, folder: "~/Projects/app", text: "Go on." };

  test("is a change in the folder the session works in, as code_run is, appended last (after code_session_attach), and the box's code host does not list it", () => {
    expect(classify("code_session_fork")).toEqual(classify("code_run"));
    expect(deviceHostOps.at(-16)).toBe("code_session_fork");
    expect(opEntry("code_session_fork")?.args).toEqual(["session", "folder", "text", "mode", "model", "key", "attached"]);
    expect(CODE_HOST_OPS).not.toContain("code_session_fork");
    expect(checkArgs("code_session_fork", base)).toEqual({ ok: true });
    expect(checkArgs("code_session_fork", { ...base, mode: "acceptEdits", model: "claude-opus-5-5", key: "retry-0001" })).toEqual({ ok: true });
    // The files of a copy are held under its key, as a start's are: with none there is nothing they could have been held for.
    expect(checkArgs("code_session_fork", { ...base, key: "retry-0001", attached: "pic_1-A" })).toEqual({ ok: true });
    expect(checkArgs("code_session_fork", { ...base, attached: "pic_1-A" })).toEqual({ ok: false, code: "invalid_args" });
  });

  test("refuses a call without its session, folder or words, with a program, or with the session named as resume", () => {
    for (const bad of [
      { folder: base.folder, text: base.text },
      { session, text: base.text },
      { session, folder: base.folder },
      { session: "x", folder: base.folder, text: base.text },
    ]) {
      expect(checkArgs("code_session_fork", bad), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
    for (const extra of [{ program: "codex" }, { program: "claude" }, { resume: session }]) {
      expect(checkArgs("code_session_fork", { ...base, ...extra }), JSON.stringify(extra)).toEqual({ ok: false, code: "invalid_args" });
    }
  });
});

// The host says it takes eight attachments (device-host change `host-attach-eight`): appended after code_ask..., and the box's code host does not list it.
describe("code_attach_eight (change host-attach-eight)", () => {
  test("is a see of nothing, with no floor, appended before code_session_once, and the box's code host does not list it", () => {
    expect(classify("code_attach_eight")).toEqual({ class: "see", floor: "none", locked: "works", budgetMs: 5_000 });
    expect(deviceHostOps.at(-13)).toBe("code_attach_eight");
    expect(opEntry("code_attach_eight")?.args).toEqual([]);
    expect(CODE_HOST_OPS).not.toContain("code_attach_eight");
    expect(checkArgs("code_attach_eight", {})).toEqual({ ok: true });
  });

  test("takes no argument", () => {
    for (const bad of [{ run: "r0123456789abcdef" }, { folder: "~/Projects/app" }, { attached: "a" }]) {
      expect(checkArgs("code_attach_eight", bad), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
  });

  test("a send names 1 to 8 attachments, none twice, and the ninth is refused", () => {
    const send = (attached: string) => checkArgs("code_send", { run: "r0123456789abcdef", folder: "~/a", text: "look", attached });
    const list = (count: number) => Array.from({ length: count }, (_, at) => `pic_${at}`).join(",");
    for (const count of [1, 4, 5, 8]) {
      expect(send(list(count)), `${count} attachments`).toEqual({ ok: true });
    }
    expect(send(list(9)), "9 attachments").toEqual({ ok: false, code: "invalid_args" });
    expect(MAX_ATTACHED).toBe(8);
    expect(MAX_ATTACHED_BEFORE_EIGHT).toBe(4);
  });
});

// A run is made to ask before every change (device-host change `host-run-asks`, the commands spec rule 175): appended after code_ask..., and the box's code host lists it.
describe("code_ask (change host-run-asks)", () => {
  const base = { run: "r0123456789abcdef" };

  test("is a change on a run, with no floor, appended after code_session_fork (and before code_session_picture and code_attach_eight), and the box's code host lists it last", () => {
    expect(classify("code_ask")).toEqual({ class: "change", floor: "none", locked: "works", budgetMs: 10_000 });
    expect(deviceHostOps.at(-15)).toBe("code_ask");
    expect(opEntry("code_ask")?.args).toEqual(["run"]);
    expect(CODE_HOST_OPS.at(-1)).toBe("code_ask");
    expect(checkArgs("code_ask", base)).toEqual({ ok: true });
  });

  test("refuses a call without its run, with another run's shape, or with anything else", () => {
    for (const bad of [{}, { run: "x" }, { run: base.run, mode: "default" }, { session: "00000000-0000-4000-8000-000000000001" }]) {
      expect(checkArgs("code_ask", bad), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
  });
});

// One part of one picture of a session's transcript (device-host change `host-transcript-pictures`): appended after code_ask, never a path, and the box's code host has no transcripts.
describe("code_session_picture (change host-transcript-pictures)", () => {
  const session = "00000000-0000-4000-8000-000000000001";
  const base = { session, line: 320_678, n: 1, part: 1 };

  test("is a look with no floor and no Ask, appended after code_ask, with the budget of a file's part, and the box's code host does not list it", () => {
    expect(classify("code_session_picture")).toEqual({ class: "see", floor: "none", locked: "works", budgetMs: 20_000 });
    expect(deviceHostOps.at(-14)).toBe("code_session_picture");
    expect(opEntry("code_session_picture")?.args).toEqual(["session", "line", "n", "part"]);
    expect(CODE_HOST_OPS).not.toContain("code_session_picture");
    expect(callBudgetMs("code_session_picture", "turn")).toBe(20_000 + ASK_ALLOWANCE_MS.turn);
  });

  test("names a session, a line of 1 to 1000000, a picture of 1 to 12 and a part of 1 to 295", () => {
    expect(checkArgs("code_session_picture", base)).toEqual({ ok: true });
    expect(checkArgs("code_session_picture", { ...base, line: 1, n: 12, part: 295 })).toEqual({ ok: true });
    expect(checkArgs("code_session_picture", { ...base, line: 1_000_000 })).toEqual({ ok: true });
    for (const bad of [
      { line: 0 },
      { line: 1_000_001 },
      { line: 1.5 },
      { n: 0 },
      { n: 13 },
      { part: 0 },
      { part: 296 },
      { part: "1" },
      { session: "x" },
      { path: "~/a.png" },
      { run: "r0123456789abcdef" },
      { folder: "~/Projects" },
      { ask: true },
    ]) {
      expect(checkArgs("code_session_picture", { ...base, ...bad } as Record<string, ArgValue>), JSON.stringify(bad)).toEqual({
        ok: false,
        code: "invalid_args",
      });
    }
    for (const missing of ["session", "line", "n", "part"] as const) {
      const { [missing]: _, ...rest } = base;
      expect(checkArgs("code_session_picture", rest), missing).toEqual({ ok: false, code: "invalid_args" });
    }
  });
});

// One send, one key (device-host change `host-send-once`): the words of a `key` are written once, and a `check` under a key only looks. The op that says so is appended last.
describe("code_session_once (change host-send-once)", () => {
  const key = "once-key-0001";
  const send = { session: "00000000-0000-4000-8000-000000000001", folder: "~/Projects/app", text: "Go on." };

  test("is a see of nothing, with no floor, appended before code_session_resume and code_session_name, and the box's code host does not list it", () => {
    expect(classify("code_session_once")).toEqual({ class: "see", floor: "none", locked: "works", budgetMs: 5_000 });
    expect(deviceHostOps.at(-12)).toBe("code_session_once");
    expect(opEntry("code_session_once")?.args).toEqual([]);
    expect(CODE_HOST_OPS).not.toContain("code_session_once");
    expect(checkArgs("code_session_once", {})).toEqual({ ok: true });
    expect(checkArgs("code_session_once", { key }), "no argument").toEqual({ ok: false, code: "invalid_args" });
  });

  // Where key and check sit: last for a code_send; before `asked` for a send; before `person`, `allow` and `confirmed` for the typed words.
  const Slices = { code_send: [-2, undefined], code_session_send: [-3, -1], code_session_type: [-5, -3] } as const;

  test("a key and a check ride last on the three ops that give words, and a check needs its key", () => {
    for (const [op, base] of [
      ["code_send", { run: "r0123456789abcdef", folder: "~/Projects/app", text: "Go on." }],
      ["code_session_send", send],
      ["code_session_type", send],
    ] as const) {
      // `code_session_send` takes `asked` after them (change host-send-asked) and `code_session_type` `person` (change host-words-by-person), so a position already given does not move.
      const [from, to] = Slices[op];
      expect(opEntry(op)?.args.slice(from, to), op).toEqual(["key", "check"]);
      expect(checkArgs(op, { ...base, key }), `${op} key`).toEqual({ ok: true });
      expect(checkArgs(op, { ...base, key, check: true }), `${op} check`).toEqual({ ok: true });
      expect(checkArgs(op, { ...base, check: true }), `${op} check alone`).toEqual({ ok: false, code: "invalid_args" });
      expect(checkArgs(op, { ...base, key: "short" }), `${op} short key`).toEqual({ ok: false, code: "invalid_args" });
      expect(checkArgs(op, { ...base, key, check: "true" }), `${op} check as text`).toEqual({ ok: false, code: "invalid_args" });
    }
  });
});

describe("code_folder_list (change host-folder-list)", () => {
  const session = "00000000-0000-4000-8000-000000000001";
  test("is a see on a run or a session, with no floor, appended last, and the box's code host does not list it", () => {
    expect(classify("code_folder_list")).toEqual({ class: "see", floor: "none", locked: "works", budgetMs: 20_000 });
    expect(deviceHostOps.at(-11)).toBe("code_folder_list");
    expect(CODE_HOST_OPS).not.toContain("code_folder_list");
    expect(checkArgs("code_folder_list", { run: "r0123456789abcdef", path: "~/proj/src", limit: 200 })).toEqual({ ok: true });
    expect(checkArgs("code_folder_list", { session, path: "/Users/ana/proj", limit: 1 })).toEqual({ ok: true });
  });

  test("takes one of run and session, a whole path and one to 200 entries, and nothing else", () => {
    for (const bad of [
      { path: "~/a", limit: 10 },
      { run: "r0123456789abcdef", session, path: "~/a", limit: 10 },
      { session, path: "~/a", limit: 0 },
      { session, path: "~/a", limit: 201 },
      { session, path: "~/a" },
      { session, limit: 10 },
      { session, path: "~/../a", limit: 10 },
      { session, path: "a", limit: 10 },
      { session, path: "~/a", limit: 10, part: 1 },
    ]) {
      expect(checkArgs("code_folder_list", bad), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
  });
});

// An ended session of the person's own carried on as itself (device-host change `host-continue-here`, rules 43 and 109): a start in the session's folder with a fork's arguments.
describe("code_session_resume (change host-continue-here)", () => {
  const session = "00000000-0000-4000-8000-000000000001";
  const base = { session, folder: "~/Projects/app", text: "Go on." };

  test("is a change in the folder the session works in, as code_session_fork is, appended last, and the box's code host does not list it", () => {
    expect(classify("code_session_resume")).toEqual(classify("code_session_fork"));
    expect(deviceHostOps.at(-10)).toBe("code_session_resume");
    expect(opEntry("code_session_resume")?.args).toEqual(["session", "folder", "text", "mode", "model", "key", "attached", "takeover"]);
    expect(CODE_HOST_OPS).not.toContain("code_session_resume");
    expect(checkArgs("code_session_resume", base)).toEqual({ ok: true });
    expect(checkArgs("code_session_resume", { ...base, mode: "acceptEdits", model: "claude-opus-5-5", key: "retry-0001" })).toEqual({ ok: true });
    expect(checkArgs("code_session_resume", { ...base, key: "retry-0001", attached: "pic_1-A" })).toEqual({ ok: true });
    expect(checkArgs("code_session_resume", { ...base, attached: "pic_1-A" })).toEqual({ ok: false, code: "invalid_args" });
  });

  test("refuses a call without its session, folder or words, with a program, or with the session named as resume", () => {
    for (const bad of [
      { folder: base.folder, text: base.text },
      { session, text: base.text },
      { session, folder: base.folder },
      { session: "x", folder: base.folder, text: base.text },
    ]) {
      expect(checkArgs("code_session_resume", bad), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
    for (const extra of [{ program: "codex" }, { resume: session }]) {
      expect(checkArgs("code_session_resume", { ...base, ...extra }), JSON.stringify(extra)).toEqual({ ok: false, code: "invalid_args" });
    }
  });
});

// The name of a session of the person's own, kept in the record both programs of Sylo read (device-host change `host-shared-sessions`, rule 124).
describe("code_session_name (change host-shared-sessions)", () => {
  const session = "00000000-0000-4000-8000-000000000001";
  const base = { session, folder: "~/Projects/app", name: "Plan the move" };

  test("is a change in the folder the session works in, appended last, and the box's code host does not list it", () => {
    expect(classify("code_session_name")).toEqual({ class: "change", floor: "none", locked: "works", budgetMs: 10_000 });
    expect(deviceHostOps.at(-9)).toBe("code_session_name");
    expect(opEntry("code_session_name")?.args).toEqual(["session", "folder", "name"]);
    expect(CODE_HOST_OPS).not.toContain("code_session_name");
    expect(checkArgs("code_session_name", base)).toEqual({ ok: true });
  });

  test("refuses a call without its session, folder or name, a name of two lines or over 80 characters, and any other argument", () => {
    for (const bad of [
      { folder: base.folder, name: base.name },
      { session, name: base.name },
      { session, folder: base.folder },
      { ...base, session: "x" },
      { ...base, name: "two\nlines" },
      { ...base, name: "x".repeat(81) },
      { ...base, text: "Go on." },
    ]) {
      expect(checkArgs("code_session_name", bad), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
    expect(checkArgs("code_session_name", { ...base, name: "x".repeat(80) })).toEqual({ ok: true });
  });
});

describe("code_session_release (change host-session-move)", () => {
  const base = { session: "00000000-0000-4000-8000-000000000001", folder: "~/Projects/app" };
  test("is the person's own word, a change in the session's folder, appended last, and takeover is the last member of code_session_resume", () => {
    expect(classify("code_session_release")).toEqual({ class: "change", floor: "none", locked: "works", budgetMs: 45_000, personOnly: true });
    expect(deviceHostOps.at(-6)).toBe("code_session_release");
    expect(opEntry("code_session_release")?.args).toEqual(["session", "folder", "force"]);
    expect(opEntry("code_session_resume")?.args?.at(-1)).toBe("takeover");
    expect(CODE_HOST_OPS).not.toContain("code_session_release");
  });
  test("takes the session and folder, and force as a flag only", () => {
    expect(checkArgs("code_session_release", base)).toEqual({ ok: true });
    expect(checkArgs("code_session_release", { ...base, force: true })).toEqual({ ok: true });
    expect(checkArgs("code_session_release", { ...base, force: "yes" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("code_session_release", { session: base.session })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("code_session_resume", { ...base, text: "Moved here.", takeover: true })).toEqual({ ok: true });
  });
});

describe("code_session_runs (change host-runs-by-session)", () => {
  test("is the marker appended last: a read of nothing, no floor, no argument, and not an op your Sylo's code or model reaches", () => {
    expect(classify("code_session_runs")).toEqual({ class: "see", floor: "none", locked: "works", budgetMs: 5_000 });
    expect(deviceHostOps.at(-5)).toBe("code_session_runs");
    expect(opEntry("code_session_runs")?.args).toEqual([]);
    expect(checkArgs("code_session_runs", {})).toEqual({ ok: true });
    expect(checkArgs("code_session_runs", { session: "00000000-0000-4000-8000-000000000001" })).toEqual({ ok: false, code: "invalid_args" });
  });
});

describe("code_session_title (change host-session-title)", () => {
  const session = "00000000-0000-4000-8000-000000000001";
  const base = { session, folder: "~/Projects/app", name: "Plan the move" };

  test("is a change in the session's folder, appended last, and the box's code host does not list it", () => {
    expect(classify("code_session_title")).toEqual({ class: "change", floor: "none", locked: "works", budgetMs: 10_000 });
    expect(deviceHostOps.at(-4)).toBe("code_session_title");
    expect(opEntry("code_session_title")?.args).toEqual(["session", "folder", "name"]);
    expect(CODE_HOST_OPS).not.toContain("code_session_title");
    expect(checkArgs("code_session_title", base)).toEqual({ ok: true });
  });

  test("refuses a call without its session, folder or name, a name of two lines or over 80 characters, and any other argument", () => {
    for (const bad of [
      { folder: base.folder, name: base.name },
      { session, name: base.name },
      { session, folder: base.folder },
      { ...base, name: "two\nlines" },
      { ...base, name: "x".repeat(81) },
      { ...base, text: "Go on." },
    ]) {
      expect(checkArgs("code_session_title", bad), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
  });
});

describe("code_attach_window and the drop of code_session_attach (change host-attach-window)", () => {
  const session = "00000000-0000-4000-8000-000000000001";
  const part = { session, folder: "~/Projects/app", attach: "pic-1", kind: "image", name: "a.png", part: 1, parts: 2, total: 20000, data: "AAAA" };

  test("code_attach_window is a see with no argument, appended last, which the box's code host does not list", () => {
    expect(classify("code_attach_window")).toEqual({ class: "see", floor: "none", locked: "works", budgetMs: 5_000 });
    expect(deviceHostOps.at(-3)).toBe("code_attach_window");
    expect(opEntry("code_attach_window")?.args).toEqual([]);
    expect(CODE_HOST_OPS).not.toContain("code_attach_window");
    expect(checkArgs("code_attach_window", {})).toEqual({ ok: true });
    expect(checkArgs("code_attach_window", { session })).toEqual({ ok: false, code: "invalid_args" });
  });

  test("each names the width of a part: 14250 or 65536, with a part, never with a drop, and the data holds to it (change host-attach-wide)", () => {
    expect(classify("code_attach_wide")).toEqual({ class: "see", floor: "none", locked: "works", budgetMs: 5_000 });
    expect(deviceHostOps.at(-2)).toBe("code_attach_wide");
    expect(opEntry("code_attach_wide")?.args).toEqual([]);
    expect(CODE_HOST_OPS).not.toContain("code_attach_wide");
    expect(checkArgs("code_attach_wide", {})).toEqual({ ok: true });
    expect(checkArgs("code_attach_wide", { each: 65_536 })).toEqual({ ok: false, code: "invalid_args" });
    const wide = "A".repeat(87_382);
    expect(checkArgs("code_session_attach", { ...part, each: 65_536, data: wide })).toEqual({ ok: true });
    expect(checkArgs("code_session_attach", { ...part, each: 14_250, data: "A".repeat(19_000) })).toEqual({ ok: true });
    expect(checkArgs("code_session_attach", { ...part, data: "A".repeat(19_001) })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("code_session_attach", { ...part, each: 14_250, data: "A".repeat(19_001) })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("code_session_attach", { ...part, each: 65_536, data: `${wide}A` })).toEqual({ ok: false, code: "invalid_args" });
    for (const each of [1_000, 14_251, 32_768, 65_537, 0]) {
      expect(checkArgs("code_session_attach", { ...part, each }), String(each)).toEqual({ ok: false, code: "invalid_args" });
    }
    expect(checkArgs("code_session_attach", { session, folder: part.folder, attach: "pic-1", drop: true, each: 65_536 })).toEqual({
      ok: false,
      code: "invalid_args",
    });
  });

  test("a drop names the attachment, its folder and one of session and key, and no part member", () => {
    expect(checkArgs("code_session_attach", { session, folder: part.folder, attach: "pic-1", drop: true })).toEqual({ ok: true });
    expect(checkArgs("code_session_attach", { key: "start-key-0001", folder: part.folder, attach: "pic-1", drop: true })).toEqual({ ok: true });
    for (const bad of [
      { folder: part.folder, attach: "pic-1", drop: true },
      { session, key: "start-key-0001", folder: part.folder, attach: "pic-1", drop: true },
      { session, folder: part.folder, drop: true },
      { session, attach: "pic-1", drop: true },
      { ...part, drop: true },
    ]) {
      expect(checkArgs("code_session_attach", bad), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
  });

  test("a part still needs every member, and drop is never false", () => {
    expect(checkArgs("code_session_attach", part)).toEqual({ ok: true });
    expect(checkArgs("code_session_attach", { ...part, drop: false })).toEqual({ ok: false, code: "invalid_args" });
    const { data: _data, ...short } = part;
    expect(checkArgs("code_session_attach", short)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkArgs("code_session_attach", { session, attach: "pic-1", drop: false })).toEqual({ ok: false, code: "invalid_args" });
  });
});

describe("code_file_find (change host-file-find)", () => {
  const session = "00000000-0000-4000-8000-000000000001";
  test("is the last op: a read of a run's or session's folders by a bare name, judged as code_file_read judges a path", () => {
    expect(classify("code_file_find")).toEqual({ class: "see", floor: "none", locked: "works", budgetMs: 10_000 });
    expect(deviceHostOps.at(-1)).toBe("code_file_find");
    expect(CODE_HOST_OPS).not.toContain("code_file_find");
    expect(checkArgs("code_file_find", { run: "r0123456789abcdef", name: "plan.md" })).toEqual({ ok: true });
    expect(checkArgs("code_file_find", { session, name: "my notes (2).md" })).toEqual({ ok: true });
    expect(checkArgs("code_file_find", { session, name: "n".repeat(255) })).toEqual({ ok: true });
    expect(checkArgs("code_file_find", { session, name: "é".repeat(127) })).toEqual({ ok: true });
  });

  test("takes exactly one of run and session, and a bare name: no path, no hidden name, no control, at most 255 bytes", () => {
    const run = "r0123456789abcdef";
    const bad: readonly Record<string, unknown>[] = [
      { name: "plan.md" },
      { run, session, name: "plan.md" },
      { run },
      { run, name: "" },
      { run, name: "docs/plan.md" },
      { run, name: "/plan.md" },
      { run, name: "docs\\plan.md" },
      { run, name: "." },
      { run, name: ".." },
      { run, name: ".env" },
      { run, name: "pl\nan.md" },
      { run, name: "pl\u0000an.md" },
      { run, name: "n".repeat(256) },
      { run, name: "é".repeat(128) },
      { run, name: 7 },
      { run, name: "plan.md", path: "~/proj" },
      { run, name: "plan.md", limit: 5 },
    ];
    for (const args of bad) {
      expect(checkArgs("code_file_find", args), JSON.stringify(args)).toEqual({ ok: false, code: "invalid_args" });
    }
  });
});
