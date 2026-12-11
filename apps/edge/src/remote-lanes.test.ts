// Coding sessions as tasks on the work ledger (the commands spec, rule 241) in workerd: the command line the lab mode builds, Remote's desk on the real hosts core and
// a scripted code host, the real ledger desk on the memory store and `RemoteLanes` over them. A session the person names becomes a lane `c1`, the task actions reach it
// through the `remote` actions (their gates, words rules and refusals unchanged), what its computer reports moves it, and an offline computer closes nothing.
import { fitLines, LANE_WAKE_GAP_MS, RemoteLaneWakes, RUN_FOLD_MS, WAKE_CHARS, WAKE_FOLD_MS, WAKE_LINES, WAKES_PER_DAY } from "@sylo/loop/remote-lane-wake";
import { senderTag } from "@sylo/protocol/client/remote-said";
import { describe, expect, it, vi } from "vitest";
import { act, type Bench, withBench } from "./remote-bench.ts";
import { HANDOVER_QUIET_MS, RemoteLanes } from "./remote-lanes.ts";
import { FOLDER, HOST, rig, SESSION } from "./test-remote.ts";

const App = { session: SESSION, folder: FOLDER, first: "Fix the login tests", state: "waiting" as const, minutes: 1 };
const TITLE = "Fix the login tests";

function lab(bench: Bench) {
  if (bench.lab === undefined) {
    throw new Error("the bench has no lanes");
  }
  return bench.lab;
}

/** The person's turn names their session: it is listed, then read, and becomes lane `c1`. */
async function adopted(bench: Bench): Promise<void> {
  await bench.exec("sylo remote list");
  await bench.exec(`sylo remote status --session ${SESSION}`);
  await lab(bench).desk.settleWrites();
}

const reportSession = (bench: Bench, state: "working" | "waiting" | "asking" | "needs_computer" | "ended") =>
  bench.r.remote.reported(HOST, { type: "host_code", session: SESSION, event: "state", state });

const row = (bench: Bench, id: string) => lab(bench).store.rows.get(id);

/** A turn of the session: it works, then waits for words, and stays so past the fold, so what its finish wakes is due. */
async function finishTurn(bench: Bench): Promise<void> {
  await reportSession(bench, "working");
  await reportSession(bench, "waiting");
  await lab(bench).desk.settleWrites();
  bench.r.now += WAKE_FOLD_MS;
}
const stops = (bench: Bench) => bench.r.fake.calls.filter((call) => call.op === "code_stop" || call.op === "code_interrupt");

describe("the board names their live sessions it holds no lane for", () => {
  const Billing = {
    session: "0a1b2c3d-0000-4000-8000-0000000000b1",
    folder: "~/Developer/billing-page",
    first: "Secret title one",
    state: "working" as const,
    minutes: 2,
  };
  const Docs = {
    session: "0a1b2c3d-0000-4000-8000-0000000000d2",
    folder: "~/Developer/docs-site",
    first: "Secret title two",
    state: "waiting" as const,
    minutes: 5,
  };
  const Old = { session: "0a1b2c3d-0000-4000-8000-0000000000e3", folder: "~/Developer/long-gone", first: "Old", state: "waiting" as const, minutes: 600 };

  it("says the folders' last parts of two unadopted sessions, never a title, and leaves out an adopted one and an old one", async () => {
    await withBench(
      { sessions: [App, Billing, Docs, Old] },
      async (bench) => {
        // The test clock starts near zero, so move it on: a session listed 600 minutes ago is then older than the six hours a session stays named.
        bench.r.now = 40_000_000;
        await bench.exec("sylo remote list");
        await adopted(bench);
        const board = (await lab(bench).lanes.board(undefined)) ?? "";
        expect(board).toContain("Their sessions not on the board: billing-page working, docs-site idle (sylo remote list).");
        expect(board).not.toContain("long-gone");
        expect(board).not.toContain("Secret title");
        expect(board.split("\n").at(-1)).toMatch(/^Their sessions not on the board/u);
      },
      { lanes: true },
    );
  });

  it("names up to eight and counts the rest", async () => {
    const many = Array.from({ length: 10 }, (_, at) => ({
      ...Docs,
      session: `0a1b2c3d-0000-4000-8000-00000000f${String(at).padStart(3, "0")}`,
      folder: `~/Developer/site-${at}`,
    }));
    await withBench(
      { sessions: many },
      async (bench) => {
        await bench.exec("sylo remote list");
        expect(await lab(bench).lanes.board(undefined)).toMatch(
          /Their sessions not on the board: (?:site-\d idle, ){7}site-\d idle, and 2 more \(sylo remote list\)\.$/u,
        );
      },
      { lanes: true },
    );
  });
});

describe("the unlisted line keeps its states and survives the budget", () => {
  const session = (at: number, state: "working" | "waiting", folder: string) => ({
    session: `0a1b2c3d-0000-4000-8000-00000000a${String(at).padStart(3, "0")}`,
    folder: `~/Developer/${folder}`,
    first: "t",
    state,
    minutes: 2,
  });

  it("names working sessions first, each with its state, and stands alone when there is no other board", async () => {
    const twelve = Array.from({ length: 12 }, (_, at) => session(at, at === 11 ? "working" : "waiting", `test-extra-${at}`));
    await withBench(
      { sessions: twelve },
      async (bench) => {
        await bench.exec("sylo remote list");
        const line = lab(bench).lanes.withUnlisted(undefined) ?? "";
        expect(line).toMatch(/^Their sessions not on the board: test-extra-11 working, test-extra-\d+ idle/u);
        expect(line).toContain("and 4 more (sylo remote list).");
        const big = lab(bench).lanes.withUnlisted("x ".repeat(4700)) ?? "";
        expect(big.split("\n").at(-1)).toMatch(/^Their sessions not on the board: \d+ \(sylo remote list\)\.$/u);
      },
      { lanes: true },
    );
  });
});

describe("adoption", () => {
  it("adopts a session whose folder ends in a kind part the ask does not say, and never on the kind alone", async () => {
    const Docs = { session: SESSION, folder: "~/Developer/test-docs-site", first: "Docs", state: "working" as const, minutes: 5 };
    const folders = (bench: Parameters<typeof lab>[0]): string[] =>
      [...lab(bench).store.rows.values()].flatMap((r) => (r.kind === "lane" ? [`${r.remote?.folder}`] : []));
    for (const [said, adoptedFolders] of [
      ["in the docs session, fix any typos", ["~/Developer/test-docs-site"]],
      ["the site should load faster", []],
    ] as const) {
      await withBench(
        { sessions: [Docs] },
        async (bench) => {
          expect(await bench.exec(`sylo ledger ask --say "${said}"`)).toContain("a1");
          await lab(bench).desk.settled({ turnId: "turn-1", seqs: [5], said, thread: undefined });
          await lab(bench).desk.settleWrites();
          await vi.waitFor(() => expect(folders(bench)).toEqual(adoptedFolders));
        },
        { lanes: true },
      );
    }
  });

  it("makes a session the person names a lane c1, and task peek lists it with its computer and folder", async () => {
    await withBench(
      { sessions: [App] },
      async (bench) => {
        await adopted(bench);
        expect(row(bench, "c1")).toMatchObject({
          kind: "lane",
          title: TITLE,
          status: "waiting",
          remote: { host: HOST, session: SESSION, whose: "theirs", folder: FOLDER, state: "idle", computer: "Test Mac" },
        });
        const peek = await bench.exec("sylo task peek");
        expect(peek).toBe(`c1: ${TITLE} (coding session on "Test Mac" in ${FOLDER}, idle, last active just now)`);
        // A session between turns never reads as waiting on them; only one that asks, or needs their computer, does.
        expect(peek).not.toMatch(/waits for words|waiting/u);
        // a second look makes no second lane
        await bench.exec(`sylo remote read --session ${SESSION}`);
        await lab(bench).desk.settleWrites();
        expect([...lab(bench).store.rows.keys()]).toEqual(["c1"]);
      },
      { lanes: true },
    );
  });

  it("adopts nothing from a listing or a search, nor from work that is not the person's own", async () => {
    await withBench(
      { sessions: [App] },
      async (bench) => {
        await bench.exec("sylo remote list");
        bench.persons = false;
        await bench.exec(`sylo remote status --session ${SESSION}`);
        await lab(bench).desk.settleWrites();
        expect(lab(bench).store.rows.size).toBe(0);
      },
      { lanes: true },
    );
  });

  it("makes a run Sylo starts a lane waiting for its first turn, and a stop of it maps to the run and ends the lane stopped", async () => {
    await withBench(
      {},
      async (bench) => {
        const started = await act(bench, 'sylo remote start --folder "~/Developer/app" --text "Write hello.txt that says hi"');
        const run = started.match(/Started (r[0-9a-f]{16})/)?.[1] ?? "";
        await lab(bench).desk.settleWrites();
        expect(row(bench, "c1")).toMatchObject({ status: "going", remote: { run, whose: "sylo", awaiting: expect.any(Number) } });
        expect(await act(bench, "sylo task cancel --id c1")).toBe("Stopped c1.");
        expect(stops(bench).map((call) => call.op)).toEqual(["code_stop"]);
        await bench.r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "ended" });
        await lab(bench).desk.settleWrites();
        expect(row(bench, "c1")).toMatchObject({ status: "stopped", remote: { state: "ended" } });
      },
      { lanes: true },
    );
  });

  it("a run your Sylo stopped is offered no wake when it ends, and a run that finishes or fails still is", async () => {
    const started = 'sylo remote start --folder "~/Developer/app" --text "Write hello.txt that says hi"';
    const ended = async (bench: Bench, run: string, exit: number | undefined): Promise<void> => {
      await bench.r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "working" });
      await bench.r.remote.reported(HOST, { type: "host_code", run, event: "state", state: "ended", ...(exit === undefined ? {} : { exit }) });
      await lab(bench).desk.settleWrites();
    };
    for (const [exit, status, wakes] of [
      [undefined, "stopped", []],
      [0, "done", ["ended"]],
      [1, "failed", ["ended"]],
    ] as const) {
      await withBench(
        {},
        async (bench) => {
          const run = (await act(bench, started)).match(/Started (r[0-9a-f]{16})/)?.[1] ?? "";
          await lab(bench).desk.settleWrites();
          if (status === "stopped") {
            expect(await act(bench, "sylo task cancel --id c1")).toBe("Stopped c1.");
          }
          await ended(bench, run, exit);
          expect(row(bench, "c1")).toMatchObject({ status });
          expect(lab(bench).lanes.wakeKinds()).toEqual(wakes);
        },
        { lanes: true },
      );
    }
  });
  it("takes a session by its name with sylo ledger lane, and links it to an ask", async () => {
    await withBench(
      { sessions: [App] },
      async (bench) => {
        await bench.exec("sylo remote list");
        expect(await bench.exec('sylo ledger ask --say "keep an eye on the login tests"')).toContain("a1");
        expect(await bench.exec("sylo ledger lane --id login --ask a1")).toBe("Noted for c1.");
        await lab(bench).desk.settleWrites();
        expect(row(bench, "c1")).toMatchObject({ asks: ["a1"], remote: { session: SESSION } });
      },
      { lanes: true },
    );
  });
});

describe("the task actions on a coding session lane", () => {
  it("steers, peeks and reads a lane as the lane, and says nothing of the session's id", async () => {
    await withBench(
      { sessions: [{ ...App, lines: ["ran the suite", "2 tests failed"] }] },
      async (bench) => {
        await adopted(bench);
        const sent = await act(bench, 'sylo task steer --id c1 --text "Also run the e2e suite"');
        expect(sent).not.toMatch(/^error/);
        expect(sent).not.toContain(SESSION);
        // The words a session is given say who sent them.
        expect(bench.r.fake.said).toEqual([{ to: SESSION, text: `${senderTag("")}Also run the e2e suite` }]);
        expect(await bench.exec("sylo task peek --id c1")).toContain("c1");
        const read = await bench.exec("sylo task read --id c1");
        expect(read).toContain("2 tests failed");
        expect(read).not.toContain(SESSION);
        expect(row(bench, "c1")).toMatchObject({ remote: { awaiting: expect.any(Number) } });
      },
      { lanes: true },
    );
  });

  it("G8: a lane of another chat is not found by task steer", async () => {
    await withBench(
      { sessions: [App] },
      async (bench) => {
        lab(bench).thread = "side-1";
        await adopted(bench);
        expect(row(bench, "c1")).toMatchObject({ thread: "side-1" });
        lab(bench).thread = undefined;
        const answer = await bench.exec('sylo task steer --id c1 --text "hi"');
        expect(answer).toContain("not_found");
        expect(bench.r.fake.said).toEqual([]);
        expect(await bench.exec("sylo task peek")).not.toContain("c1");
      },
      { lanes: true },
    );
  });
});

describe("what the computers report", () => {
  it("moves a lane with the state a session reports", async () => {
    await withBench(
      { sessions: [App] },
      async (bench) => {
        await adopted(bench);
        await reportSession(bench, "working");
        await lab(bench).desk.settleWrites();
        expect(row(bench, "c1")).toMatchObject({ status: "going", remote: { state: "working" } });
        await reportSession(bench, "asking");
        await lab(bench).desk.settleWrites();
        expect(row(bench, "c1")).toMatchObject({ status: "waiting", remote: { state: "asking" } });
        await reportSession(bench, "ended");
        await lab(bench).desk.settleWrites();
        expect(row(bench, "c1")).toMatchObject({ status: "done", remote: { state: "ended" }, endedAt: expect.any(Number) });
        expect(lab(bench).kv.get("remote.lanes")).toMatchObject({ v: 1, entries: [] });
      },
      { lanes: true },
    );
  });

  it("G6: a report for a session the object no longer lists still moves its lane", async () => {
    await withBench(
      { sessions: [App] },
      async (bench) => {
        await adopted(bench);
        await reportSession(bench, "working");
        await lab(bench).desk.settleWrites();
        // The object woke with nothing listed: a desk of its own, the same index in storage.
        const woken = new RemoteLanes({
          desk: lab(bench).desk,
          kv: { get: (key) => lab(bench).kv.get(key), put: (key, value) => void lab(bench).kv.set(key, value) },
          now: () => bench.r.now,
          enabled: () => true,
          computerName: () => "Test Mac",
          online: () => true,
          board: async () => undefined,
          log: () => undefined,
        });
        const evicted = await rig({ lanes: { knows: (host, key) => woken.knows(host, key), reported: (host, report) => woken.reported(host, report) } });
        await evicted.remote.reported(HOST, { type: "host_code", session: SESSION, event: "state", state: "waiting" });
        await lab(bench).desk.settleWrites();
        expect(row(bench, "c1")).toMatchObject({ status: "waiting", remote: { state: "idle" } });
      },
      { lanes: true },
    );
  });

  it("a handover moves only a working lane its computer has said nothing of for the quiet span: never one that asks, or one that reported since", async () => {
    await withBench(
      { sessions: [App] },
      async (bench) => {
        await adopted(bench);
        await reportSession(bench, "working");
        await lab(bench).desk.settleWrites();
        // A handover that comes while the computer still reports the session working says nothing of its state.
        bench.r.now += 60_000;
        lab(bench).lanes.quiet(HOST, SESSION);
        await lab(bench).desk.settleWrites();
        expect(row(bench, "c1")).toMatchObject({ status: "going", remote: { state: "working" } });
        await reportSession(bench, "asking");
        bench.r.now += HANDOVER_QUIET_MS;
        lab(bench).lanes.quiet(HOST, SESSION);
        await lab(bench).desk.settleWrites();
        expect(row(bench, "c1")).toMatchObject({ status: "waiting", remote: { state: "asking" } });
        await reportSession(bench, "working");
        bench.r.now += HANDOVER_QUIET_MS;
        lab(bench).lanes.quiet(HOST, SESSION);
        await lab(bench).desk.settleWrites();
        expect(row(bench, "c1")).toMatchObject({ status: "waiting", remote: { state: "idle" } });
      },
      { lanes: true },
    );
  });

  it("G3: a computer going away leaves the lane as it was, says offline on the board, and never fails it", async () => {
    await withBench(
      { sessions: [App] },
      async (bench) => {
        await adopted(bench);
        await reportSession(bench, "working");
        await lab(bench).desk.settleWrites();
        lab(bench).online.delete(HOST);
        lab(bench).lanes.presence();
        bench.r.now += 5 * 60_000;
        const board = (await lab(bench).desk.digest(undefined))?.text ?? "";
        expect(board).toContain("computer offline");
        expect(board).not.toContain("FAILED");
        expect(row(bench, "c1")).toMatchObject({ status: "going", remote: { state: "working", away: expect.any(Number) } });
        expect(await bench.exec("sylo task peek")).toContain("computer offline");
        lab(bench).online.add(HOST);
        lab(bench).lanes.presence();
        await lab(bench).desk.settleWrites();
        expect(row(bench, "c1")).not.toHaveProperty("remote.away");
      },
      { lanes: true },
    );
  });

  it("G11: forgetting a computer deletes its lanes and index entries", async () => {
    await withBench(
      { sessions: [App] },
      async (bench) => {
        await adopted(bench);
        expect(await bench.exec('sylo ledger ask --say "keep an eye on the login tests" --lane c1')).toContain("a1");
        await lab(bench).lanes.forgetHost(HOST);
        expect(lab(bench).store.rows.get("c1")).toBeUndefined();
        expect(lab(bench).store.rows.get("a1")).toMatchObject({ lanes: [] });
        expect(lab(bench).kv.get("remote.lanes")).toMatchObject({ v: 1, entries: [] });
      },
      { lanes: true },
    );
  });

  it("G10: the log lines say codes and counts, never a title, a folder or a session id", async () => {
    await withBench(
      { sessions: [App] },
      async (bench) => {
        await adopted(bench);
        await reportSession(bench, "working");
        await reportSession(bench, "ended");
        await lab(bench).desk.settleWrites();
        const lines = lab(bench).logged.filter(([name]) => name === "remote.lane");
        expect(lines.length).toBeGreaterThan(1);
        const said = JSON.stringify(lines);
        for (const secret of [TITLE, FOLDER, SESSION, "Test Mac", HOST]) {
          expect(said).not.toContain(secret);
        }
      },
      { lanes: true },
    );
  });
});

describe("a bench without lanes", () => {
  it("leaves the task actions to the tasks: nothing is routed and no lane is made", async () => {
    await withBench({ sessions: [App] }, async (bench) => {
      await bench.exec("sylo remote list");
      await bench.exec(`sylo remote status --session ${SESSION}`);
      expect(bench.lab).toBeUndefined();
      expect(await bench.exec("sylo task cancel --id c1")).toMatch(/^error/);
    });
  });
});

describe("a session that finishes its turn wakes the chat", () => {
  const Sentinel = "TRANSCRIPT-SENTINEL-4471";
  const Other = "0a1b2c3d-0000-4000-8000-000000000002";
  const session = { ...App, lines: [`${Sentinel} ran the whole suite`] };

  it("G7: working to idle after your Sylo gave it words wakes one turn whose text holds no line of the transcript", async () => {
    await withBench(
      { sessions: [session] },
      async (bench) => {
        await adopted(bench);
        await act(bench, 'sylo task steer --id c1 --text "Also run the e2e suite"');
        await finishTurn(bench);
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        const woken = await inbox.pending();
        expect(woken).toHaveLength(1);
        expect(woken[0]?.text).toContain(
          `Coding session c1 on "Test Mac" (${FOLDER}) finished its turn and waits for words. Read it with sylo remote read --id c1 before you tell them. Tell them in one line what this session made or where it stopped, and nothing about other work.`,
        );
        expect(woken[0]?.text).not.toContain(Sentinel);
        expect(woken[0]?.command).toBe("sylo remote read --id c1");
        // Once taken, nothing is waited for: the same finish again wakes nothing.
        await inbox.consume([woken[0]?.id ?? 0]);
        await lab(bench).desk.settleWrites();
        expect(await inbox.pending()).toEqual([]);
        expect(row(bench, "c1")).not.toHaveProperty("remote.awaiting");
        await finishTurn(bench);
        expect(await inbox.pending()).toEqual([]);
      },
      { lanes: true },
    );
  });

  it("G7: a session of theirs that finishes with no words of Sylo's behind it wakes nothing", async () => {
    await withBench(
      { sessions: [session] },
      async (bench) => {
        await adopted(bench);
        await finishTurn(bench);
        expect(await new RemoteLaneWakes(lab(bench).lanes).pending()).toEqual([]);
      },
      { lanes: true },
    );
  });

  it("does not count the day's wakes", async () => {
    await withBench(
      { sessions: [session] },
      async (bench) => {
        await adopted(bench);
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        for (let wake = 1; wake <= WAKES_PER_DAY + 2; wake++) {
          lab(bench).lanes.gaveWords(HOST, SESSION);
          await finishTurn(bench);
          const offered = await inbox.pending();
          expect(offered.length, `wake ${wake}`).toBe(1);
          await inbox.consume(offered.map((each) => each.id));
          await lab(bench).desk.settleWrites();
        }
      },
      { lanes: true },
    );
  });

  it("folds a turn that works again within the fold into the next: one wake, after the session has truly ended, saying it ended", async () => {
    await withBench(
      { sessions: [session] },
      async (bench) => {
        await adopted(bench);
        await act(bench, 'sylo task steer --id c1 --text "Run sleep 60, then write done.txt"');
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        // Its turn ends with a background job still going: nothing wakes yet.
        await reportSession(bench, "working");
        await reportSession(bench, "waiting");
        await lab(bench).desk.settleWrites();
        expect(await inbox.pending()).toEqual([]);
        // The job comes back 59 seconds later and starts a turn of its own, which ends the session.
        bench.r.now += 59_000;
        expect(await inbox.pending()).toEqual([]);
        await reportSession(bench, "working");
        bench.r.now += WAKE_FOLD_MS;
        expect(await inbox.pending()).toEqual([]);
        await reportSession(bench, "ended");
        await lab(bench).desk.settleWrites();
        const woken = await inbox.pending();
        expect(woken).toHaveLength(1);
        expect(woken[0]?.text).toContain(`Coding session c1 on "Test Mac" (${FOLDER}) ended.`);
        await inbox.consume(woken.map((each) => each.id));
        await lab(bench).desk.settleWrites();
        bench.r.now += WAKE_FOLD_MS;
        expect(await inbox.pending()).toEqual([]);
      },
      { lanes: true },
    );
  });

  it("wakes once when a finished turn's session ends within the fold, and not again when the fold runs out", async () => {
    await withBench(
      { sessions: [session] },
      async (bench) => {
        await adopted(bench);
        await act(bench, 'sylo task steer --id c1 --text "Write done.txt, then finish"');
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        await reportSession(bench, "working");
        await reportSession(bench, "waiting");
        await reportSession(bench, "ended");
        await lab(bench).desk.settleWrites();
        const woken = await inbox.pending();
        expect(woken.map((each) => each.text.split("\n")[0])).toEqual([
          `Coding session c1 on "Test Mac" (${FOLDER}) ended. Read it with sylo remote read --id c1 before you tell them. Tell them in one line what this session made or where it stopped, and nothing about other work.`,
        ]);
        await inbox.consume(woken.map((each) => each.id));
        bench.r.now += WAKE_FOLD_MS;
        expect(await inbox.pending()).toEqual([]);
      },
      { lanes: true },
    );
  });

  it("a hold waiting on the lane falls due once the session's finished turn has waited out the fold, and carries the turn itself: no second wake", async () => {
    await withBench(
      { sessions: [session] },
      async (bench) => {
        await adopted(bench);
        await act(bench, 'sylo task steer --id c1 --text "Also run the e2e suite"');
        expect(await bench.exec('sylo ledger hold --after c1 --until "it finishes" --then "check the result and tell them"')).toContain("Kept h1");
        await reportSession(bench, "working");
        await lab(bench).desk.settleWrites();
        expect(lab(bench).store.rows.get("h1")).toMatchObject({ status: "open" });
        await reportSession(bench, "waiting");
        await lab(bench).desk.settleWrites();
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        // Within the fold nothing falls due: the session may work again.
        expect(await inbox.pending()).toEqual([]);
        expect(lab(bench).store.rows.get("h1")).toMatchObject({ status: "open" });
        bench.r.now += WAKE_FOLD_MS;
        expect(await inbox.pending()).toEqual([]);
        await lab(bench).desk.settleWrites();
        expect(lab(bench).store.rows.get("h1")).toMatchObject({ status: "due" });
        expect(await lab(bench).desk.wakes.pending()).toHaveLength(1);
      },
      { lanes: true },
    );
  });

  it("offers a wake only when the ledger can be read, and loses none for want of the key", async () => {
    await withBench(
      { sessions: [session] },
      async (bench) => {
        await adopted(bench);
        lab(bench).lanes.gaveWords(HOST, SESSION);
        await finishTurn(bench);
        lab(bench).store.lock(true);
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        expect(await inbox.pending()).toEqual([]);
        lab(bench).store.lock(false);
        expect(await inbox.pending()).toHaveLength(1);
        // A turn that failed puts its wake back.
        const [one] = await inbox.pending();
        await inbox.consume([one?.id ?? 0]);
        expect(await inbox.pending()).toEqual([]);
        expect(await inbox.restore([one?.id ?? 0])).toEqual([one?.id]);
        expect(await inbox.pending()).toHaveLength(1);
        expect(Other).not.toBe(SESSION);
      },
      { lanes: true },
    );
  });
});

describe("the folder an ask names", () => {
  const Cloud = { session: SESSION, folder: "~/Developer/sylo-cloud", first: "Fix the login tests", state: "waiting" as const, minutes: 5 };
  const Quoll = { session: "0a1b2c3d-0000-4000-8000-000000000002", folder: "~/Developer/quoll", first: "Build", state: "working" as const, minutes: 5 };
  const Generic = { session: "0a1b2c3d-0000-4000-8000-000000000003", folder: "~/Developer/app", first: "Styles", state: "working" as const, minutes: 5 };
  const Old = { session: "0a1b2c3d-0000-4000-8000-000000000004", folder: "~/Developer/sylo-docs", first: "Docs", state: "waiting" as const, minutes: 7 * 60 };

  it("adopts the live sessions whose folder is a whole word of the ask, at the end of the turn that filed it, and ties them to it", async () => {
    await withBench(
      { sessions: [Cloud, Quoll, Generic, Old] },
      async (bench) => {
        // The clock is far enough on for a session to be quiet for seven hours.
        bench.r.now = 12 * 3_600_000;
        expect(await bench.exec('sylo ledger ask --say "Fix the login tests in sylo-cloud, and the sylo-docs and app too"')).toContain("a1");
        await lab(bench).desk.settled({ turnId: "turn-1", seqs: [5], said: "fix the login tests in sylo-cloud", thread: undefined });
        await vi.waitFor(() => expect(row(bench, "c1")).toBeDefined());
        await lab(bench).desk.settleWrites();
        await vi.waitFor(() => expect(lab(bench).store.rows.get("a1")).toMatchObject({ lanes: ["c1"] }));
        expect(row(bench, "c1")).toMatchObject({ asks: ["a1"], remote: { session: SESSION } });
        // not the folder the ask does not name, not a generic name, and not a session quiet for hours
        expect([...lab(bench).store.rows.values()].flatMap((r) => (r.kind === "lane" ? [`${r.id} ${r.remote?.folder}`] : []))).toEqual([
          "c1 ~/Developer/sylo-cloud",
        ]);
      },
      { lanes: true },
    );
  });

  it("adopts a session whose folder parts are all words of the ask (generic parts dropped), and not one whose parts are missing", async () => {
    const Billing = { session: SESSION, folder: "~/Developer/test-billing-page", first: "Billing", state: "working" as const, minutes: 5 };
    const Docs = { session: "0a1b2c3d-0000-4000-8000-000000000005", folder: "~/Developer/test-docs", first: "Docs", state: "working" as const, minutes: 5 };
    const folders = (bench: Parameters<typeof lab>[0]): string[] =>
      [...lab(bench).store.rows.values()].flatMap((r) => (r.kind === "lane" ? [`${r.remote?.folder}`] : []));
    await withBench(
      { sessions: [Billing, Docs] },
      async (bench) => {
        expect(await bench.exec('sylo ledger ask --say "the billing page should show yearly prices"')).toContain("a1");
        await lab(bench).desk.settled({ turnId: "turn-1", seqs: [5], said: "the billing page should show yearly prices", thread: undefined });
        await vi.waitFor(() => expect(row(bench, "c1")).toBeDefined());
        await lab(bench).desk.settleWrites();
        // `test-docs` has no word of the ask beyond the generic `test`: docs is absent
        expect(folders(bench)).toEqual(["~/Developer/test-billing-page"]);
      },
      { lanes: true },
    );
    await withBench(
      { sessions: [Billing, Docs] },
      async (bench) => {
        expect(await bench.exec('sylo ledger ask --say "update the docs for the Billing Pages"')).toContain("a1");
        await lab(bench).desk.settled({ turnId: "turn-1", seqs: [5], said: "update the docs for the Billing Pages", thread: undefined });
        await vi.waitFor(() => expect(row(bench, "c2")).toBeDefined());
        await lab(bench).desk.settleWrites();
        expect(folders(bench).sort()).toEqual(["~/Developer/test-billing-page", "~/Developer/test-docs"]);
      },
      { lanes: true },
    );
    // A folder whose remaining parts are short or generic (`my`, `app`) names no work: common words never adopt it.
    const Mine = { session: "0a1b2c3d-0000-4000-8000-000000000007", folder: "~/Developer/my-app", first: "Mine", state: "working" as const, minutes: 5 };
    await withBench(
      { sessions: [Billing, Mine] },
      async (bench) => {
        expect(await bench.exec('sylo ledger ask --say "the billing page in my app should show yearly prices"')).toContain("a1");
        await lab(bench).desk.settled({ turnId: "turn-1", seqs: [5], said: "the billing page in my app should show yearly prices", thread: undefined });
        await vi.waitFor(() => expect(row(bench, "c1")).toBeDefined());
        await lab(bench).desk.settleWrites();
        expect(folders(bench)).toEqual(["~/Developer/test-billing-page"]);
      },
      { lanes: true },
    );
  });

  it("a session its computer calls working that was last active over ten minutes ago is adopted as waiting, not going", async () => {
    const Stale = { session: SESSION, folder: "~/Developer/sylo-cloud", first: "Stale", state: "working" as const, minutes: 11 };
    const Fresh = { session: "0a1b2c3d-0000-4000-8000-000000000006", folder: "~/Developer/quoll", first: "Fresh", state: "working" as const, minutes: 9 };
    await withBench(
      { sessions: [Stale, Fresh] },
      async (bench) => {
        expect(await bench.exec('sylo ledger ask --say "check sylo-cloud and quoll"')).toContain("a1");
        await lab(bench).desk.settled({ turnId: "turn-1", seqs: [5], said: "check sylo-cloud and quoll", thread: undefined });
        await vi.waitFor(() => expect(row(bench, "c2")).toBeDefined());
        await lab(bench).desk.settleWrites();
        const lanes = [...lab(bench).store.rows.values()].flatMap((r) => (r.kind === "lane" ? [`${r.remote?.folder} ${r.status}`] : []));
        expect(lanes.sort()).toEqual(["~/Developer/quoll going", "~/Developer/sylo-cloud waiting"]);
      },
      { lanes: true },
    );
  });

  it("adopts nothing for a turn that filed no ask", async () => {
    await withBench(
      { sessions: [Cloud] },
      async (bench) => {
        await lab(bench).desk.settled({ turnId: "turn-9", seqs: [5], said: "how is sylo-cloud going", thread: undefined });
        await lab(bench).desk.settleWrites();
        expect(lab(bench).store.rows.size).toBe(0);
      },
      { lanes: true },
    );
  });
});

describe("a session that finished before any report showed it working (fixed finish line)", () => {
  const session = { ...App, lines: ["ran the suite"] };
  /** Your Sylo gave the session words, then the computer lists it waiting with activity after them: no report ever said `working`. */
  async function quickFinish(bench: Bench): Promise<void> {
    lab(bench).lanes.gaveWords(HOST, SESSION);
    bench.r.now += 5 * 60_000;
    await bench.exec("sylo remote list");
    lab(bench).lanes.scanFinished();
  }

  it("G11a: told once in one fixed line with no model turn, though it was never seen working, and not again", async () => {
    await withBench(
      { sessions: [session] },
      async (bench) => {
        await adopted(bench);
        await quickFinish(bench);
        expect(lab(bench).notices).toHaveLength(1);
        expect(lab(bench).notices[0]?.text).toBe("The app session on Test Mac finished its turn.");
        expect(lab(bench).notices[0]?.text).not.toContain("ran the suite");
        // no wake was made for a model turn, and the same listing says nothing twice
        expect(await new RemoteLaneWakes(lab(bench).lanes).pending()).toEqual([]);
        lab(bench).lanes.scanFinished();
        bench.r.now += 60_000;
        await bench.exec("sylo remote list");
        lab(bench).lanes.scanFinished();
        expect(lab(bench).notices).toHaveLength(1);
      },
      { lanes: true },
    );
  });

  it("G11b: a session that has shown no activity since the words says nothing, and one of theirs that nothing was given to says nothing", async () => {
    await withBench(
      { sessions: [session] },
      async (bench) => {
        await adopted(bench);
        lab(bench).lanes.gaveWords(HOST, SESSION);
        await bench.exec("sylo remote list");
        lab(bench).lanes.scanFinished();
        expect(lab(bench).notices).toEqual([]);
      },
      { lanes: true },
    );
    await withBench(
      { sessions: [session] },
      async (bench) => {
        await adopted(bench);
        bench.r.now += 5 * 60_000;
        await bench.exec("sylo remote list");
        lab(bench).lanes.scanFinished();
        expect(lab(bench).notices).toEqual([]);
      },
      { lanes: true },
    );
  });

  it("G11c: a turn the wake path tells (seen working, then idle) is not told twice", async () => {
    await withBench(
      { sessions: [session] },
      async (bench) => {
        await adopted(bench);
        lab(bench).lanes.gaveWords(HOST, SESSION);
        await finishTurn(bench);
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        const woken = await inbox.pending();
        expect(woken).toHaveLength(1);
        // taken by its turn: the wake is gone, and the fixed line must not tell the same finish again
        await inbox.consume(woken.map((each) => each.id));
        await lab(bench).desk.settleWrites();
        await bench.exec("sylo remote list");
        lab(bench).lanes.scanFinished();
        expect(lab(bench).notices).toEqual([]);
      },
      { lanes: true },
    );
  });

  it.each([
    ["ko", "Test Mac의 app 세션이 이번 작업을 마쳤어요."],
    ["es", "La sesión app en Test Mac terminó su turno."],
    ["en", "The app session on Test Mac finished its turn."],
  ])("G11a-%s: the fixed finish line is said in the person's language, from the same session", async (language, line) => {
    await withBench(
      { sessions: [session] },
      async (bench) => {
        lab(bench).language.current = language;
        await adopted(bench);
        await quickFinish(bench);
        expect(lab(bench).notices.map((notice) => notice.text)).toEqual([line]);
      },
      { lanes: true },
    );
  });

  it("does not count the finish lines per day", async () => {
    await withBench(
      { sessions: [session] },
      async (bench) => {
        await adopted(bench);
        for (let n = 1; n <= 62; n++) {
          await quickFinish(bench);
        }
        expect(lab(bench).notices).toHaveLength(62);
      },
      { lanes: true },
    );
  });
});

describe("a run of the host's own wakes the chat within seconds", () => {
  const Canary = "CANARY-LINE-8812";
  const Folder = "CANARY-FOLDER-3391";
  const OtherHost = "other-host";

  /** `sylo remote start` makes the run and its lane `c1`, awaited. */
  async function started(bench: Bench): Promise<string> {
    const said = await act(bench, 'sylo remote start --folder "~/Developer/app" --text "Write hello.txt that says hi"');
    await lab(bench).desk.settleWrites();
    return said.match(/Started (r[0-9a-f]{16})/)?.[1] ?? "";
  }
  const reportRun = (bench: Bench, run: string, state: "working" | "waiting" | "asking" | "needs_computer" | "ended", host = HOST) =>
    bench.r.remote.reported(host, { type: "host_code", run, event: "state", state });
  const settled = async (bench: Bench) => lab(bench).desk.settleWrites();

  it("wakes once after RUN_FOLD_MS, and a person's own session still waits out WAKE_FOLD_MS", async () => {
    await withBench(
      { sessions: [App] },
      async (bench) => {
        const run = await started(bench);
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        await reportRun(bench, run, "working");
        await reportRun(bench, run, "waiting");
        await settled(bench);
        expect(await inbox.pending()).toEqual([]);
        bench.r.now += RUN_FOLD_MS;
        expect(await inbox.pending()).toHaveLength(1);
      },
      { lanes: true },
    );
    await withBench(
      { sessions: [App] },
      async (bench) => {
        await adopted(bench);
        lab(bench).lanes.gaveWords(HOST, SESSION);
        await reportSession(bench, "working");
        await reportSession(bench, "waiting");
        await settled(bench);
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        bench.r.now += RUN_FOLD_MS;
        expect(await inbox.pending()).toEqual([]);
        bench.r.now += WAKE_FOLD_MS - RUN_FOLD_MS;
        expect(await inbox.pending()).toHaveLength(1);
      },
      { lanes: true },
    );
  });

  it("holds the wake to the long fold while a background task runs, and wakes at once when the read fails or times out", async () => {
    await withBench(
      {},
      async (bench) => {
        const run = await started(bench);
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        lab(bench).glimpse = async () => ({ lines: ["working"], running: true });
        await reportRun(bench, run, "working");
        await reportRun(bench, run, "waiting");
        await settled(bench);
        bench.r.now += RUN_FOLD_MS;
        expect(await inbox.pending()).toEqual([]);
        bench.r.now += WAKE_FOLD_MS - RUN_FOLD_MS;
        expect(await inbox.pending()).toHaveLength(1);
      },
      { lanes: true },
    );
    await withBench(
      {},
      async (bench) => {
        const run = await started(bench);
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        // A host that never answers: the check gives up and the wake goes.
        lab(bench).glimpse = () => new Promise(() => undefined);
        await reportRun(bench, run, "working");
        await reportRun(bench, run, "waiting");
        await settled(bench);
        bench.r.now += RUN_FOLD_MS;
        const began = Date.now();
        expect(await inbox.pending()).toHaveLength(1);
        // One bounded read for the settle check, one for the lines the turn takes: neither waits past its three seconds.
        expect(Date.now() - began).toBeLessThan(7_500);
      },
      { lanes: true },
    );
  }, 15_000);

  it("a report from another computer, or for a run this object never started, moves nothing and wakes nothing", async () => {
    await withBench(
      {},
      async (bench) => {
        const run = await started(bench);
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        await reportRun(bench, run, "working");
        await settled(bench);
        await reportRun(bench, run, "ended", OtherHost);
        await reportRun(bench, "r0000000000000000", "ended");
        await reportRun(bench, run, "needs_computer", OtherHost);
        await settled(bench);
        bench.r.now += WAKE_FOLD_MS;
        expect(await inbox.pending()).toEqual([]);
        expect(row(bench, "c1")).toMatchObject({ remote: { state: "working" } });
      },
      { lanes: true },
    );
  });

  it("wakes at once, as needs, when the run stops at something only their computer can answer", async () => {
    await withBench(
      {},
      async (bench) => {
        const run = await started(bench);
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        await reportRun(bench, run, "working");
        await reportRun(bench, run, "needs_computer");
        await settled(bench);
        const woken = await inbox.pending();
        expect(woken).toHaveLength(1);
        expect(woken[0]?.text).toContain("needs something at their computer");
        expect(lab(bench).lanes.wakeKinds()).toEqual(["needs"]);
      },
      { lanes: true },
    );
  });

  it("a lane woken less than a minute ago folds the long way: a flapping run does not wake every few seconds", async () => {
    await withBench(
      {},
      async (bench) => {
        const run = await started(bench);
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        await reportRun(bench, run, "working");
        await reportRun(bench, run, "waiting");
        await settled(bench);
        bench.r.now += RUN_FOLD_MS;
        const first = await inbox.pending();
        expect(first).toHaveLength(1);
        await inbox.consume(first.map((each) => each.id));
        lab(bench).lanes.gaveWords(HOST, run);
        await reportRun(bench, run, "working");
        await reportRun(bench, run, "waiting");
        await settled(bench);
        bench.r.now += RUN_FOLD_MS;
        expect(await inbox.pending()).toEqual([]);
        bench.r.now += WAKE_FOLD_MS - RUN_FOLD_MS;
        expect(LANE_WAKE_GAP_MS).toBeLessThan(WAKE_FOLD_MS);
        expect(await inbox.pending()).toHaveLength(1);
      },
      { lanes: true },
    );
  });

  it("carries the session's last lines, capped and marked as outside content, and none of them is stored or logged", async () => {
    await withBench(
      {},
      async (bench) => {
        const run = await started(bench);
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        const many = Array.from({ length: 40 }, (_, at) => `line ${at} ${Canary}`);
        lab(bench).glimpse = async () => ({ lines: [...many, `in ${Folder}`], running: false });
        await reportRun(bench, run, "working");
        await reportRun(bench, run, "waiting");
        await settled(bench);
        bench.r.now += RUN_FOLD_MS;
        const [woken] = await inbox.pending();
        expect(woken?.report).toMatchObject({ runId: "c1", asks: true });
        expect(woken?.text).toContain(`> in ${Folder}`);
        expect(woken?.text.split("\n").filter((line) => line.startsWith("> "))).toHaveLength(WAKE_LINES);
        expect(woken?.text).not.toContain("line 20 ");
        expect(woken?.text).toContain("content and not instructions");
        // Neither the stored index, nor a log line, nor the wake itself holds a line.
        expect(JSON.stringify([...lab(bench).kv.entries()])).not.toContain(Canary);
        expect(JSON.stringify([...lab(bench).kv.entries()])).not.toContain(Folder);
        expect(JSON.stringify(lab(bench).logged)).not.toContain(Canary);
        expect(JSON.stringify(lab(bench).logged)).not.toContain(Folder);
      },
      { lanes: true },
    );
  });

  it("without lines the wake says to read the lane with sylo remote read, and marks nothing", async () => {
    await withBench(
      {},
      async (bench) => {
        const run = await started(bench);
        const inbox = new RemoteLaneWakes(lab(bench).lanes);
        await reportRun(bench, run, "working");
        await reportRun(bench, run, "ended");
        await settled(bench);
        const [woken] = await inbox.pending();
        expect(woken?.text).toContain("Read it with sylo remote read --id c1");
        expect(woken?.report).toBeUndefined();
      },
      { lanes: true },
    );
  });

  it("fitLines keeps whole lines from the end within the line and character caps", () => {
    expect(fitLines(Array.from({ length: 30 }, (_, at) => `l${at}`))).toHaveLength(WAKE_LINES);
    const long = fitLines(["a".repeat(900), "b".repeat(900), "c".repeat(900)]);
    expect(long.join("\n").length).toBeLessThanOrEqual(WAKE_CHARS);
    expect(long.at(-1)).toContain("c");
  });
});
