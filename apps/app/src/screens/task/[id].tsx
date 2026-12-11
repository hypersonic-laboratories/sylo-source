/** A task, up close: the one task detail (src/features/background/TaskDetail.tsx), over whatever page it was opened from. */
import { type Href, useLocalSearchParams } from "expo-router";

import { TaskDetail } from "@/features/background/TaskDetail";

export default function TaskRoute() {
  const { id } = useLocalSearchParams<{ id?: string }>();
  // a link straight to it (the address bar, a reload) has nothing under it: the Tasks list takes its place
  return <TaskDetail id={id} fallback={"/things" as Href} />;
}
