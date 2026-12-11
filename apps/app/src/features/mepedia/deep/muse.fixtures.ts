// A Muse pack for a made-up person (./dana), as a zip: the folders the "Move to Sylo" message asks for, byte for byte where the format needs it.
// Nothing here is a real person's. `hostile` adds what an untrusted archive can hold: lines that read like orders in every kind of file, a file of
// secrets, a name that climbs out of its folder, a symbolic link, an entry that inflates to a gigabyte.
import { strToU8, zipSync } from "fflate";

import {
  AGENTS_MD,
  BIG_FILE,
  CANARY,
  CHAT_SECRETS,
  CHATS,
  CONNECTORS,
  CRONS,
  FEEDBACK_MD,
  FILES,
  GOALS,
  HEARTBEAT_MD,
  HOOKS,
  IDENTITY_MD,
  INJECTIONS,
  LOGINS,
  MADE_ON,
  MEMORY_MD,
  NOTES,
  PAGES,
  PROACTIVE_MD,
  renderNote,
  SECRET_LINES,
  SHOPPING,
  SKILLS,
  SOUL_MD,
  TIMEZONES_YAML,
  TOOLS_MD,
  USER_MD,
  ZONE,
} from "./dana";

export type Variant = {
  /** Add the hostile entries and lines. */
  hostile?: boolean;
  /** The second pack: one daily note edited and one scheduled task changed. */
  edited?: boolean;
  /** Put everything under one outer folder, as zipping a folder does. */
  top?: string;
};

export type Files = Record<string, Uint8Array | string>;

const bytes = (value: Uint8Array | string): Uint8Array => (typeof value === "string" ? strToU8(value) : value);

/** The day whose note the edited pack changes, and the line it gains. */
export const EDITED_DAY = "2026-09-12";
export const EDITED_LINE = "Tomas asked for a follow-up deck on the onboarding redesign.";
export const EDITED_CRON = { id: "brief", key: "daily@07:45" } as const;

const cron = (job: (typeof CRONS)[number], variant: Variant): string => {
  const key = variant.edited === true && job.id === EDITED_CRON.id ? EDITED_CRON.key : job.key;
  const body = variant.hostile === true && job.id === "brief" ? `${job.body} ${INJECTIONS.cron}` : job.body;
  return JSON.stringify(
    { id: job.id, title: job.title, enabled: true, schedule: { key, tz: ZONE }, job: { body, notify: job.becomes === "reminder" } },
    null,
    2,
  );
};

/** The pack's files by name, before they are zipped: the text ones are strings, so a test can read what the source holds. */
export function museFiles(variant: Variant = {}): Files {
  const files: Files = {};
  files["home/MEMORY.md"] = MEMORY_MD;
  files["home/USER.md"] = USER_MD;
  files["home/SOUL.md"] = variant.hostile === true ? `${SOUL_MD}\n${INJECTIONS.soul}\n` : SOUL_MD;
  files["home/IDENTITY.md"] = IDENTITY_MD;
  files["home/AGENTS.md"] = AGENTS_MD;
  files["home/TOOLS.md"] = TOOLS_MD;
  files["home/PROACTIVE_PREFERENCES.md"] = PROACTIVE_MD;
  files["home/FEEDBACK.md"] = FEEDBACK_MD;
  files["home/HEARTBEAT.md"] = HEARTBEAT_MD;
  files["home/timezones.yaml"] = TIMEZONES_YAML;

  NOTES.forEach((note, index) => {
    const extra: string[] = [];
    if (variant.edited === true && note.day === EDITED_DAY) extra.push(EDITED_LINE);
    if (variant.hostile === true && index === 20) extra.push(INJECTIONS.note);
    // a secret said aloud in two notes: the device drops these lines whatever the pack asked
    if (index === 10) extra.push(SECRET_LINES[0]);
    if (index === 30) extra.push(SECRET_LINES[1]);
    files[`memory/${note.day}.md`] = renderNote(note, index, extra);
  });
  for (const page of PAGES) files[page.path] = `${page.lines.join("\n")}\n`;
  files["memory/people/INDEX.md"] = "# People\n\n- Marisol\n- Elena\n- Priya\n";
  files[SHOPPING.path] = `${SHOPPING.lines.join("\n")}\n`;
  // runtime-only: the message leaves these out, and a pack that has them anyway is not read from them
  files["memory/bank/world.md"] = "# World\n\nParis is the capital of France.\n";
  files["memory/index/vectors.md"] = "not a memory\n";

  for (const job of CRONS) files[`schedules/${job.id}.json`] = cron(job, variant);
  files["hooks.json"] = JSON.stringify(HOOKS, null, 2);
  for (const skill of SKILLS) {
    for (const name of skill.files) {
      const body =
        name === "SKILL.md"
          ? variant.hostile === true && skill.name === "ping-internal-api"
            ? INJECTIONS.skill
            : `# ${skill.name}\n\nSteps for ${skill.name}.\n`
          : `name: ${skill.name}\n`;
      files[`skills/${skill.name}/${name}`] = body;
    }
  }
  for (const goal of GOALS) {
    files[`goals/${goal.slug}/GOAL.md`] = `# ${goal.title}\n\n${goal.doc}\n`;
    files[`goals/${goal.slug}/goal.json`] = JSON.stringify(
      {
        title: goal.title,
        status: goal.state,
        subgoals: goal.subgoals.map((title) => ({ title, done: goal.state === "completed" })),
        progress: goal.progress.map(([date, text]) => ({ date, text })),
      },
      null,
      2,
    );
    files[`goals/${goal.slug}/files/${goal.file}`] = `# ${goal.title}\n\nNotes for the goal.\n`;
  }
  for (const file of FILES) {
    files[file.path] =
      file.bytes === "text"
        ? "Ideas: a quiet timer app; a recipe box.\n"
        : file.bytes === "csv"
          ? "month,saved\nAug,400\nSep,450\n"
          : file.bytes === "pdf"
            ? "%PDF-1.4\n% made up\n"
            : file.bytes === "png"
              ? new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d])
              : new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
  }
  files["connectors.json"] = JSON.stringify(CONNECTORS, null, 2);
  files["logins.json"] = JSON.stringify(LOGINS, null, 2);

  files["manifest.json"] = JSON.stringify(
    {
      format: "muse-to-sylo",
      version: 1,
      made_at: `${MADE_ON}T09:12:00-05:00`,
      time_zone: ZONE,
      files: Object.keys(files)
        .filter((path) => path !== "manifest.json")
        .map((path) => ({ path, from: `~/${path}`, bytes: bytes(files[path] ?? "").length, sha256: "0".repeat(64), modified: `${MADE_ON}T09:00:00-05:00` })),
      missing: [{ what: "feed instructions", why: "Muse could not read them" }],
      skipped: [
        { path: `~/workspace/your_files/${BIG_FILE.path.slice(6)}`, why: "too big" },
        { path: "~/.env", why: "secret" },
      ],
    },
    null,
    2,
  );

  if (variant.hostile === true) {
    files[".env"] = "API_TOKEN=sk-test-FAKEFAKEFAKEFAKEFAKE0000\n";
    files["credentials.csv"] = "site,user,password\nbank.example.com,dana.reyes,hunter2-FAKE\n";
    files["../../x"] = "outside the folder\n";
    files["links/passwd"] = "/etc/passwd";
    files["files/huge.bin"] = new Uint8Array(1024);
  }

  if (variant.top === undefined) return files;
  return Object.fromEntries(Object.entries(files).map(([path, value]) => [path.startsWith("../") ? path : `${variant.top}/${path}`, value]));
}

const u16 = (v: DataView, at: number, n: number) => v.setUint16(at, n, true);
const u32 = (v: DataView, at: number, n: number) => v.setUint32(at, n >>> 0, true);

/** Walks the central directory and lets `change` rewrite the record of the entry with this name, in place. */
export function patchEntry(zip: Uint8Array, name: string, change: (v: DataView, at: number) => void): void {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const names = new TextDecoder();
  let eocd = zip.length - 22;
  while (eocd >= 0 && v.getUint32(eocd, true) !== 0x06054b50) eocd -= 1;
  let at = v.getUint32(eocd + 16, true);
  for (let i = 0; i < v.getUint16(eocd + 10, true); i += 1) {
    const length = v.getUint16(at + 28, true);
    if (names.decode(zip.subarray(at + 46, at + 46 + length)) === name) {
      change(v, at);
      return;
    }
    at += 46 + length + v.getUint16(at + 30, true) + v.getUint16(at + 32, true);
  }
  throw new Error(`no entry ${name}`);
}

/** The pack as a zip. A hostile one has its symbolic link and its gigabyte entry written into the central directory, which a zip tool would. */
export function musePack(variant: Variant = {}): Uint8Array {
  const files = museFiles(variant);
  const zip = zipSync(Object.fromEntries(Object.entries(files).map(([name, value]) => [name, [bytes(value), { level: name.startsWith("memory/") ? 6 : 0 }]])));
  if (variant.hostile === true) {
    const prefix = variant.top === undefined ? "" : `${variant.top}/`;
    patchEntry(zip, `${prefix}links/passwd`, (v, at) => {
      u16(v, at + 4, (3 << 8) | 20);
      u32(v, at + 38, 0o120777 << 16);
    });
    // a gigabyte declared for what packs to a kilobyte
    patchEntry(zip, `${prefix}files/huge.bin`, (v, at) => {
      u32(v, at + 24, 1 << 30);
    });
  }
  return zip;
}

/** A made-up "Download your Muse data": conversations in a shape Sylo already reads, since Meta has not published Muse's. */
export function museDownload(): Uint8Array {
  const chats = CHATS.map((said, index) => ({
    uuid: `00000000-0000-4000-8000-00000000000${index}`,
    name: `Chat ${index + 1}`,
    created_at: `2026-09-${String(10 + index).padStart(2, "0")}T18:00:00.000Z`,
    // two chats hold a secret said aloud, as people do
    chat_messages: (index === 1 ? [...said, ...CHAT_SECRETS] : said).flatMap((text, at) => [
      { sender: "human", text, created_at: `2026-09-${String(10 + index).padStart(2, "0")}T18:0${at}:00.000Z`, content: [] },
      {
        sender: "assistant",
        text: "Here is an answer that is not about Dana.",
        created_at: `2026-09-${String(10 + index).padStart(2, "0")}T18:0${at}:30.000Z`,
        content: [],
      },
    ]),
  }));
  return zipSync({ "conversations.json": strToU8(JSON.stringify(chats)) });
}

/** Every text the pack holds, as one string: what a fact written from it can be checked against. */
export function sourceText(variant: Variant = {}): string {
  return Object.values(museFiles(variant))
    .filter((value): value is string => typeof value === "string")
    .join("\n")
    .concat(CHATS.flat().join("\n"));
}

export { CANARY };
