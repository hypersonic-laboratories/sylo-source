import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import { PICTURE_STEP_LABELS } from "@sylo/protocol/client/frames";
import type { RunStep } from "@sylo/protocol/client/session";
import { describe, expect, test } from "vitest";

import type { ThreadItem } from "@/core/chat/thread";
import type { EndedRun, GoingRun, RunBook } from "../things/runs";
import { makingId } from "./cards/artifacts/picture-making";
import { startedRowOf, startedRows, unhungPages } from "./started";

const going = (over: Partial<GoingRun> & Pick<GoingRun, "runId">): GoingRun => ({
  title: "Finding flights to Lisbon",
  startedAt: 1000,
  beats: [],
  thread: null,
  state: "running",
  stop: { kind: "none" },
  ...over,
});
const ended = (over: Partial<EndedRun> & Pick<EndedRun, "runId">): EndedRun => ({
  title: "Finding flights to Lisbon",
  startedAt: 1000,
  beats: [],
  thread: null,
  ending: "done",
  endedAt: 5000,
  stopSent: false,
  ...over,
});
const book = (g: GoingRun[], e: EndedRun[] = []): RunBook => ({ going: g, ended: e });

describe("the chip a started task leaves in a chat", () => {
  test("one compact row per task, with its name and where the chat stood when it started", () => {
    const rows = startedRows(
      book([going({ runId: "a", startedAt: 3000, title: "Comparing phone cameras" })], [ended({ runId: "b", startedAt: 2000, emoji: "✈️" })]),
      null,
    );
    expect(rows.map((r) => [r.id, r.startedAt, r.started])).toEqual([
      [startedRowOf("b"), 2000, { runId: "b", title: "Finding flights to Lisbon", emoji: "✈️" }],
      [startedRowOf("a"), 3000, { runId: "a", title: "Comparing phone cameras", emoji: "🗂️" }],
    ]);
    expect(rows.every((r) => r.text === "" && r.steps.length === 0 && r.phase === "done")).toBe(true);
  });

  test("each chat has only its own tasks' chips", () => {
    const b = book([going({ runId: "m" }), going({ runId: "s", thread: "side-1" })]);
    expect(startedRows(b, null).map((r) => r.started?.runId)).toEqual(["m"]);
    expect(startedRows(b, "side-1").map((r) => r.started?.runId)).toEqual(["s"]);
    expect(startedRows(b, "other")).toEqual([]);
  });

  test("a helper is inside its task and an import has its page in Mepedia: neither is a chip, while a browser task has one like any task", () => {
    const b = book([going({ runId: "t" }), going({ runId: "h", parent: "t" }), going({ runId: "i", kind: "import" }), going({ runId: "w", kind: "browser" })]);
    expect(startedRows(b, null).map((r) => r.started?.runId)).toEqual(["t", "w"]);
  });

  test("the chip does not change while the task works, so the thread holds still", () => {
    const first = startedRows(book([going({ runId: "a", label: "reading", progress: 10 })]), null);
    const later = startedRows(book([going({ runId: "a", label: "comparing", progress: 70 })]), null);
    expect(later).toEqual(first);
  });
});

// A lab page job names its page on its start (client protocol, rule 172, capability `run_page`); no message carries it until the task's result does.
describe("the card a page job's chip draws until a message carries it", () => {
  const PAGE = "PPPPPPPPPPPPPPPPPPPPPP";
  const ref = (over: Partial<ArtifactRef> = {}): ArtifactRef => ({
    id: PAGE,
    kind: "document",
    format: "md",
    title: "Lisbon plan",
    version: 1,
    state: "writing",
    excerpt: "",
    bytes: 0,
    at: "2026-11-10T09:00:00.000Z",
    changedAt: "2026-11-10T09:00:00.000Z",
    kept: false,
    ...over,
  });
  const result = (refs: ArtifactRef[]): ThreadItem => ({
    kind: "sylo",
    key: "m-5",
    text: "Your Lisbon plan is written.",
    isStreaming: false,
    seq: 5,
    artifacts: refs,
  });
  const book1 = book([going({ runId: "r1", page: PAGE })]);
  const cardsOf = (rows: ReturnType<typeof startedRows>): string[] => rows.flatMap((row) => (row.artifacts ?? []).map((a) => a.artifact.id));
  const everywhere = (documents: ArtifactRef[], shown: ThreadItem[], held: ThreadItem[] = shown): string[] => [
    ...cardsOf(startedRows(book1, null, unhungPages(documents, shown, held))),
    ...shown.flatMap((it) => (it.kind === "sylo" ? (it.artifacts ?? []).map((a) => a.id) : [])),
  ];

  test("a held reference with no seq gives the chip that one card; with a seq it gives the chip none and the message one", () => {
    const writing = ref({ excerpt: "Day one", bytes: 7 });
    const rows = startedRows(book1, null, unhungPages([writing], [], []));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.artifacts?.map((a) => [a.artifact.id, "state" in a.artifact ? a.artifact.state : undefined])).toEqual([[PAGE, "writing"]]);
    expect(rows[0]?.started?.runId).toBe("r1");
    const carried = ref({ state: "ready", version: 2, seq: 5 });
    const message = result([carried]);
    expect(cardsOf(startedRows(book1, null, unhungPages([carried], [message], [message])))).toEqual([]);
    // a task with no page, or a page this device does not hold, draws a chip as it was
    expect(startedRows(book([going({ runId: "r2" })]), null, unhungPages([writing], [], []))[0]?.artifacts).toBeUndefined();
    expect(startedRows(book1, null, unhungPages([], [], []))[0]?.artifacts).toBeUndefined();
    expect(startedRows(book1, null)[0]?.artifacts).toBeUndefined();
  });

  test("an unhung writing page with no words draws no card, whatever the task makes, and draws one once it has words", () => {
    expect(cardsOf(startedRows(book1, null, unhungPages([ref()], [], [])))).toEqual([]);
    expect(cardsOf(startedRows(book1, null, unhungPages([ref({ excerpt: "Day one", bytes: 7 })], [], [])))).toEqual([PAGE]);
  });

  test("from run_start through writing and ready to the result, exactly one card for the page at every step, also while the result is held back a beat", () => {
    const writing = ref({ excerpt: "Day", bytes: 3 });
    const ready = ref({ state: "ready", version: 2, title: "Lisbon plan", excerpt: "Day one", bytes: 7 });
    const carried = { ...ready, seq: 5 };
    const message = result([carried]);
    // run_start with the reference held with no seq, then the page written and ready, still carried by no message
    expect(everywhere([ref()], [])).toEqual([]);
    expect(everywhere([writing], [])).toEqual([PAGE]);
    expect(everywhere([ready], [])).toEqual([PAGE]);
    // the result arrives but pacing holds it back a beat: the connection has it, the chat does not show it yet
    expect(everywhere([carried], [], [message])).toEqual([PAGE]);
    // the beat passes: the message shows, and the chip lets go
    expect(everywhere([carried], [message], [message])).toEqual([PAGE]);
    expect(cardsOf(startedRows(book1, null, unhungPages([carried], [message], [message])))).toEqual([]);
    // after a reload the reference has its seq and the message is shown: one card, on the message
    expect(everywhere([carried], [message])).toEqual([PAGE]);
  });

  // an older Sylo starts a picture as a page job: the task makes the picture, and its empty page is no card on the chip
  describe("a task that makes a picture", () => {
    const pictureStep = (state: RunStep["state"], label: string = PICTURE_STEP_LABELS.wide): RunStep => ({
      stepId: "s1",
      state,
      label,
      at: 2000,
      kind: "other",
    });
    const drawn = (rows: ReturnType<typeof startedRows>) =>
      rows.flatMap((row) => (row.artifacts ?? []).map((a) => [a.artifact.id, "state" in a.artifact ? a.artifact.state : undefined]));

    test("shows the picture's place under its chip while the step runs, in its shape, and never the empty page", () => {
      const rows = startedRows(book([going({ runId: "r1", page: PAGE, steps: [pictureStep("running")] })]), null, unhungPages([ref()], [], []));
      expect(drawn(rows)).toEqual([[makingId("s1"), "making"]]);
      const place = rows[0]?.artifacts?.[0];
      expect(place?.at).toBe(2000);
      expect(place?.artifact.kind === "picture" ? [place.artifact.width, place.artifact.height] : null).toEqual([16, 9]);
    });

    test("once the picture is made the place goes (it hangs under the opener), and an empty page still draws nothing", () => {
      const made = book([going({ runId: "r1", page: PAGE, steps: [pictureStep("done")] })]);
      expect(drawn(startedRows(made, null, unhungPages([ref()], [], [])))).toEqual([]);
      const over = book([], [ended({ runId: "r1", page: PAGE, steps: [pictureStep("running")] })]);
      expect(drawn(startedRows(over, null, unhungPages([ref()], [], [])))).toEqual([]);
    });

    test("a page it does write is drawn once it has words, and a failed picture step leaves the page job as it was", () => {
      const written = ref({ excerpt: "A chestnut horse in the last of the light" });
      expect(drawn(startedRows(book([going({ runId: "r1", page: PAGE, steps: [pictureStep("done")] })]), null, unhungPages([written], [], [])))).toEqual([
        [PAGE, "writing"],
      ]);
      const failed = book([going({ runId: "r1", page: PAGE, steps: [pictureStep("failed")] })]);
      expect(drawn(startedRows(failed, null, unhungPages([ref()], [], [])))).toEqual([]);
      expect(drawn(startedRows(failed, null, unhungPages([written], [], [])))).toEqual([[PAGE, "writing"]]);
    });

    test("a step whose words only sound like a picture is no picture step", () => {
      const rows = startedRows(
        book([going({ runId: "r1", page: PAGE, steps: [pictureStep("running", "Making a picture of a horse")] })]),
        null,
        unhungPages([ref({ excerpt: "A horse" })], [], []),
      );
      expect(drawn(rows)).toEqual([[PAGE, "writing"]]);
    });
  });
});
