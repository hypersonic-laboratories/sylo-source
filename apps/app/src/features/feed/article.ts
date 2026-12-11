/**
 * The article a post opens: the page its story rests on first, which is the lead publisher's own article (a tap on the headline opens it, as
 * a tap on a source chip opens that chip's page). A post with no source (a getting-started post, one the person asked for) opens nothing.
 */
import type { FeedRow } from "./shape";

export function articleOf(row: Pick<FeedRow, "sources">): { site: string; url: string } | undefined {
  const lead = row.sources[0];
  return lead === undefined ? undefined : { site: lead.site, url: lead.url };
}
