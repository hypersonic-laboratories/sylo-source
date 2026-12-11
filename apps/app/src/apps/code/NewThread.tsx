/**
 * A new session: the chat's own thread screen with nothing said in it yet, as Sylo RS opens one. There is no sheet and no form: the header says what this
 * is, the composer is under it with its field ready, and the chips over the field say where it will run (the computer and its folder), and on which model. The first message starts it, and the screen becomes that session's thread.
 *
 *   ┌────────────────────────────────────────┐
 *   │ (≡)   [bust] New session           (…) │   the chat's header
 *   │                                        │
 *   │       A new Claude Code session on     │
 *   │       Bison, in sylo-app.              │
 *   │                                        │
 *   │ ( ▭ Bison · sylo-app ⌄ ) ( ✦ Opus ⌄ )  │   the folder (a list of what each computer knows), the model,
 *   │                                        │   in the composer
 *   │ ( Message Claude Code             ↑ )  │
 *   └────────────────────────────────────────┘
 *
 * Nothing is made until the first message: leaving without writing leaves nothing behind. A start that is refused hands the words back to the field.
 */
import type { LegendListRef } from "@legendapp/list/react-native";
import { t } from "@lingui/core/macro";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { GUEST_FOLDER, newSessionId, useGuest } from "@/core/guest";
import type { Uploading } from "@/features/chat/attachments/staging";
import { Composer, type ComposerPort } from "@/features/chat/Composer";
import { reachLive } from "@/features/chat/live-chat";
import { UserBubble } from "@/features/chat/Messages";
import type { ChatItem } from "@/features/chat/store";
import { ThreadFrame } from "@/features/chat/ThreadFrame";
import { Transcript } from "@/features/chat/Transcript";
import type { ThreadScopeValue } from "@/features/chat/thread-scope";
import { useDeskShown } from "@/features/sidechats/deskSidebar";
import { useSideChats } from "@/features/sidechats/store";
import { useLanguageUpdates } from "@/i18n/updates";
import { useBarClaim } from "@/nav/under-bar";
import { RELEASE } from "@/release";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { Text } from "@/ui";
import type { TextInputInstance } from "@/ui/rn-refs";
import { offersAttachToNew, REMOTE_ATTACH_MAX } from "./attach";
import { Loading, StateCard } from "./Banners";
import { CodeHeader } from "./CodeHeader";
import { ModelChip, PlaceChip, Tools } from "./ComposerTools";
import { chooseFromHeader, useStarting } from "./choices";
import { useThreadChrome } from "./chrome";
import { openComputers } from "./computersPage";
import { cacheIdOf } from "./data/cache";
import { createThreadStore, draftOf } from "./data/scopeStore";
import { sendTo } from "./data/useThread";
import { foldersOn, lateOn, PICKER_MAX_AGE_MS, useFolders, useOffHosts, withUsed } from "./folders";
import { harnessOf } from "./harness";
import { ALL, useMachine } from "./machine";
import { useMarks } from "./marks";
import { distinctHosts, folderName, type Host, isHomeFolder, takesStart } from "./model";
import { startModelOf, useModelChoices } from "./models";
import { icons, Notice } from "./Parts";
import { type PickRow, PickSheet } from "./Pick";
import { readinessOf, readinessWords } from "./readiness";
import { useSetup } from "./setup";
import { useCode } from "./store";
import { updateWords } from "./thread/UpdateHost";

const openDrawer = () => useSideChats.getState().setDrawer(true);
const NEW = "new-session";

/** The new-session page holds no message of its own: the first words are the session's, drawn at its own address. */
const NO_ITEMS: ChatItem[] = [];

export function NewThread({ onStarted }: { onStarted: (session: string) => void }) {
  useLanguageUpdates();
  // the header, the words and the composer end above the bar: nothing of this page is under it, so the bar needs no live blur (nav/under-bar.ts)
  useBarClaim(false);
  const chrome = useThreadChrome();
  const sidebarShown = useDeskShown();
  const { hosts: listed, sessions, loaded, unavailable } = useCode((s) => s.snapshot);
  // a computer whose link just dropped still takes the first message (it waits on this device and goes when the link is back): it is drawn up, so the composer, its pictures
  // and the folder list stay (model.ts `takesStart`)
  const hosts = useMemo(() => listed.map((h) => (!h.online && takesStart(h, Date.now()) ? { ...h, online: true } : h)), [listed]);
  // a session waits on you: the dot on ≡ (a deleted one is gone from Remote and does not count)
  const marks = useMarks((s) => s.marks);
  const otherNeedsYou = sessions.some((x) => marks[x.key]?.deleted === undefined && (x.state === "asking" || x.state === "needs_computer"));
  const unsigned = useCode((s) => s.unsigned);
  const folderByHost = useFolders((s) => s.byHost);
  const usedBy = useFolders((s) => s.usedBy);
  const markUsed = useFolders((s) => s.use);
  const off = useOffHosts();
  const starting = useStarting();
  const guest = useGuest();
  const standing = useSetup((s) => s.standing);
  const online = useMemo(() => distinctHosts(hosts.filter((h) => h.online)), [hosts]);

  // how each computer stands (./readiness.ts): a start the computer refused as signed out counts like its own word of it
  const stateOf = (h: Host) => readinessOf(h, standing[h.id] ?? (unsigned[`${h.id}:claude`] ? "signed_out" : undefined), sessions, off.has(h.id));
  const wordsOf = (h: Host) => readinessWords(stateOf(h), h.label, Date.now());
  // the computer: the one chosen in the sidebar's picker, else the one chosen last if it is on and can take work, else the first that can, else the first that is on
  const pick = useMachine((s) => s.pick);
  const host =
    (pick === ALL ? undefined : hosts.find((h) => h.id === pick)) ??
    online.find((h) => h.id === starting.hostId && !wordsOf(h).blocks) ??
    online.find((h) => !wordsOf(h).blocks) ??
    online[0] ??
    (hosts.length === 1 ? hosts[0] : undefined);
  const hostWords = host ? wordsOf(host) : undefined;
  const hostOff = host !== undefined && off.has(host.id);
  const harness = harnessOf(host?.harnesses[0]?.id);
  // what the computer's Claude Code offers, once it has said, and the fixed models until then; a pick it does not offer is dropped
  const models = useModelChoices(harness, host?.id);
  const model = models.some((m) => m.id === starting.model) ? (starting.model ?? "") : "";
  // the chip shows the computer's own pick as the model it is; the start names that model too, so the session is on an explicit one from its first line
  const sentModel = startModelOf(models, model);

  // what a computer says it can start in; the folders of its listed sessions until it says (folders.ts)
  const known = (hostId: string) => {
    if (guest) return [{ path: GUEST_FOLDER, name: folderName(GUEST_FOLDER), kind: "project" as const }];
    const list = foldersOn(folderByHost[hostId], sessions, hostId);
    return list === undefined ? undefined : withUsed(list, usedBy[hostId]);
  };
  // the folder: the one chosen last when this computer knows it, else the folder of its newest session, else the first it lists
  const folder = useMemo(() => {
    // an off computer starts nothing: the sessions it lists are not folders it shares
    if (!host || off.has(host.id)) return undefined;
    if (guest) return GUEST_FOLDER;
    const list = known(host.id) ?? [];
    if (starting.folder !== undefined && (starting.hostId === host.id || starting.hostId === undefined)) return starting.folder;
    return list[0]?.path;
  }, [host, off, guest, starting.folder, starting.hostId, folderByHost, usedBy, sessions]);

  // every computer that is on is asked what it can start in as Remote's layout opens (useAskFolders): what it says is read here from the store
  const [hostsOpen, setHostsOpen] = useState(false);
  const [placeOpen, setPlaceOpen] = useState(false);
  const source = useCode((s) => s.source);
  const askFolders = useFolders((s) => s.load);
  const late = useMemo(() => new Set(online.filter((h) => lateOn(folderByHost[h.id])).map((h) => h.id)), [online, folderByHost]);
  // the picker opening is a reason to ask again a computer that has not said yet (folders.ts keeps what it said for a minute, and what it did not for seconds)
  useEffect(() => {
    if (!placeOpen || !source) return;
    for (const h of online) void askFolders(source, h.id, sessions, Date.now(), false, PICKER_MAX_AGE_MS);
  }, [placeOpen, source, online, sessions, askFolders]);

  const [problem, setProblem] = useState<{ words: string; signIn?: string } | undefined>();
  const draft = useMemo(() => draftOf(NEW), []);
  const field = useRef<TextInputInstance | null>(null);
  // the transcript follows its end through this handle (see RemoteThread)
  const listRef = useRef<LegendListRef>(null);
  // the field is ready the moment the screen is: the person starts typing
  useEffect(() => {
    const t = setTimeout(() => field.current?.focus(), 60);
    return () => clearTimeout(t);
  }, []);

  // the session's id is made here, once for each visit, and nothing is kept under it until the first message: leaving without writing leaves nothing behind
  const [session, setSession] = useState(newSessionId);
  // the edge's word that this page is a guest's can follow the mount: an id made before it lacks the guest mark and would be left out of the list, so it is made again (nothing is kept under it yet)
  useEffect(() => setSession(newSessionId()), [guest]);
  // the first message is a message of the thread this page is in front of: it goes in as any other does (`sendTo`), the thread's target says where it runs, and the page opens
  // at `/code/<id>` at once, where the same outbox is read
  const go = useCallback(
    (words: string, _typed?: string, attachments?: readonly AttachmentRef[], uploading?: Uploading) => {
      // no computer to start on, or one that cannot yet (its card says why): the field is never closed, and the words stay in it
      if (!host || hostWords?.blocks === true) {
        draft.set(words);
        return;
      }
      const typed = folder === undefined ? "" : folder;
      if (!isHomeFolder(typed)) {
        // no folder yet: the words wait in the field while the person picks one
        draft.set(words);
        setPlaceOpen(true);
        return;
      }
      // a computer that does not list the session-first start is an older Sylo: nothing is made, and the person is told to update it
      if (host.first !== true) {
        draft.set(words);
        setProblem({ words: updateWords(host.label) });
        return;
      }
      setProblem(undefined);
      starting.set({ hostId: host.id, folder: typed, model });
      markUsed(host.id, typed);
      draft.set("");
      sendTo(
        cacheIdOf({ hostId: host.id, session }),
        { hostId: host.id, session, start: { hostId: host.id, folder: typed, ...(sentModel === "" ? {} : { model: sentModel }) } },
        words,
        attachments !== undefined && attachments.length > 0 ? attachments.map((each) => each.id) : undefined,
        uploading,
      );
      setSession(newSessionId());
      onStarted(session);
    },
    [host, hostWords?.blocks, folder, model, sentModel, starting, markUsed, draft, onStarted, session],
  );

  const [store] = useState(() => createThreadStore([]));
  // the start is out on the app's one connection and its answer, or its end, clears the bubble: Retry has nothing to send again (the words go back to the field if the
  // start fails), and Try now asks that connection to be reached now, as it does under any message on its way
  const scope = useMemo<ThreadScopeValue>(
    () => ({ store, trusted: false, draft, resend: () => reachLive(), can: { hold: false, report: false, remove: false } }),
    [store, draft],
  );

  // closing a list hands the keyboard back to the field, so the person goes on typing
  const refocus = useCallback(() => setTimeout(() => field.current?.focus(), 60), []);
  const tools = (
    <Tools>
      <PlaceChip
        hosts={online}
        hostId={host?.id}
        folder={folder}
        folders={known}
        off={off}
        late={late}
        onRetry={(hostId) => {
          if (source) void askFolders(source, hostId, sessions, Date.now(), true);
        }}
        open={placeOpen}
        onOpenChange={(open) => {
          // the list is what the person is looking at: the keyboard goes down, and comes back when it closes (onClosed)
          if (open) field.current?.blur();
          setPlaceOpen(open);
        }}
        onPick={(hostId, path) => {
          starting.set({ hostId, folder: path });
          markUsed(hostId, path);
        }}
        onClosed={refocus}
        fixed={guest}
      />
      <ModelChip harness={harness} choices={models} value={model} onPick={(m) => starting.set({ model: m })} onClosed={refocus} />
    </Tools>
  );
  // the first words take pictures and files as the main composer's do, wherever the connection and the computer's program can carry them
  const attach = offersAttachToNew(harness.id, source) && host !== undefined && hostWords?.blocks !== true && folder !== undefined && isHomeFolder(folder);
  // the most the first words carry: what the connection takes, and 4 for a computer whose Sylo predates `code_attach_eight` (learned from its refusal)
  const attachLimit = source?.attachMax?.(host?.id) ?? REMOTE_ATTACH_MAX;
  const port = useMemo<ComposerPort>(
    () => ({
      send: go,
      stop: () => {},
      canStop: false,
      tools,
      ...(attach
        ? { attach: true, attachMax: attachLimit, ...(source?.putAttachment ? { attachPut: source.putAttachment } : {}) }
        : { attachOff: t`Pictures and files need Claude Code, a computer and a folder on it` }),
    }),
    [go, host, host?.id, hostOff, folder, model, models, placeOpen, folderByHost, sessions, off, online.length, attach, source, attachLimit],
  );

  const name = sentenceCase(useAgentName());
  const firstHost = hosts[0]?.label ?? "";
  const trouble = (() => {
    if (unavailable)
      return (
        <Notice icon={icons.plug} title={t`Code can’t be reached`} line={t`${name} couldn’t be reached just now. Code comes back by itself when it can.`} />
      );
    if (!loaded) return <Loading />;
    if (hosts.length === 0) {
      return (
        <Notice
          icon={icons.computer}
          title={t`Link a computer to start`}
          line={t`Code works with Claude Code on your computer: start a session from here, or pick up one you started there.`}
          action={t`Set up your computer`}
          onAction={() => openComputers()}
        />
      );
    }
    if (host && hostWords?.blocks) return <StateCard host={host} readiness={stateOf(host)} />;
    if (online.length === 0)
      return (
        <Notice icon={icons.computer} title={hosts[0] ? t`${firstHost} is idle` : t`Your computer is idle`} line={t`You can start a session when it’s back.`} />
      );
    return undefined;
  })();
  // the empty state is one column in flow, never laid over the heading: the heading, a refusal and however many banners there are, in the room the
  // composer leaves, centred when they fit and scrolling when they do not (a short window, a keyboard, large text, several computers to set up)
  const harnessLabel = harness.label;
  const folderWords = folder ? folderName(folder) : "";
  const hostLabel = host?.label ?? "";
  const hostStatus = hostWords?.status ?? "";
  const signIn = problem?.signIn ?? "";
  const hint = host ? (
    <ScrollView
      style={styles.fill}
      contentContainerStyle={styles.intro}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
      testID="new-session-intro"
    >
      <View style={styles.hint}>
        <Text variant="headline" align="center" accessibilityRole="header">
          {t`A new ${harnessLabel} session`}
        </Text>
        <Text variant="subheadline" color="secondary" align="center">
          {folder
            ? t`On ${hostLabel}, in ${folderWords}. Your first message starts it.`
            : t`On ${hostLabel}. Choose a folder below, then write your first message.`}
        </Text>
      </View>
      {host && hostWords && !hostWords.blocks && hostWords.title ? (
        <View style={styles.banners}>
          <Notice icon={hostWords.icon} tone={hostWords.tone === "attention" ? "warn" : "plain"} title={hostWords.title} line={hostWords.line} />
        </View>
      ) : null}
      {problem ? (
        <View style={styles.problem} accessibilityLiveRegion="polite">
          <Text variant="footnote" color="danger" align="center">
            {problem.words}
          </Text>
          {problem.signIn ? (
            <Text variant="footnote" color="secondary" align="center">
              {t`On that computer, open Terminal and run ${signIn}, then try again.`}
            </Text>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
  ) : undefined;

  return (
    <View style={styles.fill}>
      <ThreadFrame value={scope}>
        <Transcript
          items={NO_ITEMS}
          listRef={listRef}
          renderItem={(item) => <View>{item.kind === "user" ? <UserBubble item={item} thumbs /> : null}</View>}
          // the header carries the avatar and the pills here, so the intro always starts under it (a short window with the keyboard open must not slide it under them)
          topInset={chrome.headerH}
          bottomInset={chrome.bottomInset}
          listKey={NEW}
          live={false}
          composer={
            <Composer
              name={harness.label}
              working={false}
              inputRef={field}
              placeholder={host ? (hostWords?.blocks ? t`${hostLabel}: ${hostStatus}` : t`Message ${harnessLabel}`) : t`Link a computer to start`}
              port={port}
            />
          }
          backdrop={chrome.backdrop}
          empty={trouble ?? hint}
        />
      </ThreadFrame>
      <CodeHeader
        name={t`New session`}
        // the computer it starts on under the name; with more than one on, a tap on the name is where another is chosen
        line={host ? t`${harnessLabel} on ${hostLabel}` : harness.label}
        veil={false}
        onMenu={RELEASE.chat.sideChats && !sidebarShown ? openDrawer : undefined}
        menuNeedsYou={otherNeedsYou}
        {...(host && online.length > 1 ? { onPill: () => setHostsOpen(true), pillHint: t`Choose the computer it runs on` } : {})}
        onLayout={chrome.onHeaderLayout}
      />
      {hostsOpen ? (
        <ComputerSheet
          hosts={online}
          hostId={host?.id}
          off={off}
          onPick={(id) => {
            // a folder is one computer's: choosing another computer leaves the folder behind
            starting.set(chooseFromHeader(starting, host?.id, id));
          }}
          onClose={() => {
            setHostsOpen(false);
            refocus();
          }}
        />
      ) : null}
    </View>
  );
}

/** The choice of computer, from the header: one row for each that is on, with Remote's state under the name of one that has it off. */
function ComputerSheet({
  hosts,
  hostId,
  off,
  onPick,
  onClose,
}: {
  hosts: readonly Host[];
  hostId: string | undefined;
  off: ReadonlySet<string>;
  onPick: (hostId: string) => void;
  onClose: () => void;
}) {
  useLanguageUpdates();
  const rows: PickRow[] = hosts.map((h) => ({ id: h.id, label: h.label, line: off.has(h.id) ? t`Code is off` : undefined, on: h.id === hostId }));
  return <PickSheet title={t`Start on`} sections={[{ key: "computers", rows }]} onPick={(id) => onPick(id)} onClose={onClose} />;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // flexGrow centres what fits; what does not fit starts at the top and scrolls
  intro: { flexGrow: 1, justifyContent: "center", paddingVertical: 8 },
  hint: { gap: 6, paddingHorizontal: 32, alignItems: "center" },
  problem: { gap: 2, paddingHorizontal: 24, paddingTop: 12 },
  banners: { paddingBottom: 6 },
});
