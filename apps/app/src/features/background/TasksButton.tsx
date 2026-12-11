/**
 * The background tasks button, in Chat's header: a glass circle with the checklist glyph, level with the header's other circles (the earlier app had
 * the same button, a person-pair with a count, at the top right of a conversation; this one is lifted from it, with none of the model, token or
 * tool counts). It speaks for ONE chat: the main chat's tasks, or the side chat on screen's. Its name is "Background tasks", to the eye's
 * large-content viewer and to a screen reader alike.
 *
 *   rest      nothing running here: the checklist with its ring closed, in the secondary ink (quiet, but readable on dark glass), no badge (the icon is always there, so the sheet is one tap from anywhere)
 *   done      something finished while the app was open: the glyph in the full ink, still no badge
 *   working   the ring turns, and a small count says how many
 *   asking    an accent dot with a question mark: one needs your answer (it is asked in the chat too)
 *
 * Tapping it opens the sheet (./TasksPanel.tsx). In the Mac window's title row (`row`) it is the row's plain button instead of the glass circle, its dot
 * lit while one works or asks.
 */
import { t } from "@lingui/core/macro";
import { useEffect, useMemo, useState } from "react";
import { useWindowDimensions } from "react-native";

import { useThingsSource } from "@/features/things/source";
import { lateComponent } from "@/lazy";
import { tasksFlyout, useBesideShown } from "@/nav/chat-beside";
import { ToolbarButton } from "@/nav/PageSteps";
import { tally } from "./model";
import { useTasksSheet } from "./sheet";
import { sheetThings } from "./sheet-things";
import { useChatHelpers, useChatKey } from "./source";
import { TasksCircle } from "./TasksCircle";
import { TasksFlyout } from "./TasksFlyout";

// the sheet opens on a press: the web fetches it once the page has settled, so a press finds it there (src/lazy)
const TasksPanel = lateComponent("TasksPanel", "now");

export function TasksButton({ row = false }: { row?: boolean }) {
  const helpers = useChatHelpers();
  const count = tally(helpers);
  // open or closed is kept outside this tree (./sheet.ts): a reconnect that rebuilds the chat must not close it
  const chat = useChatKey();
  const open = useTasksSheet((s) => s.at === chat);
  const show = useTasksSheet((s) => s.show);
  const now = useSecond(open && count.working > 0);
  // the website's chat beside a page, in a window where a third panel would crush the page: over the page, as the chats come up (nav/chat-beside.ts)
  const { width } = useWindowDimensions();
  const over = useBesideShown() && !row && tasksFlyout(width);
  return (
    <>
      {row ? (
        <ToolbarButton
          icon="background"
          label={t`Background tasks`}
          expanded={open}
          dot={count.working + count.asking > 0}
          onPress={() => show(chat)}
          testID="title-row-tasks"
        />
      ) : open ? null : (
        // while the sheet is open its ✕ closes it: the circle steps aside rather than standing beside a panel it already opened
        <TasksCircle tally={count} onPress={() => show(chat)} />
      )}
      {open ? <OpenSheet chat={chat} now={now} over={over} /> : null}
    </>
  );
}

/** The sheet, built only while it is open: this chat's rows of the Tasks tab's own list. */
function OpenSheet({ chat, now, over }: { chat: string; now: number; over: boolean }) {
  const source = useThingsSource();
  const tasks = useMemo(() => sheetThings(source.things, chat, now), [source.things, chat, now]);
  const close = () => useTasksSheet.getState().hide();
  return over ? (
    <TasksFlyout tasks={tasks} source={source} now={now} onClose={close} />
  ) : (
    <TasksPanel tasks={tasks} source={source} now={now} onClose={close} />
  );
}

/** The clock for "working for 11 min": once a second while the sheet is open over a helper that works, never otherwise. */
function useSecond(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (!on) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}
