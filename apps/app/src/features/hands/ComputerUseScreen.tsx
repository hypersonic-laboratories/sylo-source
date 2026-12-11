/**
 * Computer use (Settings, in the Mac's window): what your Sylo may do on this Mac, as the Mac itself says it.
 *
 *   ┌ ● On · Working in Mail                                      ┐
 *   │   Always on while Sylo runs here and the permissions are on.  │
 *   └────────────────────────────────────────────────────────────┘
 *   Full permission   Accessibility · Full Disk Access · Screen Recording   (macOS's own: its prompt once, then System Settings)
 *   Files         Your home folder  Sylo can reach your files because Full Disk Access is on   (then any folder set apart earlier, as rows)
 *   This Mac      Open at login (in Sylo.app) · Keep awake while plugged in · Unlink this Mac (both once it is linked)
 *   Recent activity   under the status: the last steps, with Show all for the whole log (ComputerActivity); ⌘⇧A and the sidebar's This Mac row open this page
 *   Where it never works, and when it asks (apps need no setting: any app will do once macOS allows it).
 *
 * - Everything shown is the Mac's answer (`hands_state`), read again after every request. Pausing, removing and tightening apply at once;
 *   resuming, choosing and loosening are the Mac's to apply, after a confirmation it draws itself, and this page shows them only once it has.
 * - There is no on/off switch: Computer use is on while the Mac app runs and its permissions are allowed. A pause that was made elsewhere shows
 *   with Resume. Open at login is on from the first run; it shows here only in Sylo.app, where the Mac can open it by its bundle id;
 *   keeping the Mac awake shows only while it is linked, as unlinking ends it. Turning either on or off applies at once: the person's own press is the choice.
 * - A permission turned off, or found missing by a step your Sylo took here, is told once in a banner under the card (notices.ts); Screen
 *   Recording or Full Disk Access asked for and still off offers Reopen Sylo, since macOS applies that grant only at launch.
 * - Not in this window (a phone, a browser tab, a build without it, a Mac without hands): the route leaves for General.
 * - In a PC's window (./here) it says this PC, and leaves out what only a Mac has: macOS's permission rows (a PC asks for none) and Remote, whose
 *   Code sessions a PC doesn't run yet.
 *
 * Dev: the desktop window without its app talks to a made-up Mac (devBridge), seeded by `?state=`: new · ready · unlinked · paused · working ·
 * asking · declines · reset · unsupported · reopen · revoked · refused, and `?login=` off · on · none.
 */

import { t } from "@lingui/core/macro";
import { type Href, Redirect, router } from "expo-router";
import { StyleSheet } from "react-native";
import type { HandsState } from "@/core/desktop/hands-commands";
import { Group, PLATE_INSET, Row, SettingsPage } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { lastWordsTogether, Text } from "@/ui";
import { AwakeToggle } from "./AwakeRow";
import { ComputerActivity } from "./ComputerActivity";
import { PC_HERE } from "./here";
import { LoginToggle, useLoginItem } from "./LoginRow";
import { folderRows, lackTitle, statusOf, type TargetRow } from "./model";
import { Note, PermissionNotice, StatusCard, sayAnswer, TargetIcon, useDevReducedMotion, usePermissionRows } from "./parts";
import { RemoteToggle } from "./RemoteRow";
import { ask, HANDS_HERE, hands, pauseNow, useHands } from "./store";
import { FILES, linkWhyLine, NEVER, RESET_NOTICE, STATUS, THIS_MAC, tabTitle } from "./words";

/** The rows setup's second page has, here too: Accessibility, Screen Recording, Full Disk Access. */
function FullPermission({ state }: { state: HandsState }) {
  useLanguageUpdates();
  const rows = usePermissionRows(state);
  return (
    <Group
      title={t`Full permission`}
      plain
      note={t`Accessibility, Screen Recording and Full Disk Access are macOS’s own. Only you can change them, in its prompts and in System Settings, and switch them off there any time.`}
    >
      {rows}
    </Group>
  );
}

const SETUP_ROUTE = "/settings/computer-setup" as Href;
const TARGET_ROUTE = "/settings/computer-app" as Href;

export function ComputerUseScreen() {
  useLanguageUpdates();
  const name = useAgentName();
  const Name = sentenceCase(name);
  const state = useHands((s) => s.state);
  const busy = useHands((s) => s.busy);
  const linkWhy = useHands((s) => s.linkWhy);
  const hasLogin = useLoginItem();
  useDevReducedMotion();

  if (!HANDS_HERE || state === null) return <Redirect href={"/settings" as Href} />;
  // not read yet: the page, empty, for the moment the Mac takes to answer
  if (state === undefined) return <SettingsPage title={tabTitle()}>{null}</SettingsPage>;

  const status = statusOf(state);
  const off = busy !== null;
  const resume = async () => sayAnswer("status", await ask("status", () => hands.pause(false)));
  const unlink = async () => sayAnswer("mac", await ask("mac", () => hands.unlink()));
  const open = (row: TargetRow) => {
    useHands.setState({ open: { kind: row.kind, id: row.id }, note: null });
    router.push(TARGET_ROUTE);
  };

  const folders = folderRows(state);
  const reach = FILES.line(Name, state.permissions.fullDiskAccess);

  return (
    <SettingsPage title={tabTitle()}>
      {status.kind === "new" ? (
        <StatusCard
          tone="off"
          title={STATUS.new.title}
          line={linkWhy === null ? STATUS.new.line(name) : linkWhyLine(linkWhy)}
          action={{ label: t`Set up…`, onPress: () => router.push(SETUP_ROUTE) }}
        />
      ) : status.kind === "unlinked" ? (
        <StatusCard
          tone="off"
          title={STATUS.unlinked.title}
          line={linkWhy === null ? STATUS.unlinked.line(name) : linkWhyLine(linkWhy)}
          action={{ label: t`Set up…`, onPress: () => router.push(SETUP_ROUTE), quiet: true }}
        />
      ) : status.kind === "paused" ? (
        <StatusCard
          tone="off"
          title={STATUS.paused.title}
          line={STATUS.paused.line(name)}
          action={{
            label: t`Resume…`,
            onPress: () => void resume(),
            busy: busy === "status",
            disabled: off,
            quiet: true,
            hint: PC_HERE ? t`Your PC asks you to confirm` : t`Your Mac asks you to confirm`,
          }}
        />
      ) : (
        <StatusCard
          tone={status.kind === "asking" || status.kind === "needs" ? "waiting" : "on"}
          title={status.kind === "working" ? STATUS.working.title(status.app) : STATUS[status.kind].title}
          line={status.kind === "needs" ? STATUS.needs.line(name, (status.lacks ?? []).map(lackTitle)) : STATUS[status.kind].line(name)}
          action={
            status.kind === "working"
              ? {
                  label: t`Stop`,
                  onPress: () => void pauseNow().then((answer) => sayAnswer("status", answer)),
                  hint: PC_HERE ? t`Pauses ${name} on this PC until you resume` : t`Pauses ${name} on this Mac until you resume`,
                }
              : undefined
          }
        />
      )}
      <Note at="status" />
      <PermissionNotice />
      <Note at="notice" />
      {state.reset ? (
        <Text variant="footnote" color="secondary" accessibilityRole="alert" style={styles.reset}>
          {lastWordsTogether(RESET_NOTICE())}
        </Text>
      ) : null}

      <ComputerActivity />

      {PC_HERE ? null : <FullPermission state={state} />}
      {PC_HERE ? null : <Note at="permission" />}

      <Group title={FILES.title} inset={PLATE_INSET}>
        <Row key="home" leading={<TargetIcon icon={undefined} kind="folder" />} title={FILES.home} line={reach} />
        {folders.map((row) => (
          <Row
            key={row.id}
            leading={<TargetIcon icon={undefined} kind="folder" />}
            title={row.title}
            line={row.line}
            href={TARGET_ROUTE}
            onPress={() => open(row)}
          />
        ))}
      </Group>

      {hasLogin || state.linked ? (
        <>
          <Group title={THIS_MAC.title} plain note={state.linked ? unlinkNote(name) : undefined}>
            {hasLogin ? <LoginToggle key="login" note="mac" /> : null}
            {state.linked && !PC_HERE ? <RemoteToggle key="remote" note="mac" /> : null}
            {state.linked ? <AwakeToggle key="awake" note="mac" /> : null}
            {state.linked ? (
              <Row
                key="unlink"
                tone="danger"
                title={PC_HERE ? t`Unlink this PC` : t`Unlink this Mac`}
                onPress={() => void unlink()}
                busy={busy === "mac"}
                disabled={off}
              />
            ) : null}
          </Group>
          <Note at="mac" />
        </>
      ) : null}

      <Text variant="footnote" color="tertiary" style={styles.never}>
        {lastWordsTogether(NEVER(Name))}
      </Text>
    </SettingsPage>
  );
}

const unlinkNote = (name: string): string =>
  PC_HERE
    ? t`Unlinking stops ${name} here at once. Linking again asks you on this PC.`
    : t`Unlinking stops ${name} here at once. Linking again asks you on this Mac.`;

const styles = StyleSheet.create({
  reset: { marginTop: 12, marginHorizontal: 16 },
  never: { marginTop: 32, marginHorizontal: 16 },
});
