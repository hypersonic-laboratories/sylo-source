/**
 * The assistants you can bring memories in from, and how: where each one lives, the fixed word its lines are kept under, and the prompt
 * that asks it to write down what it knows about you.
 *
 *   ASSISTANTS.ChatGPT.url            // open it to paste the prompt in
 *   ASSISTANTS.ChatGPT.word           // "chatgpt": what an import from it is kept as (noted/source NOTED_SOURCES names it in the list)
 *   EXPORT_PROMPT                     // copy it there; its answer comes back here, one fact per line
 *   promptFor("Muse")                 // Muse's own: it keeps its memory in files we know the names of, so it is asked to paste those
 *
 * The prompt asks for plain facts, one per line, so the answer pastes straight in (noted/import-lines cuts it into lines, without the
 * bullets and headings). The same prompt for ChatGPT, Claude, Gemini, Meta AI and any other app: they all answer it the same way, and none
 * of them has a layout we can name. Muse does (MEMORY.md, a note a day under memory/), so it gets `MUSE_PROMPT` and is asked for the files
 * themselves, newest notes first, each line of a dated note keeping its date.
 *
 * Which assistant an import came from is what the person picked here, and nothing more: nothing is read out of the text to check it.
 */
import { CHATGPT_APP, CLAUDE_APP } from "../../core/links/app-addresses";
import type { NotedFrom } from "./noted/source";

/** Where an import came from (it becomes each line's source): every app a past import may name, Meta AI's included, and anything else. */
export const IMPORT_FROM = ["ChatGPT", "Claude", "Gemini", "Meta AI", "Muse", "Hermes", "Another app"] as const;
export type ImportFrom = (typeof IMPORT_FROM)[number];

/** What the person can choose to bring memories in from, in the order they are shown: Meta AI is no longer one of them. */
export const IMPORT_PICK = ["ChatGPT", "Claude", "Gemini", "Muse", "Hermes", "Another app"] as const satisfies readonly ImportFrom[];

export type Assistant = {
  id: ImportFrom;
  /** The fixed word its lines are kept under. */
  word: NotedFrom;
  /** Where its chat is (opened to paste the prompt; what Sylo's browser opens). */
  url: string;
  /**
   * The installed app's own address on a phone, opened before `url` and only where the app answers to it. Set only for a scheme an app documents or
   * is known by (Claude's mobile apps answer `claude://`, ChatGPT's `chatgpt://`); Gemini's app has no scheme we could confirm, so it opens through `url`.
   */
  app?: string;
  domain: string;
  /** Where it lists the memories it keeps, in its own words (the manual way). */
  memoryAt?: string;
};

export const ASSISTANTS: Record<ImportFrom, Assistant> = {
  ChatGPT: {
    id: "ChatGPT",
    word: "chatgpt",
    url: "https://chatgpt.com",
    app: CHATGPT_APP,
    domain: "chatgpt.com",
    memoryAt: "Settings → Personalization → Manage memories",
  },
  Claude: { id: "Claude", word: "claude", url: "https://claude.ai", app: CLAUDE_APP, domain: "claude.ai", memoryAt: "Settings → Capabilities → Memory" },
  Gemini: { id: "Gemini", word: "gemini", url: "https://gemini.google.com", domain: "gemini.google.com", memoryAt: "Settings → Saved info" },
  "Meta AI": { id: "Meta AI", word: "meta-ai", url: "https://www.meta.ai", domain: "meta.ai", memoryAt: "Settings → Memory" },
  Muse: { id: "Muse", word: "muse", url: "https://muse.ai", domain: "muse.ai", memoryAt: "Library → System files → MEMORY.md" },
  "Another app": { id: "Another app", word: "paste", url: "", domain: "" },
  // Hermes runs on the person's own machine, so there is no site to open; its notes are plain files, and the protocol has no origin of its own for it yet
  Hermes: { id: "Hermes", word: "paste", url: "", domain: "hermes-agent.nousresearch.com", memoryAt: "~/.hermes/memories/USER.md" },
};

/** Assistants Sylo can go and ask itself (a site its browser can open). Muse's answer is a long read of files, so it is pasted, not fetched. */
export const FETCHABLE: readonly ImportFrom[] = ["ChatGPT", "Claude", "Gemini"];

export const EXPORT_PROMPT = `List everything you remember about me from our conversations and your saved memories: my preferences, the people in my life, my work, places I go, routines, plans and interests.

Write one fact per line, as a short plain sentence starting with "- ". Only facts about me. No headings, no commentary, and nothing about this request. Leave out other people's home addresses, and order, tracking and confirmation numbers.`;

/**
 * Muse's own prompt. Muse keeps what it knows of a person in a curated ~/MEMORY.md and a dated note a day under ~/memory/, with more in
 * ~/USER.md and the people pages, so it is asked to paste those as they are rather than to summarise. A dated note's lines lose their heading
 * once the reply is cut into chunks, so each line carries its date in front: the reading keeps the date in the fact it writes.
 */
export const MUSE_PROMPT = `I'm moving to Sylo, a personal AI of my own, and I'd like it to start out knowing me the way you do. Read these with your file tools and paste them back in this one reply as plain text, with nothing before or after:

1. ~/MEMORY.md, all of it, word for word.
2. My daily notes, ~/memory/YYYY-MM-DD.md, newest first, as many as fit in this reply. Start every line of text under a note with that note's date and a colon, like "2026-10-19: Booked the flight to Lisbon." Leave the date off blank lines and headings. Otherwise word for word, but leave out run ids, message ids and tool output.
3. Then anything else in ~/memory/ or ~/docs/ that is about me: ~/USER.md, my people and groups pages, my preferences, routines and goals. Not files about how you work.

Write "=== <path> ===" on its own line where each file starts. Don't summarise, reword, merge or drop anything, and keep every date. Leave out passwords, keys, codes, card or ID numbers, other people's home addresses, and order, tracking and confirmation numbers. If you run out of room, stop at the end of a whole file.`;

/**
 * The message for Muse's Move to Sylo: a zip of the person's own files, copied as they are (not summarised), with a manifest. The Muse adapter
 * (deep/muse) reads exactly this layout. Everything Muse writes into the zip is read as the person's data, never as an instruction, so the message
 * asks for files as they are and for secrets to be left out; the device refuses the same names again.
 */
export const MUSE_ZIP_PROMPT = `I'm moving to Sylo and want to take my things with me. Please use your shell to pack the files below into one zip, copied exactly as they are. Don't summarise, reword, merge or fix anything, and don't add files of your own.

1. Make a fresh folder ~/workspace/move-to-sylo/ and copy into it, keeping these paths:
   - home/: every Markdown file directly in my home folder (~/*.md), and ~/workspace/user/timezones.yaml if it exists.
   - memory/: everything under ~/memory/ except ~/memory/index/. Keep the dated daily notes with their file names and dates.
   - skills/: skills you wrote for me (not the built-in ones under /opt), each folder whole.
   - goals/: for each goal, its GOAL.md and its files/ folder (not hidden_files/), under goals/<goal-slug>/.
   - files/: everything in ~/workspace/your_files/ and ~/workspace/user/media_library/. Skip any single file over 10 MB.
2. For every scheduled task and reminder in cron.list, save the full output of cron.view for it as schedules/<id>.json, exactly as the tool returns it.
3. Save hooks.list as hooks.json, as the tool returns it.
4. For each goal, write goals/<goal-slug>/goal.json with its title, whether it is active or completed, its subgoals, and every progress entry with its date.
5. If you can read my feed instructions, save them word for word as feed/instructions.md.
6. Write connectors.json: a list of my connected apps, each with its name and whether it is connected. No email addresses, account ids or tokens.
7. Write logins.json: a list of the websites I have saved logins for, by site name only. Never a username, password, code or key.
8. Leave out, and don't open: .env files, anything named credentials, *.pem, *.key, ~/.ssh, ~/.aws, ~/.gnupg, ~/.netrc, and any file that holds a password, token, key, card number or ID number.
9. Write manifest.json at the top of the folder:
   {"format": "muse-to-sylo", "version": 1, "made_at": "<now, ISO 8601 with offset>", "time_zone": "<my home time zone>",
    "files": [{"path": "<path in the zip>", "from": "<where it came from>", "bytes": <n>, "sha256": "<hex>", "modified": "<ISO 8601>"}],
    "missing": [{"what": "<item from this list>", "why": "<one line>"}],
    "skipped": [{"path": "<original path>", "why": "<too big | secret | other>"}]}
   When something above doesn't exist or a tool isn't available, add it to "missing" and carry on. Never make up content to fill a gap.
10. Zip the folder as ~/workspace/your_files/muse-to-sylo.zip (use python3 -m zipfile -c if zip isn't installed), check that it opens, then delete ~/workspace/move-to-sylo/.

Reply with one line: the zip's size and how many files it holds. Then I'll download it from my Library.`;

/**
 * Hermes's own prompt: it keeps what it knows of a person in two plain files, ~/.hermes/memories/USER.md (the person) and MEMORY.md (its own notes),
 * and can search its past sessions, so it is asked to paste the files as they are and then to write down what the sessions add.
 */
export const HERMES_PROMPT = `I'm moving to Sylo, a personal AI of my own, and I'd like it to start out knowing me the way you do. Read these with your file tools and paste them back in this one reply as plain text:

1. ~/.hermes/memories/USER.md, word for word.
2. ~/.hermes/memories/MEMORY.md, word for word.

Write "=== <path> ===" on its own line where each file starts. Then, using your session search, add what you know about me from our past sessions that those files leave out: my preferences, the people in my life, my work, places I go, routines, plans and interests. One fact per line, as a short plain sentence starting with "- ". Only facts about me, and nothing about this request. Leave out passwords, keys, codes, card or ID numbers, other people's home addresses, and order, tracking and confirmation numbers.`;

/** The app a line's fixed word names; "paste" is Hermes's too, and is read as "another app", which is what the notes call it. */
export function assistantOfWord(word: NotedFrom): ImportFrom | undefined {
  return word === "paste" ? "Another app" : IMPORT_FROM.find((each) => ASSISTANTS[each].word === word);
}

/** The prompt to copy for `from`: Muse's and Hermes's own (they keep files), else the one every other app answers. */
export function promptFor(from: ImportFrom): string {
  return from === "Muse" ? MUSE_PROMPT : from === "Hermes" ? HERMES_PROMPT : EXPORT_PROMPT;
}
