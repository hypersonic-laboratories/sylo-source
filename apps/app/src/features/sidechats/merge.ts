// How a listed side chat takes in the conversation's latest summary of it. Apart from store.ts so it's tested without the app:
// it runs on every change to the conversation, a streamed word included, and returns the same object when nothing shown changed.
import type { ThreadSummary } from "@/features/chat/thread-map";
import type { SideChat } from "./store";
import { titleFrom } from "./title";

/** A listed side chat after the conversation's latest summary of it: the same object when nothing the list shows changed. */
export function mergeSummary(base: SideChat, s: ThreadSummary, fresh: boolean): SideChat {
  const updatedAt = Math.max(base.updatedAt, s.lastAt);
  // when it began: the earliest time known. Your Sylo keeps no creation time of a thread, so a chat that joined the list from its kept name or
  // pin (or from the device's memory of it) holds 0 until its messages show up; its first message is the nearest thing to when it began
  const createdAt = base.createdAt > 0 ? Math.min(base.createdAt, s.firstAt) : s.firstAt;
  const naming = !base.named && !!s.firstText;
  const marking = fresh && !base.unread;
  if (updatedAt === base.updatedAt && createdAt === base.createdAt && !naming && !marking) return base;
  return { ...base, createdAt, updatedAt, ...(naming ? { title: titleFrom(s.firstText ?? ""), named: true } : null), ...(marking ? { unread: true } : null) };
}
