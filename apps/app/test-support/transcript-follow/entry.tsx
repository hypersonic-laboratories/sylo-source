// The web transcript (features/chat/Transcript.web) on its own in a page, for src/features/chat/transcript-follow.render.test.ts: the real list, the real follow and pin, with rows of a
// set height and a composer that is a box. The page's script drives it through `globalThis.__transcript` and reads the scroll state of the list from the DOM.
import { useContext, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Text, View } from "react-native";

import { ThemeProvider } from "../../src/design/theme.tsx";
import { SendHostContext } from "../../src/features/chat/follow-pin.ts";
import type { ChatItem } from "../../src/features/chat/store.ts";
import { Transcript } from "../../src/features/chat/Transcript.web.tsx";

type Row = { id: string; lines: number };
export type Controls = {
  setRows: (rows: Row[]) => void;
  setRowsNow: (rows: Row[]) => void;
  setLive: (live: boolean) => void;
  setComposer: (height: number) => void;
  send: () => void;
};

function Composer({ height, controls }: { height: number; controls: { send: () => void } }) {
  const send = useContext(SendHostContext);
  controls.send = () => send?.(false);
  return <View style={{ height, backgroundColor: "#dddddd" }} />;
}

function App() {
  // the cover test opens the page with `__long`: a long thread whose rows are far from the list's estimate, so its first placing takes the list a while (its rows are viewable before they are painted)
  const [rows, setRows] = useState<Row[]>(() =>
    Array.from({ length: Reflect.get(globalThis, "__long") ? 400 : 30 }, (_, i) => ({
      id: `m${i}`,
      lines: Reflect.get(globalThis, "__long") ? 1 + ((i * 7) % 23) : 2 + (i % 5),
    })),
  );
  const [live, setLive] = useState(false);
  const [composer, setComposer] = useState(56);
  const controls = { setRows, setRowsNow: (next: Row[]) => flushSync(() => setRows(next)), setLive, setComposer, send: () => {} };
  Reflect.set(globalThis, "__transcript", controls);
  return (
    <View style={{ height: 700, width: 420 }}>
      <ThemeProvider>
        <Transcript
          items={rows as unknown as ChatItem[]}
          renderItem={(item) => {
            const row = item as unknown as Row;
            return (
              <View style={{ height: 24 * row.lines + 16, justifyContent: "center" }}>
                <Text>{row.id}</Text>
              </View>
            );
          }}
          topInset={60}
          bottomInset={0}
          live={live}
          composer={<Composer height={composer} controls={controls} />}
          listKey="a"
          {...(Reflect.get(globalThis, "__long") ? { startAt: { id: "m200", index: 200, offset: 0, fresh: false } } : null)}
        />
      </ThemeProvider>
    </View>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(<App />);
}
