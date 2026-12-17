// Where the server image's test build (selfhost-image.yml) measures main's change from: the commit its newest successful run tried, read from
// that run's name, which the workflow's run-name writes. A red run then leaves its change to the next one.
import type { GitHubApi } from "../deploy/github.ts";
import { arrayOf, field, request } from "./main-red.ts";

export const SELFHOST_IMAGE_WORKFLOW = "selfhost-image.yml";

/** A run's name as the workflow's run-name writes it: the workflow's name and the full id of the commit it tried. */
export const RUN_NAME = /^selfhost-image ([0-9a-f]{40})$/;

/** The commit the newest successful run of the test build tried, when it is the tip or an ancestor of it: the tip itself says nothing changed since. */
export async function lastTriedImage(api: GitHubApi, tip: string, isAncestor: (sha: string) => boolean): Promise<string | undefined> {
  const what = "listing the image test build's runs";
  const runs = arrayOf(
    await request(api, "GET", `actions/workflows/${SELFHOST_IMAGE_WORKFLOW}/runs?branch=main&status=success&per_page=30`, what),
    "workflow_runs",
    what,
  );
  for (const run of runs) {
    const title = String(field(run, "display_title"));
    const tried = RUN_NAME.test(title) ? title.slice("selfhost-image ".length) : undefined;
    if (tried !== undefined && (tried === tip || isAncestor(tried))) {
      return tried;
    }
  }
  return undefined;
}
