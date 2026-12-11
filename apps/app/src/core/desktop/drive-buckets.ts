// The bucket commands on iOS and Android: none. No command is ever sent from a phone; the web build takes drive-buckets.web.ts instead, which Metro
// picks for an import of "./drive-buckets" without an extension.
import { type DriveBucketBridge, type DriveBucketInvoke, driveBucketsOver } from "./drive-buckets-commands.ts";

/** `desktop` is whether the page is the desktop app's window, which no phone is; `standIn` is a host to try the page against, in development only. */
export function windowDriveBuckets(_desktop: boolean, standIn?: DriveBucketInvoke): DriveBucketBridge {
  return driveBucketsOver(standIn);
}
