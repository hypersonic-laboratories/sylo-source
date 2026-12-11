/**
 * Routines: Tasks' section for what your Sylo does at set times, below To Do and Now and above Done, headed and folded as they are (./SectionHead.tsx):
 * a dot, "Routines", how many, and a chevron. The rows are features/routines/RoutinesList.tsx, drawn from the routines view; a row opens the routine's page.
 *
 * - The two that come with Sylo are here from the first day, as ordinary rows saying "Comes with Sylo". A new routine starts as a message you finish in Chat.
 * - Where there is no chat, or your Sylo hasn't listed routines on this connection yet, there is no section: nothing here to say, and nothing to tap that would
 *   not work. Where this device has no routines core (the web page) the section is the same list, read-only: no pause, delete or edit that could not go through.
 * - A request that waits for the person's signature is the first row; it opens its card in Chat (./show-card.ts).
 * - Folded or not is kept for this run of the app with the other sections' (./sections.ts).
 */

import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { useTheme } from "@/design";
import { newRoutineDraft, routineHref } from "@/features/routines/model";
import { RoutinesList } from "@/features/routines/RoutinesList";
import { showCard } from "@/features/routines/show-card";
import { useRoutinesSource } from "@/features/routines/source";
import { useLanguageUpdates } from "@/i18n/Provider";
import { currentUrlParam } from "@/nav/url-tab";
import { useAgentName } from "@/state/onboarding";
import { openInChat } from "./handoff";
import { useListMotion } from "./motion";
import { SectionHead } from "./SectionHead";
import { useFolded } from "./sections";

export function RoutinesSection({ now }: { now: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { enter, exit } = useListMotion();
  const name = useAgentName();
  const { view } = useRoutinesSource(now, name);
  // the sample build's dev state (`?routines=defaults`) goes with the row to its page, which reads the same routines. Read as the row is pressed, never
  // subscribed to: Tasks stays mounted under the other tabs, and the address's params as a hook drew this section again on every tab switch
  const openRoutine = (id: string) => router.push(routineHref(id, currentUrlParam("routines")));
  const open = useFolded((s) => !s.folded.routines);
  const toggle = useFolded((s) => s.toggle);
  if (view.status !== "ready") {
    return null;
  }
  const count = view.groups.reduce((all, group) => all + group.rows.length, 0);
  return (
    <View>
      <Rule />
      <View style={styles.section}>
        <SectionHead title={t`Routines`} count={count} dot={colors.status.warningSolid} tone="secondary" open={open} onPress={() => toggle("routines")} />
        {open ? (
          <Animated.View entering={enter} exiting={exit}>
            <RoutinesList view={view} onSelect={openRoutine} onWaiting={showCard} onNew={() => openInChat(newRoutineDraft())} />
          </Animated.View>
        ) : null}
      </View>
    </View>
  );
}

function Rule() {
  const { colors } = useTheme();
  return <View style={[styles.rule, { backgroundColor: colors.separator }]} />;
}

const styles = StyleSheet.create({
  section: { paddingTop: 20, paddingBottom: 8 },
  rule: { height: StyleSheet.hairlineWidth, marginTop: 12 },
});
