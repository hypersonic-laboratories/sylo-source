/**
 * Remote's way to your Sylo: the chat connection the app already holds, seen as a `RemoteLink` (live.ts). It adds no connection and no state of its own:
 * frames go out on the chat's session (a full device's, open, minor 85 or more), the answers come back by `requestId`, the hosts are the chat's list of
 * linked Macs, and a question before a tool is an approval card of the chat that this device reads and signs as it does every card (client protocol,
 * rule 845), so the Gate is the one every approval goes through.
 */
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";

import type { ApprovalView, ChatSnapshot, RemoteEvent } from "@/core/chat/store";
import { isHeld } from "./data/outbox";
import type { SendAnswer, SendVia, StreamLink } from "./data/transport";
import type { DataFrame } from "./data/wire";
import type { RemoteLink } from "./live";
import type { Session } from "./model";
import type { Ask, CodeSource, Outcome } from "./source";

/** The part of the chat Remote reads and drives; the real `ChatStore` is one. */
export interface RemoteChat {
  readonly takesRemote: boolean;
  /** A session can be read from its end and upwards (client protocol, rule 844). Absent on a chat that does not say. */
  readonly takesRemoteTail?: boolean;
  /** The background tasks of a session or a run can be seen and read (client protocol, rule 844). Absent on a chat that does not say. */
  readonly takesRemoteTasks?: boolean;
  /** Words to a run may carry attachments (capability `remote_attach`). Absent on a chat that does not say. */
  readonly takesRemoteAttach?: boolean;
  /** Words to a session of the person's own, and a new session's first words, may carry attachments (capability `remote_session_attach`). Absent on a chat that does not say. */
  readonly takesRemoteSessionAttach?: boolean;
  readonly takesCodeSessionFirst?: boolean;
  readonly takesRemotePeerAllow?: boolean;
  /** A send may carry attachments with no words (capability `remote_attach_alone`). Absent on a chat that does not say. */
  readonly takesRemoteAttachAlone?: boolean;
  /** A read of a session may ask to follow it (capability `remote_follow`). Absent on a chat that does not say. */
  readonly takesRemoteFollow?: boolean;
  /** A model picked on a live session of the person's own carries it on as a new one (capability `remote_fork_live`). Absent on a chat that does not say. */
  readonly takesRemoteFork?: boolean;
  /** A running session of another program of Sylo can be moved here (capability `remote_move`). Absent on a chat that does not say. */
  readonly takesRemoteMove?: boolean;
  /** The pictures of a session's transcript can be asked for (capability `remote_transcript_pictures`). Absent on a chat that does not say. */
  readonly takesRemotePictures?: boolean;
  /** The entries of a folder can be asked for (capability `remote_folder_list`). Absent on a chat that does not say. */
  readonly takesRemoteFolderList?: boolean;
  /** The files a bare name is in a session's folders can be asked for (capability `remote_file_find`). Absent on a chat that does not say. */
  readonly takesRemoteFileFind?: boolean;
  /** A send may be asked again under its key, or only checked (capability `remote_send_once`). Absent on a chat that does not say. */
  readonly takesRemoteSendOnce?: boolean;
  /** A picked file may be handed to the computer at once for a session (capability `remote_attach_stage`). Absent on a chat that does not say. */
  readonly takesRemoteAttachStage?: boolean;
  /** Whether the ask for a computer's models travels (minor 227 or more, rule 1044). */
  readonly takesRemoteModels: boolean;
  /** The most pictures and files one Remote send holds over this connection: 8 where its welcome named `attach_eight`, else 4. Absent on a chat that does not say. */
  readonly remoteAttachLimit?: number;
  /** The connection speaks the data plane (capability `data_plane`, in the hello and the welcome). Absent on a chat that does not say. */
  readonly takesDataPlane?: boolean;
  /** Sends a data-plane JSON frame (`data_open`, `data_credit`, `data_close`); false when the connection is not open. */
  dataSend?(frame: Record<string, unknown>): boolean;
  /** The data plane's JSON frames, and its binary parts (a 12-byte header, then the bytes). */
  onData?(listener: (frame: DataFrame) => void): () => void;
  onBinary?(listener: (data: Uint8Array) => void): () => void;
  /** Whether a linked computer advertised the data plane (its `hosts` row). Absent: taken as it did. */
  hostTakesData?(hostId: string): boolean;
  /** When the connection last heard from your Sylo (ms since the epoch), pongs included. */
  readonly heardAt?: number;
  remoteSend(frame: never): boolean;
  onRemote(listener: (event: RemoteEvent) => void): () => void;
  getSnapshot(): Pick<ChatSnapshot, "hosts" | "approvals"> & {
    readonly history?: Pick<ChatSnapshot["history"], "connection">;
    /** The connection has its welcome, and the phone can reach its Sylo (`isLinkDown` absent). Absent on a chat that does not say. */
    readonly isOpen?: boolean;
    readonly isLinkDown?: true;
  };
  subscribe(listener: () => void): () => void;
  approve(cardId: string, reading: string | undefined): void;
  decline(cardId: string): void;
}

/** How long a yes waits for the card to settle before Remote stops waiting on it (the card carries on regardless). */
export const DECIDE_WAIT_MS = 45_000;

const REMOTE_FRAMES = new Set<string>([
  "remote_list",
  "remote_read",
  "remote_send",
  "remote_start",
  "remote_interrupt",
  "remote_file",
  "remote_picture",
  "remote_folder_open",
  "remote_file_find",
  "remote_move",
  "remote_models",
  "remote_setup",
  "remote_folders",
  "remote_peer_allow",
  "remote_attach_stage",
]);

/** The open question before a tool a card is, or undefined for any other card. */
export function askOf(view: ApprovalView): Ask | undefined {
  const code = view.words?.code;
  if (code === undefined) {
    return undefined;
  }
  return { cardId: view.cardId, run: code.target, request: code.request, tool: code.tool, input: code.input, expiresAt: view.expires };
}

export function createCodeLink(chat: RemoteChat): RemoteLink {
  const hosts = () =>
    chat
      .getSnapshot()
      .hosts.filter((h) => h.platform === "macos")
      .map((h) => ({
        id: h.hostId,
        label: h.label,
        online: h.state !== "offline",
        ...(h.machine === undefined ? {} : { machine: h.machine }),
        ...(h.first === true ? { first: true as const } : {}),
      }));
  const asks = (): readonly Ask[] =>
    chat
      .getSnapshot()
      .approvals.map(askOf)
      .filter((a): a is Ask => a !== undefined);
  return {
    send: (frame: ClientFrame) =>
      REMOTE_FRAMES.has(frame.type) &&
      (frame.type !== "remote_models" || chat.takesRemoteModels) &&
      (frame.type !== "remote_picture" || chat.takesRemotePictures === true) &&
      (frame.type !== "remote_folder_open" || chat.takesRemoteFolderList === true) &&
      (frame.type !== "remote_file_find" || chat.takesRemoteFileFind === true) &&
      (frame.type !== "remote_move" || chat.takesRemoteMove === true) &&
      (frame.type !== "remote_send" ||
        frame.attachments === undefined ||
        (frame.run !== undefined ? chat.takesRemoteAttach === true : chat.takesRemoteSessionAttach === true)) &&
      (frame.type !== "remote_start" || frame.attachments === undefined || chat.takesRemoteSessionAttach === true) &&
      (frame.type !== "remote_peer_allow" || chat.takesRemotePeerAllow === true) &&
      (frame.type !== "remote_attach_stage" || chat.takesRemoteAttachStage === true) &&
      (frame.type !== "remote_send" || frame.folder === undefined || chat.takesRemoteAttachStage === true) &&
      (frame.type !== "remote_start" || frame.session === undefined || chat.takesCodeSessionFirst === true) &&
      (frame.type !== "remote_send" || frame.again === undefined || chat.takesRemoteSendOnce === true) &&
      (frame.type !== "remote_send" || frame.text !== "" || chat.takesRemoteAttachAlone === true) &&
      chat.remoteSend(frame as never),
    takesTail: () => chat.takesRemoteTail === true,
    takesTasks: () => chat.takesRemoteTasks === true,
    attachMax: () => chat.remoteAttachLimit,
    takesAttach: () => chat.takesRemoteAttach === true,
    takesSessionAttach: () => chat.takesRemoteSessionAttach === true,
    takesAttachAlone: () => chat.takesRemoteAttachAlone === true,
    takesFollow: () => chat.takesRemoteFollow === true,
    takesFork: () => chat.takesRemoteFork === true,
    takesPeerAllow: () => chat.takesRemotePeerAllow === true,
    takesMove: () => chat.takesRemoteMove === true,
    takesPictures: () => chat.takesRemotePictures === true,
    takesFolderList: () => chat.takesRemoteFolderList === true,
    takesFileFind: () => chat.takesRemoteFileFind === true,
    takesSendOnce: () => chat.takesRemoteSendOnce === true,
    takesAttachStage: () => chat.takesRemoteAttachStage === true,
    welcomed: () => chat.takesRemote === true,
    onFrame: (listener) =>
      chat.onRemote((event) => {
        if (event.kind === "remote") listener(event.frame as ServerFrame);
      }),
    onNotSent: (listener) =>
      chat.onRemote((event) => {
        if (event.kind === "remote_not_sent") listener(event.requestId, event.code);
      }),
    onReconnect: (listener) => {
      let seen = chat.getSnapshot().history?.connection ?? 0;
      return chat.subscribe(() => {
        const now = chat.getSnapshot().history?.connection;
        if (now === undefined || now === seen) return;
        const first = seen === 0;
        seen = now;
        // the first welcome is the connection opening, not one coming back
        if (!first) listener();
      });
    },
    onClose: (listener) => {
      const up = () => {
        const now = chat.getSnapshot();
        return now.isOpen === undefined ? undefined : now.isOpen && now.isLinkDown !== true;
      };
      let was = up();
      return chat.subscribe(() => {
        const now = up();
        const closed = was === true && now === false;
        was = now;
        if (closed) listener();
      });
    },
    hosts,
    // The chat store shares the list it holds until the list itself changes, so a chat that streams (or any change of it that is not a host's) is told apart by
    // the reference, and costs Remote one comparison, not a rebuilt and stringified list.
    onHosts: (listener) => {
      let held = chat.getSnapshot().hosts;
      let seen = JSON.stringify(hosts());
      return chat.subscribe(() => {
        const now = chat.getSnapshot().hosts;
        if (now === held) return;
        held = now;
        const text = JSON.stringify(hosts());
        if (text === seen) return;
        seen = text;
        listener();
      });
    },
    asks,
    onAsks: (listener) => {
      let held = chat.getSnapshot().approvals;
      let seen = JSON.stringify(asks());
      return chat.subscribe(() => {
        const now = chat.getSnapshot().approvals;
        if (now === held) return;
        held = now;
        const text = JSON.stringify(asks());
        if (text === seen) return;
        seen = text;
        listener();
      });
    },
    decide: (cardId, answer) => decide(chat, cardId, answer),
  };
}

/**
 * Allow signs the card as the screen showed it (the device asks the person first, with their Face ID or passcode); Deny declines it. True once the
 * card has settled or the answer is on its way; false when this device signed nothing (the check was dismissed, none is set up) or the card is gone.
 */
function decide(chat: RemoteChat, cardId: string, answer: "allow" | "deny"): Promise<boolean> {
  const view = chat.getSnapshot().approvals.find((v) => v.cardId === cardId);
  if (view === undefined) return Promise.resolve(false);
  if (answer === "deny") {
    chat.decline(cardId);
    return Promise.resolve(true);
  }
  if (view.reading === undefined || view.words === undefined) return Promise.resolve(false);
  chat.approve(cardId, view.reading);
  return new Promise((resolve) => {
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      off();
      resolve(ok);
    };
    const check = () => {
      const now = chat.getSnapshot().approvals.find((v) => v.cardId === cardId);
      if (now === undefined) return finish(true);
      if (now.answer.kind === "unconfirmed" || now.answer.kind === "refused") finish(false);
    };
    const off = chat.subscribe(check);
    const timer = setTimeout(() => finish(true), DECIDE_WAIT_MS);
    check();
  });
}

/** The data plane over the chat connection, or undefined where the chat does not carry it (an older Sylo, or a chat that does not say). */
export function streamLinkOf(chat: RemoteChat): StreamLink | undefined {
  const { dataSend, onData, onBinary } = chat;
  if (dataSend === undefined || onData === undefined || onBinary === undefined) return undefined;
  return {
    send: (frame) => chat.takesDataPlane === true && dataSend.call(chat, frame),
    onFrame: (l) => onData.call(chat, l),
    onBinary: (l) => onBinary.call(chat, l),
    onReconnect: (listener) => {
      let seen = chat.getSnapshot().history?.connection ?? 0;
      return chat.subscribe(() => {
        const now = chat.getSnapshot().history?.connection;
        if (now === undefined || now === seen) return;
        const first = seen === 0;
        seen = now;
        if (!first) listener();
      });
    },
    takesStream: () => chat.takesDataPlane === true,
    ...(chat.heardAt === undefined ? null : { heardAt: () => chat.heardAt ?? 0 }),
    hostIds: () =>
      chat
        .getSnapshot()
        .hosts.filter((h) => h.platform === "macos")
        .map((h) => h.hostId),
    ...(chat.hostTakesData ? { hostTakesStream: (hostId: string) => chat.hostTakesData?.(hostId) !== false } : null),
  };
}

export const answerOf = (o: Outcome, again: "send" | "check" | undefined): SendAnswer => {
  // a repeat or a check the connection could not carry says nothing of the words, which an earlier try may have given: a doubt, never the refusal a first try's unsent frame is
  if (again !== undefined && !o.ok && o.code === "no_answer" && o.refused === true) return { state: "unreachable", code: "offline" };
  // the program holds a message another session sent for its own approval: nothing was delivered, and Allow is offered
  if (o.ok) return o.delivery === "held" ? { state: "refused", code: "not_allowed", detail: "held" } : { state: "written" };
  const detail = o.detail === undefined ? null : { detail: o.detail };
  // under a check, not_sent means the computer does not have the words; any other refusal before the computer was reached is not a verdict. A computer past its commit point says
  // it as a failed `not_found`, `not_sent`, which is the same word.
  if (o.code === "not_sent" || (o.code === "not_found" && o.detail === "not_sent"))
    return again === "check" ? { state: "not_written", code: "not_sent", ...detail } : { state: "unreachable", code: "not_sent", ...detail };
  // words the session holds for the person's approval were not written whichever outcome the computer gave them: Allow is offered
  if (o.code === "not_allowed" && isHeld(o.detail)) return { state: "refused", code: o.code, ...detail };
  // the edge's line to the computer was busy past its wait (a send behind the pictures it carries, a check behind a slow send): that says nothing of the words, which may be on
  // the computer already, so it is a doubt to check and never a refusal
  if (o.code === "busy") return { state: "unknown", code: o.code, ...detail };
  // the link or the edge could not take the call at all: the words wait for it and go again, whatever `refused` says of the call that never went out
  if (o.code === "offline" || o.code === "budget" || o.code === "unavailable" || o.code === "no_keys") return { state: "unreachable", code: o.code, ...detail };
  if (o.refused === true) return { state: "refused", code: o.code, ...detail };
  return { state: "unknown", code: o.code, ...detail };
};

/** `remote_send`, which stays on the tool plane: the keyed, write-once send, asked again or only checked under the same key (the requestId). */
export function sendViaOf(source: () => CodeSource | undefined, sessionOf: (hostId: string, session: string) => Session | undefined): SendVia {
  return async (key, args) => {
    const src = source();
    // a session the person just made the id of is in no list yet: the computer is reached by the id alone (the edge sends by session id)
    const session = sessionOf(key.hostId, key.session) ?? sessionById(key.hostId, key.session);
    if (!src) return { state: "unreachable" };
    try {
      return answerOf(await src.send(session, args.text, undefined, args.attached, args.key, args.again), args.again);
    } catch {
      return { state: "unreachable" };
    }
  };
}

/** A session named by its id alone, for a send that goes by the id (capability `code_session_first`). */
const sessionById = (hostId: string, session: string): Session => ({
  key: session,
  hostId,
  run: undefined,
  session,
  folder: "",
  title: "",
  state: "waiting",
  at: 0,
  harness: "claude",
});
