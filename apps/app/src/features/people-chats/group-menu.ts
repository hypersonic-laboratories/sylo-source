/** What a group offers from its row in the list, and what is said when nobody answered and everything stays as it was. */
import { t } from "@lingui/core/macro";
import type { SymbolViewProps } from "expo-symbols";

import type { GroupAlerts, Groups, ListedGroup } from "@/core/chats/face";
import type { ChatMenuItem } from "./chat-acts";
import { didNotGo } from "./chat-acts";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

export interface GroupListActs {
  readonly hide: (on: boolean) => void;
  readonly alerts: (alerts: GroupAlerts) => void;
}

export function groupListActs(groups: Pick<Groups, "setHidden" | "setAlerts">, chat: string, say: (words: string) => void): GroupListActs {
  const answered = (done: Promise<boolean>) =>
    void done.then(
      (isDone) => {
        if (!isDone) say(didNotGo());
      },
      () => say(didNotGo()),
    );
  return {
    hide: (on) => answered(groups.setHidden(chat, on)),
    alerts: (alerts) => answered(groups.setAlerts(chat, alerts)),
  };
}

/** A held group's menu: its page, and taking it off the list or putting it back. */
export function groupMenuItems(
  group: Pick<ListedGroup, "hidden">,
  acts: { readonly page?: (() => void) | undefined; readonly hide: (on: boolean) => void },
): ChatMenuItem[] {
  const { page } = acts;
  return [
    ...(page === undefined ? [] : [{ key: "page" as const, label: t`Group page`, icon: sym("person.2", "group"), run: page }]),
    group.hidden
      ? {
          key: "list" as const,
          label: t({ message: "Put back", context: "a chat taken off the list" }),
          icon: sym("tray.and.arrow.up", "unarchive"),
          run: () => acts.hide(false),
        }
      : { key: "list" as const, label: t`Hide group`, icon: sym("eye.slash", "visibility_off"), run: () => acts.hide(true) },
  ];
}
