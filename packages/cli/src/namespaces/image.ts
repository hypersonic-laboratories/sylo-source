// `sylo image`: a picture made from words, or a picture changed by words (docs/specs/commands/v1.md, rules on `sylo image`). The picture is kept in the
// person's library and hangs as a card under the next message; it costs Sparks, like any paid work. The prompt is the person's content: nothing here
// echoes it back.
import { type Call, CommandError, defineCommand, defineNamespace, type Namespace } from "../command.ts";
import type { SyloContext } from "../context.ts";

/** A prompt's longest, in characters: a flag's own limit. */
const MAX_PROMPT = 1500;
const PICTURE_ID = /^[A-Za-z0-9_-]{1,64}$/u;
/** The most pictures one request names: the model takes up to four; the desk refuses more in the person's words. */
const MAX_SOURCES = 8;

export const imageMake = defineCommand(
  {
    namespace: "image",
    action: "make",
    summary: "Make a picture from words, or change one.",
    description: `Draws what the person asks for and keeps it in their library; they see it under your next message, so say in a line what you made. It costs Sparks, about 4% of a free week, or 14% to change a picture or follow others: make one when asked, not to decorate. At most 4 a turn or task. Describe subject, setting and style; put text that must appear in quotes. To change a picture, give --from with its id (one you made or they attached) and say what to change. For something like several, give up to 4 ids and say what to take from "image 1", "image 2". If refused, change the words.`,
    gate: "write",
    flags: [
      { name: "prompt", type: "string", description: "What to draw, or how to change the --from picture.", required: true, maxLength: MAX_PROMPT },
      {
        name: "from",
        type: "string",
        description: "A picture to change, or up to 4 to make something like: ids from sylo image make or from the person's message, comma-separated.",
        maxLength: 8 * 65,
      },
      { name: "shape", type: "string", description: "The picture's shape.", values: ["square", "wide", "tall"], default: "square" },
    ],
    output: { maxChars: 400 },
    examples: [
      { command: 'sylo image make --prompt "A hedgehog reading a newspaper in an armchair, soft light, watercolour"', description: "A new picture." },
      { command: 'sylo image make --from k3J9x0Qm1uV2aB7cD4eF5g --prompt "Make it night, with a lamp"', description: "Change the one before." },
      {
        command: 'sylo image make --from k3J9x0Qm1uV2aB7cD4eF5g,Zp8Lq2Rw5nT0yH6sJ1kM3a --prompt "The dog of image 1 in the room of image 2, same light"',
        description: "A new picture from two.",
      },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    const { pictures } = call.ctx;
    if (pictures === undefined) {
      throw new CommandError({ code: "not_allowed", message: "Pictures can't be made here." });
    }
    const prompt = flags.prompt.trim();
    if (prompt === "") {
      throw new CommandError({ code: "invalid_flag_value", message: "--prompt is empty.", hint: "Say what to draw in plain words." });
    }
    const ids = flags.from?.split(",").map((id) => id.trim().replace(/^#/u, ""));
    if (ids !== undefined && (ids.length > MAX_SOURCES || !ids.every((id) => PICTURE_ID.test(id)))) {
      throw new CommandError({
        code: "invalid_flag_value",
        message: "--from is a picture's id, or up to 4 comma-separated.",
        hint: "Leave it out to draw a new picture.",
      });
    }
    const made = await pictures.make({ prompt, ...(ids === undefined ? {} : { from: ids.join(",") }), shape: flags.shape }, call.signal);
    return `Made picture #${made.id}, ${made.width}x${made.height}. The person sees it under your next message.`;
  },
);

export const IMAGE: Namespace<SyloContext> = defineNamespace({ name: "image", summary: "Make pictures." }, [imageMake]);
