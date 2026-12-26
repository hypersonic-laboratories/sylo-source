// How the edge reaches a chat's own object: named by the chat (docs/specs/chats/v1.md, rule 1), in the deployment's jurisdiction. Apart from the class, so a
// person's own object and the routes reach it without importing it.
import { readDeployment, syloJurisdiction } from "../env.ts";
import { CHAT_MS } from "../object-limits.ts";
import { answering } from "../within.ts";
import type { Chat } from "./chat-object.ts";
import type { ChatApi } from "./own-object.ts";

/** The binding of the chats' objects (wrangler.jsonc). A home and a standalone server bind none. */
export interface ChatEnv {
  readonly CHAT?: DurableObjectNamespace<Chat>;
}

export function chatStub(namespace: DurableObjectNamespace<Chat>, deployment: string | undefined, chat: string): DurableObjectStub<Chat> {
  const jurisdiction = syloJurisdiction(readDeployment(deployment));
  const chats = jurisdiction === undefined ? namespace : namespace.jurisdiction(jurisdiction);
  return chats.get(chats.idFromName(chat));
}

/** A chat as a person's own object calls it: each call fails after `CHAT_MS`, so nothing there waits on it for good. */
export function chatFromSylo(namespace: DurableObjectNamespace<Chat>, deployment: string | undefined, chat: string): ChatApi {
  return answering(chatStub(namespace, deployment, chat) as unknown as ChatApi, CHAT_MS, "chat");
}
