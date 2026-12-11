// A turn that opened the person's Locked folder for one request is marked `locked_read` (commands, `sylo files open-locked`): what it read is the person's, for that answer
// alone. The reply stays in the chat as any reply does; every background reader (the memory writer's sweep, the journal, the search index and the passes that title or sum up
// a chat) takes the transcript through this view, which leaves the marked replies out, so none of them reads what the opening showed.

/** The reads of a transcript that background work makes; each answers the messages it finds, which this view filters by their number. */
const FILTERED = ["bySeqs", "between", "latest"] as const;

/** `transcript` with the replies `hidden` names left out of every read that returns messages or their heads; every other member is the transcript's own. */
export function withoutLockedReads<T extends object>(transcript: T, hidden: (seq: number) => boolean): T {
  return new Proxy(transcript, {
    get(target, key) {
      const member: unknown = Reflect.get(target, key, target);
      if (typeof member !== "function") {
        return member;
      }
      if (typeof key !== "string" || !(FILTERED as readonly string[]).includes(key)) {
        return member.bind(target);
      }
      return async (...args: unknown[]): Promise<unknown> => {
        const found: unknown = await member.apply(target, args);
        return Array.isArray(found) ? found.filter((each: { seq?: unknown }) => !(typeof each.seq === "number" && hidden(each.seq))) : found;
      };
    },
  });
}

/**
 * The person's own messages a turn that opened Locked was answering are marked as its replies are: the question names what was looked for, so the memory writer, the journal and the search
 * index leave the whole turn out and not only its answer. Called when the opening is taken and again as each reply is committed, which also covers a message the turn read after the opening.
 */
export function markLockedQuestions(
  turns: { reading(): readonly number[]; thread(): string | undefined },
  replies: { note(seq: number, thread?: string): void },
): void {
  const thread = turns.thread();
  for (const seq of turns.reading()) {
    replies.note(seq, thread);
  }
}
