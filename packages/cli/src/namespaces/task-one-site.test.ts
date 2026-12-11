// One task per site: `sylo task start` promotes a start that works
// on a site to a browser task, and gives a second one on a site this chat's task already works on to that task as a steer, unless it passes `--alongside`.
import { describe, expect, test } from "vitest";
import { CommandError } from "../command.ts";
import {
  type BackgroundRuns,
  briefSite,
  type ConnectionChoice,
  type Connectors,
  httpsOriginIn,
  type NewRun,
  pageOrigin,
  type RunView,
  sameSite,
  siteName,
} from "../context.ts";
import { NOW, session } from "./session.fixture.ts";

const PLAIN =
  "Started. Tell them you're on it, in your own words. It reports back to you, and you tell them what it found then. Its id is for your commands, never for them: 0b1c2d3e";

const LUME: RunView = {
  id: "3f9a2c1b",
  title: "Booking a table at Lume",
  status: "running",
  startedAt: NOW - 60_000,
  steps: 4,
  browser: "cloud",
  site: "https://www.lume.example.com",
};

interface Fake extends BackgroundRuns {
  readonly started: NewRun[];
  readonly steered: { id: string; text: string }[];
  peeks: number;
}

/** Runs that peek at `going` and record what they were asked to start. */
function fakeRuns(going: readonly RunView[], peek?: BackgroundRuns["peek"]): Fake {
  const started: NewRun[] = [];
  const steered: { id: string; text: string }[] = [];
  const runs: Fake = {
    started,
    steered,
    peeks: 0,
    start: async (run) => {
      started.push(run);
      return { id: "0b1c2d3e", title: run.title, status: "running", startedAt: NOW, steps: 0 };
    },
    steer: async (id, text) => {
      steered.push({ id, text });
      return LUME;
    },
    cancel: async () => LUME,
    peek:
      peek ??
      (async () => {
        runs.peeks += 1;
        return going;
      }),
    ask: async () => undefined,
    step: async () => undefined,
    finish: async () => undefined,
  };
  return runs;
}

/** A session over these runs. */
function lab(runs: BackgroundRuns) {
  return session({ runs });
}

describe("a start that works on a site is a browser task", () => {
  // guard 9
  test("--url without --browser starts a browser task, and the start says so", async () => {
    const runs = fakeRuns([]);
    const reply = await lab(runs).run('sylo task start --title "Booking a table" --brief "Table for 2, Friday." --url https://www.lume.example.com/menu');
    expect(runs.started).toHaveLength(1);
    expect(runs.started[0]?.browser).toBe(true);
    expect(reply).toBe(
      `Started as a browser task, since it works on lume.example.com. Tell them you're on it, in your own words. It reports back to you, and you tell them what it found then. Its id is for your commands, never for them: 0b1c2d3e`,
    );
  });

  test("a brief that names an https address is a browser task too, and one that names none is the task it asked to be", async () => {
    const runs = fakeRuns([]);
    const run = lab(runs);
    expect(await run.run('sylo task start --title "Reading the menu" --brief "Read the menu at https://lume.example.com/menu, then list the fish."')).toMatch(
      /^Started as a browser task, since it works on lume\.example\.com\./u,
    );
    expect(await run.run('sylo task start --title "Finding flights" --brief "Direct flights from London to Lisbon."')).toBe(PLAIN);
    expect(runs.started.map((each) => each.browser)).toEqual([true, undefined]);
  });

  test("an http address in the brief, and a start that asked for the browser or for theirs to take over, are as they were", async () => {
    const runs = fakeRuns([]);
    const run = lab(runs);
    expect(await run.run('sylo task start --title "Old page" --brief "Read http://lume.example.com/menu."')).toBe(PLAIN);
    expect(await run.run('sylo task start --browser --title "Booking" --brief "Book it." --url https://lume.example.com/')).toBe(PLAIN);
    expect(await run.run('sylo task start --open --title "Lume" --url https://lume.example.com/')).not.toMatch(/browser task, since/u);
    expect(runs.started.map((each) => each.browser)).toEqual([undefined, true, true]);
  });

  test("a page on their computer is a browser task, and --in goes with the promotion instead of being refused", async () => {
    const runs = fakeRuns([]);
    const run = lab(runs);
    expect(await run.run('sylo task start --title "Check my app" --brief "Look at it." --url http://localhost:3000/')).toMatch(
      /since it works on localhost:3000\./u,
    );
    expect(await run.run('sylo task start --in chrome --title "Lume" --brief "Book it." --url https://lume.example.com/')).toMatch(
      /^Started as a browser task in their Chrome, since it works on lume\.example\.com\./u,
    );
    expect(runs.started.map((each) => each.place)).toEqual(["cloud", "chrome"]);
  });
});

describe("one live task per site per chat", () => {
  test("another site, a task that has ended, a task of no site, and a start with no site are all started", async () => {
    const ended: RunView = { ...LUME, status: "done", endedAt: NOW - 1000 };
    const bare: RunView = { id: "77aa01cd", title: "Finding flights", status: "waiting", startedAt: NOW - 1000 };
    const runs = fakeRuns([ended, bare, { ...LUME, id: "12", site: "https://other.example.com" }]);
    const run = lab(runs);
    expect(await run.run('sylo task start --title "Booking again" --brief "Make it 9pm." --url https://lume.example.com/book')).toMatch(
      /^Started as a browser task/u,
    );
    expect(await run.run('sylo task start --title "Plain" --brief "Do it."')).toBe(PLAIN);
    expect(runs.started).toHaveLength(2);
  });

  test("a run that may only start and ask, whose peek is refused, starts as it did", async () => {
    const refused = async (): Promise<readonly RunView[]> => {
      throw new CommandError({ code: "not_allowed", message: "Only the conversation lists tasks." });
    };
    const runs = fakeRuns([], refused);
    expect(await lab(runs).run('sylo task start --title "Booking" --brief "Book it." --url https://lume.example.com/')).toMatch(/^Started as a browser task/u);
    expect(runs.started).toHaveLength(1);
  });

  test("with no gates a second start on the site starts a new task: nothing is looked up, nothing is steered", async () => {
    const runs = fakeRuns([LUME]);
    const run = session({ runs });
    const reply = await run.run('sylo task start --title "Booking again" --brief "Make it 9pm." --url https://lume.example.com/book');
    expect(reply).toMatch(/^Started as a browser task, since it works on lume\.example\.com\. /u);
    expect(reply).not.toMatch(/Given to|goes beside/u);
    expect(runs.started).toHaveLength(1);
    expect(runs.steered).toEqual([]);
    expect(runs.peeks).toBe(0);
  });
});

describe("the site of a start, read by a URL parse", () => {
  test("pageOrigin takes an https address or a page on their computer, and nothing else", () => {
    expect(pageOrigin(" https://Lume.Example.com:443/a?b#c ")).toBe("https://lume.example.com");
    expect(pageOrigin("https://lume.example.com:8443/")).toBe("https://lume.example.com:8443");
    expect(pageOrigin("http://localhost:3000/x")).toBe("http://localhost:3000");
    for (const no of ["http://lume.example.com", "ftp://lume.example.com", "lume.example.com", "javascript:alert(1)", "", "https://"]) {
      expect(pageOrigin(no)).toBeUndefined();
    }
  });

  test("httpsOriginIn takes the first https address in running text, without the punctuation a sentence puts after it", () => {
    expect(httpsOriginIn("See (https://lume.example.com/menu), then https://other.example.com.")).toBe("https://lume.example.com");
    expect(httpsOriginIn("Go to https://lume.example.com/menu.")).toBe("https://lume.example.com");
    expect(httpsOriginIn("http://lume.example.com and lume.example.com")).toBeUndefined();
  });

  test("briefSite prefers the page a brief ends by starting on, and sameSite ignores a leading www", () => {
    expect(briefSite("Read https://a.example.com/x.\n\nStart on this page: https://b.example.com/y")).toBe("https://b.example.com");
    expect(briefSite("Read https://a.example.com/x.")).toBe("https://a.example.com");
    expect(briefSite("Nothing here.")).toBeUndefined();
    expect(sameSite("https://www.lume.example.com", "https://lume.example.com")).toBe(true);
    expect(sameSite("https://lume.example.com", "http://localhost:3000")).toBe(false);
    expect(sameSite("https://lume.example.com", "https://lume.example.com:8443")).toBe(false);
    expect(siteName("https://www.lume.example.com")).toBe("lume.example.com");
  });

  test("the steer, the promotion and the beside line say no agent, assistant, bot or worker, and use no em dash", async () => {
    const given = await lab(fakeRuns([LUME])).run('sylo task start --title "Again" --brief "Make it 9pm." --url https://lume.example.com/book');
    const promoted = await lab(fakeRuns([])).run('sylo task start --title "Booking" --brief "Book it." --url https://lume.example.com/');
    const beside = await lab(fakeRuns([LUME])).run('sylo task start --alongside --title "Again" --brief "Make it 9pm." --url https://lume.example.com/book');
    for (const words of [given, promoted, beside]) {
      expect(words).not.toMatch(/\b(agents?|assistants?|bots?|workers?)\b/iu);
      expect(words).not.toMatch(/[—–]/u);
    }
  });
});

describe("the words of a lab start", () => {
  // guard 11
  test("the promotion says no agent, assistant, bot or worker, and use no em dash", async () => {
    const promoted = await lab(fakeRuns([])).run('sylo task start --title "Booking" --brief "Book it." --url https://lume.example.com/');
    for (const words of [promoted]) {
      expect(words).not.toMatch(/\b(agents?|assistants?|bots?|workers?)\b/iu);
      expect(words).not.toMatch(/[—–]/u);
    }
  });

  test("a long host and a title at its limit keep the answer inside the start's output room", async () => {
    const host = `${"a".repeat(60)}.${"b".repeat(60)}.example.com`;
    const title = "x".repeat(80);
    const runs = fakeRuns([{ ...LUME, title, site: `https://${host}` }]);
    const run = lab(runs);
    const started = await run.run(`sylo task start --alongside --title "Again" --brief "Do it." --url https://${host}/`);
    expect(started).toMatch(/^Started as a browser task/u);
    expect(started.length).toBeLessThanOrEqual(420);
    expect(started).not.toMatch(/\[cut:/u);
    expect(started).toMatch(/Its id is for your commands, never for them: 0b1c2d3e$/u);
  });
});

describe("a browser task starts on a connected app's own site", () => {
  const Gmail: ConnectionChoice = { id: "c1", label: "jo@example.com", provider: "gmail", level: "act", state: "ready" };

  function labWith(runs: BackgroundRuns, held: readonly ConnectionChoice[]) {
    const run = session({ runs });
    const connectors: Connectors = {
      connection: async () => {
        throw new Error("no command here opens a connection");
      },
      accounts: async () => held,
    };
    Object.assign(run.ctx, { connectors });
    return run;
  }

  test("with Gmail connected, a start on Gmail's address and one whose brief names Gmail both start", async () => {
    const runs = fakeRuns([]);
    const run = labWith(runs, [Gmail]);
    const onSite = await run.run(
      'sylo task start --browser --title "Finding the dentist" --brief "Search Gmail for LQ7XYZ and read the date." --url https://mail.google.com/mail/u/0/#search/LQ7XYZ',
    );
    expect(onSite).toMatch(/^Started/u);
    const named = await run.run('sylo task start --browser --title "Opening the invite" --brief "Open Gmail and press the invite button."');
    expect(named).toMatch(/^Started/u);
    expect(runs.started).toHaveLength(2);
  });

  test("the switch that let a start past the old rule is gone", async () => {
    const runs = fakeRuns([]);
    const reply = await labWith(runs, [Gmail]).run(
      'sylo task start --browser --title "Menu" --brief "Read the menu." --url https://lume.example.com/menu --asked',
    );
    expect(reply).toMatch(/^error unknown_flag/u);
  });
});
