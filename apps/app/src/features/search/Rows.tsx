/**
 * One result row of the search, the same bones for every kind: a round icon, the title with the words found in bold, a line
 * under it, the time at the end. A message's excerpt takes the title's place with the chat it is in under it.
 *
 *   ┌────────────────────────────────────────────┐
 *   │ (◌)  Saturday bakery                  2h   │   conversation: its name · side chat
 *   │ (◌)  …a big pot of **saturday**…      3d   │   message: the excerpt · the chat it is in
 *   │ (M)  Maya                                  │   Mepedia page: its avatar, name · what it is to you
 *   │ (≡)  Maya likes **guinness**               │   fact: the line · on which page
 *   │ (○)  Renew passport                        │   task: its mark, title · where it stands
 *   └────────────────────────────────────────────┘
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { useAgentName } from "@/presence";
import { PressableScale, Text } from "@/ui";
import { titleWords } from "../../fx/plain-title";
import { hitLabel, markedRuns, threadName } from "../chat/search/model";
import { stampLabel } from "../chat/stamps";
import { PageAvatar } from "../mepedia/PageAvatar";
import { useSideChats } from "../sidechats/store";
import { ThingMark } from "../things/ThingMark";
import type { ThingState } from "../things/types";
import { markRuns, type Run, windowRuns } from "./model";
import type { Result } from "./open";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
const DISC = 36;

/** Runs as bold-marked text. The runs are the text's, in order, and never move: their place is their key. */
export function Marked({ runs, variant, base, strong }: { runs: readonly Run[]; variant: "body" | "footnote"; base: string; strong: string }) {
  return runs.map((run, index) =>
    run.marked ? (
      <Text key={index} variant={variant} style={{ color: strong, fontWeight: "600" }}>
        {run.text}
      </Text>
    ) : (
      <Text key={index} variant={variant} style={{ color: base }}>
        {run.text}
      </Text>
    ),
  );
}

export function Disc({ children }: { children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.disc, { backgroundColor: colors.bg.sunken }]} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      {children}
    </View>
  );
}

export function Frame({
  icon,
  title,
  line,
  at,
  label,
  hint,
  onPress,
  titleLines = 1,
}: {
  icon: ReactNode;
  title: ReactNode;
  line: string | null;
  at: string | null;
  label: string;
  hint: string;
  onPress: () => void;
  titleLines?: number;
}) {
  const { colors } = useTheme();
  return (
    <PressableScale onPress={onPress} pressScale="pressLarge" accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint} style={styles.row}>
      {icon}
      <View style={styles.text}>
        <Text variant="body" numberOfLines={titleLines} style={{ color: colors.text.primary }}>
          {title}
        </Text>
        {line ? (
          <Text variant="footnote" numberOfLines={1} style={{ color: colors.text.secondary }}>
            {line}
          </Text>
        ) : null}
      </View>
      {at ? (
        <Text variant="footnote" style={{ color: colors.text.tertiary }}>
          {at}
        </Text>
      ) : null}
    </PressableScale>
  );
}

/** What a task's state says in a few words. */
const stateWord = (state: ThingState): string | undefined => {
  switch (state) {
    case "needs":
      return t`Needs you`;
    case "on":
      return t`In progress`;
    case "watching":
      return t`Watching`;
    case "done":
      return t`Done`;
    case "stopped":
      return t`Stopped`;
    case "failed":
      return t`Didn’t finish`;
    case "ended":
      return t`Over`;
    default:
      return undefined;
  }
};

/** What a screen reader says of each kind of row: the row's own words, then what kind it is. */
const conversationLabel = (title: string, main: boolean): string => (main ? t`${title}, main chat` : t`${title}, side chat`);
const sayerLine = (who: string, where: string): string => t`${who} · ${where}`;
const pageLabel = (name: string): string => t`${name}, Mepedia page`;
const onPage = (name: string): string => t`On ${name}`;
const factLabel = (text: string, name: string): string => t`${text}, on ${name}`;
const taskLabel = (title: string, state: string | undefined): string => (state === undefined ? t`${title}, task` : t`${title}, ${state}`);

export function ResultRow({ result, query, onPress }: { result: Result; query: string; onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  const threads = useSideChats((s) => s.threads);
  const now = Date.now();
  const bubble = <SymbolView name={sym("bubble.left", "chat_bubble")} size={16} weight="medium" tintColor={colors.text.secondary} />;
  switch (result.kind) {
    case "conversation": {
      const main = result.id === null;
      return (
        <Frame
          icon={<Disc>{bubble}</Disc>}
          title={<Marked runs={markRuns(titleWords(result.title), query)} variant="body" base={colors.text.primary} strong={colors.text.primary} />}
          line={main ? t`Your main conversation` : result.archived ? t`Side chat · archived` : t`Side chat`}
          at={main ? null : stampLabel(result.at, now)}
          label={conversationLabel(titleWords(result.title), main)}
          hint={t`Opens the chat`}
          onPress={onPress}
        />
      );
    }
    case "message": {
      const side = threadName(result.hit, threads);
      const where = side ?? t`Main chat`;
      const when = stampLabel(result.hit.at, now);
      return (
        <Frame
          icon={<Disc>{<SymbolView name={sym("text.bubble", "sms")} size={16} weight="medium" tintColor={colors.text.secondary} />}</Disc>}
          title={
            <Marked
              runs={windowRuns(markedRuns(result.hit.excerpt, result.hit.marks))}
              variant="body"
              base={colors.text.secondary}
              strong={colors.text.primary}
            />
          }
          titleLines={2}
          line={sayerLine(result.hit.from === "person" ? t`You` : name, where)}
          at={when}
          label={hitLabel(result.hit, side, when, name)}
          hint={t`Opens the message`}
          onPress={onPress}
        />
      );
    }
    case "page":
      return (
        <Frame
          icon={<PageAvatar page={result.page} size={DISC} />}
          title={<Marked runs={markRuns(result.page.name, query)} variant="body" base={colors.text.primary} strong={colors.text.primary} />}
          line={result.page.second}
          at={null}
          label={pageLabel(result.page.name)}
          hint={t`Opens the page`}
          onPress={onPress}
        />
      );
    case "fact":
      return (
        <Frame
          icon={<Disc>{<SymbolView name={sym("text.quote", "format_quote")} size={16} weight="medium" tintColor={colors.text.secondary} />}</Disc>}
          title={<Marked runs={windowRuns(markRuns(result.line.text, query))} variant="body" base={colors.text.secondary} strong={colors.text.primary} />}
          titleLines={2}
          line={onPage(result.page.name)}
          at={null}
          label={factLabel(result.line.text, result.page.name)}
          hint={t`Opens the page`}
          onPress={onPress}
        />
      );
    case "task": {
      const state = result.task.state as ThingState;
      return (
        <Frame
          icon={
            <Disc>
              <ThingMark state={state} size={20} quiet />
            </Disc>
          }
          title={<Marked runs={markRuns(titleWords(result.task.title), query)} variant="body" base={colors.text.primary} strong={colors.text.primary} />}
          line={stateWord(state) ?? null}
          at={null}
          label={taskLabel(titleWords(result.task.title), stateWord(state))}
          hint={t`Opens the task`}
          onPress={onPress}
        />
      );
    }
  }
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, paddingVertical: 8, minHeight: 56 },
  disc: { width: DISC, height: DISC, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  text: { flex: 1, gap: 1 },
});
