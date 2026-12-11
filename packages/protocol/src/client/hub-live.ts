// The Hub read through the person's Sylo (capability `hub_live`): a device asks for the signed head the Sylo reads now with `hub_get` and is answered by `hub_state`, then fetches the
// index and each file the head names by hash with `hub_blob`, answered by `hub_data` in parts. The device checks the head with the Hub keys its own build pins and its own floor, as it
// checks its seed, and the index and every file by their hash (the hub spec, rules 3 and 6): nothing here is trusted, and every frame holds public signed data only.
import * as z from "zod";
import { POD_PART_BYTES } from "./pod-bundles.ts";

export const HUB_LIVE_CLIENT_TYPES = ["hub_get", "hub_blob"] as const;
export const HUB_LIVE_SERVER_TYPES = ["hub_state", "hub_data"] as const;

/** The most bytes of a file `hub_data` carries across its parts: the Hub's index is at most 4 MiB (the hub spec, rule 9) and a file is at most as large. */
export const MAX_HUB_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_HUB_PARTS = MAX_HUB_FILE_BYTES / POD_PART_BYTES;

const HASH = /^[0-9a-f]{64}$/u;
const BASE64URL = /^[A-Za-z0-9_-]*$/u;
const hash = z.string().regex(HASH);

/** Asks for the head this Sylo reads. `seq` is the sequence number of the head the device holds: the answer is `unchanged` when it is that one. */
export const hubGetFrameSchema = z.strictObject({ type: z.literal("hub_get"), seq: z.int().min(0).max(Number.MAX_SAFE_INTEGER).exactOptional() });

/** Asks for the file `hash`: the index the head names, or a body, a picture or a pod app's zip it names. */
export const hubBlobFrameSchema = z.strictObject({ type: z.literal("hub_blob"), hash });

/**
 * The answer to `hub_get`: the signed head (at most 2048 bytes, base64url) and the hash of its index; or `unchanged` for the head the device holds; or `unavailable` when this Sylo
 * reads no Hub now. The device verifies the head before it believes `index`.
 */
export const hubStateFrameSchema = z
  .strictObject({
    type: z.literal("hub_state"),
    head: z
      .string()
      .max(Math.ceil((2048 * 4) / 3))
      .regex(BASE64URL)
      .exactOptional(),
    index: hash.exactOptional(),
    unchanged: z.literal(true).exactOptional(),
    unavailable: z.literal(true).exactOptional(),
  })
  .refine(
    (frame) => {
      const has = [frame.head !== undefined && frame.index !== undefined, frame.unchanged === true, frame.unavailable === true];
      return has.filter(Boolean).length === 1 && (frame.head === undefined) === (frame.index === undefined);
    },
    { message: "a head with its index, or unchanged, or unavailable" },
  );

/** The answer to `hub_blob`: the file in parts of `POD_PART_BYTES`, the last marked `last`; or `missing`. The device checks the bytes against `hash` before it reads one. */
export const hubDataFrameSchema = z
  .strictObject({
    type: z.literal("hub_data"),
    hash,
    missing: z.literal(true).exactOptional(),
    part: z.int().min(1).max(MAX_HUB_PARTS).exactOptional(),
    parts: z.int().min(1).max(MAX_HUB_PARTS).exactOptional(),
    last: z.literal(true).exactOptional(),
    data: z
      .string()
      .max(Math.ceil((POD_PART_BYTES * 4) / 3))
      .regex(BASE64URL)
      .exactOptional(),
  })
  .refine(
    (frame) =>
      frame.missing === true
        ? frame.part === undefined && frame.parts === undefined && frame.last === undefined && frame.data === undefined
        : frame.part !== undefined &&
          frame.parts !== undefined &&
          frame.data !== undefined &&
          frame.part <= frame.parts &&
          (frame.last === true) === (frame.part === frame.parts),
    { message: "missing, or a part of the file with its count" },
  );

export type HubGetFrame = z.infer<typeof hubGetFrameSchema>;
export type HubBlobFrame = z.infer<typeof hubBlobFrameSchema>;
export type HubStateFrame = z.infer<typeof hubStateFrameSchema>;
export type HubDataFrame = z.infer<typeof hubDataFrameSchema>;
