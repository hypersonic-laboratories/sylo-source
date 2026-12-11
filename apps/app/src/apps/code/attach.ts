/**
 * Whether a Remote thread offers pictures and files with its words (client protocol rule 844): a "+" is shown wherever words are taken and the whole send can
 * work, as the main composer shows it, and never one that cannot. A run of Claude Code takes them where the connection spoke `remote_attach` in its welcome, a
 * session of the person's own and a new session's first words where it spoke `remote_session_attach` (an older Sylo never did, and its computer must list the
 * op too, which the Sylo answers `unsupported` before anything is sent). Codex takes none. The scripted host takes them as the real one does.
 */
import { t } from "@lingui/core/macro";
import { attachMax } from "@sylo/protocol/client/attachments";
import type { Speech } from "@sylo/protocol/client/caps";
import { MAX_REMOTE_ATTACHMENTS } from "@sylo/protocol/client/frames";

import type { Session } from "./model";
import type { CodeSource } from "./source";

/** The most one send carries: the chat's own limit (client protocol rule 551, capability `attach_eight`). */
export const REMOTE_ATTACH_MAX = MAX_REMOTE_ATTACHMENTS;

/**
 * The most one send carries on this connection: `REMOTE_ATTACH_MAX` where its `welcome` named `attach_eight`, 4 where it did not (the codec refuses more). A caller that
 * has the connection's `speech` passes it to the composer's `attachMax`; the computer's own word (a Mac that predates `code_attach_eight` takes 4) is answered
 * `unsupported`, detail `attach_count`, before anything is sent.
 */
export function remoteAttachMax(speech: Speech | number): number {
  return attachMax(speech, true);
}

export function offersAttach(
  session: Pick<Session, "run" | "harness" | "elsewhere" | "deliver"> | undefined,
  source: Pick<CodeSource, "kind" | "takesAttachments" | "takesSessionAttachments"> | undefined,
  closed: boolean,
): boolean {
  if (session === undefined || source === undefined || closed) return false;
  if (session.harness !== "claude") return false;
  // words to a session another program of Sylo owns go through it, and a picture or file cannot (the computer answers `unsupported`, detail `attach`). A row of the data
  // plane says only that another program writes (`writer: peer`), which a plain terminal session does too and takes files: it names no program, so the "+" stays and the
  // computer's own refusal, told in words, is the answer where it cannot.
  if (session.deliver !== undefined && session.elsewhere?.program !== undefined) return false;
  if (source.kind === "sample") return true;
  return (session.run !== undefined ? source.takesAttachments?.() : source.takesSessionAttachments?.()) === true;
}

/**
 * Why a thread's "+" is dimmed when `offersAttach` says no (undefined when it is on). The "+" is drawn either way: it comes and goes with nothing the person did (the
 * connection's welcome, a run's end, a session's state), so a thread that cannot take them now shows it off, with the reason, and never removes it.
 */
export function attachWhy(...args: Parameters<typeof offersAttach>): string | undefined {
  const [session, source, closed] = args;
  if (offersAttach(session, source, closed)) return undefined;
  if (closed) return t`This session can’t take messages right now`;
  if (session?.harness !== undefined && session.harness !== "claude") return t`Pictures and files aren’t available in this coding program`;
  if (session?.deliver !== undefined && session.elsewhere?.program !== undefined) return t`Another program runs this session and takes words alone`;
  return t`Pictures and files aren’t available on this connection right now`;
}

/** The first words of a new session offer them on the same terms: Claude Code, and a connection that speaks `remote_session_attach`. */
export function offersAttachToNew(
  harness: Pick<Session, "harness">["harness"],
  source: Pick<CodeSource, "kind" | "takesSessionAttachments"> | undefined,
): boolean {
  if (source === undefined || harness !== "claude") return false;
  return source.kind === "sample" || source.takesSessionAttachments?.() === true;
}
