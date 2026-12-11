/** The to-dos this device holds, among whichever source the Tasks list has (./todo-join.ts). */
import { useMemo } from "react";

import { haptic } from "@/design";

import type { ThingsSource } from "./shape";
import { pressStarter } from "./starter-press";
import { notByHand } from "./starter-targets";
import { withTodos } from "./todo-join";
import { useTodos } from "./todo-store";
import type { Thing } from "./types";

/** The wallet is in every build, so its starter is. */
const RELEASE_TODOS = { wallet: true };

const DOES = {
  tick: (thing: Thing, done: boolean) => {
    // the Emergency Kit is done by saved words only: its box opens the Kit (as its row does) and never ticks, nor takes a real save back
    if (notByHand(thing)) {
      if (thing.state !== "done") pressStarter(thing);
      return;
    }
    // the haptic only for a tick that changed the list (polish #17): one already so, or refused by your Sylo, is felt as nothing happening
    if (useTodos.getState().set(thing.id, done, "hand")) haptic(done ? "success" : "commit");
  },
  press: pressStarter,
  move: (keys: readonly string[]) => useTodos.getState().reorder(keys),
  rename: (thing: Thing, name: string | undefined) => useTodos.getState().rename(thing.id, name),
  canRename: () => useTodos.getState().canRename(),
  undo: () => useTodos.getState().undo(),
  dismiss: () => useTodos.getState().dismissUndo(),
};

/** `source` with the to-dos this device holds. */
export function useWithTodos(source: ThingsSource): ThingsSource {
  const list = useTodos((s) => s.list);
  const undoable = useTodos((s) => s.undoable);
  return useMemo(() => withTodos(source, list, undoable, RELEASE_TODOS, DOES), [source, list, undoable]);
}
