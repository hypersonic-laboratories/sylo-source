/** What holding a message of a chat with a person offers. Report on one of theirs stands under Copy, where Remove stands on one's own. */
import { t } from "@lingui/core/macro";
import type { SymbolViewProps } from "expo-symbols";

import type { WordsRow } from "@/core/chats/face";
import type { MessageAction } from "@/features/chat/MessageMenu";
import { PEOPLE_WORDS } from "../people/people-words";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

/** Whether a message can be answered, by the hold menu's Reply or a swipe: one that hasn't gone can't, as the other person has nothing the answer could stand on. */
export const canAnswer = (row: Pick<WordsRow, "state">, mayWrite: boolean): boolean => mayWrite && (row.state === undefined || row.state === "sent");

/** What a hold needs of a message: a chat's, or a group's. */
type HeldRow = Pick<WordsRow, "key" | "mine" | "words" | "state">;

export function messageActs<R extends HeldRow>(
  row: R,
  chat: {
    readonly mayWrite: boolean;
    answer(row: R): void;
    copy(words: string): void;
    remove(key: string): void;
    /** Opens the report sheet for one of the other person's messages; none where a report can't be made from here. */
    report?: ((key: string) => void) | undefined;
  },
): readonly MessageAction[] {
  const report = chat.report;
  return [
    ...(canAnswer(row, chat.mayWrite)
      ? [{ key: "reply" as const, label: t`Reply`, icon: sym("arrowshape.turn.up.left", "reply"), run: () => chat.answer(row) }]
      : []),
    { key: "copy", label: t`Copy`, icon: sym("doc.on.doc", "content_copy"), inClick: true, run: () => chat.copy(row.words) },
    // whatever may be written: a person who can no longer write here can still report what they were sent
    ...(!row.mine && report !== undefined
      ? [{ key: "report" as const, label: PEOPLE_WORDS.report(), icon: sym("flag", "flag"), danger: true, run: () => report(row.key) }]
      : []),
    ...(row.mine
      ? [
          {
            key: "delete" as const,
            label: t({ message: "Remove", context: "take back a message of your own" }),
            icon: sym("trash", "delete"),
            danger: true,
            run: () => chat.remove(row.key),
          },
        ]
      : []),
  ];
}
