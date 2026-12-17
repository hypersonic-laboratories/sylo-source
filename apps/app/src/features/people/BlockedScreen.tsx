/**
 * Settings › Privacy › Blocked people: the accounts the person blocked, newest first, each with Unblock (./blocks.ts). Someone blocked from
 * their contact page is listed by the name and creature their card showed (core/people `blocked-name`, kept until they're unblocked); anyone
 * else as "Someone you blocked" (no account id is ever shown, rule 32).
 *
 *   Blocked people
 *   Someone you block can’t reach you with an invite, and is never told.
 *   ┌ (🦊) Sam                                    Unblock ┐
 *   │      Blocked Dec 16, 2026                           │
 *   │ Someone you blocked                        Unblock  │
 *   │ Blocked Nov 19, 2026                                │
 *   └─────────────────────────────────────────────────────┘
 *
 *   (none)   You haven’t blocked anyone.
 *            When you block someone, they’re listed here.
 *
 * Unblock waits for the backend before the row goes, and says so; a refused or unanswered one keeps the row and says it didn't go through. A
 * browser logged in through a phone can't sign a block, so there the page says the list is kept on the phone, with no Try again.
 * The same in lab and in the default mode.
 */
import { Trans } from "@lingui/react/macro";
import { useEffect, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import { drawnCreature } from "@/core/people/contact-store";
import { announce } from "@/design";
import { LOADING_BLOCK, NOTE_BLOCK } from "@/features/settings/activity/layout";
import { ErrorLine, Group, Row, SettingsPage } from "@/features/settings/parts";
import { i18n } from "@/i18n";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { Button, Skeleton, SkeletonText, Text } from "@/ui";
import { BLOCKED_WORDS, type BlocksProblem, blocksView, createBlocks } from "./blocks";
import { CreatureDisc } from "./PeopleParts";

export function BlockedScreen() {
  useLanguageUpdates();
  const people = useSession((s) => s.people);
  // the names kept for blocked contacts, where this build links people
  const links = useSession((s) => s.links);
  // a browser logged in through a phone never has a people source: its list is the phone's
  const companion = useSession((s) => s.companion !== undefined);
  // one store per visit, and a new one for another session's backend
  const store = useMemo(() => createBlocks(() => people, { companion, links: () => links }), [people, companion, links]);
  const status = useStore(store, (s) => s.status);
  const blocks = useStore(store, (s) => s.blocks);
  const names = useStore(store, (s) => s.names);
  const problem = useStore(store, (s) => s.problem);
  const unblocking = useStore(store, (s) => s.unblocking);
  const unblockFailed = useStore(store, (s) => s.unblockFailed);
  useEffect(() => {
    void store.getState().load();
  }, [store]);
  // made again when the language changes
  const locale = i18n.locale;
  const view = useMemo(() => blocksView({ status, blocks, problem, names }), [status, blocks, problem, names, locale]);

  const unblock = (account: string) => {
    void store
      .getState()
      .unblock(account)
      .then((done) => announce(done ? BLOCKED_WORDS.unblocked() : BLOCKED_WORDS.unblockFailed(), done ? { shownIn: "live-region" } : { assertive: true }));
  };

  return (
    <SettingsPage title={BLOCKED_WORDS.title()}>
      <Text variant="footnote" color="secondary" style={styles.note}>
        {BLOCKED_WORDS.note()}
      </Text>
      {view.kind === "list" ? (
        <Group plain={view.rows.every((row) => row.creature === undefined)}>
          {view.rows.map((row) => (
            <Row
              key={row.account}
              {...(row.creature === undefined ? {} : { leading: <CreatureDisc creature={drawnCreature(row.creature)} /> })}
              title={row.title}
              line={unblockFailed === row.account ? BLOCKED_WORDS.unblockFailed() : row.line}
              action={{
                label: BLOCKED_WORDS.unblock(),
                name: row.unblockName,
                onPress: () => unblock(row.account),
                busy: unblocking === row.account,
                disabled: unblocking !== undefined,
              }}
            />
          ))}
        </Group>
      ) : null}
      {view.kind === "empty" ? (
        <View style={styles.block} accessibilityLiveRegion="polite" testID="blocked-empty">
          <Text variant="headline" accessibilityRole="header">
            <Trans>You haven’t blocked anyone.</Trans>
          </Text>
          <Text variant="subheadline" color="secondary">
            <Trans>When you block someone, they’re listed here.</Trans>
          </Text>
        </View>
      ) : null}
      {view.kind === "problem" ? <Problem problem={view.problem} onAgain={() => void store.getState().load()} /> : null}
      {view.kind === "loading" ? (
        <View style={styles.loading}>
          <Skeleton
            loading
            label={BLOCKED_WORDS.loading()}
            bones={
              <View style={styles.bones}>
                <SkeletonText variant="body" widths={["64%"]} />
                <SkeletonText variant="body" widths={["52%"]} />
              </View>
            }
          >
            {null}
          </Skeleton>
        </View>
      ) : null}
    </SettingsPage>
  );
}

function Problem({ problem, onAgain }: { problem: BlocksProblem; onAgain: () => void }) {
  const line = problem === "offline" ? BLOCKED_WORDS.offline() : problem === "on-phone" ? BLOCKED_WORDS.onPhone() : BLOCKED_WORDS.unavailable();
  useEffect(() => announce(line, { shownIn: "live-region" }), [line]);
  if (problem === "on-phone") {
    // not a failure, and nothing to try again: where the list is
    return (
      <View style={styles.block} accessibilityLiveRegion="polite" testID="blocked-on-phone">
        <Text variant="subheadline" color="secondary">
          {line}
        </Text>
      </View>
    );
  }
  return (
    <View style={styles.block} accessibilityLiveRegion="polite">
      <ErrorLine text={line} />
      <Button variant="secondary" block={false} label={BLOCKED_WORDS.again()} onPress={onAgain} />
    </View>
  );
}

const styles = StyleSheet.create({
  note: { marginHorizontal: 16, marginBottom: 20 },
  block: NOTE_BLOCK,
  loading: LOADING_BLOCK,
  bones: { gap: 18, alignSelf: "stretch" },
});
