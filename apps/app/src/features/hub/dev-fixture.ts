/**
 * Testing-build only (RELEASE.podBundles): an unlisted pod app added to the catalogue the Hub page reads, to look at the page of an entry no shelf shows (`/hub/page?id=dev-unlisted&fixture=unlisted`).
 * It is a copy of a real app entry, so it draws like one; nothing here is signed or installed.
 */
import { RELEASE } from "@/release";
import type { AppPageEntry, Catalogue } from "./catalogue";

export const UNLISTED_FIXTURE_ID = "dev-unlisted";

export const COMMUNITY_FIXTURE_ID = "dev-community";
export const WITHDRAWN_FIXTURE_ID = "dev-withdrawn";

/**
 * `?fixture=unlisted`, `community` or `withdrawn`: no community entry is in any published Hub yet, so these draw what one will look like: an app entry made by a person
 * and checked automatically with a report (listed, so it is in the Hub's list too), and the page of an entry the Hub withdrew. Copies of a real entry; nothing signed.
 */
export function withUnlistedFixture(catalogue: Catalogue, fixture: string | undefined): Catalogue {
  const base = catalogue.apps[0];
  if (!RELEASE.podBundles || base === undefined) return catalogue;
  if (fixture === "unlisted") {
    const entry: AppPageEntry = { ...base, id: UNLISTED_FIXTURE_ID, title: "Unlisted example", listed: false, pod: true, story: undefined };
    return { ...catalogue, apps: [...catalogue.apps.filter((each) => each.id !== UNLISTED_FIXTURE_ID), entry] };
  }
  if (fixture === "community") {
    const entry: AppPageEntry = {
      ...base,
      id: COMMUNITY_FIXTURE_ID,
      title: "Reading list",
      subtitle: "Keep what you want to read, in one place",
      listed: true,
      pod: true,
      story: undefined,
      author: "octocat",
      review: "checked",
      report: "https://github.com/hypersonic-laboratories/sylo-hub-source/blob/main/community/apps/reading-list/v1/report.md",
    };
    return { ...catalogue, apps: [...catalogue.apps.filter((each) => each.id !== COMMUNITY_FIXTURE_ID), entry] };
  }
  if (fixture === "withdrawn")
    return { ...catalogue, withdrawn: [...catalogue.withdrawn, { id: WITHDRAWN_FIXTURE_ID, kind: "app", title: "Old reading list", author: "octocat" }] };
  return catalogue;
}
