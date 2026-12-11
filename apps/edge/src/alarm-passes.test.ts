// The order of the object's background passes: the run the person waits on (a pull, an open) goes before them, whenever it is queued, and beside the one that goes.
import { describe, expect, it } from "vitest";
import { runPasses } from "./alarm-passes.ts";

function recorded(): { readonly order: string[]; pass(name: string, then?: () => void): () => Promise<void> } {
  const order: string[] = [];
  return {
    order,
    pass: (name, then) => async () => {
      order.push(name);
      then?.();
    },
  };
}

const nothing = (): void => undefined;

describe("the alarm's passes", () => {
  it("run in their order, the feed before the ideas, when nobody asked for a run by hand", async () => {
    const { order, pass } = recorded();
    await runPasses({ before: [pass("sweep"), pass("imports"), pass("articles")], feed: pass("feed"), after: [pass("ideas")], waitedOn: () => false }, nothing);
    expect(order).toEqual(["sweep", "imports", "articles", "feed", "ideas"]);
  });

  it("run a run the person waits on first, before the sweep and the articles", async () => {
    const { order, pass } = recorded();
    await runPasses({ before: [pass("sweep"), pass("imports"), pass("articles")], feed: pass("feed"), after: [pass("ideas")], waitedOn: () => true }, nothing);
    expect(order).toEqual(["feed", "sweep", "imports", "articles", "ideas"]);
  });

  it("run a run asked between two passes right after the pass before", async () => {
    const { order, pass } = recorded();
    let asked = false;
    await runPasses(
      {
        before: [pass("sweep", () => (asked = true)), pass("imports"), pass("articles")],
        feed: pass("feed"),
        after: [pass("ideas")],
        waitedOn: () => asked,
      },
      nothing,
    );
    expect(order).toEqual(["sweep", "feed", "imports", "articles", "ideas"]);
  });

  it("run the feed once, also when nothing comes before it", async () => {
    const { order, pass } = recorded();
    await runPasses({ before: [], feed: pass("feed"), after: [pass("ideas")], waitedOn: () => true }, nothing);
    expect(order).toEqual(["feed", "ideas"]);
  });

  it("hold none back when one fails, and hand the failures on in order", async () => {
    const { order, pass } = recorded();
    const failures: string[] = [];
    const boom = (name: string) => async () => {
      order.push(name);
      throw new Error(name);
    };
    await runPasses({ before: [boom("sweep"), pass("imports")], feed: boom("feed"), after: [pass("ideas")], waitedOn: () => false }, (error) =>
      failures.push((error as Error).message),
    );
    expect(order).toEqual(["sweep", "imports", "feed", "ideas"]);
    expect(failures).toEqual(["sweep", "feed"]);
  });

  it("start a run asked while a long pass goes beside that pass, which it does not wait for", async () => {
    const order: string[] = [];
    let feedNow = (): void => undefined;
    let endPass = (): void => undefined;
    const longPass = async (): Promise<void> => {
      order.push("articles:start");
      await new Promise<void>((resolve) => {
        endPass = resolve;
      });
      order.push("articles:end");
    };
    const running = runPasses(
      {
        before: [longPass],
        feed: async () => {
          order.push("feed");
          endPass();
        },
        after: [async () => void order.push("ideas")],
        waitedOn: () => false,
        watch: (start) => {
          feedNow = start;
        },
      },
      nothing,
    );
    await Promise.resolve();
    expect(order).toEqual(["articles:start"]);
    feedNow();
    feedNow();
    await running;
    expect(order).toEqual(["articles:start", "feed", "articles:end", "ideas"]);
  });

  it("hold the passes after the feed's run for it when it started beside a pass", async () => {
    const order: string[] = [];
    let feedNow = (): void => undefined;
    let endFeed = (): void => undefined;
    const running = runPasses(
      {
        before: [async () => void feedNow(), async () => void order.push("imports")],
        feed: async () => {
          order.push("feed:start");
          await new Promise<void>((resolve) => {
            endFeed = resolve;
          });
          order.push("feed:end");
        },
        after: [async () => void order.push("ideas")],
        waitedOn: () => false,
        watch: (start) => {
          feedNow = start;
        },
      },
      nothing,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(order).toEqual(["feed:start"]);
    endFeed();
    await running;
    expect(order).toEqual(["feed:start", "feed:end", "imports", "ideas"]);
  });

  it("stop at the first failure that says so, the feed's run included, and carry on past any other", async () => {
    class Locked extends Error {}
    const { order, pass } = recorded();
    const failures: unknown[] = [];
    const failing =
      (name: string, error: Error): (() => Promise<void>) =>
      async () => {
        order.push(name);
        throw error;
      };
    await runPasses(
      {
        before: [pass("sweep"), failing("imports", new Error("one pass")), failing("articles", new Locked()), pass("brief")],
        feed: pass("feed"),
        after: [pass("ideas")],
        waitedOn: () => false,
        stops: (error) => error instanceof Locked,
      },
      (error) => failures.push(error),
    );
    expect(order).toEqual(["sweep", "imports", "articles"]);
    expect(failures.map((error) => error instanceof Locked)).toEqual([false, true]);
  });
});
