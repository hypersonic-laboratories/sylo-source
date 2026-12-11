import { plural, t } from "@lingui/core/macro";
import type { UploadJob } from "./uploads";

export type UploadSummary = { words: string; fraction: number; failed: boolean };

/**
 * The overall line over two or more uploads: "Uploading 3 of 4 · 38%" (the file now going is the 3rd; the percentage is the bytes sent of the bytes that can still go),
 * or, when only failures are left, how many did not upload. Nothing for one upload (its own line says it).
 */
export function uploadSummary(jobs: readonly UploadJob[]): UploadSummary | null {
  if (jobs.length < 2) return null;
  const live = jobs.filter((j) => j.state !== "failed");
  if (live.length === 0) {
    const n = jobs.length;
    return { words: plural(n, { one: "# file didn’t upload", other: "# files didn’t upload" }), fraction: 0, failed: true };
  }
  const total = live.reduce((a, j) => a + j.size, 0);
  const sent = live.reduce((a, j) => a + (j.state === "done" ? j.size : Math.min(j.size, j.sent)), 0);
  const fraction = total > 0 ? sent / total : 1;
  const at = Math.min(jobs.length, jobs.filter((j) => j.state === "done").length + 1);
  const count = jobs.length;
  const percent = Math.round(fraction * 100);
  return { words: t`Uploading ${at} of ${count} · ${percent}%`, fraction, failed: false };
}
