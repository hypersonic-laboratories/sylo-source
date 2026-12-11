/**
 * /app-card?state=<building|installed|failed|all>, testing builds only (the build flag of pod apps; a store build redirects): the app a task is making, drawn as the chat draws it
 * (features/chat/AppCard.tsx) from the rows `startedRows` builds from a run book, over an empty page. For looking at each state on a device whose chat has no backend to connect to.
 */
import { Redirect, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "@/design";
import { AppCard } from "@/features/chat/AppCard";
import { appCardBook, appCardInstalled } from "@/features/chat/dev/app-card";
import { startedRows } from "@/features/chat/started";
import { TaskCard } from "@/features/chat/TaskCard";
import { RELEASE } from "@/release";

export default function AppCardScreen() {
  const { state } = useLocalSearchParams<{ state?: string }>();
  const { colors } = useTheme();
  const { top } = useSafeAreaInsets();
  const rows = useMemo(() => startedRows(appCardBook(state ?? "all"), null), [state]);
  useEffect(() => {
    if (state === "installed" || state === "all" || state === undefined) appCardInstalled();
  }, [state]);
  if (!RELEASE.podBundles) return <Redirect href="/" />;
  return (
    <View style={[styles.page, { backgroundColor: colors.bg.canvas, paddingTop: top + 24 }]}>
      {rows.map((row) =>
        row.started?.app ? (
          <AppCard key={row.id} started={{ ...row.started, app: row.started.app }} />
        ) : row.started ? (
          <TaskCard key={row.id} runId={row.started.runId} title={row.started.title} emoji={row.started.emoji} />
        ) : null,
      )}
    </View>
  );
}

const styles = StyleSheet.create({ page: { flex: 1, paddingHorizontal: 16, gap: 12 } });
