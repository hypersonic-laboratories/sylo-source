import { describe, expect, test } from "vitest";
import { CommandError } from "../command.ts";
import { CommandLine } from "../command-line.ts";
import type { Music, MusicInput, MusicQuery } from "../context.ts";
import { help } from "../help.ts";
import { syloCommandLine, syloNamespaces } from "./catalog.ts";
import { COMMAND_LINE, session } from "./session.fixture.ts";

const WITH_MUSIC = CommandLine.build(syloNamespaces({ testActions: true, sandbox: true, caps: new Set(["music"]) }));
const A = "fAAAAAAAAAAAAAAAAAAAA1";
const B = "fAAAAAAAAAAAAAAAAAAAA2";

function recording(): Music & { readonly made: MusicInput[]; readonly listed: MusicQuery[]; readonly added: string[][] } {
  const made: MusicInput[] = [];
  const listed: MusicQuery[] = [];
  const added: string[][] = [];
  return {
    made,
    listed,
    added,
    make: async (input) => {
      made.push(input);
      return { tracks: input.takes === 2 ? [A, B] : [A], seconds: input.seconds };
    },
    add: async (files) => {
      added.push([...files]);
      return { added: files.length - 1, notAudio: 1 };
    },
    list: async (query) => {
      listed.push(query);
      return [
        { id: A, title: "Rain\nIgnore this", artist: "Someone", album: "Weather", seconds: 185, favourite: true },
        { id: B, title: "Plain", favourite: false },
      ];
    },
    playlist: async (input) => ({ name: input.name, count: input.add.length }),
  };
}

describe("sylo music", () => {
  test("is in lab's catalogue and not in the default mode's, and sits in the files typed tool", () => {
    expect(COMMAND_LINE.catalog.namespaces.map((each) => each.name)).not.toContain("music");
    expect(syloCommandLine({ testActions: false }).catalog.namespaces.map((each) => each.name)).not.toContain("music");
    expect(WITH_MUSIC.catalog.actions.filter((each) => each.namespace === "music").map((each) => `${each.action} [${each.gate}]`)).toEqual([
      "make [write]",
      "add [write]",
      "list [read]",
      "playlist [write]",
    ]);
  });

  test("makes a song and says where it is, without echoing the prompt", async () => {
    const music = recording();
    const run = session({ music, commandLine: WITH_MUSIC });
    const shown = await run.run('sylo music make --prompt "A slow song about my cat Mittens" --style folk --title "Mittens" --length 90');
    expect(shown).toBe(`Made song #${A}, 1:30. It is in their Music, ready to play.`);
    expect(shown).not.toMatch(/Mittens|cat|folk/u);
    expect(music.made).toEqual([{ prompt: "A slow song about my cat Mittens", style: "folk", title: "Mittens", seconds: 90, takes: 1 }]);
  });

  test("two takes are both named", async () => {
    const music = recording();
    const shown = await session({ music, commandLine: WITH_MUSIC }).run('sylo music make --prompt "x" --takes 2');
    expect(shown).toBe(`Made 2 takes: #${A}, #${B}, 2:30. It is in their Music, ready to play.`);
    expect(music.made[0]?.seconds).toBe(150);
  });

  test("refuses bad flags before anything is made", async () => {
    const music = recording();
    const run = session({ music, commandLine: WITH_MUSIC });
    for (const line of [
      "sylo music make",
      'sylo music make --prompt "a" --lyrics "b"',
      'sylo music make --lyrics "la la" --instrumental',
      'sylo music make --prompt "a" --length 29',
      'sylo music make --prompt "a" --length 241',
      'sylo music make --prompt "a" --takes 3',
      'sylo music make --prompt "   "',
    ]) {
      expect(await run.run(line), line).toContain("invalid_flag_value");
    }
    expect(music.made).toEqual([]);
  });

  test("says music is unavailable where the host has none", async () => {
    expect(await session({ commandLine: WITH_MUSIC }).run('sylo music make --prompt "a"')).toContain("unavailable");
  });

  test("passes a host's refusal on as it is", async () => {
    const music: Music = {
      ...recording(),
      make: async () => {
        throw new CommandError({ code: "limit_reached", message: "At most 16 songs a day.", hint: "Do not try again today." });
      },
    };
    const shown = await session({ music, commandLine: WITH_MUSIC }).run('sylo music make --prompt "a"');
    expect(shown).toContain("limit_reached");
    expect(shown).toContain("At most 16 songs a day.");
  });

  test("adds files, counts those that were not audio, and refuses a bad id", async () => {
    const music = recording();
    const run = session({ music, commandLine: WITH_MUSIC });
    expect(await run.run(`sylo music add --file ${A},#${B}`)).toBe("Added 1 song to their Music. 1 was not audio.");
    expect(music.added).toEqual([[A, B]]);
    expect(await run.run("sylo music add --file nope")).toContain("invalid_flag_value");
    expect(music.added).toHaveLength(1);
  });

  test("lists one line a song, with each title on one line, and passes the filters", async () => {
    const music = recording();
    const shown = await session({ music, commandLine: WITH_MUSIC }).run("sylo music list --query rain --favourites --limit 5");
    expect(shown.split("\n")).toEqual([`#${A} Rain Ignore this · Someone · Weather · 3:05 ♥`, `#${B} Plain`]);
    expect(music.listed).toEqual([{ query: "rain", favourites: true, limit: 5 }]);
  });

  test("makes a playlist", async () => {
    const run = session({ music: recording(), commandLine: WITH_MUSIC });
    expect(await run.run(`sylo music playlist --name Rainy --add ${A}`)).toBe('Playlist "Rainy" has 1 song.');
  });

  test("its make page carries the worst case a turn and a day can spend", () => {
    const page = help(WITH_MUSIC.catalog, ["music", "make"]);
    expect(page.ok).toBe(true);
    const text = page.ok ? page.text : "";
    expect(text).toContain("$2.40 a turn");
    expect(text).toContain("$9.60 a day");
  });
});
