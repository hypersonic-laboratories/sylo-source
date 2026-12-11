// `sylo video make`: a short clip from words, or from a picture brought to life (docs/specs/commands/v1.md, rule 203). The clip is kept in the person's Files and
// costs Sparks, more than a picture. The prompt is the person's content: nothing here echoes it back.
import { type Call, CommandError, defineCommand, defineNamespace, type Namespace } from "../command.ts";
import { type SyloContext, VIDEO_STYLES } from "../context.ts";

/** A prompt's longest, in characters: a flag's own limit. */
const MAX_PROMPT = 1500;
const PICTURE_ID = /^[A-Za-z0-9_-]{1,64}$/u;

export const videoMake = defineCommand(
  {
    namespace: "video",
    action: "make",
    summary: "Make a clip from words or a picture.",
    description: `Makes a five second clip and keeps it in the person's Files; say in a line what you made. It takes about a minute, and costs Sparks, about 40% of a free week: make one when asked, tell them first if they ask for a second, never to decorate. At most 2 a turn or task. Describe who or what, what they do, where, the light and how the camera moves, one moment only. To bring a picture to life, give --from with its id (one you made or they attached) and say what moves; the picture is the clip's first frame. --style gives it a look. If refused, change the words.`,
    gate: "write",
    flags: [
      { name: "prompt", type: "string", description: "The scene, or what moves in the --from picture and how.", required: true, maxLength: MAX_PROMPT },
      { name: "from", type: "string", description: "A picture to bring to life: its id from sylo image make or from the person's message.", maxLength: 65 },
      { name: "shape", type: "string", description: "The clip's shape.", values: ["wide", "tall", "square"], default: "wide" },
      { name: "style", type: "string", description: "A look for the clip; leave out to keep the person's own words.", values: [...VIDEO_STYLES] },
    ],
    output: { maxChars: 400 },
    examples: [
      { command: 'sylo video make --prompt "A paper boat drifting down a rainy street at dusk, the camera follows slowly"', description: "A new clip." },
      {
        command: 'sylo video make --from k3J9x0Qm1uV2aB7cD4eF5g --prompt "The dog\'s ears go up and its tail wags, the camera stays still"',
        description: "A picture comes to life.",
      },
      { command: 'sylo video make --style claymation --shape tall --prompt "A hedgehog waving from a window"', description: "A clip with a look." },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    const { videos } = call.ctx;
    if (videos === undefined) {
      throw new CommandError({ code: "not_allowed", message: "Clips can't be made here." });
    }
    const prompt = flags.prompt.trim();
    if (prompt === "") {
      throw new CommandError({ code: "invalid_flag_value", message: "--prompt is empty.", hint: "Say what should happen in plain words." });
    }
    const from = flags.from?.trim().replace(/^#/u, "");
    if (from !== undefined && !PICTURE_ID.test(from)) {
      throw new CommandError({ code: "invalid_flag_value", message: "--from is one picture's id.", hint: "Leave it out to make a clip from words." });
    }
    const made = await videos.make(
      { prompt, ...(from === undefined ? {} : { from }), shape: flags.shape, ...(flags.style === undefined ? {} : { style: flags.style }) },
      call.signal,
    );
    return `Made clip #${made.id}, ${made.seconds} seconds. It is in the person's Files.`;
  },
);

export const VIDEO: Namespace<SyloContext> = defineNamespace({ name: "video", summary: "Make clips." }, [videoMake]);
