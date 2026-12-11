/**
 * Every word and state of the running-task card (./TaskCard.tsx), worked out from the run's helper (features/background/model.ts) alone, so the card is
 * read whole without a screen. The wire carries a run's progress, latest step and question but no step total, so the card never says "n of m".
 */
import { t } from "@lingui/core/macro";
import { elapsed, type Helper } from "../background/model";

/** `past`: a run this device no longer holds; the card is then a quiet link to the task. */
export type TaskCardState = "working" | "asking" | "done" | "failed" | "stopped" | "past";

export type TaskCardView = {
  state: TaskCardState;
  /** The line that moves under the name. */
  line: string;
  /** How long it took, after the line; never the part that is cut. */
  tail?: string;
  /** 0 to 100 when the run says so. */
  progress?: number;
  /** One sentence for a screen reader. */
  label: string;
};

export function taskCardView(helper: Helper | undefined, now: number): TaskCardView {
  if (helper === undefined) return { state: "past", line: t`See the task`, label: t`Opens the task` };
  const title = helper.title;
  switch (helper.state) {
    case "asking": {
      const line = helper.question ?? helper.doing;
      return { state: "asking", line, label: t`${title} needs you. ${line}` };
    }
    case "working": {
      const line = helper.doing;
      return { state: "working", line, ...(helper.progress === undefined ? {} : { progress: helper.progress }), label: t`${title}. Working. ${line}` };
    }
    case "done": {
      const line = helper.summary ?? helper.doing;
      const took = elapsed(helper, now);
      return { state: "done", line, tail: took, label: t`${title}. Done. ${line}. Took ${took}` };
    }
    case "failed": {
      // no time after the line: Try again and the mark take the width, and how long it ran before it failed is no help in deciding to ask again
      const line = helper.doing;
      return { state: "failed", line, label: t`${title}. Didn’t finish. ${line}` };
    }
    case "stopped":
      return { state: "stopped", line: helper.doing, tail: elapsed(helper, now), label: t`${title}. Stopped` };
  }
}
