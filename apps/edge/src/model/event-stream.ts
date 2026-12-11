import type { AssistantEventSink, AssistantMessage, AssistantMessageEvent } from "./contract.ts";

/**
 * An event stream with the public surface of pi's `AssistantMessageEventStream`: push, end, async iteration and `result()`. For callers
 * without pi, and tests; under pi, pass pi's own factory instead.
 */
export class ModelEventStream implements AssistantEventSink, AsyncIterable<AssistantMessageEvent> {
  readonly #queue: AssistantMessageEvent[] = [];
  readonly #waiting: ((next: IteratorResult<AssistantMessageEvent, undefined>) => void)[] = [];
  readonly #result = Promise.withResolvers<AssistantMessage>();
  #done: boolean = false;

  push(event: AssistantMessageEvent): void {
    if (this.#done) {
      return;
    }
    if (event.type === "done" || event.type === "error") {
      this.#done = true;
      this.#result.resolve(event.type === "done" ? event.message : event.error);
    }
    const waiter = this.#waiting.shift();
    if (waiter === undefined) {
      this.#queue.push(event);
    } else {
      waiter({ value: event, done: false });
    }
  }

  end(result?: AssistantMessage): void {
    this.#done = true;
    if (result !== undefined) {
      this.#result.resolve(result);
    }
    for (const waiter of this.#waiting.splice(0)) {
      waiter({ value: undefined, done: true });
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<AssistantMessageEvent> {
    for (;;) {
      const queued = this.#queue.shift();
      if (queued !== undefined) {
        yield queued;
        continue;
      }
      if (this.#done) {
        return;
      }
      const next = await new Promise<IteratorResult<AssistantMessageEvent, undefined>>((resolve) => {
        this.#waiting.push(resolve);
      });
      if (next.done === true) {
        return;
      }
      yield next.value;
    }
  }

  result(): Promise<AssistantMessage> {
    return this.#result.promise;
  }
}
