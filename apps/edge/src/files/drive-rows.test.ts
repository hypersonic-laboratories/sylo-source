import type { FileSave } from "@sylo/cli/context";
import { describe, expect, it } from "vitest";
import { inWorld } from "./test-files-world.ts";

const encoder = new TextEncoder();
const save = (text: string, name = "note.txt"): FileSave => ({ bytes: encoder.encode(text), name, media: "text/plain", source: { kind: "output" } });

describe("what a task kept (the task's storage line)", () => {
  it("runKept counts only its run's rows; an app row (run app:x) is not counted", async () => {
    await inWorld(async (world) => {
      await world.files("run:7", false).save(save("one", "one.txt"));
      await world.files("run:7", false).save(save("three", "three.txt"));
      await world.files("run:8", false).save(save("another task"));
      await world.files("turn:person", true).save(save("the person's own"));
      await world.desk.filesForApp("price-watch").put(encoder.encode("an app's file"), "app.txt", "text/plain");
      expect(world.rows.drive.runKept("run:7")).toEqual({ files: 2, bytes: 8 });
      expect(world.rows.drive.runKept("run:8")).toEqual({ files: 1, bytes: 12 });
      expect(world.rows.drive.runKept("run:9")).toEqual({ files: 0, bytes: 0 });
      // An app's folder carries its own key in the run column, which no task id is.
      expect(world.rows.drive.runKept("app:price-watch")).toMatchObject({ files: 1 });
      expect(world.desk.taskKept("7")).toEqual({ files: 2, bytes: 8 });
      expect(world.desk.taskKept("price-watch")).toBeUndefined();
    });
  });

  it("goes on counting a file after the task ended, drops one the person deleted, and forgets the task after its days", async () => {
    await inWorld(async (world) => {
      const saved = await world.files("run:7", false).save(save("one", "one.txt"));
      await world.files("run:7", false).save(save("three", "three.txt"));
      world.desk.workEnded("run:7");
      expect(world.desk.taskKept("7")).toEqual({ files: 2, bytes: 8 });
      await world.desk.remove(world.socket, { type: "file_delete", opId: "d-1", id: saved.ok ? saved.entry.id : "" });
      expect(world.desk.taskKept("7")).toEqual({ files: 1, bytes: 5 });
      world.rows.drive.forgetOldTasks(Date.now() + 15 * 86_400_000);
      expect(world.desk.taskKept("7")).toBeUndefined();
      expect(world.rows.ownedBy("run:7")).toEqual([]);
    });
  });

  it("keeps a copy the person saved from an app out of every task's line", async () => {
    await inWorld(async (world) => {
      const put = await world.desk.filesForApp("price-watch").put(encoder.encode("an app's file"), "app.txt", "text/plain");
      await world.desk.copy(world.socket, { type: "file_copy", opId: "c-1", id: put.ok ? put.file.id : "" });
      expect(world.sent.at(-1)).toEqual({ type: "files_result", opId: "c-1", outcome: "done" });
      expect(world.storage.sql.exec("SELECT count(*) AS n FROM files WHERE run IS NOT NULL AND run NOT LIKE 'app:%'").one().n).toBe(0);
    });
  });
});
