/**
 * Obsidian in Settings → Connectors: an app like the others, with its own logo and a Connect button, in the Notes group.
 *
 *   [logo] Obsidian                          Connect     nothing yet; on a phone or a browser tab Connect says it connects from the desktop app
 *          Your notes, from a vault on a Mac             on a PC's desktop app: on this PC (./features/hands/here)
 *   [logo] Obsidian                             View     one or more vaults chosen: View opens its page
 *          2 vaults connected
 *
 * - On the desktop app, Connect opens the computer's own folder picker (a vault is a folder with a `.obsidian` folder in it, chosen as a vault;
 *   the page never sends a path). The host adds it with a vault's settings (its notes read and added to without asking) and refuses a folder
 *   that holds no vault. On a Mac, one macOS guards is kept with a line that Full Disk Access is needed (./features/hands/vaults); a PC's host
 *   guards no folder, so it never says so and that line never shows there.
 * - Connected, its page (/settings/connector?provider=obsidian) shows the vaults, each with Remove, and Add a vault. Remove only stops Sylo
 *   reaching the folder: nothing in it is touched.
 * - A phone, a browser tab, and a desktop window whose host has no hands: Connect says plainly that Obsidian connects from the Sylo desktop app on
 *   a Mac, with the download link.
 */
import { plural, t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { openSystem } from "@/core/links/open-url";
import { PC_HERE } from "@/features/hands/here";
import { Note, sayAnswer, TargetIcon } from "@/features/hands/parts";
import { ask, HANDS_HERE, hands, say, useHands } from "@/features/hands/store";
import { canAdd, VAULTS, vaultRows } from "@/features/hands/vaults";
import { ProviderRow } from "@/features/onboarding/connect/ProviderRow";
import { RELEASE } from "@/release";
import { useSession } from "@/session/session";

import { Group, Row, TextAction } from "./parts";

const AT = "vault";
const PROVIDER = "obsidian";

/** What Obsidian's row needs to know: whether this build has it, and how many vaults this computer holds (none elsewhere). */
export function useObsidian(): { here: boolean; vaults: number } {
  const state = useHands((s) => s.state);
  if (!RELEASE.computerUse) return { here: false, vaults: 0 };
  return { here: true, vaults: HANDS_HERE && state ? vaultRows(state).length : 0 };
}

/** Whether a search or a name is Obsidian's. */
export const obsidianMatches = (query: string): boolean => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const names = ["obsidian", "vault", "vaults", "notes"];
  return words.every((word) => names.some((name) => name.startsWith(word) && word.length >= 2));
};

/** Obsidian's row, as every app's: Connect where nothing is chosen yet (the desktop app opens the picker), View once a vault is. */
export function ObsidianRow({ vaults }: { vaults: number }) {
  const state = useHands((s) => s.state);
  const busy = useHands((s) => s.busy);
  const downloadPage = useSession((s) => s.endpoints?.downloadPage);
  const [elsewhere, setElsewhere] = useState(false);
  const onMac = HANDS_HERE && state !== undefined && state !== null;
  const ready = onMac && canAdd(state);
  const adding = busy === `${AT}:add`;

  const connect = async () => {
    if (!onMac) {
      setElsewhere(true);
      return;
    }
    const answer = await ask(`${AT}:add`, () => hands.choose("vault"));
    if (answer === null) return;
    if (!answer.ok) {
      sayAnswer(AT, answer);
      return;
    }
    say(AT, answer.needsFullDiskAccess === true ? VAULTS.needsDiskNote : undefined);
  };
  const line =
    vaults > 0
      ? plural(vaults, { one: "# vault connected", other: "# vaults connected" })
      : elsewhere
        ? t`Obsidian connects from the Sylo desktop app on your Mac.`
        : onMac && !ready
          ? state?.paused
            ? VAULTS.paused
            : VAULTS.needsSetup
          : PC_HERE
            ? t`Your notes, from a vault on this PC`
            : t`Your notes, from a vault on a Mac`;
  const action = vaults > 0 ? t`View` : t`Connect`;
  return (
    <View>
      <ProviderRow
        provider={PROVIDER}
        name="Obsidian"
        line={line}
        lineKey={`obsidian:${vaults}:${elsewhere}:${ready}`}
        state={adding ? "busy" : onMac && vaults === 0 && !ready ? "waiting" : "idle"}
        action={action}
        label={`Obsidian. ${line}`}
        hint={vaults > 0 ? t`Opens its vaults, and a way to add another` : onMac ? VAULTS.addHint : t`Says where Obsidian connects from`}
        onConnect={() => (vaults > 0 ? router.push({ pathname: "/settings/connector", params: { provider: PROVIDER } } as unknown as Href) : void connect())}
      />
      {elsewhere && vaults === 0 && downloadPage !== undefined ? (
        <View style={styles.under}>
          <TextAction label={VAULTS.download} name={VAULTS.download} onPress={() => void openSystem(downloadPage)} under />
        </View>
      ) : null}
      {onMac ? (
        <View style={styles.under}>
          <Note at={AT} inset={false} />
        </View>
      ) : null}
    </View>
  );
}

/** Obsidian's own page: the vaults this computer has, each with Remove, and Add a vault. */
export function ObsidianPage() {
  const state = useHands((s) => s.state);
  const busy = useHands((s) => s.busy);
  const downloadPage = useSession((s) => s.endpoints?.downloadPage);
  if (!RELEASE.computerUse) return null;
  // a phone, a browser tab, a desktop window whose host has no hands: the page says where it connects from
  if (!HANDS_HERE || state === undefined || state === null) {
    return (
      <Group title={VAULTS.group}>
        <Row
          leading={<TargetIcon icon={undefined} kind="folder" />}
          title={VAULTS.elsewhere}
          line={VAULTS.elsewhereLine}
          {...(downloadPage === undefined ? {} : { action: { label: VAULTS.download, onPress: () => void openSystem(downloadPage) } })}
        />
      </Group>
    );
  }
  const rows = vaultRows(state);
  const ready = canAdd(state);

  const add = async () => {
    const answer = await ask(`${AT}:add`, () => hands.choose("vault"));
    if (answer === null) return;
    if (!answer.ok) {
      sayAnswer(AT, answer);
      return;
    }
    say(AT, answer.needsFullDiskAccess === true ? VAULTS.needsDiskNote : undefined);
  };
  const remove = async (folder: string) => {
    sayAnswer(AT, await ask(`${AT}:remove:${folder}`, () => hands.setPolicy([{ kind: "removeFolder", folder }])));
  };

  return (
    <>
      <Group title={t`Vaults`} {...(rows.length === 0 ? { noteAbove: VAULTS.none } : {})}>
        {rows.map((row) => (
          <Row
            key={row.id}
            leading={<TargetIcon icon={undefined} kind="folder" />}
            title={row.title}
            line={row.line}
            action={{
              label: VAULTS.remove,
              name: `${VAULTS.remove} ${row.title}`,
              onPress: () => void remove(row.id),
              busy: busy === `${AT}:remove:${row.id}`,
              disabled: busy !== null,
            }}
          />
        ))}
        <Row
          key="add"
          tone="action"
          title={VAULTS.add}
          line={ready ? undefined : state.paused ? VAULTS.paused : VAULTS.needsSetup}
          onPress={() => void add()}
          busy={busy === `${AT}:add`}
          disabled={busy !== null || !ready}
          accessibilityHint={VAULTS.addHint}
        />
      </Group>
      <Note at={AT} inset={false} />
    </>
  );
}

const styles = StyleSheet.create({
  under: { paddingStart: 68, paddingEnd: 16, paddingBottom: 8 },
});
