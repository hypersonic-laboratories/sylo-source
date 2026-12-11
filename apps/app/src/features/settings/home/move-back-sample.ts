/**
 * Dev only, in the sample-data build: `&leaving=` on Pod, and `?leaving=` on the move back's window (./MovingToCloud.tsx), shows each state of a
 * move back to the cloud (./move-back.ts), as the window of the computer that leaves sees it (`&home=online&where=mac`): `confirming` (the
 * computer's own sheet asks), `keys` (asked again after a stop), `pause`, `upload` (`upload-sealing` before the files are counted), `handover`,
 * `importing` (`retrying`), `putting-back` (`asked`), `aside`, `other`, `none`, `unreadable`, `failed`, `quiet` (a cloud whose copy stayed whole)
 * and `done`. `PLAYED` is the order the window plays them in after a press on Pod.
 */
import { type MoveBack, moveBack } from "./move-back";

const SINCE = 1_800_000_000_000;
const PACKAGE = "BQUFBQUFBQUFBQUFBQUFBQ";
const LEFT = { step: "left", back: false, since: SINCE, package: PACKAGE } as const;
const CLOUD = { where: "cloud", state: "online" } as const;

/** Each sample's input, as the page reads it. */
const SAMPLES: Readonly<Record<string, Parameters<typeof moveBack>[0]>> = {
  confirming: { asking: true },
  keys: { asking: true, leave: { step: "keys", back: false, since: SINCE, code: "expired" } },
  pause: { asking: true, leave: { step: "hold", back: false, since: SINCE } },
  "upload-sealing": { asking: true, leave: { step: "package", back: false, since: SINCE, upload: { parts: 2, files: 0, sent: 64 * 1024 * 1024 } } },
  upload: {
    asking: true,
    leave: { step: "package", back: false, since: SINCE, upload: { parts: 3, files: 12, sent: 120 * 1024 * 1024, of: 40, size: 310 * 1024 * 1024 } },
  },
  handover: { asking: true, leave: { step: "commit", back: false, since: SINCE, package: PACKAGE } },
  importing: { leave: LEFT, view: CLOUD, steps: { stage: "importing", at: SINCE + 60_000 } },
  retrying: { leave: LEFT, view: CLOUD, steps: { stage: "importing", at: SINCE + 60_000, retrying: true } },
  "putting-back": { leave: LEFT, view: CLOUD, steps: { stage: "putting_back", at: SINCE + 60_000, taken: "move", left: 312, aside: 0 } },
  asked: { leave: LEFT, view: CLOUD, steps: { stage: "putting_back", at: SINCE + 60_000, taken: "move", left: 18, aside: 0, asked: ["files", "connectors"] } },
  aside: { leave: LEFT, view: CLOUD, steps: { stage: "done", at: SINCE + 60_000, taken: "move", left: 0, aside: 3 } },
  other: { leave: LEFT, view: CLOUD, steps: { stage: "done", at: SINCE + 60_000, taken: "other", left: 0, aside: 0 } },
  none: { leave: LEFT, view: CLOUD, steps: { stage: "done", at: SINCE + 60_000, taken: "none", left: 0, aside: 0 } },
  unreadable: { leaveUnreadable: true, view: CLOUD, steps: { stage: "done", at: SINCE + 60_000, taken: "move", left: 0, aside: 0 } },
  failed: { leave: { step: "keys", back: false, since: SINCE, code: "too_big" } },
  quiet: { leave: LEFT, view: CLOUD, quiet: true },
  done: { leave: LEFT, view: CLOUD, steps: { stage: "done", at: SINCE + 60_000, taken: "move", left: 0, aside: 0 } },
};

export const SAMPLE_MOVES = Object.keys(SAMPLES);

/** A whole move back as the window plays it in the sample-data build, a press on Pod to the cloud having it all. */
export const PLAYED: readonly string[] = ["confirming", "pause", "upload-sealing", "upload", "handover", "importing", "putting-back", "done"];

/** The move back `&leaving=` names, or undefined for none. */
export function sampleMoveBack(params: { readonly leaving?: string }): MoveBack | undefined {
  const input = params.leaving === undefined ? undefined : SAMPLES[params.leaving];
  return input === undefined ? undefined : moveBack(input);
}
