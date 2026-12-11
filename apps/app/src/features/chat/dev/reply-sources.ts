/**
 * Dev states for a reply's sources (/chat?state=reply-sources…, the sample-data build): real replies whose links the chat lifts out of the words into one pill
 * under the last paragraph.
 *
 *   reply-sources          a long answer written the old way (links in its sentences, one wall of words), settled
 *   reply-sources-new      the same question answered in the lab shape (answer first, question heads), settled
 *   reply-sources-one      a one-line answer with one source: the lone chip
 *   reply-sources-stream   the lab-shaped answer arriving word by word: no link is drawn, the pill comes when it ends
 *   reply-sources-end      a long answer with no link in its words, ending in the Sources paragraph code writes from the pages the work read (a title that only repeats its site among them)
 *   reply-sources-end-stream  the same answer arriving: the pill is the last thing to come
 */

import { loadAsync } from "expo-font";
import { FONT_FILES } from "@/core/theme/fonts";
import { type AssistantItem, type ChatItem, useChat } from "../store";
import { REPLIES } from "../ui/reply-format-fixtures";
import type { DevStates, LabRoute } from "./types";

const MIN = 60_000;
const ASKS = { long: "Is it actually legal to drink a beer on the street in a paper bag?", short: "what time does moma close today" } as const;

function turn(seq: number, text: string, at: number, done = true): AssistantItem {
  return {
    kind: "assistant",
    id: `a-${seq}`,
    trigger: "message",
    startedAt: at,
    firstEventAt: at,
    steps: [],
    text,
    textAt: at,
    textDone: done,
    phase: done ? "done" : "writing",
    completedAt: done ? at : null,
    seq,
  };
}

/** The sample-data chat runs without the session that loads Inter (session/SessionBridge), so the system face would draw and no weight would show: load it here. */
const inter = () => void loadAsync(FONT_FILES).catch(() => {});

function hold(pairs: [ask: string, reply: string][], streaming = false): ChatItem[] {
  inter();
  const now = Date.now();
  const items = pairs.flatMap(([ask, reply], k) => {
    const at = now - (pairs.length - k) * 9 * MIN;
    const last = streaming && k === pairs.length - 1;
    return [{ kind: "user", id: `u-${k * 2 + 1}`, text: ask, at, seq: k * 2 + 1 } as ChatItem, turn(k * 2 + 2, last ? "" : reply, at + 4000, !last)];
  });
  useChat.setState({ items, synced: true });
  return items;
}

function stream(reply: string) {
  const words = reply.split(/(?<=\s)/u);
  let n = 0;
  const timer = setInterval(() => {
    n = Math.min(words.length, n + 2);
    const text = words.slice(0, n).join("");
    const done = n === words.length;
    useChat.setState((s) => ({
      items: s.items.map((it) =>
        it.kind === "assistant" && it.phase !== "done"
          ? { ...it, text, textAt: Date.now(), textDone: done, phase: done ? "done" : "writing", ...(done ? { completedAt: Date.now() } : {}) }
          : it,
      ),
    }));
    if (done) clearInterval(timer);
  }, 90);
}

const ENDS = [
  "Short version: buy if you will keep the car five years or more, lease if you want a new one every few years and drive a steady, modest amount.",
  "**Which costs less over time?**\n\nBuying, almost always. You pay more each month, but once the loan ends the payment stops and you still own something worth thousands. A lease is a long rental: you pay for the years you use, then hand it back and start again.",
  "**When does leasing win?**\n\nWhen you want a new car with a warranty every two or three years, you stay under the mileage cap (usually 10,000 to 15,000 a year), and you do not mind never owning it. Some leases also come with deals the dealer will not give on a purchase.",
  "**What should you check first?**\n\nThe money factor and the mileage cap on a lease, the interest rate and the total price on a loan. Ask for both quotes in writing and compare the cost over the same number of years.",
  "[Lease vs buy](https://www.example.com/cars/lease-vs-buy), [example](https://www.example.com/cars/money-factor), [Car loan rates, explained](https://rates.example.org/loans)",
].join("\n\n");
const long = REPLIES.now?.long ?? "";
const fresh = REPLIES.v2b?.long ?? "";
const short = REPLIES.now?.short ?? "";

export const DEV: DevStates = {
  "reply-sources": () => void hold([[ASKS.long, long]]),
  "reply-sources-new": () => void hold([[ASKS.long, fresh]]),
  "reply-sources-one": () => void hold([[ASKS.short, short]]),
  "reply-sources-end": () => void hold([["should I lease or buy a car? give me a proper answer", ENDS]]),
  "reply-sources-end-stream": () => {
    hold([["should I lease or buy a car? give me a proper answer", ENDS]], true);
    setTimeout(() => stream(ENDS), 800);
  },
  "reply-sources-stream": () => {
    hold([[ASKS.long, fresh]], true);
    setTimeout(() => stream(fresh), 800);
  },
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=reply-sources", label: "reply sources · an old-style long answer: links lifted, the wall split, one Sources pill" },
  { href: "/chat?state=reply-sources-new", label: "reply sources · the lab-shaped answer with question heads and the pill under it" },
  { href: "/chat?state=reply-sources-one", label: "reply sources · a one-line answer with one source: the lone chip" },
  { href: "/chat?state=reply-sources-end", label: "reply sources · a long answer with no link in its words, ending in the Sources pill code adds" },
  { href: "/chat?state=reply-sources-end-stream", label: "reply sources · the same answer arriving: the pill comes last, nothing above it moves" },
  { href: "/chat?state=reply-sources-stream", label: "reply sources · the lab-shaped answer arriving: no link drawn, the pill at the end" },
];
