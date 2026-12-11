/**
 * The desktop app's bucket commands, stood in for in the sample-data build (headless, no desktop app) so the sheets can be looked at: a secret key of `fail` is
 * refused by the bucket at the first step, an address that is not https is refused as an address, and anything else is a bucket that answers. Adding one moves the
 * sample to a Pod with a Wasabi bucket, and removing one to the same bucket being emptied. Nothing here is reachable from a signed-in build.
 */
import type { DriveBucketInvoke } from "@/core/desktop/drive-buckets-commands";

import { sampleUsage, setSampleScenario } from "./sample";

const GB = 1e9;

export const sampleBucketsInvoke: DriveBucketInvoke = async (command, args) => {
  await new Promise((done) => setTimeout(done, 600));
  if (command === "drive_bucket_add") {
    const fields = (args.fields ?? {}) as { endpoint?: string; secret?: string };
    if (!String(fields.endpoint ?? "").startsWith("https://")) {
      return { ok: false, step: "fields", code: "endpoint" };
    }
    if (fields.secret === "fail") {
      return { ok: false, step: "put", code: "denied" };
    }
    setSampleScenario("buckets");
    return { ok: true, id: "wasabi" };
  }
  if (command === "drive_bucket_list") {
    const places = (sampleUsage().places ?? []).filter((place) => place.kind === "s3");
    return {
      ok: true,
      free: 300 * GB,
      places: places.map((place) => ({ id: place.id, name: place.name ?? "Bucket", capacity: place.capacity, leaving: place.state === "leaving" })),
    };
  }
  setSampleScenario("emptying");
  return { ok: true };
};
