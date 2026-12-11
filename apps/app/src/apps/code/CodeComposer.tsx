/**
 * What sits over and in a session's composer: the notes (a read that cannot go on, a question only the computer can answer, a word that was refused)
 * and the chat's own composer with its port. Moved out of the thread (./RemoteThread.tsx)
 * so the thread is the transcript and this is the composer; nothing here draws a message.
 *
 * The model is not here: they are the header's circle (./SessionSettings.tsx). Whether a read that cannot go on says so
 * is the store's to decide: it sets `refusal` only for a refusal that lasts, or a miss that has repeated, and the note shows whenever it is set.
 */
import { t } from "@lingui/core/macro";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import type { Uploading } from "@/features/chat/attachments/staging";
import { useStaged } from "@/features/chat/attachments/state";
import { Composer, type ComposerPort } from "@/features/chat/Composer";
import { useLanguageUpdates } from "@/i18n/updates";
import { usePageSteps } from "@/nav/PageSteps";
import { Text } from "@/ui";
import type { TextInputInstance } from "@/ui/rn-refs";
import { attachWhy, offersAttach, REMOTE_ATTACH_MAX } from "./attach";
import { CodePlus } from "./CodePlus";
import { nameOfModel } from "./ComposerTools";
import { moveHere, useMoves } from "./data/moves";
import { StagedAtPick } from "./data/stageAtPick";
import { endedNoteShows, endedNoteWords, sessionAct } from "./existing";
import { useOffHosts } from "./folders";
import { forkModelWords } from "./harness";
import { LiveCard } from "./LiveCard";
import { type CodeState, canResume, continueFailedWords, deliverNote, readRefusalWords, refusalWords, type Session } from "./model";
import { useMoveSheet } from "./moveSheet";
import { awayOf, awayWords } from "./presence";
import { codePreviewDeps } from "./preview";
import { liveElsewhereWords, liveOf, moveWords, readinessOf, readinessWords } from "./readiness";
import { useSessionSettings } from "./SessionSettings";
import { waitsOf } from "./send-row";
import { useSetup } from "./setup";
import { claudeCommands } from "./slash-commands";
import { listNames, useCode } from "./store";
import { isRunning } from "./tasks";

/** A quiet line in the thread: a turn you ended, a tool the program could not use, a session that was ended. */
export function NoteLine({ text, tone = "plain" }: { text: string; tone?: "plain" | "danger" }) {
  return (
    <View style={styles.note}>
      <Text variant="footnote" color={tone === "danger" ? "danger" : "tertiary"} align="center">
        {text}
      </Text>
    </View>
  );
}

/**
 * A wide window's word that the computer is away, as a card over the composer: the state in a line with its glyph, and under a hairline what happens now (its
 * sessions are kept, what is sent waits). A phone says the same in a quiet line (`NoteLine`).
 *
 *   ┌ ⊘  MacBook is offline ───────────────────────────┐
 *   │ When it’s on and connected again, its sessions … │
 *   └──────────────────────────────────────────────────┘
 */
export function AwayCard({ title, line, icon }: { title: string; line: string; icon: SymbolViewProps["name"] }) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      testID="code-away-card"
      style={[styles.away, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}
    >
      <View style={[styles.awayHead, { borderBottomColor: colors.border.subtle }]}>
        <SymbolView name={icon} size={16} tintColor={colors.text.secondary} />
        <Text variant="subheadline" style={styles.awayTitle}>
          {title}
        </Text>
      </View>
      <Text variant="footnote" color="secondary" style={styles.awayLine}>
        {line}
      </Text>
    </View>
  );
}

export const CodeComposer = memo(function CodeComposer({
  sessionKey,
  session,
  hostName,
  state,
  canStop,
  field,
  toLatest,
  onOpen,
  plane,
}: {
  sessionKey: string;
  session: Session;
  hostName: string;
  state: CodeState;
  canStop: boolean;
  field: { current: TextInputInstance | null };
  /** Takes the list to its newest row: a send is on screen the moment it is made. */
  toLatest: () => void;
  /** Words to an ended session carried it on as a run of its own: the thread moves there. */
  onOpen: (key: string) => void;
  /** The new thread's own send, stop and state (data/useThread.ts); absent on the old path, which reads them from the store. */
  plane?: {
    send: (words: string, attached?: readonly string[], uploading?: Uploading) => void;
    stop: () => void;
    refusal: { code: string; detail?: string | undefined } | undefined;
    loaded: boolean;
    retrying: boolean;
    /** Background tasks of the session that run now: what a move would end. */
    tasksRunning: number;
    /** The computer needs an update before it takes a send by session id: Send holds the words and the staged files in the composer. */
    holds?: boolean;
  };
}) {
  useLanguageUpdates();
  const source = useCode((s) => s.source);
  // the most one send carries here: what the connection takes, and 4 for a computer whose Sylo predates `code_attach_eight` (learned from its refusal)
  const attachMax = useCode((s) => s.source?.attachMax?.(session.hostId) ?? REMOTE_ATTACH_MAX);
  // what the connection's welcome says of pictures and files, read from the store so the "+" follows it when it arrives or the link drops and returns
  const takesNow = useCode((s) => (session.run !== undefined ? s.source?.takesAttachments?.() : s.source?.takesSessionAttachments?.()) === true);
  const send = useCode((s) => s.send);
  const interrupt = useCode((s) => s.interrupt);
  const storeRefusal = useCode((s) => s.threads[sessionKey]?.refusal);
  const storeLoaded = useCode((s) => s.threads[sessionKey]?.loaded ?? false);
  const refusal = plane ? plane.refusal : storeRefusal;
  const loaded = plane ? plane.loaded : storeLoaded;
  // a refused send is the row's to tell on the new thread (it carries the reason and Retry)
  const storeProblem = useCode((s) => (plane ? undefined : s.threads[sessionKey]?.problem));
  // the computer's refusal of a move is the one problem the new thread tells here
  const moveProblem = useMoves((s) => s.problem[sessionKey]);
  const problem = plane ? moveProblem : storeProblem;
  // its computer is off or not answering: the thread, the composer and a row that waits stay, and this says why
  const away = useCode((s) => awayOf(s.snapshot.hosts.find((h) => h.id === session.hostId)));
  // a row that waits as Not sent already offers Retry: an offline refusal under it would say the same again
  const storeRetrying = useCode((s) => (s.threads[sessionKey]?.sent ?? []).some((m) => m.state.kind === "not_sent"));
  const retrying = plane ? plane.retrying : storeRetrying;
  // words the owner of a session another program runs queued or holds: a row stays until the words show in the session, so the note is true as long as it is there
  const ownerWait = useCode((s) => {
    if (session.deliver !== true) return undefined;
    for (const m of [...(s.threads[sessionKey]?.sent ?? [])].reverse()) if (m.state.kind === "delivered" && m.state.owner !== undefined) return m.state.owner;
    return undefined;
  });

  // the model is the header's (./SessionSettings.tsx); what is read here is the note that a model picked for a session started at the computer
  // carries it on as a new one, from the same derivation
  const { settings, models, program } = useSessionSettings(sessionKey, session);
  // a session another program on the computer is writing is read-only here until that run ends, and then carries on here from where it left off, with no tap
  const was = useCode((s) => s.elsewhere[session.key]);
  const listAnswered = useCode((s) => listNames(s.snapshot, session));
  const live = liveOf(session, was, listAnswered);
  const endedThere = live?.ended === true;
  // a session another program of Sylo runs may be moved here, where the connection can: the press opens the sheet that says what still runs there
  const caps = { moves: source?.takesMove?.() === true };
  const moves = sessionAct(session, caps) === "move";
  const liveWords = live ? liveElsewhereWords(live, hostName, moves) : undefined;
  const tasksOfThread = useCode((s) => s.threads[sessionKey]?.tasks);
  const tasksThere = plane ? plane.tasksRunning : (tasksOfThread ?? []).filter(isRunning).length;
  const moveQueued = useMoves((s) => s.queued[sessionKey] === true);
  const moveOpen = useMoveSheet((s) => s.open === sessionKey);
  const moveTo = useCallback(
    async (mode: "now" | "when_idle" | "cancel") => {
      const outcome = await moveHere(session, mode);
      useMoveSheet.getState().hide();
      if (mode === "now" && outcome?.ok && outcome.runId !== undefined) onOpen(outcome.runId);
    },
    [sessionKey, session, onOpen],
  );
  // a file picked for a session is handed to its computer at once (when the connection says it takes that), so the send finds it there
  const staged = useStaged();
  const stagedAt = useRef<StagedAtPick | undefined>(undefined);
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  if (stagedAt.current === undefined) {
    // the session a drop names is the one it was staged for, which may no longer be the one on screen
    const named = (at: { host: string; session: string }): Session => ({ ...sessionRef.current, hostId: at.host, key: at.session, session: at.session });
    stagedAt.current = new StagedAtPick({
      stage: (at, attach) => void sourceRef.current?.stageAttachment?.(named(at), attach),
      drop: (at, attach) => void sourceRef.current?.stageAttachment?.(named(at), attach, true),
    });
  }
  const stages = plane !== undefined && session.session !== undefined && source?.stageAttachment !== undefined && source.takesAttachStage?.() === true;
  const stagesRef = useRef(stages);
  stagesRef.current = stages;
  const readyIds = staged.chips.flatMap((c) => (c.phase === "ready" && c.ref !== undefined ? [c.ref.id] : []));
  const readyKey = readyIds.join(" ");
  useEffect(() => {
    stagedAt.current?.sync(readyIds, stages && session.session !== undefined ? { host: session.hostId, session: session.session } : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyKey, stages, session.hostId, session.session]);
  useEffect(() => () => stagedAt.current?.release(), []);
  const text = useCallback(
    (words: string, _typed: string, attachments?: readonly AttachmentRef[], uploading?: Uploading) => {
      stagedAt.current?.spend(attachments?.map((a) => a.id) ?? []);
      // a picture that comes up after the tap is handed to the computer for the session the send names, as the ones up at the tap were
      if (uploading !== undefined && stagesRef.current && sessionRef.current.session !== undefined) {
        const at = { host: sessionRef.current.hostId, session: sessionRef.current.session };
        uploading.onUp((ref) => stagedAt.current?.late(at, ref.id));
      }
      void (async () => {
        // for the session they were written in: a send that waited for its pictures may finish after another session was opened
        toLatest();
        if (plane)
          return plane.send(
            words,
            attachments?.map((a) => a.id),
            uploading,
          );
        // it stopped where it ran and goes on here as itself: the card has said so, and gives way to the words
        if (endedThere) useCode.getState().carryOn(sessionKey);
        const outcome = await send(words, attachments, sessionKey);
        // carried on as a run of its own: the thread is that run's from here
        if (outcome?.ok && outcome.runId !== undefined) onOpen(outcome.runId);
      })();
    },
    [send, onOpen, sessionKey, toLatest, plane, endedThere],
  );
  // judged on the state shown (the stream's, which the thread draws), not the list row's: the two can differ for a moment, and the field must follow what is shown
  const resumes = canResume({ ...session, state });

  // a session its owner takes words for stays writable under the Move card: the words go through the owner meanwhile
  const readOnly = live !== undefined && !live.ended && session.deliver !== true;
  const port = useMemo<ComposerPort>(() => {
    // the field is never disabled: words go to the outbox, which sends them or says why not (a refusal row); a session that cannot take words offers no pictures or files
    const closed = (state === "ended" && !resumes && session.deliver === undefined) || readOnly;
    // pictures and files go to a run or a session of Claude Code, and only where the connection says it takes them (or the scripted host, which does): never a "+" that cannot work
    const attach = offersAttach(session, source, closed);
    // a wide window's own "+" (./CodePlus.web.tsx): files where the session takes them, a folder of the session's, and Claude Code's slash commands
    const folders = () =>
      codePreviewDeps.listing(session, session.folder).then((got) => {
        if (!got.ok) throw new Error(got.code);
        return got.entries.filter((entry) => entry.kind === "folder").map((entry) => entry.name);
      });
    const commands = session.harness === "claude" ? claudeCommands() : [];
    const why = attach ? undefined : attachWhy(session, source, closed);
    return {
      send: text,
      ...(Platform.OS === "web" && !closed
        ? { lead: (route: Parameters<NonNullable<ComposerPort["lead"]>>[0]) => <CodePlus route={route} folders={folders} commands={commands} field={field} /> }
        : {}),
      ...(plane?.holds === true ? { holds: true } : {}),
      stop: () => (plane ? plane.stop() : void interrupt()),
      canStop,
      ...(attach
        ? {
            attach: true,
            attachMax,
            ...(source?.putAttachment ? { attachPut: source.putAttachment } : {}),
            // a picture alone is sent where the connection says so and this session takes pictures at all (a new session never does: its first words need words)
            ...(source?.takesAttachmentsAlone?.() === true ? { attachAlone: true } : {}),
          }
        : { attachOff: why ?? "" }),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, interrupt, plane, canStop, state, resumes, readOnly, session, source, attachMax, field, takesNow]);

  const unread = refusal !== undefined && !loaded;
  const refusedWords = refusal === undefined ? undefined : readRefusalWords(refusal.code, refusal.detail, hostName);
  // the idle note is the away line's news told a second time: the away line names the computer and says it is off
  const idleNote = refusal?.code === "offline" && away !== undefined ? undefined : refusedWords;
  // the row is the one place a refusal of words is told: a "Not sent." row carries the reason and the Retry, so the same refusal is not said again under the composer
  // ...except a refusal the row does not say: "Not sent" carries no reason, so a refusal that waiting would not mend (a session another program runs, a folder that is
  // gone) is always said here, and never leaves the person with a Retry and no word of why
  const problemWords = retrying && problem !== undefined && waitsOf(problem.code, session.hostId) !== undefined ? undefined : problem;
  const finishedRun = state === "ended" && !resumes && session.deliver === undefined;
  // what a refusal may say besides its code: where the session is running, and, for one with no reason, how the computer stands
  const host = useCode((s) => s.snapshot.hosts.find((h) => h.id === session.hostId));
  // a wide window says the computer is away in a card over the composer, offline included (a phone's thread says offline at its top)
  const wide = usePageSteps();
  const standing = useSetup((s) => s.standing[session.hostId]);
  const off = useOffHosts();
  const stateWords =
    host === undefined || problemWords?.code !== "needs_permission" || problemWords.detail !== undefined
      ? undefined
      : readinessWords(readinessOf(host, standing, [], off.has(host.id)), hostName, Date.now()).title;
  const refusalContext = {
    elsewhere: session.elsewhere ?? (live ? { program: live.program } : undefined),
    deliver: session.deliver === true,
    state: stateWords || undefined,
  };
  const programLabel = program.label;
  const endedNote = endedNoteShows({ ...session, state }, live !== undefined) ? endedNoteWords() : undefined;
  // another program owns it and takes the words itself: it may hold them for the person's say-so there
  const deliverWords = ownerWait === undefined ? undefined : deliverNote(ownerWait, session.elsewhere?.program, hostName);
  const placeholder = readOnly
    ? t`Read only while it runs there`
    : finishedRun
      ? t`This session has finished`
      : resumes
        ? t`Continue this session`
        : t`Message ${programLabel}`;
  return (
    <>
      {refusal !== undefined && !unread && idleNote ? <NoteLine text={idleNote.note} /> : null}
      {state === "needs_computer" ? (
        <NoteLine text={t`This one is waiting on a question only your computer can answer. Open Claude Code there to answer it.`} />
      ) : null}
      {settings.forks === true && settings.nextModel !== undefined ? (
        <NoteLine text={forkModelWords(nameOfModel(program, models, settings.nextModel), hostName)} />
      ) : null}
      {away !== undefined && !problem && wide ? (
        <AwayCard {...awayCardWords(away, hostName, host?.asleep === true)} />
      ) : away !== undefined && away !== "offline" && !problem ? (
        <NoteLine text={awayWords(away, hostName, host?.asleep === true)} />
      ) : null}
      {problemWords ? (
        <NoteLine
          tone="danger"
          text={
            problemWords.continued === true
              ? continueFailedWords(problemWords.code, problemWords.detail, hostName, program.label, refusalContext)
              : refusalWords(problemWords.code, problemWords.detail, hostName, program.label, refusalContext)
          }
        />
      ) : null}
      {deliverWords ? <NoteLine text={deliverWords} /> : null}
      {liveWords ? (
        <LiveCard
          title={liveWords.title}
          line={liveWords.line}
          action={liveWords.action}
          or={liveWords.or}
          sheet={
            liveWords.moves && (moveOpen || moveQueued)
              ? {
                  words: moveWords(tasksThere, moveQueued),
                  queued: moveQueued,
                  onNow: () => void moveTo("now"),
                  onLater: () => void moveTo("when_idle"),
                  onCancel: () => void moveTo("cancel"),
                }
              : undefined
          }
          onAction={() => {
            if (liveWords.moves) useMoveSheet.getState().show(sessionKey);
          }}
        />
      ) : null}
      {endedNote ? <NoteLine text={endedNote} /> : null}
      <Composer name={program.label} working={canStop} inputRef={field} placeholder={placeholder} port={port} />
    </>
  );
});

/** The card's words: the computer's state as the picker names it (./readiness.ts), and what that means for this session. */
function awayCardWords(why: "offline" | "no_answer", computer: string, asleep: boolean): { title: string; line: string; icon: SymbolViewProps["name"] } {
  const words = readinessWords(why === "no_answer" ? { kind: "no_answer" } : { kind: asleep ? "asleep" : "offline", since: undefined }, computer, Date.now());
  return { title: words.title, line: t`This session reconnects when it’s back. What you send waits and goes then.`, icon: words.icon };
}

const styles = StyleSheet.create({
  note: { paddingHorizontal: 24, paddingVertical: 2 },
  away: { marginBottom: 8, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden", width: "100%", alignSelf: "flex-start" },
  awayHead: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  awayTitle: { fontWeight: "500" },
  awayLine: { paddingHorizontal: 14, paddingVertical: 10 },
});
