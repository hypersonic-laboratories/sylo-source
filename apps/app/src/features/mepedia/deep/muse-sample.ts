/**
 * Dev only: the made-up Muse files (./dana, ./muse.fixtures) as if a person had chosen them, for the link
 * `/mepedia/import?way=deep&from=Muse&muse=1` that shows the dry run without the system file chooser, and a made-up three-year ChatGPT
 * history (`&from=ChatGPT&muse=history`) for the card that says its span and what it will take. Nothing here is in a release build: the
 * fixtures are required only under `__DEV__`, which the bundler folds away.
 */
import type { ByteSource } from "./zip";

export function museSample(): ByteSource[] {
  if (__DEV__) {
    const { museDownload, musePack } = require("./muse.fixtures") as typeof import("./muse.fixtures");
    const { source } = require("./export.fixtures") as typeof import("./export.fixtures");
    return [source(musePack(), "muse-to-sylo.zip"), source(museDownload(), "muse-data.zip")];
  }
  return [];
}

/** Dev only: seven thousand made-up messages over three years, in a ChatGPT export's shape, nobody's words. */
export function historySample(): ByteSource[] {
  if (__DEV__) {
    const { chatgptTalk, json, source, zip } = require("./export.fixtures") as typeof import("./export.fixtures");
    const first = Date.UTC(2023, 0, 2) / 1000;
    const last = Date.UTC(2025, 11, 30) / 1000;
    const talks = Array.from({ length: 300 }, (_, t) => {
      const at = Math.floor(first + ((last - first) * t) / 299);
      const nodes = Array.from({ length: 50 }, (__, m) => ({
        id: `n${m}`,
        ...(m === 0 ? {} : { parent: `n${m - 1}` }),
        role: m % 2 === 0 ? "user" : "assistant",
        parts: [m % 2 === 0 ? `A made-up message ${t * 25 + m / 2 + 1} about a made-up plan.` : "A made-up reply."],
        at: at + m * 60,
      }));
      return chatgptTalk(`Made-up talk ${t + 1}`, at, nodes, "n49");
    });
    return [source(zip({ "conversations.json": json(talks) }), "chatgpt-export.zip")];
  }
  return [];
}
