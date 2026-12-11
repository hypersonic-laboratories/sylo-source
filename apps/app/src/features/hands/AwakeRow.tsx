/** Keep awake while plugged in: the toggle in Computer use's This Mac, shown while the Mac is linked. */
import { ToggleRow } from "@/features/settings/parts";

import { AWAKE, awakeToggle } from "./awake";
import { sayAnswer } from "./parts";
import { setKeepAwake, useHands } from "./store";

/** The toggle; its answer is said at `note`. */
export function AwakeToggle({ note }: { note: string }) {
  const keepAwake = useHands((s) => s.state?.keepAwake === true);
  const draft = useHands((s) => s.awakeDraft);
  const busy = useHands((s) => s.busy);
  const toggle = awakeToggle(keepAwake, draft, busy);
  const change = async (enabled: boolean) => {
    const answer = await setKeepAwake(enabled);
    sayAnswer(note, answer && (answer.ok ? { ok: true } : answer));
  };
  return (
    <ToggleRow
      title={AWAKE.title}
      line={AWAKE.line}
      value={toggle.value}
      onChange={(enabled) => void change(enabled)}
      busy={toggle.busy}
      disabled={busy !== null && !toggle.busy}
    />
  );
}
