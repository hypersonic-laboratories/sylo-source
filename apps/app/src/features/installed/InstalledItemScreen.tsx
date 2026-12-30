/**
 * One item's own page, for what comes with Sylo and for installed skills and souls (an installed app's is the app's own detail page, with its permissions and keys): a
 * centred head with the tile, name and where it came from; its actions; three facts; what it is; what it can and cannot do. Source is told here and not in Manage apps.
 *
 *   /settings/installed-item?kind=app|skill|soul&id=<id>&origin=builtin|pod
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { appById, removePodOther, setPodBuiltin, useBundleHead, useDevSeed } from "@/apps/registry";
import { useTheme } from "@/design";
import { UninstallSheet } from "@/features/apps/UninstallSheet";
import { useRemoveApp } from "@/features/apps/use-remove-app";
import { Facts, GUTTER, ItemHead, Lines } from "@/features/apps-host/item-parts";
import { BLOCK_AIR } from "@/features/settings/page-air";
import { useSoulSource } from "@/features/sylo/customize/soul/use-soul";
import { openYourSylo } from "@/features/sylo/open";
import { openInChat } from "@/features/things/handoff";
import { useLanguageUpdates } from "@/i18n/Provider";
import { type AppId, recordId } from "@/nav/apps";
import { Button, Text } from "@/ui";
import { Group, Row, SettingsPage } from "../settings/parts";
import { soulAsk } from "./InstalledScreen";
import { builtinAppAbout, isOwnSoul, kindWord, placeWord, sourceWord } from "./model";
import { ItemTile } from "./parts";
import { type Entry, ownSoulName, useEntries } from "./use-entries";

/** The figures an installed pod app's page shows (Sparks a week, room kept, last used), read by the route, which may reach into the app's folder; an empty id asks nothing of the pod. */
export type PodFigures = (registryId: string) => { readonly sparksWeek: string; readonly storage: string; readonly lastUsed: string };

export function InstalledItemScreen({ usePodFigures }: { usePodFigures: PodFigures }) {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ kind?: string; id?: string; origin?: string; seed?: string }>();
  useDevSeed(params.seed);
  const lists = useEntries();
  const all = [...lists.apps, ...lists.skills, ...lists.souls];
  // set when this page took the item out: the page then leaves quietly instead of saying it is gone
  const [removed, setRemoved] = useState(false);
  const entry = all.find((each) => each.kind === params.kind && each.id === params.id && each.origin === (params.origin === "pod" ? "pod" : "builtin"));
  if (entry === undefined) {
    if (removed) return null;
    return (
      <SettingsPage title={t`Not found`}>
        <Text variant="body" color="secondary" align="center" style={styles.gone} testID="installed-gone">
          {t`This one is not installed any more.`}
        </Text>
      </SettingsPage>
    );
  }
  return (
    <Item entry={entry} usePodFigures={usePodFigures} soulEdited={lists.soulEdited} soulEditable={lists.soulEditable} onRemoved={() => setRemoved(true)} />
  );
}

function Item({
  entry,
  usePodFigures,
  soulEdited,
  soulEditable,
  onRemoved,
}: {
  entry: Entry;
  usePodFigures: PodFigures;
  soulEdited: boolean;
  soulEditable: boolean;
  onRemoved: () => void;
}) {
  const { colors } = useTheme();
  const name = isOwnSoul(entry) ? ownSoulName() : entry.name;
  const head = useBundleHead(entry.origin === "pod" ? entry.id.replace(/^a-/u, "") : "");
  const soul = useSoulSource();
  // an app the pod holds shows what it costs and keeps, as its own detail page does (Place and Kind are in Manage apps)
  const podId = entry.kind === "app" && entry.origin === "pod" ? entry.id.replace(/^a-/u, "") : "";
  const usage = usePodFigures(podId);
  const removeApp = useRemoveApp();
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);

  const builtinApp = entry.kind === "app" ? builtinAppAbout(entry.id) : undefined;
  const about = builtinApp?.about ?? head?.description ?? (entry.kind === "skill" ? entry.line : undefined) ?? ownSoulAbout(entry);
  const can = builtinApp?.can ?? head?.can ?? [];
  const cannot = builtinApp?.cannot ?? head?.cannot ?? [];
  // only an app that is added (Remote) or installed leaves; what comes with Sylo is moved or hidden, a skill turned off, a soul reset
  const leaves = entry.origin === "pod" || (entry.kind === "app" && appById(recordId(entry.id as AppId))?.kind === "addable");

  const confirmed = async () => {
    setBusy(true);
    const result = entry.kind === "app" ? await removeApp(entry.id) : (await removePodOther(entry.id)) ? "done" : "failed";
    setBusy(false);
    setAsked(false);
    if (result !== "done") {
      setFailed(result === "waiting" ? t`Your apps are still loading. Try again in a moment.` : t`Couldn't remove it. Try again in a moment.`);
      return;
    }
    onRemoved();
    if (router.canGoBack()) router.back();
    else router.replace("/settings/installed" as Href);
  };

  const facts =
    entry.kind === "app" && podId !== ""
      ? [
          { key: t`Sparks a week`, value: usage.sparksWeek },
          { key: t`Room kept`, value: usage.storage },
          { key: t`Last used`, value: usage.lastUsed },
        ]
      : entry.kind === "app"
        ? [
            { key: t({ message: "Place", context: "where it shows in the app" }), value: placeWord(entry.group ?? null) ?? t`Not shown` },
            { key: t`Source`, value: sourceWord(entry.source) },
            { key: t`Kind`, value: kindWord("app") },
          ]
        : entry.kind === "skill"
          ? [
              { key: t({ message: "Now", context: "how it stands now" }), value: entry.replaced === true ? t`Replaced` : entry.off === true ? t`Off` : t`On` },
              { key: t`Source`, value: sourceWord(entry.source) },
              { key: t`Kind`, value: kindWord("skill") },
            ]
          : [
              { key: t({ message: "Now", context: "how it stands now" }), value: entry.active === true ? t`In use` : t`Not in use` },
              { key: t`Source`, value: sourceWord(entry.source) },
              { key: t`Kind`, value: kindWord("soul") },
            ];

  return (
    <SettingsPage title={kindWord(entry.kind)}>
      <View style={styles.bleed}>
        <ItemHead tile={<ItemTile kind={entry.kind} id={entry.id} size={84} />} title={name} source={sourceWord(entry.source)} />
        <Facts facts={facts} />
        <View style={[styles.actions, { paddingHorizontal: GUTTER }]}>
          {entry.kind === "skill" && entry.origin === "builtin" && entry.replaced !== true ? (
            <Button
              label={entry.off === true ? t`Turn on` : t`Turn off`}
              variant={entry.off === true ? "accent" : "soft"}
              size="compact"
              block={false}
              onPress={() => void setPodBuiltin(entry.id, entry.off === true)}
              testID="installed-toggle"
            />
          ) : null}
          {entry.kind === "soul" && entry.active !== true && entry.origin === "pod" ? (
            <Button label={t`Use this soul`} variant="accent" size="compact" block={false} onPress={() => openInChat(soulAsk(name))} testID="installed-use" />
          ) : null}
          {isOwnSoul(entry) && soulEditable ? (
            <Button
              label={t`Edit`}
              variant="soft"
              size="compact"
              block={false}
              onPress={() => openYourSylo({ section: "customize" })}
              testID="installed-edit"
            />
          ) : null}
          {isOwnSoul(entry) && soulEdited && soulEditable ? (
            <Button label={t`Reset to default`} variant="soft" size="compact" block={false} onPress={() => soul.save(null)} testID="installed-reset" />
          ) : null}
          {leaves ? (
            <Button label={t`Uninstall`} variant="danger" size="compact" block={false} onPress={() => setAsked(true)} testID="installed-uninstall" />
          ) : null}
        </View>
        {entry.kind === "app" && !leaves ? (
          <Text variant="footnote" color="tertiary" style={[styles.note, { paddingHorizontal: GUTTER }]}>
            {t`Part of Sylo. It can be moved or hidden in Manage apps, not uninstalled.`}
          </Text>
        ) : null}
        {entry.kind === "skill" && entry.replaced === true ? (
          <Text variant="footnote" color="tertiary" style={[styles.note, { paddingHorizontal: GUTTER }]}>
            {t`Your own version is used instead.`}
          </Text>
        ) : null}
        {failed === null ? null : (
          <Text variant="footnote" style={[styles.note, { paddingHorizontal: GUTTER, color: colors.status.dangerText }]} accessibilityLiveRegion="polite">
            {failed}
          </Text>
        )}
        {about === undefined ? null : (
          <Text variant="subheadline" color="secondary" style={[styles.about, { paddingHorizontal: GUTTER }]} testID="installed-about">
            {about}
          </Text>
        )}
        <Lines heading={t`What it can do`} lines={can} mark="can" testID="installed-can" />
        <Lines heading={t`What it cannot do`} lines={cannot} mark="cannot" testID="installed-cannot" />
        {entry.kind === "app" && entry.origin === "pod" ? (
          <Group>
            <Row title={t`Permissions, keys and activity`} href={`/apps/${entry.id}?view=details` as Href} />
          </Group>
        ) : null}
      </View>
      <UninstallSheet
        app={
          asked ? { id: entry.id, label: name, ...(entry.kind === "app" ? {} : { note: t`Your Sylo stops using it. You can install it again later.` }) } : null
        }
        busy={busy}
        onConfirm={() => void confirmed()}
        onCancel={() => setAsked(false)}
      />
    </SettingsPage>
  );
}

/** What your Sylo's own soul is, said under its name. */
function ownSoulAbout(entry: Entry): string | undefined {
  return isOwnSoul(entry) ? t`How your Sylo sounds: its personality. Edit it, or reset it to the one every Sylo starts with.` : undefined;
}

const styles = StyleSheet.create({
  // the page's own side margin is taken back: the family's parts keep their own (the same 16 as the permission sheet)
  bleed: { marginTop: BLOCK_AIR, marginHorizontal: -16 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 14 },
  note: { marginTop: 10 },
  about: { marginTop: 20, lineHeight: 21 },
  gone: { padding: 24 },
});
