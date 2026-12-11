/**
 * One chosen folder (pushed from Computer use): a row for each kind of action, each Allow · Ask · Deny. Apps have no page: any app can be used
 * once the computer's own system allows it.
 *
 *   ~/Documents
 *   ┌ Read files                      ( Allow | Ask | Deny ) ┐
 *   │ Make and change files           ( Allow | Ask | Deny ) │
 *   │ Move to the Trash               ( Allow | Ask | Deny ) │   on a PC: Move to the Recycle Bin (./words, ./here)
 *   └─────────────────────────────────────────────────────────┘
 *   Remove ~/Documents
 *
 * - Whatever a folder is set to, the computer asks before a replace or the bin outside the Sylo folder once the task read from outside.
 * - A choice that tightens shows at once and holds if the computer says so. One that loosens shows as waiting (an outlined thumb, "Waiting for
 *   your OK on this Mac…", or this PC) while the computer's own confirmation is up, and settles on whatever it says afterwards: back where it
 *   was on a No.
 * - Which folder is open is kept in the store, never in the address. With none (a reload), or once the computer's list no longer has it
 *   (removed here, or its settings reset), the page goes back to Computer use.
 *
 * Dev: `?open=folder:1` opens the made-up Mac's nth folder.
 */

import { t } from "@lingui/core/macro";
import { type Href, Redirect, router, useLocalSearchParams } from "expo-router";
import { useEffect, useLayoutEffect } from "react";
import { Group, Row, SettingsPage } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { FOLDER_CLASSES } from "./model";
import { Note, PolicyRow, sayAnswer, useDevReducedMotion } from "./parts";
import { ask, HANDS_HERE, hands, useHands } from "./store";
import { folderClassTitle, offLimitsNote, tabTitle } from "./words";

const BACK = "/settings/computer" as Href;

export function AppPolicyScreen() {
  useLanguageUpdates();
  const name = useAgentName();
  const Name = sentenceCase(name);
  const params = useLocalSearchParams<{ open?: string }>();
  const state = useHands((s) => s.state);
  const target = useHands((s) => s.open);
  const busy = useHands((s) => s.busy);
  useDevReducedMotion();

  // dev: a headless look at one target's page, by its place in the made-up Mac's lists
  useLayoutEffect(() => {
    if (!__DEV__ || !params.open || !state || target) return;
    const [, index] = params.open.split(":");
    const id = state.folders[Number(index)]?.folder;
    if (id) useHands.setState({ open: { kind: "folder", id } });
  }, [params.open, state, target]);

  if (!HANDS_HERE || state === null) return <Redirect href={"/settings" as Href} />;
  if (state === undefined || (__DEV__ && params.open && !target)) return <SettingsPage title={tabTitle()}>{null}</SettingsPage>;

  const folder = target?.kind === "folder" ? state.folders.find((one) => one.folder === target.id) : undefined;
  if (!folder) return <Leave />;

  const at = `folder:${folder.folder}`;
  const remove = async () => {
    const answer = await ask(`${at}:remove`, () => hands.setPolicy([{ kind: "removeFolder", folder: folder.folder }]));
    // removed: the Mac's list no longer has it, and the page leaves by itself (below)
    sayAnswer(`${at}:remove`, answer);
  };
  const removing = busy === `${at}:remove`;
  const off = busy !== null;

  const path = folder.folder;
  return (
    <SettingsPage title={path}>
      <Group title={t`What ${name} may do in ${path}`} plain note={offLimitsNote()}>
        {FOLDER_CLASSES.map((cls) => (
          <PolicyRow key={cls} kind="folder" id={path} cls={cls} title={folderClassTitle()[cls]} actual={folder[cls]} />
        ))}
      </Group>
      <Note at={at} />
      <Group plain note={t`${Name} can’t use files here once it’s removed. The files themselves stay where they are.`}>
        <Row tone="danger" title={t`Remove ${path}`} onPress={() => void remove()} busy={removing} disabled={off} />
      </Group>
    </SettingsPage>
  );
}

/** Back to Computer use: the page under this one where there is one, never a second copy of it on top. */
function Leave() {
  useEffect(() => {
    router.dismissTo(BACK);
  }, []);
  return null;
}
