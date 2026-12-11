# A document's address is shown whole, and a discount, tracking or postal code is no sign-in code

- **PR:** #pending
- **Rules:** 35 (the masking step amended in place; no new rule number, op, argument, error code or flag, no wire change, no box minor bump; deep-gated)

The masking of rule 35 hid things that are no secret. Any run of 32 or more base64url or hex characters was `[secret]`, so the address of a document
read `docs.google.com/document/d/[secret]/edit` and a task could not tell one document from another, name it to the person or open it again. Any 4 to 8
digits within three words of "code" were `[code]` unless one of a few words stood before it, so "Discount code: 20251234" and "Postal code 28001" lost
their numbers. From this change the box's masking, and nothing else, differs from the device-host spec's rule 13 in two places:

- **A document's id in its own address.** A run of 32 or more characters is not masked when it is exactly a document's id in the path of an `https`
  address on the host's own port. The address starts a word of the text: it stands after white space or at the start, with at most brackets or a quote
  before it, so an address written inside another's path or query, behind any separator, is never read. An id is always a whole path segment made only
  of letters, digits, `_` and `-`; a segment that holds anything else (`abc&token=...`, `abc;sid=...`, a percent-encoded path) shows nothing. The hosts
  and the one place of each path:
  - `docs.google.com`: under `document`, `spreadsheets`, `presentation`, `forms`, `drawings` or `file`, then optionally `u/<number>`, then `d`: the
    segment after that `d`, or after `d/e`. A later `d` in the path shows nothing;
  - `drive.google.com`: `file/d/<id>`, or `drive/folders/<id>` with optionally `u/<number>` after `drive`;
  - `github.com`: `<owner>/<repository>/<word>/<hash>`, the word one of `commit`, `commits`, `tree`, `blob`, `raw`, `blame` or `compare` and the hash
    the whole fourth segment, exactly 40 or 64 lower-case hex characters; after `compare`, two such hashes with two or three dots between them;
  - `gitlab.com`: the same word and hash right after the path's first `-`, which stands after two segments or more (the groups and the project);
  - `figma.com` and `www.figma.com`: after `file`, `design`, `proto`, `board`, `slides` or `make`, the file's key (15 or more letters and digits) and,
    after a key, the title's segment;
  - `notion.so`, `www.notion.so` and one label before `notion.site`: the path's last segment when it is the first, or the second after a workspace's
    name, and is 32 lower-case hex characters with or without the title's words and a hyphen before them; and never when a word anywhere in the path
    starts with a sign-in's, an invitation's or a reset's (`login`, `logout`, `signin`, `signup`, `invit`, `join`, `reset`, `recover`, `forgot`, `password`, `confirm`,
    `activat`, `accept`, `redeem`, `unsubscribe`, `token`, `code`, `sso`, `session`, `auth`, `magic`, `api`, `native`), or `verif` stands anywhere in a
    segment.

  An id is shown whole or not at all: where a card number's or a code's range (read the wide way) would touch it, as when "PIN" or "code" stands
  within three words of an id with four digits in a row, it is masked as a secret-like run, as before this change.

  Everything else is masked as before: every query value and every fragment on every host, these ones included; every path on every other host, where a
  long run may be a reset link's token; any other place of a listed host's path (`github.com/password_reset/...`, `github.com/a/b/blob/main/secrets/...`,
  `notion.so/login/...`); a hash with anything beside it in its segment (`<hash>.patch`); a token that starts with one of the usual prefixes or follows
  `Bearer`, wherever it stands; and the same id written with no address around it. The picture cover of rule 183 finds text the same way, so it leaves
  such an address drawn. Each address is read once, so the work grows with the text's length and no faster.
- **Words that say a code is no sign-in code.** A plain code word ("code", "código", "codice") with one of these words right before it is let off, as
  "locker code" and "booking code" already were, when no sign-in signal stands within twelve words and the page is no sign-in page: `discount`,
  `promo`, `coupon`, `voucher`, `tracking`, `postal` and `sku`. No word a site or a company uses for a one-time code is among them: "confirmation code",
  "verification code", "security code", "login code", "sign-in code", "one-time code", "2FA code", "reference code" (a bank's), "Zip code" and "Flight
  code" (companies' names), "product code" and "item code" are masked as before, and so is every code on a sign-in page. The sign-in signals are unchanged, so every sentence shown
  before this change is shown now ("Locker code 4821. Your parcel was sent on Monday", "Booking code 482913 — one time use"). For the seven words this
  change adds, and only for them, "one time" within twelve words masks the code too ("Your one-time promo code 482913").

The device host's own masking is unchanged. The cloud box and the extension run the same code.
