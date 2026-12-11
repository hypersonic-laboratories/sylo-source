// A music frame that fails is still answered: the app waits on its `music_result`, so a throw ends in a refusal it can show and retry, never in silence.
import type { MusicResultCode } from "@sylo/protocol/client/music";

export async function answeringFailures(
  ref: string | undefined,
  run: () => Promise<void> | void,
  refuse: (ref: string, code: MusicResultCode) => void,
  report: (error: unknown) => void,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    report(error);
    if (ref !== undefined) {
      refuse(ref, "unavailable");
    }
  }
}
