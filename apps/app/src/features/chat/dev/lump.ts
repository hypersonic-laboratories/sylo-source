/**
 * The lump script of the stress chat (/chat?state=long-history-lump; the sample-data build only): what a reply looks like when the
 * edge stalls and then lets everything through at once. Each phase logs `PD <phase> start|end <ms>` like the rest of the stress run (./stress.ts),
 * with `PD lump sent <ms> <words>` at the moment the lump goes out, so a device script can line the screen up with it.
 *
 *   lump-one    one message: a word, three seconds of nothing, then 300 words in one delta (three paragraphs), then the message
 *   lump-paras  one turn of four messages: "Hey!" whole, three seconds of nothing, then three paragraphs, each its delta and its message, together
 */

import type { StressHost } from "./stress";
import { rng, words } from "./stress-data";

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The lump's paragraphs: 100 words each, as a model writes them (a sentence's end, a blank line between). */
export function lumpParagraphs(count = 3, size = 100): string[] {
  const random = rng(31);
  return Array.from({ length: count }, () => {
    const text = words(random, size);
    return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
  });
}

export async function runLump(host: StressHost, phase: (name: string, run: () => Promise<void>) => Promise<void>): Promise<void> {
  const paras = lumpParagraphs();
  await phase("lump-one", async () => {
    const messageId = "lump-1";
    const turn = "lump-turn-1";
    host.say({ type: "presence", state: "thinking", since: Date.now() });
    host.say({ type: "delta", messageId, text: "Hey ", turn });
    await wait(3000);
    const rest = paras.join("\n\n");
    console.log(`PD lump sent ${Date.now()} ${rest.split(/\s+/).length}`);
    host.say({ type: "delta", messageId, text: rest, turn });
    await wait(150);
    const text = `Hey ${rest}`;
    const line = host.append("sylo", text, messageId);
    host.say(host.frameOf({ ...line, from: "sylo", text, id: messageId }), { type: "presence", state: "idle", since: Date.now() });
    await wait(2500);
  });
  await wait(1500);
  await phase("lump-paras", async () => {
    const turn = "lump-turn-2";
    host.say({ type: "presence", state: "thinking", since: Date.now() });
    const send = (id: string, text: string) => {
      host.say({ type: "delta", messageId: id, text, turn });
      const line = host.append("sylo", text, id);
      host.say({ ...(host.frameOf({ ...line, from: "sylo", text, id }) as object), turn } as never);
    };
    host.say({ type: "delta", messageId: "lump-2-0", text: "Hey", turn });
    await wait(100);
    send("lump-2-0", "Hey!");
    await wait(3000);
    console.log(`PD lump sent ${Date.now()} ${paras.join(" ").split(/\s+/).length}`);
    paras.forEach((text, i) => send(`lump-2-${i + 1}`, text));
    host.say({ type: "presence", state: "idle", since: Date.now() });
    await wait(3500);
  });
}
