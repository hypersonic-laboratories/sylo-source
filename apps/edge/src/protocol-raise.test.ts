// The global protocol raise, end to end in workerd with a real hello at the apps' minor: the three constants are one, the server welcomes the apps
// at it, and each feature the minors up to it added reaches a connection that said it: the person's details on a card (122), the extension's grant
// on a view of their own Chrome (124), the cards under a reply (120, in `receipts-wire.test.ts`) and a browser's chain (114, in `companion.test.ts`). The Mepedia rebuild
// (118) is added here when its change is on main (#1489); the raise lands only after it.
import type { StreamFn } from "@sylo/loop/agent-run";
import { DOCK_MINOR, HUB_SHOWN_MINOR, HUB_SPEND_MINOR, HUB_STATUS_MINOR, SPARKS_APPS_MINOR } from "@sylo/protocol/client/apps";
import { ATTACH_FILE_MINOR } from "@sylo/protocol/client/attachments";
import { CAPS, CAPS_MINOR } from "@sylo/protocol/client/caps";
import { CODE_COMMAND_MINOR } from "@sylo/protocol/client/code-reports";
import {
  CHOICE_THREAD_MINOR,
  COMPANION_CONNECT_MINOR,
  CONNECT_ANY_MINOR,
  DREAM_MINOR,
  DRIVE_USAGE_MINOR,
  FACT_HISTORY_MINOR,
  HOST_READ_MINOR,
  HOST_UNIT_MINOR,
  LIBRARY_THUMB_MINOR,
  MESSAGES_NEWEST_MINOR,
  PAY_ASKED_MINOR,
  PAY_REPEAT_MINOR,
  PEOPLE_MINOR,
  PREFS_CHROMES_MINOR,
  PREFS_MINOR,
  PROTOCOL_MINOR,
  REBUILD_MINOR,
  REBUILD_PROGRESS_MINOR,
  REMOTE_FOLDERS_MINOR,
  REMOTE_MODE_MINOR,
  REMOTE_MODELS_MINOR,
  REMOTE_READABLE_MINOR,
  REMOTE_RESUMES_MINOR,
  REMOTE_TAIL_MINOR,
  REMOTE_TASKS_MINOR,
  RUN_PLACE_MINOR,
  RUN_SUMMARY_MINOR,
  SCHEDULE_DATES_MINOR,
  SIGNIN_LINK_MINOR,
  STEP_CALLS_MINOR,
  STEP_HISTORY_MINOR,
  TAPPED_MINOR,
  TASK_KEY_MINOR,
  VIEW_REASON_MINOR,
  VIEW_WHY_MINOR,
  VISIBILITY_MINOR,
  WORK_SOURCE_MINOR,
} from "@sylo/protocol/client/frames";
import { TASK_END_MINOR } from "@sylo/protocol/client/journal";
import { JOURNAL_ITEMS_MINOR } from "@sylo/protocol/client/journal-items";
import { MESSAGE_STATE_MINOR } from "@sylo/protocol/client/message-states";
import { MODEL_LOCAL_MINOR, MODEL_OPENAI_MINOR } from "@sylo/protocol/client/model";
import { TASKS_AT_ONCE_MINOR } from "@sylo/protocol/client/prefs";
import { RECEIPT_SCHEDULE_MINOR } from "@sylo/protocol/client/receipts";
import { REMOTE_FILES_MINOR } from "@sylo/protocol/client/remote-files";
import { REMOTE_SETUP_MINOR } from "@sylo/protocol/client/remote-setup";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { LOOK_MINOR, ROUTINE_SET_MINOR } from "@sylo/protocol/client/watch";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArticlesDesk } from "./page-articles.ts";
import { SERVER_MINOR } from "./sylo.ts";
import { connect } from "./test-device.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

afterEach(() => {
  vi.restoreAllMocks();
});

const WAIT_MS = 20_000;

describe("the minor the apps and your Sylo speak", () => {
  it("is CAPS_MINOR on the three sides, for good: the numeric minors closed there and new features take a capability name instead (caps.ts)", () => {
    expect(SESSION_MINOR).toBe(CAPS_MINOR);
    expect(PROTOCOL_MINOR).toBe(CAPS_MINOR);
    expect(SERVER_MINOR).toBe(CAPS_MINOR);
    // At or above the minor of every feature it turns on: the registry holds each gate the minors took.
    const entries: [string, object][] = Object.entries(CAPS);
    for (const [name, entry] of entries) {
      if ("minor" in entry && typeof entry.minor === "number") {
        expect(PROTOCOL_MINOR, name).toBeGreaterThanOrEqual(entry.minor);
      }
    }
  });

  it("welcomes a real hello at the look routines' minor, 143, at that minor", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(LOOK_MINOR);
    expect(LOOK_MINOR).toBe(143);
    const device = await connect("raise look");
    device.send({ type: "hello", minor: LOOK_MINOR, afterSeq: 0, locale: "en-US" });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: LOOK_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lets a device change a routine itself: a real hello at it is welcomed at 145", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(ROUTINE_SET_MINOR);
    expect(ROUTINE_SET_MINOR).toBe(145);
    const device = await connect("raise routine set");
    device.send({ type: "hello", minor: ROUTINE_SET_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: ROUTINE_SET_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that keeps a run's summary whole: a real hello at it is welcomed at 147", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(RUN_SUMMARY_MINOR);
    expect(RUN_SUMMARY_MINOR).toBe(147);
    const device = await connect("raise run summary");
    device.send({ type: "hello", minor: RUN_SUMMARY_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: RUN_SUMMARY_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that tells why a view ended and takes its shape: a real hello at it is welcomed at 152", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(VIEW_WHY_MINOR);
    expect(VIEW_WHY_MINOR).toBe(152);
    const device = await connect("raise view why");
    device.send({ type: "hello", minor: VIEW_WHY_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: VIEW_WHY_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that gives a reminder a schedule and a routine days of the month: a real hello at it is welcomed at 155", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(SCHEDULE_DATES_MINOR);
    expect(SCHEDULE_DATES_MINOR).toBe(155);
    const device = await connect("raise schedule dates");
    device.send({ type: "hello", minor: SCHEDULE_DATES_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: SCHEDULE_DATES_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that keeps the person's preferences on the account: a real hello at it is welcomed at 158", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(PREFS_MINOR);
    expect(PREFS_MINOR).toBe(158);
    const device = await connect("raise prefs");
    device.send({ type: "hello", minor: PREFS_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: PREFS_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that tells a payment request asked again and its Chrome link: a real hello at it is welcomed at 160", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(PAY_ASKED_MINOR);
    expect(PAY_ASKED_MINOR).toBe(160);
    const device = await connect("raise pay asked");
    device.send({ type: "hello", minor: PAY_ASKED_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: PAY_ASKED_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that stores the Library's thumbnails with the item: a real hello at it is welcomed at 162", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(LIBRARY_THUMB_MINOR);
    expect(LIBRARY_THUMB_MINOR).toBe(162);
    const device = await connect("raise library thumbs");
    device.send({ type: "hello", minor: LIBRARY_THUMB_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: LIBRARY_THUMB_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that gave a run its whole history of steps: a real hello at it is welcomed at 228, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(STEP_HISTORY_MINOR);
    expect(STEP_HISTORY_MINOR).toBe(228);
    const device = await connect("raise step history");
    device.send({ type: "hello", minor: STEP_HISTORY_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: STEP_HISTORY_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lets a task's step say what it was given and what came back: a real hello at it is welcomed at 256, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(STEP_CALLS_MINOR);
    expect(STEP_CALLS_MINOR).toBe(256);
    const device = await connect("raise step calls");
    device.send({ type: "hello", minor: STEP_CALLS_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: STEP_CALLS_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("names the Library file an attachment was kept as at 164: a real hello at it is welcomed at 164", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(ATTACH_FILE_MINOR);
    expect(ATTACH_FILE_MINOR).toBe(164);
    const device = await connect("raise attach file");
    device.send({ type: "hello", minor: ATTACH_FILE_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: ATTACH_FILE_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that names what became of a message: a real hello at it is welcomed at 170", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(MESSAGE_STATE_MINOR);
    expect(MESSAGE_STATE_MINOR).toBe(170);
    const device = await connect("raise message state");
    device.send({ type: "hello", minor: MESSAGE_STATE_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: MESSAGE_STATE_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that tells a fact its past (until, claim, replacedBy): a real hello at it is welcomed at 171", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(FACT_HISTORY_MINOR);
    expect(FACT_HISTORY_MINOR).toBe(171);
    const device = await connect("raise fact history");
    device.send({ type: "hello", minor: FACT_HISTORY_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: FACT_HISTORY_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that tells how a reminder's card repeats: a real hello at it is welcomed at 195", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(RECEIPT_SCHEDULE_MINOR);
    expect(RECEIPT_SCHEDULE_MINOR).toBe(195);
    const device = await connect("raise receipt schedule");
    device.send({ type: "hello", minor: RECEIPT_SCHEDULE_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: RECEIPT_SCHEDULE_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that tells a payment is a repeat: a real hello at it is welcomed at 177", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(PAY_REPEAT_MINOR);
    expect(PAY_REPEAT_MINOR).toBe(177);
    const device = await connect("raise pay repeat");
    device.send({ type: "hello", minor: PAY_REPEAT_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: PAY_REPEAT_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lets a Connect card name any app: a real hello at it is welcomed at 191, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(CONNECT_ANY_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(CONNECT_ANY_MINOR);
    expect(CONNECT_ANY_MINOR).toBe(191);
    const device = await connect("raise connect cards");
    device.send({ type: "hello", minor: CONNECT_ANY_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: CONNECT_ANY_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lists the folders a new session can start in: a real hello at it is welcomed at 240, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(REMOTE_FOLDERS_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REMOTE_FOLDERS_MINOR);
    expect(REMOTE_FOLDERS_MINOR).toBe(240);
    const device = await connect("raise remote folders");
    device.send({ type: "hello", minor: REMOTE_FOLDERS_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: REMOTE_FOLDERS_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lists a session whose folder is not turned on: a real hello at it is welcomed at 262, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(REMOTE_READABLE_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REMOTE_READABLE_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(REMOTE_READABLE_MINOR);
    expect(REMOTE_READABLE_MINOR).toBe(262);
    const device = await connect("raise remote readable");
    device.send({ type: "hello", minor: REMOTE_READABLE_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: REMOTE_READABLE_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that tells a browser run's place: a real hello at it is welcomed at 266, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(RUN_PLACE_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(RUN_PLACE_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(RUN_PLACE_MINOR);
    expect(RUN_PLACE_MINOR).toBe(266);
    const device = await connect("raise run place");
    device.send({ type: "hello", minor: RUN_PLACE_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: RUN_PLACE_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that names the session a run carries on: a real hello at it is welcomed at 239, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(REMOTE_RESUMES_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REMOTE_RESUMES_MINOR);
    expect(REMOTE_RESUMES_MINOR).toBe(239);
    const device = await connect("raise remote resumes");
    device.send({ type: "hello", minor: REMOTE_RESUMES_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: REMOTE_RESUMES_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that let the record dock more than five apps: a real hello at it is welcomed at 232, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(DOCK_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(DOCK_MINOR);
    expect(DOCK_MINOR).toBe(232);
    const device = await connect("raise dock");
    device.send({ type: "hello", minor: DOCK_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: DOCK_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that reads a session from its end: a real hello at it is welcomed at 229, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(REMOTE_TAIL_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REMOTE_TAIL_MINOR);
    expect(REMOTE_TAIL_MINOR).toBe(229);
    const device = await connect("raise remote tail");
    device.send({ type: "hello", minor: REMOTE_TAIL_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: REMOTE_TAIL_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that shows a session's background tasks: a real hello at it is welcomed at its own number, and SERVER_MINOR, SESSION_MINOR and PROTOCOL_MINOR are at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(REMOTE_TASKS_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REMOTE_TASKS_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(REMOTE_TASKS_MINOR);
    const device = await connect("raise remote tasks");
    device.send({ type: "hello", minor: REMOTE_TASKS_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: REMOTE_TASKS_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that offers a task its own key: a real hello at it is welcomed at 222, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(TASK_KEY_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(TASK_KEY_MINOR);
    expect(TASK_KEY_MINOR).toBe(222);
    const device = await connect("raise task key");
    device.send({ type: "hello", minor: TASK_KEY_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: TASK_KEY_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that carries the manifest a person was shown when adding a Hub tool app: a real hello at it is welcomed at 225, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(HUB_SHOWN_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(HUB_SHOWN_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(HUB_SHOWN_MINOR);
    expect(HUB_SHOWN_MINOR).toBe(225);
    const device = await connect("raise hub shown");
    device.send({ type: "hello", minor: HUB_SHOWN_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: HUB_SHOWN_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that puts the Hub apps in the week's Sparks: a real hello at it is welcomed at 261, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(SPARKS_APPS_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(SPARKS_APPS_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(SPARKS_APPS_MINOR);
    expect(SPARKS_APPS_MINOR).toBe(261);
    const device = await connect("raise sparks apps");
    device.send({ type: "hello", minor: SPARKS_APPS_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: SPARKS_APPS_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that says what a Hub tool app's work cost: a real hello at it is welcomed at 238, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(HUB_SPEND_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(HUB_SPEND_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(HUB_SPEND_MINOR);
    expect(HUB_SPEND_MINOR).toBe(238);
    const device = await connect("raise hub spend");
    device.send({ type: "hello", minor: HUB_SPEND_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: HUB_SPEND_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that says how each Hub tool app stands: a real hello at it is welcomed at 234, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(HUB_STATUS_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(HUB_STATUS_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(HUB_STATUS_MINOR);
    expect(HUB_STATUS_MINOR).toBe(234);
    const device = await connect("raise hub status");
    device.send({ type: "hello", minor: HUB_STATUS_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: HUB_STATUS_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that carries the Journal's items and period summaries: a real hello at it is welcomed at 235, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(JOURNAL_ITEMS_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(JOURNAL_ITEMS_MINOR);
    expect(JOURNAL_ITEMS_MINOR).toBe(235);
    const device = await connect("raise journal items");
    device.send({ type: "hello", minor: JOURNAL_ITEMS_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: JOURNAL_ITEMS_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that carries a coding run's command lines: a real hello at it is welcomed at 210, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(CODE_COMMAND_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(CODE_COMMAND_MINOR);
    expect(CODE_COMMAND_MINOR).toBe(210);
    const device = await connect("raise code commands");
    device.send({ type: "hello", minor: CODE_COMMAND_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: CODE_COMMAND_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lets a device read a file of a coding session's folders: a real hello at it is welcomed at 224, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(REMOTE_FILES_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REMOTE_FILES_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(REMOTE_FILES_MINOR);
    expect(REMOTE_FILES_MINOR).toBe(224);
    const device = await connect("raise remote files");
    device.send({ type: "hello", minor: REMOTE_FILES_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: REMOTE_FILES_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that gives the person their own number of tasks at once: a real hello at it is welcomed at 248, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(TASKS_AT_ONCE_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(TASKS_AT_ONCE_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(TASKS_AT_ONCE_MINOR);
    expect(TASKS_AT_ONCE_MINOR).toBe(248);
    const device = await connect("raise tasks at once");
    device.send({ type: "hello", minor: TASKS_AT_ONCE_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: TASKS_AT_ONCE_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lets the person's own model run on their computer: a real hello at it is welcomed at 241, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(MODEL_LOCAL_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(MODEL_LOCAL_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(MODEL_LOCAL_MINOR);
    expect(MODEL_LOCAL_MINOR).toBe(241);
    const device = await connect("raise local model");
    device.send({ type: "hello", minor: MODEL_LOCAL_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: MODEL_LOCAL_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that reads a side thread's newest messages: a real hello at it is welcomed at 244, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(MESSAGES_NEWEST_MINOR);
    expect(MESSAGES_NEWEST_MINOR).toBe(244);
    const device = await connect("raise messages newest");
    device.send({ type: "hello", minor: MESSAGES_NEWEST_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: MESSAGES_NEWEST_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lets the person's own model be any app that speaks the OpenAI format: a real hello at it is welcomed at 253, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(MODEL_OPENAI_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(MODEL_OPENAI_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(MODEL_OPENAI_MINOR);
    expect(MODEL_OPENAI_MINOR).toBe(253);
    const device = await connect("raise openai app");
    device.send({ type: "hello", minor: MODEL_OPENAI_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: MODEL_OPENAI_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lets a computer hand a coding session to the Journal: a real hello at it is welcomed at 257, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(HOST_UNIT_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(HOST_UNIT_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(HOST_UNIT_MINOR);
    expect(HOST_UNIT_MINOR).toBe(257);
    const device = await connect("raise host unit");
    device.send({ type: "hello", minor: HOST_UNIT_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: HOST_UNIT_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lets a task keep next steps, notes and blockers for the person: a real hello at it is welcomed at 272, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(TASK_END_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(TASK_END_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(TASK_END_MINOR);
    expect(TASK_END_MINOR).toBe(272);
    const device = await connect("raise task end");
    device.send({ type: "hello", minor: TASK_END_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: TASK_END_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that says how a rebuild stands: a real hello at it is welcomed at 203, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(REBUILD_PROGRESS_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REBUILD_PROGRESS_MINOR);
    expect(REBUILD_PROGRESS_MINOR).toBe(203);
    const device = await connect("raise rebuild progress");
    device.send({ type: "hello", minor: REBUILD_PROGRESS_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: REBUILD_PROGRESS_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that splits the storage in five parts: a real hello at it is welcomed at 231, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(DRIVE_USAGE_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(DRIVE_USAGE_MINOR);
    expect(DRIVE_USAGE_MINOR).toBe(231);
    const device = await connect("raise drive usage");
    device.send({ type: "hello", minor: DRIVE_USAGE_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: DRIVE_USAGE_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that says why a view was refused: a real hello at it is welcomed at 265, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(VIEW_REASON_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(VIEW_REASON_MINOR);
    expect(VIEW_REASON_MINOR).toBe(265);
    const refused = await connect("raise view reason");
    refused.send({ type: "hello", minor: VIEW_REASON_MINOR, afterSeq: 0 });
    expect(await refused.take(1)).toEqual([{ type: "welcome", minor: VIEW_REASON_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that says a send is a tap: a real hello at it is welcomed at 254, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(TAPPED_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(TAPPED_MINOR);
    expect(TAPPED_MINOR).toBe(254);
    const device = await connect("raise tapped");
    device.send({ type: "hello", minor: TAPPED_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: TAPPED_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that says where work came from: a real hello at it is welcomed at 223, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(WORK_SOURCE_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(WORK_SOURCE_MINOR);
    expect(WORK_SOURCE_MINOR).toBe(223);
    const device = await connect("raise work source");
    device.send({ type: "hello", minor: WORK_SOURCE_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: WORK_SOURCE_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lets a device start a coding session that asks nothing: a real hello at it is welcomed at 230, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(REMOTE_MODE_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REMOTE_MODE_MINOR);
    expect(REMOTE_MODE_MINOR).toBe(230);
    const device = await connect("raise remote mode");
    device.send({ type: "hello", minor: REMOTE_MODE_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: REMOTE_MODE_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lists a computer's models: a real hello at it is welcomed at 227, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(REMOTE_MODELS_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REMOTE_MODELS_MINOR);
    expect(REMOTE_MODELS_MINOR).toBe(227);
    const models = await connect("raise remote models");
    models.send({ type: "hello", minor: REMOTE_MODELS_MINOR, afterSeq: 0 });
    expect(await models.take(1)).toEqual([{ type: "welcome", minor: REMOTE_MODELS_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lets a device set Remote up on a computer: a real hello at it is welcomed at 236, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(REMOTE_SETUP_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REMOTE_SETUP_MINOR);
    expect(REMOTE_SETUP_MINOR).toBe(236);
    const device = await connect("raise remote setup");
    device.send({ type: "hello", minor: REMOTE_SETUP_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: REMOTE_SETUP_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that brings the nightly tidy's cards: a real hello at it is welcomed at 204, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(DREAM_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(DREAM_MINOR);
    const device = await connect("raise dream");
    device.send({ type: "hello", minor: DREAM_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: DREAM_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lets a browser connect accounts: a real hello at it is welcomed at 226, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(COMPANION_CONNECT_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(COMPANION_CONNECT_MINOR);
    expect(COMPANION_CONNECT_MINOR).toBe(226);
    const device = await connect("raise companion connect");
    device.send({ type: "hello", minor: COMPANION_CONNECT_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: COMPANION_CONNECT_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that names the chat a question was asked in: a real hello at it is welcomed at 201, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(CHOICE_THREAD_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(CHOICE_THREAD_MINOR);
    expect(CHOICE_THREAD_MINOR).toBe(201);
    const device = await connect("raise choice thread");
    device.send({ type: "hello", minor: CHOICE_THREAD_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: CHOICE_THREAD_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that adds the people a person books for: a real hello at it is welcomed at 186, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(PEOPLE_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(PEOPLE_MINOR);
    expect(PEOPLE_MINOR).toBe(186);
    const device = await connect("raise people");
    device.send({ type: "hello", minor: PEOPLE_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: PEOPLE_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it('is the minor from which the sync always holds the preferences record (the retired switch "fill by itself only into my paired Chromes" came with it): a real hello at it is welcomed at 185', async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(PREFS_CHROMES_MINOR);
    expect(PREFS_CHROMES_MINOR).toBe(185);
    const device = await connect("raise prefs chromes");
    device.send({ type: "hello", minor: PREFS_CHROMES_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: PREFS_CHROMES_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that lets a device say its app is hidden: a real hello at it is welcomed at 189, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(VISIBILITY_MINOR);
    expect(VISIBILITY_MINOR).toBe(189);
    const device = await connect("raise visibility");
    device.send({ type: "hello", minor: VISIBILITY_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: VISIBILITY_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("is the minor that adds the emailed sign-in link: a real hello at it is welcomed at 190, and SERVER_MINOR is at least it", async () => {
    expect(SERVER_MINOR).toBeGreaterThanOrEqual(SIGNIN_LINK_MINOR);
    expect(SIGNIN_LINK_MINOR).toBe(190);
    const device = await connect("raise sign-in link");
    device.send({ type: "hello", minor: SIGNIN_LINK_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: SIGNIN_LINK_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("welcomes a real hello at the apps' minor at that minor, and says the server's own is as high", async () => {
    const device = await connect("raise welcome");
    device.send({ type: "hello", minor: SESSION_MINOR, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("welcomes a device that claims a minor above the raise at the apps' minor only: nothing above it is on for a device", async () => {
    expect(HOST_READ_MINOR).toBeLessThan(PROTOCOL_MINOR);
    const device = await connect("raise cap");
    device.send({ type: "hello", minor: PROTOCOL_MINOR + 1, afterSeq: 0 });
    expect(await device.take(1)).toEqual([{ type: "welcome", minor: PROTOCOL_MINOR, latestSeq: 0, serverMinor: SERVER_MINOR }]);
  });

  it("takes the Mepedia rebuild from a device that said the apps' minor, and on one a minor below it the frame is unknown", async () => {
    const rebuild = vi.spyOn(ArticlesDesk.prototype, "rebuild").mockResolvedValue({ started: true, pages: 12 });
    const userId = "raise rebuild";
    const phone = await connect(userId);
    await phone.open(0, SESSION_MINOR);
    phone.send({ type: "pages_rebuild", opId: "op-1" });
    const { frame } = await phone.until((each) => each.type === "pages_rebuild_result", WAIT_MS);
    expect(frame).toEqual({ type: "pages_rebuild_result", opId: "op-1", started: true, pages: 12 });
    const older = await connect(userId);
    await older.open(0, REBUILD_MINOR - 1);
    older.send({ type: "pages_rebuild", opId: "op-2" });
    const told = await older.drain();
    expect(told.some((each) => each.type === "pages_rebuild_result")).toBe(false);
    expect(told.find((each) => each.type === "error")).toMatchObject({ code: "unknown_frame" });
    expect(rebuild).toHaveBeenCalledTimes(1);
  });
});
