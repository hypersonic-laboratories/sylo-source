/**
 * Remote's sessions in the app's sidebar, as Sylo RS lists them: one row a session with a mark that says how it stands, the title, and under it where it
 * runs (the computer and the folder) and how long ago, the ones waiting on you first, then newest, and held still (./steady.ts). It sits in the sidebar in place of the side chats while Remote is
 * open (nav/app-sidebar.ts), so on a wide window it is always beside the thread and on a phone it is the drawer the thread's ≡ opens. There is no list
 * screen of Remote's own, and no button that leaves the app.
 *
 *   SESSIONS
 *   ●  Fix the sync bug in the…     2m     amber: it asks before it goes on
 *      Needs you · Bison · sylo-cloud
 *   ◌  Add a dark mode toggle…      now    working
 *      Working · Bison · sylo-app
 *   ✓  Refactor the usage windows   1h     done
 *      Done · MacBook Pro · notes
 *   ▤  Archived                      2     unfolds the put-away sessions here ("Nothing archived" when none)
 *   ▤  Archive this session               the one on show; not offered while it waits on you
 *
 * The sidebar is Remote's alone while it is on show (nav/app-sidebar.ts `ownList`): no apps list, only the Sylo name and the main chat row above and the
 * footer below (whose gear opens Remote's settings, nav/app-sidebar.ts `settings`). A session shows the name the person gave it (./marks.ts) else the computer's title.
 *
 * A row is put away from its menu, the main chat list's way (press and hold, a right-click or its ⋯; ./SessionRow.tsx), by a swipe on the phone, and by an action
 * for VoiceOver and TalkBack; there is no button on hover. It leaves for the archive with a
 * few seconds to take it back (ArchiveUndo.tsx). A session that waits on you is never put away from here (marks.ts `partition`).
 */

import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useMemo, useRef, useState } from "react";
import { Modal, StyleSheet, TextInput, View } from "react-native";
import { radius, typeScale, useTheme } from "@/design";
import { useDeskShown } from "@/features/sidechats/deskSidebar";
import type { RowFrame } from "@/features/sidechats/menu-place";
import { ChatRow } from "@/features/sidechats/parts";
import { WINDOW_FROM, WindowedRows } from "@/features/sidechats/scroll-window";
import { useSideChats } from "@/features/sidechats/store";
import { Dialog, ThreadMenu } from "@/features/sidechats/ThreadMenu";
import { clockNow } from "@/features/things/time";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, SwipeGroup, Text } from "@/ui";
import type { TextInputInstance } from "@/ui/rn-refs";
import { Loading } from "./Banners";
import { CodeRow, ProjectRow } from "./CodeRow";
import { CS_ICON, DragRow, DropZone, Empty, GroupHead, type MenuItem, MenuTool, Tool, Tools } from "./CodeSidebarParts";
import { byOwnOrder, codeSidebar, placeOf, SECTION_NAME_MAX, useCodeSidebar } from "./code-sidebar";
import { openComputers } from "./computersPage";
import { cachedThread, cacheIdOf } from "./data/cache";
import { sessionList, useSessionListWhile, useSessions } from "./data/sessions";
import { getTransport, streamPathFor, type Transport } from "./data/transport";
import { watchOf } from "./data/watch";
import { useOffHosts } from "./folders";
import { harnessOf } from "./harness";
import { useRemoteJournalSync } from "./journalSwitch";
import { MachinePicker } from "./MachinePicker";
import { inMachine, machinesOf, showsPicker, useMachine } from "./machine";
import { NAME_MAX, nameOf, partition, renameSession, useMarks } from "./marks";
import { deleteWords } from "./menuItems";
import { folded, folderName, type Host, inOrder, needsYou, readUpTo, type Session } from "./model";
import { icons } from "./Parts";
import { readAtOf, useReadState } from "./readState";
import { SessionRow } from "./SessionRow";
import { useSetup } from "./setup";
import { useCodeUi } from "./shown";
import { useSteady } from "./steady";
import { setListSeen, useCode } from "./store";
import { useClock } from "./useClock";

/** Put a session on screen and the sidebar away. */
export function openSession(key: string): void {
  useSideChats.getState().setDrawer(false);
  // on the data plane a thread is open already: the next one is a state change of the sessions store (the address follows it), not a route that mounts the screen again
  const picked = sessionList().find((s) => s.key === key);
  const hostId = picked?.hostId;
  const transport = getTransport();
  if (useCodeUi.getState().shown !== undefined && transport !== undefined && streamPathFor(hostId)) {
    useSessions.getState().open(key);
    warmStream(transport, picked);
    return;
  }
  warmStream(streamPathFor(hostId) ? transport : undefined, picked);
  router.replace({ pathname: "/code/[id]", params: { id: key } });
}

/** The tap starts the session's read on the connection now, under the render of its thread, which then joins it (data/transport.ts `warm`), from the cursor the device kept. */
function warmStream(transport: Transport | undefined, picked: Session | undefined): void {
  if (!transport || !picked) return;
  const key = watchOf(picked);
  if (key) transport.warm(key, cachedThread(cacheIdOf(key))?.cursor);
}

/** A new session's screen: nothing is made until its first message. */
export function openNewSession(): void {
  useSideChats.getState().setDrawer(false);
  router.replace("/code/new");
}

/** The sidebar closes this long after Remote's settings open over it, once the page has covered it (ms), as it does for the app's Settings. */
const SETTINGS_CLOSE_MS = 400;

/** Remote's settings page; the phone's sidebar goes under it. */
export function openRemoteSettings(): void {
  router.push("/code/settings");
  setTimeout(() => useSideChats.getState().setDrawer(false), SETTINGS_CLOSE_MS);
}

/**
 * A session leaves the list, put away or deleted. If it is the one on show, the next one opens (the newest that is listed, the ones waiting on you first),
 * else a new session: the screen is never left on a session that is gone. Archive offers Undo (./ArchiveUndo.tsx); a delete has none.
 */
export function leaveSession(session: Session, how: "archive" | "remove"): void {
  if (how === "archive") useMarks.getState().archive(session);
  else useMarks.getState().remove(session.key);
  if (useCodeUi.getState().shown !== session.key) return;
  const next = partition(inOrder(folded(sessionList()))).listed.find((s) => s.key !== session.key);
  if (next) router.replace({ pathname: "/code/[id]", params: { id: next.key } });
  else router.replace("/code/new");
}

export function CodeSidebarSection() {
  useLanguageUpdates();
  useRemoteJournalSync();
  const { colors } = useTheme();
  const hosts = useCode((s) => s.snapshot.hosts);
  // the ages are read again only while the sidebar is open (the phone's drawer) or docked (the desktop window's), and the app is in front
  const open = useSideChats((s) => s.drawer);
  const docked = useDeskShown();
  // a shut drawer keeps the list it drew: a working session moves its time with every line, and each one drew every row here behind the thread
  const sessions = useSessionListWhile(open || docked);
  const loaded = useCode((s) => s.snapshot.loaded);
  const unavailable = useCode((s) => s.snapshot.unavailable);
  const read = useReadState((s) => s.read);
  const baseline = useReadState((s) => s.baseline);
  const shown = useCodeUi((s) => s.shown);
  const marks = useMarks((s) => s.marks);
  const now = useClock(open || docked, 30_000, clockNow);
  // the list is asked every few seconds while it is on screen, and at once when it comes on screen (./store.ts), so a session started elsewhere shows by itself
  useEffect(() => {
    setListSeen(open || docked);
    return () => setListSeen(false);
  }, [open, docked]);
  // the order on screen holds still (./steady.ts): a session's time moves as it works, and a row that slid away between the look and the click opened another session
  const pick = useMachine((s) => s.pick);
  const standing = useSetup((s) => s.standing);
  const off = useOffHosts();
  const machines = useMemo(() => machinesOf(hosts, folded(sessions), standing, off), [hosts, sessions, standing, off]);
  const sorted = useMemo(() => {
    const parts = partition(inOrder(folded(sessions)), marks);
    return { listed: inMachine(parts.listed, pick, hosts), archived: inMachine(parts.archived, pick, hosts) };
  }, [sessions, marks, pick, hosts]);
  const { archived } = sorted;
  const { list: listed, on: touch } = useSteady(sorted.listed);
  const hostOf = (id: string): Host | undefined => hosts.find((h) => h.id === id);
  // the session whose menu is open: the row was held, and its menu lifts it in place (features/sidechats/ThreadMenu.tsx, as a side chat's)
  const [menu, setMenu] = useState<{ key: string; away: boolean; row: RowFrame } | null>(null);
  const menuSession = menu ? [...listed, ...archived].find((s) => s.key === menu.key) : undefined;

  // the one-line row's menu on a wide window (./CodeRow.web.tsx): Pin, Rename, Move to section, Archive, Delete, each with its letter
  const keep = useCodeSidebar();
  const [rowMenuOpen, setRowMenuOpen] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const rowMenu = (session: Session, away: boolean): MenuItem[] => {
    const pinned = keep.pinned.includes(session.key);
    const inSection = keep.sections.find((x) => x.keys.includes(session.key));
    if (away) {
      return [
        { key: "unarchive", label: t`Unarchive`, letter: "A", run: () => useMarks.getState().unarchive(session.key) },
        { key: "delete", label: t`Delete`, letter: "D", danger: true, apart: true, run: () => setAsk({ kind: "delete", key: session.key }) },
      ];
    }
    return [
      { key: "pin", label: pinned ? t`Unpin` : t`Pin`, letter: "P", run: () => (pinned ? codeSidebar.unpin(session.key) : codeSidebar.pin(session.key)) },
      { key: "rename", label: t`Rename`, letter: "R", run: () => setAsk({ kind: "rename", key: session.key }) },
      {
        key: "move",
        label: t`Move to section`,
        apart: true,
        items: [
          ...keep.sections.map((x) => ({
            key: x.id,
            label: x.name,
            checked: inSection?.id === x.id,
            run: () => codeSidebar.drop(session.key, { section: x.id }),
          })),
          ...(inSection
            ? [{ key: "out", label: t`Back to Recents`, apart: keep.sections.length > 0, run: () => codeSidebar.drop(session.key, "recents") }]
            : []),
          {
            key: "new",
            label: t`New section`,
            icon: CS_ICON.plus,
            apart: keep.sections.length > 0 && !inSection,
            run: () => setAsk({ kind: "section", move: session.key }),
          },
        ],
      },
      ...(needsYou(session.state) ? [] : [{ key: "archive", label: t`Archive`, letter: "A", apart: true, run: () => leaveSession(session, "archive") }]),
      {
        key: "delete",
        label: t`Delete`,
        letter: "D",
        danger: true,
        ...(needsYou(session.state) ? { apart: true } : {}),
        run: () => setAsk({ kind: "delete", key: session.key }),
      },
    ];
  };
  const row = (session: Session, away: boolean) =>
    docked ? (
      <CodeRow
        key={away ? `away-${session.key}` : session.key}
        session={session}
        host={hostOf(session.hostId)}
        off={off.has(session.hostId)}
        away={away}
        selected={shown === session.key}
        now={now}
        seenAt={readUpTo(session, readAtOf({ read, baseline }, session.key))}
        name={nameOf(session, marks)}
        menu={rowMenu(session, away)}
        menuOpen={rowMenuOpen === session.key}
        onMenuOpen={(open) => setRowMenuOpen(open ? session.key : (now) => (now === session.key ? null : now))}
        onOpen={() => openSession(session.key)}
      />
    ) : (
      <SessionRow
        key={away ? `away-${session.key}` : session.key}
        session={session}
        host={hostOf(session.hostId)}
        off={off.has(session.hostId)}
        away={away}
        selected={shown === session.key}
        now={now}
        seenAt={readUpTo(session, readAtOf({ read, baseline }, session.key))}
        name={nameOf(session, marks)}
        menuOpen={menu?.key === session.key}
        onOpen={() => openSession(session.key)}
        onArchive={() => leaveSession(session, "archive")}
        onUnarchive={() => useMarks.getState().unarchive(session.key)}
        onHold={(frame) => setMenu({ key: session.key, away, row: frame })}
      />
    );

  // hundreds of sessions: only the rows near the view are drawn (features/sidechats/scroll-window.tsx)
  const rowsOf = (list: Session[], away: boolean) =>
    list.length < WINDOW_FROM ? (
      list.map((s) => row(s, away))
    ) : (
      <WindowedRows
        count={list.length}
        keyOf={(i) => `${away ? "away-" : ""}${list[i]?.key ?? i}`}
        draw={(i) => {
          const s = list[i];
          return s ? row(s, away) : null;
        }}
      />
    );

  const plain = (words: string) => (
    <Text variant="subheadline" style={styles.plain} color="tertiary">
      {words}
    </Text>
  );
  const firstHost = hosts[0]?.label ?? "";
  const archivedCount = archived.length;
  const body = (() => {
    if (unavailable) return plain(t`Code can’t be reached right now. It comes back by itself.`);
    // kept rows (./listKept.ts) are drawn before the first list: no skeleton above them
    if (!loaded && listed.length === 0) return <Loading />;
    if (hosts.length === 0) {
      return (
        <>
          {plain(t`Link a computer to see the Claude Code sessions on it.`)}
          <Button label={t`Set up your computer`} variant="ghost" block={false} onPress={() => openComputers()} style={styles.plainAction} />
        </>
      );
    }
    if (listed.length === 0) {
      const online = hosts.some((h) => h.online);
      return plain(
        archived.length > 0
          ? t`Everything here is archived.`
          : online
            ? t`No sessions yet. Start one with the pencil below, or open Claude Code on your computer.`
            : hosts[0]
              ? t`${firstHost} is idle. Your sessions show up here when it’s back.`
              : t`Your computer is idle. Your sessions show up here when it’s back.`,
      );
    }
    return null;
  })();

  // ── Code's groups (./code-sidebar.ts): pinned, the person's own sections, projects, recents, the archive ──
  const [toolsOpen, setToolsOpen] = useState<string | null>(null);
  const toolsFor = (group: string) => (open: boolean) => setToolsOpen(open ? group : (now) => (now === group ? null : now));
  const byKey = new Map(listed.map((x) => [x.key, x]));
  const pinnedList = keep.pinned.flatMap((k) => byKey.get(k) ?? []);
  const sectionLists = keep.sections.map((sec) => ({ sec, list: sec.keys.flatMap((k) => byKey.get(k) ?? []) }));
  const rest = listed.filter((x) => placeOf(keep, x.key) === "recents");
  const recents = keep.sort === "manual" ? byOwnOrder(rest, keep.order) : rest;
  const projects = keep.organize === "project" ? projectsOf(listed) : [];
  const isOpen = (group: string) => !keep.folded[group];
  // a project starts folded to its row: its key in `folded` marks it opened (the inverse of a group's)
  const projectOpen = (folder: string) => keep.folded[`project:${folder}`] === true;
  const startNew = () => openNewSession();
  const organizeItems: MenuItem[] = [
    { key: "project", label: t`By project`, icon: CS_ICON.folder, checked: keep.organize === "project", run: () => codeSidebar.organize("project") },
    { key: "list", label: t`In one list`, icon: CS_ICON.list, checked: keep.organize === "list", run: () => codeSidebar.organize("list") },
  ];
  const sortItems: MenuItem[] = [
    { key: "updated", label: t`Last updated`, icon: CS_ICON.calendar, checked: keep.sort === "updated", run: () => codeSidebar.sort("updated") },
    { key: "manual", label: t`Manual order`, icon: CS_ICON.grip, checked: keep.sort === "manual", run: () => codeSidebar.sort("manual") },
  ];
  const newSectionItem: MenuItem = { key: "new-section", label: t`New section`, icon: CS_ICON.plus, apart: true, run: () => setAsk({ kind: "section" }) };
  const rowIn = (session: Session, to: "pinned" | "recents" | { section: string }, away = false) => (
    <DragRow key={`${typeof to === "string" ? to : to.section}-${session.key}`} sessionKey={session.key} to={to}>
      {row(session, away)}
    </DragRow>
  );
  const listIn = (list: Session[], to: "pinned" | "recents" | { section: string }) =>
    list.length < WINDOW_FROM ? (
      list.map((x) => rowIn(x, to))
    ) : (
      <WindowedRows
        count={list.length}
        keyOf={(i) => list[i]?.key ?? String(i)}
        draw={(i) => {
          const x = list[i];
          return x ? rowIn(x, to) : null;
        }}
      />
    );

  return (
    <View testID="code-sessions">
      {showsPicker(machines.length) ? <MachinePicker machines={machines} pick={pick} total={folded(sessions).length} /> : null}
      {body}

      {/* Pinned */}
      <DropZone to="pinned">
        <GroupHead label={t`Pinned`} open={isOpen("pinned")} onToggle={() => codeSidebar.fold("pinned")} testID="code-pinned" />
        {isOpen("pinned") ? (
          pinnedList.length > 0 ? (
            <SwipeGroup>{listIn(pinnedList, "pinned")}</SwipeGroup>
          ) : (
            <Empty words={t`Pin a session from its menu, or drop one here`} />
          )
        ) : null}
      </DropZone>

      {/* the person's own sections */}
      {sectionLists.map(({ sec, list }) => (
        <DropZone key={sec.id} to={{ section: sec.id }}>
          <GroupHead
            label={sec.name}
            open={isOpen(sec.id)}
            onToggle={() => codeSidebar.fold(sec.id)}
            testID="code-section"
            tools={
              <Tools open={toolsOpen === sec.id}>
                <MenuTool
                  icon={CS_ICON.more}
                  label={optionsFor(sec.name)}
                  onOpen={toolsFor(sec.id)}
                  items={[
                    { key: "edit", label: t`Edit`, icon: CS_ICON.gear, run: () => setAsk({ kind: "section", edit: sec.id }) },
                    {
                      key: "read",
                      label: t`Mark all as read`,
                      icon: CS_ICON.check,
                      apart: true,
                      disabled: list.length === 0,
                      run: () => {
                        for (const x of list) useReadState.getState().markRead(x.key, x.at);
                      },
                    },
                    {
                      key: "archive",
                      label: t`Archive chats`,
                      icon: CS_ICON.archive,
                      disabled: list.length === 0,
                      run: () => {
                        for (const x of list) if (!needsYou(x.state)) useMarks.getState().archive(x);
                      },
                    },
                    { ...newSectionItem, key: "new" },
                    { key: "remove", label: t`Remove section`, icon: CS_ICON.close, run: () => codeSidebar.removeSection(sec.id) },
                  ]}
                />
                <Tool icon={CS_ICON.compose} label={t`New chat`} onPress={startNew} />
              </Tools>
            }
          />
          {isOpen(sec.id) ? list.length > 0 ? <SwipeGroup>{listIn(list, { section: sec.id })}</SwipeGroup> : <Empty words={t`Drop chats here`} /> : null}
        </DropZone>
      ))}

      {/* Projects: the folders the sessions run in (By project) */}
      {keep.organize === "project" ? (
        <View>
          <GroupHead
            label={t`Projects`}
            open={isOpen("projects")}
            onToggle={() => codeSidebar.fold("projects")}
            testID="code-projects"
            tools={
              <Tools open={toolsOpen === "projects"}>
                <MenuTool
                  icon={CS_ICON.more}
                  label={t`Projects options`}
                  onOpen={toolsFor("projects")}
                  items={[
                    { key: "organize", label: t`Organize sidebar`, icon: CS_ICON.sidebar, items: organizeItems },
                    { key: "sort-by", label: t`Sort chats by`, icon: CS_ICON.order, items: sortItems },
                  ]}
                />
                <Tool icon={CS_ICON.plus} label={t`New chat`} onPress={startNew} />
              </Tools>
            }
          />
          {isOpen("projects")
            ? projects.map((p) => (
                <View key={p.folder}>
                  {docked ? (
                    <ProjectRow name={folderName(p.folder)} open={projectOpen(p.folder)} onToggle={() => codeSidebar.fold(`project:${p.folder}`)} />
                  ) : (
                    <ChatRow
                      variant="row"
                      label={folderName(p.folder)}
                      icon={<SymbolView name={icons.folder} size={20} tintColor={colors.text.secondary} />}
                      hint={projectOpen(p.folder) ? t`Folds this project's sessions away` : t`Shows this project's sessions`}
                      testID="code-project"
                      onPress={() => codeSidebar.fold(`project:${p.folder}`)}
                    />
                  )}
                  {projectOpen(p.folder) ? <View style={styles.inProject}>{p.list.map((x) => row(x, false))}</View> : null}
                </View>
              ))
            : null}
        </View>
      ) : null}

      {/* Recents */}
      <DropZone to="recents">
        <GroupHead
          label={t`Recents`}
          open={isOpen("recents")}
          onToggle={() => codeSidebar.fold("recents")}
          testID="code-recents"
          tools={
            <Tools open={toolsOpen === "recents"}>
              <MenuTool
                icon={CS_ICON.sliders}
                label={t`Recents options`}
                onOpen={toolsFor("recents")}
                items={[
                  { key: "organize", label: t`Organize sidebar`, icon: CS_ICON.sidebar, items: organizeItems },
                  { key: "sort-by", label: t`Sort by`, icon: CS_ICON.order, items: sortItems },
                  newSectionItem,
                ]}
              />
              <Tool icon={CS_ICON.compose} label={t`New chat`} onPress={startNew} />
            </Tools>
          }
        />
        {isOpen("recents") ? (
          <View {...touch}>
            <SwipeGroup>{listIn(recents, "recents")}</SwipeGroup>
          </View>
        ) : null}
      </DropZone>

      {/* Archived */}
      <GroupHead
        label={archivedCount > 0 ? t`Archived · ${archivedCount}` : t`Archived`}
        open={isOpen("archived")}
        onToggle={() => codeSidebar.fold("archived")}
        testID="code-archived"
      />
      {isOpen("archived") ? archived.length > 0 ? <SwipeGroup>{rowsOf(archived, true)}</SwipeGroup> : plain(t`Nothing archived`) : null}

      {/* the held row's menu: Pin or Unpin, and Archive (Unarchive in the archive) */}
      <ThreadMenu
        thread={
          menu && menuSession
            ? {
                id: menuSession.key,
                title: nameOf(menuSession, marks),
                createdAt: 0,
                pinned: keep.pinned.includes(menuSession.key),
                unread: false,
                archived: menu.away,
              }
            : null
        }
        row={menu?.row ?? null}
        acts={{
          archive: () => menuSession && leaveSession(menuSession, "archive"),
          unarchive: () => menuSession && useMarks.getState().unarchive(menuSession.key),
          pin: () => menuSession && (keep.pinned.includes(menuSession.key) ? codeSidebar.unpin(menuSession.key) : codeSidebar.pin(menuSession.key)),
        }}
        onClose={() => setMenu(null)}
      />
      {ask?.kind === "section" ? (
        <NameDialog
          title={ask.edit ? t`Edit section` : t`New section`}
          body={t`Group sessions however you like`}
          save={ask.edit ? t`Save` : t`Create section`}
          field={t`Section name`}
          max={SECTION_NAME_MAX}
          start={ask.edit ? (keep.sections.find((x) => x.id === ask.edit)?.name ?? "") : ""}
          onCancel={() => setAsk(null)}
          onSave={(typed) => {
            if (ask.edit) codeSidebar.renameSection(ask.edit, typed);
            else {
              const id = codeSidebar.addSection(typed);
              if (id !== null && ask.move) codeSidebar.drop(ask.move, { section: id });
            }
            setAsk(null);
          }}
        />
      ) : null}
      {ask?.kind === "rename" ? (
        <NameDialog
          title={t`Rename session`}
          save={t`Save`}
          field={t`Session name`}
          max={NAME_MAX}
          start={(() => {
            const x = [...listed, ...archived].find((y) => y.key === ask.key);
            return x ? nameOf(x, marks) : "";
          })()}
          onCancel={() => setAsk(null)}
          onSave={(typed) => {
            const x = [...listed, ...archived].find((y) => y.key === ask.key);
            if (x) renameSession(x, typed);
            setAsk(null);
          }}
        />
      ) : null}
      {ask?.kind === "delete"
        ? (() => {
            const x = [...listed, ...archived].find((y) => y.key === ask.key);
            if (!x) return null;
            const words = deleteWords(harnessOf(x.harness).label, hostOf(x.hostId)?.label ?? t`your computer`);
            return (
              <Modal transparent visible animationType="none" onRequestClose={() => setAsk(null)} statusBarTranslucent>
                <Dialog
                  title={words.title}
                  body={words.line}
                  onEscape={() => setAsk(null)}
                  actions={[
                    { label: t`Cancel`, onPress: () => setAsk(null) },
                    {
                      label: t`Delete`,
                      danger: true,
                      onPress: () => {
                        setAsk(null);
                        leaveSession(x, "remove");
                      },
                    },
                  ]}
                />
              </Modal>
            );
          })()
        : null}
    </View>
  );
}

/** What the sidebar asks in a dialog: a section's name (new, edited, or new with a session moved in), a session's new name, or whether to delete it. */
type Ask = { kind: "section"; edit?: string; move?: string } | { kind: "rename"; key: string } | { kind: "delete"; key: string };

/** A section's ⋯, in words. */
function optionsFor(name: string): string {
  return t`${name} options`;
}

/** The folders the sessions run in, the most recently active first, each with its sessions (newest first, as the list came). */
function projectsOf(list: readonly Session[]): { folder: string; list: Session[] }[] {
  const by = new Map<string, Session[]>();
  for (const x of list) by.set(x.folder, [...(by.get(x.folder) ?? []), x]);
  return [...by.entries()].map(([folder, sessions]) => ({ folder, list: sessions }));
}

/** A name in a centred dialog: a section's (New section, Edit section) or a session's (Rename). */
function NameDialog({
  title,
  body,
  save: saveLabel,
  field,
  max,
  start,
  onCancel,
  onSave,
}: {
  title: string;
  body?: string;
  save: string;
  field: string;
  max: number;
  start: string;
  onCancel: () => void;
  onSave: (typed: string) => void;
}) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const [value, setValue] = useState(start);
  const input = useRef<TextInputInstance>(null);
  // why a beat: the field takes focus once the dialog is on screen
  useEffect(() => {
    const timer = setTimeout(() => input.current?.focus(), 80);
    return () => clearTimeout(timer);
  }, []);
  const ok = value.trim().length > 0;
  const save = () => ok && onSave(value);
  return (
    <Modal transparent visible animationType="none" onRequestClose={onCancel} statusBarTranslucent>
      <Dialog
        title={title}
        {...(body ? { body } : {})}
        onEscape={onCancel}
        actions={[
          { label: t`Cancel`, onPress: onCancel },
          { label: saveLabel, primary: true, disabled: !ok, onPress: save },
        ]}
      >
        <TextInput
          ref={input}
          value={value}
          onChangeText={setValue}
          onSubmitEditing={save}
          selectTextOnFocus
          returnKeyType="done"
          maxLength={max}
          accessibilityLabel={field}
          placeholder={field}
          placeholderTextColor={colors.text.tertiary}
          // read as it draws: the field's corner and size are the app's tokens
          style={[
            styles.field,
            {
              borderRadius: radius.row,
              fontSize: typeScale.input.fontSize,
              color: colors.text.primary,
              backgroundColor: isDark ? colors.bg.muted : colors.bg.sunken,
            },
          ]}
        />
      </Dialog>
    </Modal>
  );
}

const styles = StyleSheet.create({
  plain: { paddingHorizontal: 12, paddingVertical: 8 },
  inProject: { paddingStart: 12 },
  field: { height: 46, paddingHorizontal: 14 },
  plainAction: { alignSelf: "flex-start", marginStart: 4 },
});
