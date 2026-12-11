// The pictures of the person's Mepedia pages (client protocol, rules 618 to 632): what a picture is allowed to be, whose it can be, and why one is
// refused. Shared by the apps, which make the small square JPEG, and your Sylo, which checks it, strips it of everything but pixels and keeps it sealed.
// A picture belongs to a page by a key: `you` for the person's own page, `sylo` for your Sylo's, or the id of any other page.

/** The key of the person's own page (rule 618). */
export const PICTURE_KEY_YOU = "you";
/** The key of your Sylo's page (rule 618). */
export const PICTURE_KEY_SYLO = "sylo";
/** A picture's key (rule 618): `you`, `sylo`, or a page's id, sixteen random bytes in base64url. */
export const PICTURE_KEY = /^(?:you|sylo|[A-Za-z0-9_-]{22})$/;
/** The most bytes a picture is, whole (rule 619): a 256 point JPEG is about 15 000; 32768 are 43691 characters of base64url, well within a frame (rule 1). Also the most a device may send, so the server never decodes more. */
export const MAX_PICTURE_BYTES = 32_768;
/** The characters of a picture's `data`: 32768 bytes in base64url (rule 619). */
export const MAX_PICTURE_DATA = 43_691;
/** The side, in pixels, of the square a picture is made (rule 619). A picture the server holds is at most this on either side. */
export const PICTURE_EDGE = 256;
/** The most pictures a person keeps (rule 624): two of their own and the rest for other pages. */
export const MAX_PICTURES = 200;
/** The most pictures one `picture_get` asks for (rule 621): as many as a connection is sent in a request. */
export const MAX_PICTURE_GET = 8;
/** Why a picture was not kept (rule 623), on the connection that sent it alone. A later minor may add to them. */
export const pictureRefusals = ["invalid", "full", "no_keys", "busy", "no_page"] as const;
export type PictureRefusal = (typeof pictureRefusals)[number];
