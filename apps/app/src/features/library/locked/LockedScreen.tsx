/**
 * The Locked view (spec 2.3.3): closed, it is a lock and a way to open it (the device's own check, or the password); open, it is the person's own folders and files
 * inside Locked, read on this device alone. Leaving the view, the app going to the background and 5 idle minutes close it (./lock-session.ts); while it is up the
 * window is secure (Android FLAG_SECURE) and the app switcher shows a cover. A tap never opens it, and nothing here is drawn to disk.
 */
import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { router, useNavigation } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, Platform, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useBackgrounded, useSecureScreen } from "@/core/device/secure-screen";
import { layout, radius, useTheme } from "@/design";
import { PageFrame } from "@/nav/frame";
import { pageTopInset } from "@/nav/PageTop";
import type { TabMenu } from "@/nav/TabAction";
import { TabTitle } from "@/nav/TabTitle";
import { Button, DetailSheet, PressableScale, Text } from "@/ui";
import { addMenu } from "../add-menu";
import { BackButton, FolderRow, Glyph, PathLine } from "../DriveFolders";
import { ForeverSheet, NameSheet } from "../DriveSheets";
import { itemsWord } from "../drive-nav";
import { buildTree } from "../drive-tree";
import { faceCorner } from "../Face";
import { CAN_PICK_PHOTOS, pickFiles, pickPhotos } from "../pick-files";
import { sizeOf } from "../words";
import { canDownload, downloadLocked } from "./download-locked";
import { PasswordOpenSheet, PasswordSettingsSheet, SetupSheet } from "./LockedParts";
import { LockedViewer } from "./LockedViewer";
import { childrenOf } from "./lock-items";
import { emptyWords, lockWords, setupLine, whyWords } from "./lock-rules";
import type { LockedEntry } from "./lock-session";
import { splitTrash } from "./lock-trash";
import { frontMove, leavesAfter } from "./locked-front";
import { useLocked } from "./locked-store";
import type { Answer } from "./locked-world";
import { uploadIntoLocked } from "./upload-into-locked";

type Sheet =
  | { kind: "password"; auto?: boolean }
  | { kind: "settings" }
  | { kind: "setup" }
  | { kind: "item"; id: string }
  | { kind: "rename"; id: string }
  | { kind: "out"; id: string }
  | { kind: "trash"; id: string }
  | { kind: "forever"; ids: readonly string[] }
  | { kind: "empty" }
  | { kind: "new" };

/** A world with no Trash (an older connection): its acts say so. */
const unavailable = async (): Promise<Answer> => ({ ok: false, words: "Locked’s Trash isn’t available here." });

const toOp = (answer: Answer) => (answer.ok ? ({ ok: true } as const) : ({ ok: false, words: answer.words } as const));

export function LockedScreen() {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { world, session, face, base } = useLocked(true);
  const [here, setHere] = useState<string | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // what an upload did, said where the person is: the system picker relocks Locked, so it is told on the closed view too and goes when they open it
  const [said, setSaid] = useState<string | null>(null);
  // coming forward asks for the check at once; nothing is drawn until the answer says whether to show Locked, the way back or why it stayed closed
  const [entering, setEntering] = useState(true);
  const [inFront, setInFront] = useState(true);
  const asked = useRef(false);
  useSecureScreen();
  const covered = useBackgrounded();
  // leaving the view closes Locked: the screen can stay mounted under another tab or page, so losing focus is leaving; coming back asks again
  useEffect(() => {
    const blur = navigation.addListener("blur", () => {
      base.session.leave();
      // the password asked for on arrival is this visit's: left up, it would stand over the page the person went to
      setSheet((now) => (now?.kind === "password" ? null : now));
      asked.current = false;
      setInFront(false);
      setEntering(true);
    });
    const focus = navigation.addListener("focus", () => setInFront(true));
    return () => {
      blur();
      focus();
    };
  }, [navigation, base.session]);
  // Locked closing (relock, idle, background) takes the sheets, the folder and any words with it, so none of what was typed or named stays
  const phase = session.phase;
  useEffect(() => {
    if (phase === "open") setSaid(null);
    if (phase !== "open") {
      setSheet((now) => (now && (now.kind === "password" || now.kind === "setup") ? now : null));
      setHere(null);
      setNote(null);
    }
  }, [phase]);
  // any sheet opened or changed is a touch: a long rename must not relock mid-edit. A store change is not one: this keys on the session itself, not its per-change view
  useEffect(() => base.session.touch(), [sheet, base.session]);
  const back = () => (navigation.getState()?.index ? navigation.goBack() : router.replace("/drive" as never));
  const open = session.phase === "open";
  const move = frontMove({ face, phase: session.phase, hasCheck: world.hasCheck(), hasPassword: world.hasPassword(), asked: asked.current });
  useEffect(() => {
    // leaving makes the next visit's question due at once; it waits for that visit, or the check would come up over the page the person went to
    if (!inFront) return;
    if (move === "stay") {
      if (!asked.current) setEntering(false);
      return;
    }
    if (move === "wait" || asked.current) return;
    asked.current = true;
    if (move === "password") {
      setSheet({ kind: "password", auto: true });
      setEntering(false);
      return;
    }
    void session.open().then(() => {
      if (leavesAfter(session.why)) back();
      else setEntering(false);
    });
    // `inFront` is the view coming to the front again; `move` is what the store says now
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [move, inFront]);
  // what is in Locked's Trash is listed only in its own view; what is under a trashed folder is in Trash with it
  const { live: entries, roots: trashRoots } = splitTrash(session.entries);
  const [trashOpen, setTrashOpen] = useState(false);
  const folder = here === null ? undefined : entries.find((e) => e.id === here);
  const shown = childrenOf(entries, folder ? here : null);
  const inTrash = open && trashOpen;
  const inFolder = open && folder !== undefined;
  const parent = folder?.parent ?? null;
  // Android's Back goes where the button at the top goes: out of Trash, up a folder. At Locked's top the navigator takes it, and leaving closes Locked
  useEffect(() => {
    if (Platform.OS !== "android" || !(inTrash || inFolder)) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (inTrash) setTrashOpen(false);
      else setHere(parent);
      return true;
    });
    return () => sub.remove();
  }, [inTrash, inFolder, parent]);
  const entry = (id: string) => session.entries.find((e) => e.id === id);
  // a browser with no passkey, or opened with the password, only looks and downloads; it never sets up or deletes (spec 2.3.8)
  const canWrite = world.canWrite?.() !== false;
  const canRename = world.canRename?.() !== false;
  const canDelete = world.canDelete?.() !== false;
  const run = async (work: Promise<Answer>) => {
    const answer = await work;
    await session.reread();
    if (!answer.ok) setNote(answer.words);
    else setNote(null);
    return toOp(answer);
  };
  const upload = async (pick: typeof pickFiles = pickFiles) => {
    const files = await pick();
    if (files.length === 0) return;
    const answer = await run(uploadIntoLocked(world, files, folder ? here : null));
    if (answer.ok) setSaid(files.length === 1 ? t`Put in Locked.` : plural(files.length, { one: "Put in Locked. # file.", other: "Put in Locked. # files." }));
  };

  const tree = useMemo(
    () => buildTree(entries.filter((e) => e.kind === "folder").map((e) => ({ id: e.id, name: e.name, ...(e.parent ? { parent: e.parent } : {}), at: e.at }))),
    [entries],
  );
  const now = Date.now();
  const menu: TabMenu = (() => {
    const password = { key: "password", label: t`Password`, icon: { ios: "key", material: "key" }, onPress: () => setSheet({ kind: "settings" }) } as const;
    if (!canWrite) return { label: lockWords.name, hint: t`Locked folder settings`, items: [password] };
    const base = addMenu({
      upload: () => void upload(pickFiles),
      photos: CAN_PICK_PHOTOS ? () => void upload(pickPhotos) : undefined,
      newFolder: () => setSheet({ kind: "new" }),
    });
    return { ...base, items: [...base.items, password] };
  })();
  const kidsWords = (id: string) => {
    const kids = childrenOf(entries, id);
    return kids.length === 0 ? t`Empty` : itemsWord(kids.length);
  };

  // the open view is the Drive's own folder page (same title, Add menu, back, path and rows); what differs is the lock beside the title and what a locked folder can't do
  const body = covered ? (
    <View style={styles.cover} />
  ) : open && trashOpen ? (
    <View onTouchStart={() => session.touch()} style={styles.gap} testID="locked-trash">
      <BackButton label={lockWords.name} onPress={() => setTrashOpen(false)} />
      <TabTitle inline title="Trash" />
      <Text variant="footnote" color="secondary">
        Items in Trash are deleted for good after 30 days.
      </Text>
      {trashRoots.length === 0 ? (
        <Text variant="callout" color="secondary" testID="locked-trash-empty">
          Nothing in Trash
        </Text>
      ) : (
        <>
          <View style={styles.list}>
            {trashRoots.map((item) => (
              <FileRow key={item.id} item={item} onPress={() => setSheet({ kind: "trash", id: item.id })} />
            ))}
          </View>
          {canDelete ? <Button label="Empty Trash" variant="danger" testID="locked-trash-empty-act" onPress={() => setSheet({ kind: "empty" })} /> : null}
        </>
      )}
    </View>
  ) : open ? (
    <View onTouchStart={() => session.touch()} style={styles.gap}>
      <BackButton label={folder ? (entry(folder.parent ?? "")?.name ?? lockWords.name) : t`Drive`} onPress={() => (folder ? setHere(parent) : back())} />
      <TabTitle inline title={folder?.name ?? lockWords.name} menu={menu} />
      <View style={styles.lockLine}>
        <Glyph ios="lock.fill" web="lock" size={12} tint={colors.text.secondary} weight="semibold" />
        <Text variant="footnote" color="secondary">
          {lockWords.lockedBadge}
        </Text>
      </View>
      {folder && tree.path(folder.id).length > 1 ? <PathLine tree={tree} cwd={folder.id} go={(id) => setHere(id)} /> : null}
      {canWrite ? null : (
        <Text variant="footnote" color="secondary">
          {world.checkWhy?.() === undefined ? lockWords.webWrite : lockWords.readOnlyHere}
        </Text>
      )}
      {shown.length === 0 ? (
        <Text variant="callout" color="secondary">
          {emptyWords(canWrite)}
        </Text>
      ) : (
        <View style={styles.list}>
          {shown.map((item) =>
            item.kind === "folder" ? (
              <FolderRow
                key={item.id}
                folder={{ id: item.id, name: item.name, at: item.at }}
                words={kidsWords(item.id)}
                now={now}
                onPress={() => setHere(item.id)}
                onLongPress={() => setSheet({ kind: "item", id: item.id })}
              />
            ) : (
              <FileRow key={item.id} item={item} onPress={() => setSheet({ kind: "item", id: item.id })} />
            ),
          )}
        </View>
      )}
      {folder ? null : (
        <PressableScale
          testID="locked-trash-row"
          accessibilityRole="button"
          accessibilityLabel="Trash"
          onPress={() => setTrashOpen(true)}
          style={styles.fileRow}
        >
          <View style={[styles.face, { backgroundColor: colors.bg.sunken }]}>
            <Glyph ios="trash" web="delete" size={20} tint={colors.text.secondary} weight="regular" />
          </View>
          <View style={styles.fill}>
            <Text variant="headline">Trash</Text>
            <Text variant="footnote" color="secondary">
              {trashRoots.length === 0 ? "Nothing in Trash" : trashRoots.length === 1 ? "1 item" : `${trashRoots.length} items`}
            </Text>
          </View>
        </PressableScale>
      )}
      <Text variant="footnote" color="tertiary">
        <Trans>Shown on this device only. It closes when you leave, when the app goes away, and after 5 minutes.</Trans>
      </Text>
    </View>
  ) : entering && (move === "check" || move === "password" || asked.current) ? (
    <View style={styles.cover} />
  ) : (
    <Closed onSetup={() => setSheet({ kind: "setup" })} onPassword={() => setSheet({ kind: "password" })} onDrive={back} />
  );

  const sheetView = () => {
    if (!sheet) return null;
    const close = () => setSheet(null);
    if (sheet.kind === "setup") return <SetupSheet world={world} onDone={close} onDismiss={close} />;
    if (sheet.kind === "password") {
      // a password asked for on arrival, closed without opening, leaves the way a cancelled check does; a sheet still closing after the person went elsewhere leaves nothing
      const dismiss = () => {
        close();
        if (sheet.auto && session.phase !== "open" && navigation.isFocused()) back();
      };
      return <PasswordOpenSheet session={session} onDismiss={dismiss} />;
    }
    if (sheet.kind === "settings") return <PasswordSettingsSheet world={world} onDismiss={close} />;
    if (sheet.kind === "new")
      return (
        <NameSheet
          title={t`New folder`}
          action={t`Create`}
          placeholder={t`Folder name`}
          onSubmit={(name) => run(world.makeFolder(name, folder ? here : null))}
          onDismiss={close}
        />
      );
    if (sheet.kind === "empty")
      return (
        <ForeverSheet
          title="Empty Trash?"
          body="Everything in Locked’s Trash is deleted for good."
          label="Empty Trash"
          action="Empty Trash. Deletes everything in it for good"
          onConfirm={() => void run(world.emptyTrash?.() ?? unavailable())}
          onDismiss={close}
        />
      );
    if (sheet.kind === "forever") {
      const ids = sheet.ids;
      const name = entry(ids[0] ?? "")?.name ?? "";
      return (
        <ForeverSheet
          title={`Delete ${name} forever?`}
          label="Delete forever"
          action={`Delete ${name} forever`}
          onConfirm={() => void run(world.deleteForever?.(ids) ?? unavailable())}
          onDismiss={() => {
            close();
          }}
        />
      );
    }
    const target = entry(sheet.id);
    if (!target) return null;
    if (sheet.kind === "trash") {
      return (
        <DetailSheet label={target.name} onDismiss={close} maxWidth={400}>
          <View style={styles.gap}>
            <Text variant="title.3" numberOfLines={2}>
              {target.name}
            </Text>
            <Text variant="footnote" color="secondary">
              {target.kind === "file" ? sizeOf(target.size) : "Folder"}
            </Text>
            <Button
              label="Restore"
              variant="ink"
              testID="locked-trash-restore"
              onPress={() => {
                close();
                void run(world.restore?.([target.id]) ?? unavailable());
              }}
            />
            <Button label="Delete forever" variant="danger" testID="locked-trash-forever" onPress={() => setSheet({ kind: "forever", ids: [target.id] })} />
          </View>
        </DetailSheet>
      );
    }
    if (sheet.kind === "rename")
      return <NameSheet title={t`Rename`} action={t`Rename`} initial={target.name} onSubmit={(name) => run(world.rename(target.id, name))} onDismiss={close} />;
    if (sheet.kind === "out") {
      const { name } = target;
      const moveOutLead = lockWords.moveOut;
      const check = world.checkName();
      return (
        <DetailSheet label={t`Move out of Locked`} onDismiss={close} maxWidth={400}>
          <View style={styles.gap}>
            <Text variant="title.3">{t`Move out of Locked?`}</Text>
            <Text variant="callout" color="secondary">
              {t`${moveOutLead} ${name} goes to the top of your Drive, where your Sylo can see it. It asks ${check} first.`}
            </Text>
            <Button
              label={t`Move out`}
              variant="ink"
              onPress={async () => {
                close();
                await run(world.moveOut([target.id], null));
              }}
            />
            <Button label={t`Cancel`} variant="ghost" onPress={close} />
          </View>
        </DetailSheet>
      );
    }
    return (
      <DetailSheet label={target.name} onDismiss={close} maxWidth={400}>
        <View style={styles.gap}>
          <Text variant="title.3" numberOfLines={2}>
            {target.name}
          </Text>
          <Text variant="footnote" color="secondary">
            {target.kind === "file" ? sizeOf(target.size) : t`Folder`}
          </Text>
          {target.kind === "file" && world.openFile !== undefined ? <LockedViewer world={base.world} id={target.id} /> : null}
          {target.kind === "file" && canDownload() ? <Button label={t`Download`} variant="soft" onPress={() => void downloadLocked(world, target.id)} /> : null}
          {canWrite ? (
            <>
              {canRename ? <Button label={t`Rename`} variant="soft" onPress={() => setSheet({ kind: "rename", id: target.id })} /> : null}
              <Button label={t`Move out of Locked`} variant="soft" onPress={() => setSheet({ kind: "out", id: target.id })} />
            </>
          ) : null}
          {canDelete ? (
            <Button
              label={t`Move to Trash`}
              variant="danger"
              onPress={() => {
                close();
                void run(world.remove([target.id]));
              }}
            />
          ) : null}
          {canDelete ? null : (
            <Text variant="footnote" color="secondary">
              {lockWords.phone}
            </Text>
          )}
        </View>
      </DetailSheet>
    );
  };

  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.grouped }]}>
      <ScrollView
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingTop: pageTopInset(insets), paddingBottom: insets.bottom + 32 }]}
        onScroll={() => session.touch()}
        scrollEventThrottle={250}
      >
        <PageFrame>
          {note ? (
            <Text variant="footnote" color="danger" accessibilityRole="alert" style={styles.note}>
              {note}
            </Text>
          ) : null}
          {said ? (
            <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" style={styles.note}>
              {said}
            </Text>
          ) : null}
          {body}
        </PageFrame>
      </ScrollView>
      {covered ? null : sheetView()}
    </View>
  );
}

/** Locked, closed: the lock, one line, the device's check, and the password where it helps. What it says and offers comes from the one face (./locked-face.ts). */
function Closed({ onSetup, onPassword, onDrive }: { onSetup: () => void; onPassword: () => void; onDrive: () => void }) {
  const { colors } = useTheme();
  const { world, session, face } = useLocked();
  const checking = session.phase === "checking";
  const left = session.waitLeft();
  const setUp = world.isSetUp();
  const hasCheck = world.hasCheck();
  const why = world.checkWhy?.();
  const phoneLine = lockWords.phone;
  const hint =
    face === "starting" || face === "checking"
      ? t`Checking Locked…`
      : face === "waiting"
        ? t`Waiting for the connection…`
        : face === "none"
          ? t`Locked isn’t available here.`
          : face === "setup"
            ? setupLine(world.checkName())
            : face === "elsewhere"
              ? t`Locked isn’t set up yet. ${phoneLine}`
              : why !== undefined
                ? whyWords(why, world.hasPassword())
                : session.why === "failed"
                  ? t`${world.checkName()} didn’t recognise you. Try again.`
                  : session.why === "unreadable"
                    ? t`Couldn’t read Locked. Try again.`
                    : session.why === "missing"
                      ? world.hasPassword()
                        ? t`This device has no copy of Locked yet, and your account has none to give it. Use your password, or open it once on the device you set it up on.`
                        : t`This device has no copy of Locked yet, and your account has none to give it. Open it once on the device you set it up on.`
                      : hasCheck
                        ? t`Use ${world.checkName()} to open it. Nothing inside shows until you do.`
                        : world.hasPassword()
                          ? t`This browser has no check to open it with. Use your password.`
                          : t`Open it on your phone or computer app. This browser has no check, and no password is set.`;
  const opens = face === "closed" || (face === "why" && setUp);
  return (
    <View style={styles.center}>
      <View style={[styles.disc, { backgroundColor: colors.bg.sunken }]}>
        <Glyph ios={hasCheck ? "faceid" : "lock"} web={hasCheck ? "face" : "lock"} size={40} tint={colors.text.primary} weight="regular" />
      </View>
      <Text variant="callout" color="secondary" align="center" style={styles.line}>
        {hint}
      </Text>
      <View style={styles.cta}>
        {face === "setup" ? <Button label={lockWords.setupTitle} variant="ink" onPress={onSetup} /> : null}
        {face === "none" ? <Button label={t`Go to Drive`} variant="soft" onPress={onDrive} /> : null}
        {opens ? (
          <>
            {hasCheck ? <Button label={t`Use ${world.checkName()}`} variant="ink" loading={checking} onPress={() => void session.open()} /> : null}
            {world.hasPassword() ? <Button label={t`Use password`} variant={hasCheck ? "ghost" : "ink"} disabled={left > 0} onPress={onPassword} /> : null}
          </>
        ) : null}
      </View>
    </View>
  );
}

/** A file as the Drive's rows draw it (a 40 square face, the name, its size); a tap opens its sheet. */
function FileRow({ item, onPress }: { item: LockedEntry; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <PressableScale onPress={onPress} onLongPress={onPress} accessibilityRole="button" accessibilityLabel={item.name} style={styles.fileRow}>
      <View style={[styles.face, { backgroundColor: colors.bg.sunken }]}>
        <Glyph ios="doc" web="description" size={20} tint={colors.text.secondary} weight="regular" />
      </View>
      <View style={styles.fill}>
        <Text variant="headline" numberOfLines={2}>
          {item.name}
        </Text>
        <Text variant="footnote" color="secondary">
          {sizeOf(item.size)}
        </Text>
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: layout.gutter.compact },
  gap: { gap: 12 },
  note: { marginBottom: 8 },
  cover: { height: 320 },
  center: { alignItems: "center", gap: 14, paddingVertical: 28 },
  disc: { width: 96, height: 96, borderRadius: 48, alignItems: "center", justifyContent: "center" },
  line: { maxWidth: 320 },
  cta: { alignSelf: "stretch", maxWidth: 360, width: "100%", gap: 4, marginTop: 8 },
  acts: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  list: { gap: 4 },
  lockLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  fileRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 6,
    paddingHorizontal: 6,
    minHeight: layout.hit,
    borderRadius: radius.tile,
    borderCurve: "continuous",
  },
  face: { width: 40, height: 40, borderRadius: faceCorner(40), borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
});
