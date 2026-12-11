// The guides for making and installing apps, skills and souls (bundles in the pod registry). Like the pack's skills they are this build's own text: reading one follows
// nothing and is not outside content. They sit beside the pack, not in it: the pack's layout and size rules are for errands, these are references with a generated API table.
import type { ModeGuide } from "./mode-skills.ts";
import { LAB_MAKING_HASHES, LAB_MAKING_TEXT } from "./prompt-text.ts";

function making(id: keyof typeof LAB_MAKING_TEXT, line: string, words: readonly string[], asks: readonly string[]): ModeGuide {
  const body = LAB_MAKING_TEXT[id];
  // Every guide's Markdown opens with its title as a heading, which prompt-text.test.ts holds through the guides' own test.
  const title = body.slice("# ".length, body.indexOf("\n"));
  return Object.freeze({
    id,
    title,
    line,
    covers: Object.freeze([]),
    words: Object.freeze([...words]),
    asks: Object.freeze([...asks]),
    body,
    hash: LAB_MAKING_HASHES[id],
  });
}

/** The making guides and the one guide about your Sylo itself, in the order a search lists them. */
export const MAKING_GUIDES: readonly ModeGuide[] = Object.freeze([
  making(
    "create-an-app",
    "Make an app that lives in their apps, or install one from a link or a file: actions first, then the screen on top",
    [
      "make me an app",
      "make an app",
      "build me an app",
      "build an app",
      "create an app",
      "create me an app",
      "new app",
      "an app that",
      "an app for",
      "app for me",
      "install this app",
      "install an app",
      "make me a tracker",
      "make me a dashboard",
      "make me a widget",
    ],
    ["Make me an app that tracks my runs", "Build me an app for my reading list", "Install this app from github"],
  ),
  making(
    "create-a-skill",
    "Teach yourself a job as a skill, or install one from a link or a file",
    ["make a skill", "make me a skill", "create a skill", "new skill", "a skill that", "teach yourself", "install this skill", "install a skill"],
    ["Make a skill for how I like my trips planned", "Teach yourself how to do my weekly report", "Install this skill from a link"],
  ),
  making(
    "create-a-soul",
    "Change how you talk as a soul, or install one from a link or a file; going back to the old one",
    [
      "make a soul",
      "create a soul",
      "new soul",
      "a soul that",
      "install this soul",
      "install a soul",
      "your personality",
      "your voice",
      "talk like",
      "old soul",
    ],
    ["Make a soul that talks like a pirate", "Go back to my old soul", "Install this soul from a link"],
  ),
  making(
    "about-your-sylo",
    "What you are, what you can do and how you differ from other products",
    [
      "what can you do",
      "what do you do",
      "your features",
      "what are you",
      "who are you",
      "what makes you different",
      "how are you different",
      "is my data private",
      "are you private",
      "host you myself",
      "run you myself",
      "your advantages",
      "compare you to",
      "your privacy",
      "why sylo",
    ],
    ["What are your main features and how are you different from Muse?", "What can you do for me?"],
  ),
]);
