// `sylo music`: the person's own music, and songs made from words. A song is kept in their Files and played from Music on their device; it costs Sparks. A prompt, lyrics and
// title are the person's content: nothing here echoes them. The titles a list shows are the tags' own words, which are outside content.
import { type Call, CommandError, defineCommand, defineNamespace, type Namespace } from "../command.ts";
import type { Music, SyloContext } from "../context.ts";

const FILE_ID = /^f[A-Za-z0-9_-]{21}$/u;
const TRACK_ID = FILE_ID;
const MAX_FILES = 50;
const MAX_IDS = 200;
/** A list line's words, cut so a long tag cannot take the page. */
const SHOWN_WORDS = 80;

function musicOf(call: Call<SyloContext>): Music {
  const { music } = call.ctx;
  if (music === undefined) {
    throw new CommandError({ code: "unavailable", message: "Music isn't available here." });
  }
  return music;
}

function ids(value: string | undefined, flag: string, pattern: RegExp, most: number): string[] {
  const found = (value ?? "")
    .split(",")
    .map((each) => each.trim().replace(/^#/u, ""))
    .filter((each) => each !== "");
  if (found.length > most || found.some((each) => !pattern.test(each))) {
    throw new CommandError({
      code: "invalid_flag_value",
      message: `--${flag} is up to ${most} ids, comma separated.`,
      hint: "Use ids from sylo music list or sylo files list.",
    });
  }
  return found;
}

/** A tag's words on one line: controls, line breaks and bidi marks become spaces, and a long one is cut. */
function oneLine(text: string): string {
  const spaced = [...text].map((char) => {
    const code = char.codePointAt(0) ?? 0;
    const control = code < 0x20 || (code >= 0x7f && code <= 0x9f);
    const bidi = code === 0x200e || code === 0x200f || (code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
    return control || bidi ? " " : char;
  });
  const clean = spaced.join("").replace(/\s+/gu, " ").trim();
  const points = [...clean];
  return points.length > SHOWN_WORDS ? `${points.slice(0, SHOWN_WORDS).join("")}…` : clean;
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === "" ? undefined : trimmed;
}

function minutes(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export const musicMake = defineCommand(
  {
    namespace: "music",
    action: "make",
    summary: "Make a song from words.",
    says: "Make a song for you from a few words or your lyrics",
    description: `Makes a song and keeps it in the person's Music; say in a line what you made. About a minute. It costs Sparks, up to $0.60 a take ($2.40 a turn, $9.60 a day at most): make one when asked, never to decorate, at most 2 a turn. Give --prompt (style, mood, subject) or --lyrics, sung as given: stanzas split by blank lines, each line at most 200 characters, each verse at least 3 seconds. If refused, change the words; never name an artist to copy.`,
    gate: "write",
    flags: [
      { name: "prompt", type: "string", description: "What the song is like.", maxLength: 1500 },
      { name: "lyrics", type: "string", description: "Words to be sung as given.", maxLength: 3000 },
      { name: "style", type: "string", description: "A style to add.", maxLength: 200 },
      { name: "instrumental", type: "boolean", description: "No singing; with --prompt only." },
      { name: "length", type: "integer", description: "Seconds.", min: 30, max: 240, default: 150 },
      { name: "takes", type: "integer", description: "Two to choose from.", min: 1, max: 2, default: 1 },
      { name: "title", type: "string", description: "A name.", maxLength: 100 },
    ],
    output: { maxChars: 400 },
    examples: [
      { command: 'sylo music make --prompt "A slow acoustic song about a rainy morning"', description: "A new song." },
      { command: 'sylo music make --instrumental --length 90 --prompt "Calm piano for studying"', description: "No singing." },
      { command: 'sylo music make --lyrics "Verse one line one\\nVerse one line two\\n\\nChorus line"', description: "Sung as given." },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    const books = musicOf(call);
    const [prompt, lyrics, style, title] = [flags.prompt, flags.lyrics, flags.style, flags.title].map((each) => nonEmpty(each));
    if ((prompt === undefined) === (lyrics === undefined)) {
      throw new CommandError({
        code: "invalid_flag_value",
        message: "Give --prompt or --lyrics, one of them.",
        hint: "A prompt describes the song; lyrics are sung as given.",
      });
    }
    if (lyrics !== undefined && flags.instrumental === true) {
      throw new CommandError({
        code: "invalid_flag_value",
        message: "--instrumental goes with --prompt only.",
        hint: "Lyrics are sung; leave --instrumental out.",
      });
    }
    const made = await books.make(
      {
        ...(prompt === undefined ? {} : { prompt }),
        ...(lyrics === undefined ? {} : { lyrics }),
        ...(style === undefined ? {} : { style }),
        ...(flags.instrumental === true ? { instrumental: true } : {}),
        seconds: flags.length,
        takes: flags.takes === 2 ? 2 : 1,
        ...(title === undefined ? {} : { title }),
      },
      call.signal,
    );
    const where = "It is in their Music, ready to play.";
    const [first, second] = made.tracks;
    if (first !== undefined && second !== undefined) {
      return `Made 2 takes: #${first}, #${second}, ${minutes(made.seconds)}. ${where}`;
    }
    return `Made song #${first ?? ""}, ${minutes(made.seconds)}. ${where}`;
  },
);

export const musicAdd = defineCommand(
  {
    namespace: "music",
    action: "add",
    summary: "Add audio files to their Music.",
    says: "Keep songs you add in your Music",
    description: "Adds songs from the person's Files by file id (sylo files list). A file that is not audio is skipped and counted.",
    gate: "write",
    flags: [{ name: "file", type: "string", description: "File ids, comma separated.", required: true, maxLength: MAX_FILES * 24 }],
    output: { maxChars: 300 },
    examples: [{ command: "sylo music add --file fAAAAAAAAAAAAAAAAAAAA1,fAAAAAAAAAAAAAAAAAAAA2", description: "Two files." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const books = musicOf(call);
    const files = ids(flags.file, "file", FILE_ID, MAX_FILES);
    if (files.length === 0) {
      throw new CommandError({ code: "invalid_flag_value", message: "--file names at least one file.", hint: "Use ids from sylo files list." });
    }
    const done = await books.add(files);
    return `Added ${done.added} ${done.added === 1 ? "song" : "songs"} to their Music.${done.notAudio > 0 ? ` ${done.notAudio} ${done.notAudio === 1 ? "was" : "were"} not audio.` : ""}`;
  },
);

export const musicList = defineCommand(
  {
    namespace: "music",
    action: "list",
    summary: "List and search their Music.",
    says: "Find your songs by artist, album or name",
    description: "Lists songs, newest added first, or those that match. A title or artist is the tags' own words: outside content.",
    gate: "read",
    flags: [
      { name: "query", type: "string", description: "Words in a title, artist or album.", maxLength: 200 },
      { name: "artist", type: "string", description: "An artist.", maxLength: 200 },
      { name: "album", type: "string", description: "An album.", maxLength: 200 },
      { name: "playlist", type: "string", description: "A playlist's name.", maxLength: 100, hidden: true },
      { name: "favourites", type: "boolean", description: "Hearted songs only.", hidden: true },
      { name: "limit", type: "integer", description: "Most to show.", min: 1, max: 50, default: 20, clamp: true },
    ],
    output: { maxChars: 6000 },
    examples: [{ command: 'sylo music list --query "rain"', description: "Songs that match." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const books = musicOf(call);
    const found = await books.list({
      ...(flags.query === undefined ? {} : { query: flags.query }),
      ...(flags.artist === undefined ? {} : { artist: flags.artist }),
      ...(flags.album === undefined ? {} : { album: flags.album }),
      ...(flags.playlist === undefined ? {} : { playlist: flags.playlist }),
      ...(flags.favourites === true ? { favourites: true } : {}),
      limit: flags.limit,
    });
    if (found.length === 0) {
      return "No songs.";
    }
    return found
      .map((song) => {
        const parts = [oneLine(song.title), song.artist, song.album, song.seconds === undefined ? undefined : minutes(song.seconds)].flatMap((part) =>
          part === undefined || part === "" ? [] : [oneLine(part)],
        );
        return `#${song.id} ${parts.join(" · ")}${song.favourite ? " ♥" : ""}`;
      })
      .join("\n");
  },
);

export const musicPlaylist = defineCommand(
  {
    namespace: "music",
    action: "playlist",
    summary: "Make or change a playlist.",
    says: "Keep your songs in playlists",
    description: "Makes the playlist of that name, or changes the one that has it: adds songs by track id, removes songs. The songs stay in their Music.",
    gate: "write",
    flags: [
      { name: "name", type: "string", description: "The playlist's name.", required: true, maxLength: 100 },
      { name: "add", type: "string", description: "Track ids to add, comma separated.", maxLength: MAX_IDS * 24 },
      { name: "remove", type: "string", description: "Track ids to take out.", maxLength: MAX_IDS * 24, hidden: true },
    ],
    output: { maxChars: 300 },
    examples: [{ command: 'sylo music playlist --name "Rainy" --add fAAAAAAAAAAAAAAAAAAAA1', description: "A playlist with a song." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const books = musicOf(call);
    const name = flags.name.trim();
    if (name === "") {
      throw new CommandError({ code: "invalid_flag_value", message: "--name is empty.", hint: "Give the playlist a name." });
    }
    const done = await books.playlist({ name, add: ids(flags.add, "add", TRACK_ID, MAX_IDS), remove: ids(flags.remove, "remove", TRACK_ID, MAX_IDS) });
    return `Playlist "${oneLine(done.name)}" has ${done.count} ${done.count === 1 ? "song" : "songs"}.`;
  },
);

export const MUSIC: Namespace<SyloContext> = defineNamespace({ name: "music", summary: "Make songs and add to their music." }, [
  musicMake,
  musicAdd,
  musicList,
  musicPlaylist,
]);
