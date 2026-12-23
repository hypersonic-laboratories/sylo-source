/**
 * Apps, skills & souls: everything installed on your Sylo, one segment each. A row is the item's tile, its name and where it came from; the one control its kind has sits
 * at its end (a skill's switch, a soul's Use, an app's chevron) and a press on the row opens the item's own page (./InstalledItemScreen.tsx). Where an app sits in the bar
 * is Manage apps' to say, and the note under the apps says so.
 *
 *   /settings/installed?seg=apps|skills|souls
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useAppsRecord } from "@/apps/record";
import { APPS, setPodBuiltin, useDevSeed } from "@/apps/registry";
import { CONTROL_AIR } from "@/features/settings/page-air";
import { openInChat } from "@/features/things/handoff";
import { useLanguageUpdates } from "@/i18n/Provider";
import { type AppId, groupOf } from "@/nav/apps";
import { appSpec } from "@/nav/tabs";
import { useApps } from "@/nav/use-apps";
import { Button, Segmented, Switch, Text } from "@/ui";
import { Group, Row, SettingsPage } from "../settings/parts";
import {
  ADD_WAIT_MS,
  type AddRefusal,
  addedLine,
  addRefusalWords,
  addRows,
  afterAdd,
  hiddenWhileJustAdded,
  isOwnSoul,
  itemHref,
  type Kind,
  kindOf,
  segmentOf,
  sourceWord,
  stillWaiting,
} from "./model";
import { ItemTile } from "./parts";
import { type Entry, ownSoulName, useEntries } from "./use-entries";

/** What the composer is filled with to put an installed soul to use. */
export const soulAsk = (name: string): string => t`Use the ${name} soul`;

export const nameOf = (entry: Entry): string => (isOwnSoul(entry) ? ownSoulName() : entry.name);

export function InstalledScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ seg?: string; seed?: string }>();
  const seededRemote = useDevSeed(params.seed) === true;
  const kind = kindOf(params.seg);
  const lists = useEntries();
  const record = useAppsRecord();
  // an app added a moment ago is in "Add to your apps" with its place and an Open: its row in the list above waits for the screen to be opened again
  const [justAdded, setJustAdded] = useState<readonly string[]>([]);
  const rows = kind === "app" ? hiddenWhileJustAdded(lists.apps, justAdded) : kind === "skill" ? lists.skills : lists.souls;
  const { placement } = useApps();
  // an add the record has not taken says why instead of doing nothing
  const [refusal, setRefusal] = useState<AddRefusal | undefined>(undefined);
  const waiting = stillWaiting(justAdded, record.added);
  // an Add the record never brings back (held for keys, a connection gone) stops spinning and says so: sent and not answered, or not sent as the link went down
  useEffect(() => {
    if (waiting.length === 0) return;
    const timer = setTimeout(() => {
      setJustAdded((held) => held.filter((id) => !waiting.includes(id)));
      setRefusal(record.linked ? "not_answered" : "not_ready");
    }, ADD_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting.join(",")]);
  const toAdd = kind === "app" ? addRows(APPS, record.added, justAdded) : [];
  const flip = (entry: Entry, on: boolean) => void setPodBuiltin(entry.id, on);
  return (
    <SettingsPage title={t`Apps, skills & souls`}>
      <View style={styles.seg}>
        <Segmented<Kind>
          label={t`What to show`}
          value={kind}
          onChange={(next) => router.setParams({ seg: segmentOf(next) })}
          options={[
            { id: "app", label: t`Apps` },
            { id: "skill", label: t`Skills` },
            { id: "soul", label: t`Souls` },
          ]}
        />
      </View>
      <Group
        note={
          rows.length === 0
            ? kind === "skill"
              ? t`No skills yet.`
              : t`Nothing here yet.`
            : kind === "app"
              ? t`Where an app sits in the bar is set in Manage apps.`
              : kind === "skill"
                ? t`Turn a skill off and your Sylo stops using it.`
                : t`A soul sets how your Sylo sounds. One is in use at a time.`
        }
      >
        {rows.map((entry) => {
          const name = nameOf(entry);
          return (
            <Row
              key={`${entry.origin}:${entry.id}`}
              leading={<ItemTile kind={entry.kind} id={entry.id} size={38} />}
              title={name}
              line={sourceWord(entry.source)}
              lineOne
              // a row with a control of its own has no chevron: its press opens the page all the same
              {...(entry.kind === "app" ? { href: itemHref(entry) } : { onPress: () => router.push(itemHref(entry)) })}
              {...(entry.kind === "skill" && entry.origin === "builtin" && entry.replaced !== true
                ? {
                    trailing: (
                      <Switch
                        value={entry.off !== true}
                        onValueChange={(on) => flip(entry, on)}
                        accessibilityLabel={entry.off === true ? t`${name}, off` : t`${name}, on`}
                        testID={`installed-switch-${entry.id}`}
                      />
                    ),
                  }
                : entry.kind === "soul" && (entry.active === true || !isOwnSoul(entry))
                  ? {
                      trailing:
                        entry.active === true ? (
                          <Text variant="subheadline" color="secondary" testID={`installed-in-use-${entry.id}`}>
                            {t`In use`}
                          </Text>
                        ) : (
                          <Button
                            label={t`Use`}
                            variant="soft"
                            size="compact"
                            block={false}
                            onPress={() => openInChat(soulAsk(name))}
                            testID={`installed-use-${entry.id}`}
                          />
                        ),
                    }
                  : { chevron: true })}
            />
          );
        })}
      </Group>
      {toAdd.length > 0 ? (
        <Group title={t`Add to your apps`} {...(refusal === undefined ? {} : { note: addRefusalWords(refusal) })}>
          {toAdd.map(({ app, added }) =>
            added ? (
              <Row
                key={app.id}
                title={app.name}
                line={addedLine(groupOf(placement, app.id as AppId))}
                trailing={
                  <Button
                    label={t`Open`}
                    variant="soft"
                    size="compact"
                    block={false}
                    onPress={() => router.navigate(appSpec(app.id as AppId).href)}
                    testID={`installed-open-${app.id}`}
                  />
                }
              />
            ) : seededRemote || record.bar(app.id) !== undefined ? (
              <Row key={app.id} title={app.name} line={addRefusalWords("device_required")} />
            ) : (
              <Row
                key={app.id}
                title={app.name}
                trailing={
                  <Button
                    label={t`Add`}
                    variant="soft"
                    size="compact"
                    block={false}
                    loading={justAdded.includes(app.id)}
                    onPress={() => {
                      const next = afterAdd(record.add(app.id), app.id, justAdded, record.bar(app.id));
                      setRefusal(next.refusal);
                      setJustAdded(next.justAdded);
                    }}
                    testID={`installed-add-${app.id}`}
                  />
                }
              />
            ),
          )}
        </Group>
      ) : null}
      {/* the way to Manage apps on every build: the sidebar reorders the apps it shows, and this is where one that is not shown is brought back */}
      {kind === "app" ? (
        <Group>
          <Row title={t`Manage apps`} line={t`Which apps sit in the bar, in the sidebar, or are not shown`} href={"/manage-apps" as Href} />
        </Group>
      ) : null}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  seg: { marginTop: CONTROL_AIR },
});
