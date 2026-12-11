/** Every card area's dev states and lab entries, in one place (the chat route and the lab read these). */
import { useChat } from "../store";
import * as appCard from "./app-card";
import * as artifacts from "./artifacts";
import * as asks from "./asks";
import * as attach from "./attach";
import * as briefStates from "./brief-states";
import * as browser from "./browser";
import * as browserRun from "./browser-run";
import * as cardPerf from "./card-perf";
import * as confirms from "./confirms";
import * as errands from "./errands";
import * as genui from "./genui";
import * as lockedAsks from "./locked-asks";
import * as long from "./long";
import * as needs from "./needs";
import * as noted from "./noted";
import * as notify from "./notify";
import * as onboarding from "./onboarding";
import * as openMessage from "./open-message";
import * as options from "./options";
import * as paste from "./paste";
import * as phone from "./phone";
import * as podGlyphs from "./pod-glyphs";
import * as receipts from "./receipts";
import * as replyJump from "./reply-jump";
import * as replySources from "./reply-sources";
import * as requests from "./requests";
import * as saved from "./saved";
import * as search from "./search";
import * as send from "./send";
import * as statusCycle from "./status-cycle";
import * as steps from "./steps";
import * as taskCard from "./task-card";
import type { DevStates, LabRoute } from "./types";
import * as vaultRequests from "./vault-requests";
import * as voice from "./voice";
import * as weather from "./weather";

export type { DevContext, DevStates, LabRoute } from "./types";

export const CARD_DEV: DevStates = {
  ...appCard.DEV,
  ...taskCard.DEV,
  ...podGlyphs.DEV,
  ...browser.DEV,
  ...browserRun.DEV,
  ...needs.DEV,
  ...artifacts.DEV,
  ...requests.DEV,
  ...errands.DEV,
  ...options.DEV,
  ...weather.DEV,
  ...phone.DEV,
  ...asks.DEV,
  ...attach.DEV,
  ...confirms.DEV,
  ...vaultRequests.DEV,
  ...lockedAsks.DEV,
  ...long.DEV,
  ...noted.DEV,
  ...paste.DEV,
  ...openMessage.DEV,
  ...replySources.DEV,
  ...replyJump.DEV,
  ...notify.DEV,
  ...saved.DEV,
  ...search.DEV,
  ...genui.DEV,
  ...cardPerf.DEV,
  ...briefStates.DEV,
  ...voice.DEV,
  ...send.DEV,
  ...receipts.DEV,
  ...statusCycle.DEV,
  ...steps.DEV,
};

export const CARD_LAB: LabRoute[] = [
  ...browser.LAB,
  ...browserRun.LAB,
  ...needs.LAB,
  ...artifacts.LAB,
  ...requests.LAB,
  ...errands.LAB,
  ...options.LAB,
  ...weather.LAB,
  ...phone.LAB,
  ...asks.LAB,
  ...attach.LAB,
  ...confirms.LAB,
  ...vaultRequests.LAB,
  ...lockedAsks.LAB,
  ...long.LAB,
  ...noted.LAB,
  ...paste.LAB,
  ...openMessage.LAB,
  ...replySources.LAB,
  ...notify.LAB,
  ...replyJump.LAB,
  ...search.LAB,
  ...genui.LAB,
  ...cardPerf.LAB,
  ...briefStates.LAB,
  ...onboarding.LAB,
  ...statusCycle.LAB,
  ...send.LAB,
  ...receipts.LAB,
  ...steps.LAB,
];

/**
 * `/chat?state=row-rhythm`: one thread with every kind of row the chat draws (words, a task's chip, a sign-in card, an approval, a file, an option card, a
 * receipt), for the one-gap check (../row-gap, row-rhythm.guard.test.ts) and its render.
 */
CARD_DEV["row-rhythm"] = (ctx) => {
  for (const state of ["signin", "approve-send", "document", "stays", "receipt-words"]) CARD_DEV[state]?.(ctx);
  ctx.user("Thanks, that helps.");
  useChat.setState((s) => ({
    items: [
      ...s.items,
      {
        kind: "assistant",
        id: "a-dev-started",
        trigger: "message",
        startedAt: Date.now() - 5000,
        firstEventAt: Date.now() - 5000,
        steps: [],
        text: "I'll sign in to zapier.com in your Chrome, sign out, then reload and tell you what the page shows.",
        textAt: Date.now() - 5000,
        phase: "done",
        started: { runId: "run-dev", title: "Zapier sign-in, sign-out, reload check", emoji: "🔐" },
      } as unknown as (typeof s.items)[number],
    ],
  }));
};
