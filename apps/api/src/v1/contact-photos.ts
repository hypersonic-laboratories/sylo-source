// Contact photos (docs/specs/backend-api/v1.md, rule 235; docs/specs/people/v1.md, rules 61 to 63): a contact's sealed photo, or the box that
// says they took it away, kept and served as ./contact-boxes.ts says, apart from their card. A box of the `rev` kept replaces it, since two
// people who link again may put one photo under each contact key; a lower one changes nothing. No box, size or `rev` is logged. The same in lab
// and in the default mode (the people spec, rule 63).
import { CONTACT_LIMITS, type putContactPhotosBodySchema } from "@sylo/protocol/api/routes";
import type pg from "pg";
import type * as z from "zod";
import { type BoxKind, listBoxes, putBoxes } from "./contact-boxes.ts";
import type { RouteHandler } from "./pipeline.ts";

const PHOTOS: BoxKind = {
  table: "contact_photos",
  puts: "contact_photo_puts",
  member: "photo",
  list: "photos",
  putsPerDay: CONTACT_LIMITS.photoPutsPerDay,
  page: CONTACT_LIMITS.photosPage,
  replacesSame: true,
};

/** `put_contact_photos` (rule 235): at most 400 a UTC day. */
export function putContactPhotos(pool: pg.Pool): RouteHandler {
  return putBoxes(pool, PHOTOS, (body: z.output<typeof putContactPhotosBodySchema>) => body.photos.map(({ to, rev, photo }) => ({ to, rev, box: photo })));
}

/** `list_contact_photos` (rule 235). */
export function listContactPhotos(pool: pg.Pool): RouteHandler {
  return listBoxes(pool, PHOTOS);
}
