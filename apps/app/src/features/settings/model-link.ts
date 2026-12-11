/**
 * The person's model choice, from their Sylo: what the linked chat reads (client protocol, rule 901) copied into the model store as it changes, and
 * what the person does sent back over the chat's connection (rules 904 and 905).
 *
 *   const unlink = linkModel(chat);   // session/SessionBridge.tsx, beside the kept calls
 *
 * The key passes through here to the chat and no further: nothing is kept, logged or reported.
 */
import type { ChatStore } from "@/core/chat/store";

import { type ModelDriver, useModel } from "./model-store";

/** What this link needs of the chat: src/core's chat store has it. */
export type ModelChat = Pick<
  ChatStore,
  | "modelSettings"
  | "takesModel"
  | "takesModelLink"
  | "checkModelKey"
  | "setModel"
  | "startModelLink"
  | "giveModelLink"
  | "cancelModelLink"
  | "onModel"
  | "subscribe"
>;

/** Links `chat`'s model choice into the model store; returns the unlink. */
export function linkModel(chat: ModelChat): () => void {
  const store = useModel.getState;
  const driver: ModelDriver = {
    check: (provider, apiKey, opId) => chat.checkModelKey(provider, apiKey, opId),
    set: (change, opId) => chat.setModel(change, opId),
    // the sign-in to ChatGPT: the code comes back as events; the tokens of the `local` route go once, through `give`, and are kept nowhere
    link: {
      start: (opId) => chat.startModelLink("chatgpt", opId),
      cancel: (opId) => chat.cancelModelLink(opId),
      give: (link, opId) => chat.giveModelLink(link, opId),
    },
  };
  store().drive(driver, chat.takesModel, chat.takesModelLink);
  store().heardSettings(chat.modelSettings);
  const unhear = chat.onModel((event) => {
    if (event.kind === "model_settings") {
      store().heardSettings(chat.modelSettings);
      return;
    }
    if (event.kind === "model_link") {
      store().heardLink(event);
      return;
    }
    store().heardAnswer({
      op: event.op,
      opId: event.opId,
      outcome: event.outcome,
      ...(event.code === undefined ? {} : { code: event.code }),
      ...(event.models === undefined ? {} : { models: event.models }),
      ...(event.source === undefined ? {} : { source: event.source }),
    });
  });
  // the connection opened or closed: whether your Sylo takes a change follows it (the choice itself comes in the sync)
  let takes = chat.takesModel;
  let takesLink = chat.takesModelLink;
  const unwatch = chat.subscribe(() => {
    if (chat.takesModel === takes && chat.takesModelLink === takesLink) return;
    takes = chat.takesModel;
    takesLink = chat.takesModelLink;
    store().heardTakes(takes, takesLink);
    if (takes) store().heardSettings(chat.modelSettings);
  });
  return () => {
    unhear();
    unwatch();
    if (store().driver === driver) store().drive(null);
  };
}
