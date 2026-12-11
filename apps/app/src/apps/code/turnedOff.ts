/**
 * Coding sessions turned off: what the person said in their sessions goes from this device, and, once the record is the person's own word, so does what Remote
 * keeps of them in the cache (./kept.ts, and of each task's lines ./task-kept.ts). Before the record is, "not added" may be the first frame's guess, and the cache is left as it is.
 */

import { sweepHeld } from "./file-source";
import { forgetKept } from "./kept";
import { forgetKeptList } from "./listKept";
import { clearMarks } from "./marks";
import { useModels } from "./models";
import { useReadState } from "./readState";
import { clearWords } from "./store";
import { forgetKeptTasks } from "./task-kept";
import { forgetTasks } from "./useTaskLines";

export function codeTurnedOff(recordReady: boolean, stillOff: () => boolean): void {
  clearWords();
  clearMarks();
  useReadState.getState().clear();
  sweepHeld();
  useModels.getState().clear();
  // what memory holds of the tasks' lines is the person's words too
  forgetTasks();
  if (recordReady) {
    forgetKept(stillOff);
    forgetKeptList(stillOff);
    forgetKeptTasks(stillOff);
  }
}
