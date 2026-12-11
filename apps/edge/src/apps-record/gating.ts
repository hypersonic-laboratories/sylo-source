// Which addable apps' namespaces a turn or run offers (the apps spec, rules 9 and 14; the commands spec, rule 171): the apps the person's record lists,
// whose needs hold, in a deployment that takes the app at all. Pure: the Durable Object reads the record and the person's hosts when a turn or run begins.
import { ADDABLE_APPS, type AppsRecord } from "@sylo/protocol/client/apps";
import { type Deployment, offersHandsTo } from "../env.ts";

/**
 * Whether `deployment` serves an addable app. Remote runs on the person's computers, so it is served exactly where device hosts connect
 * (`offersHands`): a deployment that takes none offers no `remote` namespace whatever a record says (apps spec, rule 14).
 * At home it follows the account's own environment (`homeEnvironment`), as the computer's hands do there.
 */
export function servesApp(app: string, deployment: Deployment | undefined, homeEnvironment?: string): boolean {
  return app === "remote" ? offersHandsTo(deployment, homeEnvironment) : false;
}

/**
 * The ids of the addable apps whose namespaces join the catalogue: listed in `record` (none kept means none added, rule 5), served by `deployment`, and
 * with their needs holding now (`needs`, rule 1's Needs column). Only first-party addable ids count; any other id in a record is kept and offers nothing.
 * An app `implied` by what the person has linked joins without being listed: the Mac that runs coding sessions brings Remote's commands, so the model
 * can run code there however the person came by the Mac (rule 14).
 */
export function catalogueApps(
  record: AppsRecord | undefined,
  deployment: Deployment | undefined,
  needs: (app: string) => boolean,
  homeEnvironment?: string,
  implied: (app: string) => boolean = () => false,
): string[] {
  const listed = new Set(record?.apps?.map((entry) => entry.app) ?? []);
  return ADDABLE_APPS.filter((app) => (listed.has(app) || implied(app)) && servesApp(app, deployment, homeEnvironment) && needs(app));
}
