// What a to-do and a reminder made from a contact's card say of it (client protocol, rule 1173; the people spec, rule 71): the fixed words, and the id of the
// record the card is drawn from. The contact's words and name stay in that record, so nothing that reads a title or a reminder's text can meet them.

/** The title of a to-do, and the text of a reminder, made from a contact's card: always these English words. A client draws its own from the card it holds. */
export const REQUEST_TITLE = "A contact's request";

/** A record id (rule 1171): 16 bytes in base64url, 22 characters. */
export const REQUEST_ID = /^[A-Za-z0-9_-]{22}$/;
