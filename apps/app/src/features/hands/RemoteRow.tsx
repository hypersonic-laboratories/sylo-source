/** Remote on this Mac: the one switch, in Computer use's This Mac. */
import { ToggleRow } from "@/features/settings/parts";

import { sayAnswer } from "./parts";
import { REMOTE_SWITCH, remoteToggle } from "./remote";
import { setRemote, useHands } from "./store";

/** The toggle; the Mac's answer is said at `note`. */
export function RemoteToggle({ note }: { note: string }) {
  const remote = useHands((s) => s.state?.remote === true);
  const draft = useHands((s) => s.remoteDraft);
  const busy = useHands((s) => s.busy);
  const toggle = remoteToggle(remote, draft, busy);
  const change = async (on: boolean) => {
    const answer = await setRemote(on);
    sayAnswer(note, answer && (answer.ok ? { ok: true } : answer));
  };
  return (
    <ToggleRow
      title={REMOTE_SWITCH.title}
      line={REMOTE_SWITCH.line}
      value={toggle.value}
      onChange={(on) => void change(on)}
      busy={toggle.busy}
      disabled={busy !== null && !toggle.busy}
    />
  );
}
