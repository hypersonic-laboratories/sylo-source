/**
 * On the Devices page of a phone, what stops its account from chatting with people and what ends it (core/people/talk-words.ts): one sentence, and
 * "Remove and lock out" under it when that is what does. Nothing while there is nothing to say, and nothing at all while chats are closed: the session
 * then gives no source (session/owner.ts).
 */
import { useEffect, useState } from "react";
import type { TalkSource } from "@/core/device/this-device";
import type { DevicesState } from "@/core/devices/use-devices";
import type { TalkLook } from "@/core/people/talk-keys";
import { talkTrouble } from "@/core/people/talk-words";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { LockOutPanel, LockOutRow, useLockOut } from "./LockOut";
import { ErrorLine } from "./parts";

/** What the last look came to, read again as each one ends. */
function useTalkLook(source: TalkSource | undefined): TalkLook | undefined {
  const [look, setLook] = useState<TalkLook>();
  useEffect(() => {
    let isShown = true;
    const read = () =>
      void source?.seen().then(
        (seen) => (isShown ? setLook(seen) : undefined),
        () => undefined,
      );
    setLook(undefined);
    read();
    const stop = source?.subscribe(read);
    return () => {
      isShown = false;
      stop?.();
    };
  }, [source]);
  return look;
}

export function TalkNotice({ state }: { state: DevicesState }) {
  const look = useTalkLook(useSession((s) => s.talk));
  return <TalkNoticeOf look={look} state={state} />;
}

/** The notice of one look, for the page and for its test. */
export function TalkNoticeOf({ look, state }: { look: TalkLook | undefined; state: DevicesState }) {
  useLanguageUpdates();
  const said = talkTrouble(look);
  const { flow, snapshot } = useLockOut(state, said?.locksOut === true);
  if (snapshot.step !== "closed") return <LockOutPanel flow={flow} snapshot={snapshot} />;
  if (said === undefined) return null;
  return (
    <>
      <ErrorLine text={said.line} style={PROBLEM} />
      {said.locksOut ? <LockOutRow flow={flow} snapshot={snapshot} /> : null}
    </>
  );
}

const PROBLEM = { marginBottom: 16 } as const;
