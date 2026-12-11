import { writeFileSync } from "node:fs";

/**
 * A Vitest reporter that writes how many unhandled errors the run had to the file named by SYLO_UNHANDLED_FILE. Vitest's JSON report holds no
 * unhandled error (it says `success: true` and the run exits 1), so a part that retries failed tests (flaky.ts) reads this to tell a failure
 * that is named tests alone from one that has an error besides.
 */
// biome-ignore lint/style/noDefaultExport: Vitest loads a reporter given by path from the file's default export.
export default class UnhandledReporter {
  onTestRunEnd(_modules: unknown, unhandledErrors: readonly unknown[]): void {
    const file = process.env.SYLO_UNHANDLED_FILE;
    if (file !== undefined && file !== "") {
      writeFileSync(file, String(unhandledErrors.length));
    }
  }
}
