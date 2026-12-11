// A task page's list with the hints the task's shelf gives it (src/apps/code/useRowHints.ts) and the remeasuring when they are let go (src/features/chat/useRemeasureOnHintsGone.ts), on
// their own in a page, for src/apps/code/task-hints.render.test.ts: the real Legend List, ten rows whose heights the page sets, each hinted at 100 pt. The page's script drives it
// through `globalThis.__hints`.
import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { useCallback, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { View } from "react-native";

import { noteTaskRow } from "../../src/apps/code/task-sizes.ts";
import { useRowHints } from "../../src/apps/code/useRowHints.ts";
import { useRemeasureOnHintsGone } from "../../src/features/chat/useRemeasureOnHintsGone.ts";

const SHELF = "s:t@390x1";
const DATA = Array.from({ length: 10 }, (_, i) => ({ id: `r${i}` }));
for (const row of DATA) {
  noteTaskRow(SHELF, row.id, 100);
}

function App() {
  const [tall, setTall] = useState<Record<string, number>>({});
  const list = useRef<LegendListRef>(null);
  const { hint, onShown } = useRowHints(SHELF);
  const knownSize = useCallback((item: { id: string }) => hint(item.id), [hint]);
  useRemeasureOnHintsGone(list, knownSize);
  Reflect.set(globalThis, "__hints", { setTall: (id: string, height: number) => setTall((was) => ({ ...was, [id]: height })), shown: onShown });
  return (
    <View style={{ height: 600, width: 400 }}>
      <LegendList
        ref={list}
        data={DATA}
        extraData={tall}
        keyExtractor={(row) => row.id}
        estimatedItemSize={120}
        getFixedItemSize={knownSize}
        renderItem={({ item }) => <View nativeID={item.id} style={{ height: tall[item.id] ?? 100 }} />}
      />
    </View>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<App />);
}
