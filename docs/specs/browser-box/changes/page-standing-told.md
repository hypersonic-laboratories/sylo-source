# A result says the page's HTTP status, and a check or a refusal the box found by the page's structure

- **PR:** #5766
- **Rules:** 32 (amended in place; no new rule number, op, argument, error code or flag, no box minor bump)

Before, nothing the box answered said what the site answered: your Sylo told a page that refuses the browser from a check for people, and both from an
ordinary page, by the page's title and words, so a block page (Access Denied, a 403, a 429) read as a check the task tried to solve, and a vendor's page in
words no list held (HUMAN's press and hold) read as nothing. From this change a result that holds an observation of a tab's window says, in its action line
after what it says of a page that died or a dialog and before `The page is still loading.` (alone as the action line of an `observe` that has none):

- `The site answered HTTP <n>.`: the status the current tab's main document came with, 100 to 599, read from the document's own navigation entry. The
  results of `open`, `back`, `forward`, `reload` and `tabs_new` say it whatever it is; any other result only when it is 400 or more.
- `The page shows a check for people (<kind>).`: a check that still asks, found by the page's structure: a vendor's frame by its origin and path that the
  page draws where a person could see it (`turnstile` for Cloudflare's widget, `recaptcha`, `hcaptcha`, `datadome`, `arkose`), HUMAN's press-and-hold
  element (`human`), a vendor's challenge page by the script it runs from its own path on the site (`cloudflare`, `akamai`), or a site's own picture
  CAPTCHA, a form that posts to `/errors/validateCaptcha` (Amazon's) or a drawn picture served from a `/captcha/` path (`captcha`). A widget whose response
  field holds its token was passed; a widget's invisible kind asks nothing until it draws its picture.
- `The site's bot protection (<kind>) refused this browser.`: a vendor's frame that says it refused the browser outright (`datadome`), or Imperva's block
  page, an iframe of the site's own `/_Incapsula_Resource` (`imperva`; the script of that path on an ordinary page is none, and a check the page shows
  in it is told instead), told in place of a check.

A response with no body shows Chrome's own error page (`HTTP ERROR 429`); its status is read from Chrome's code on it, and only at Chrome's own error
address, which no page can take.

Never a word of the page decides any of them, and none carries one. The box reads them in a world of its own, so the page's scripts can't answer for it,
and leaves out what it can't read. A reader takes every JSON string out of the line first, as for a dialog's words, and one that knows nothing of these
shows them to the task as they are, as it shows a crash's.

Your Sylo reads a page as one that refuses the task when a vendor refused it, or when it came with 403 or 429 and holds no check and no sign-in field (a
password field, or one the box marks `fills-`); as a check when the box found one; as a server's own error at 500 or more; and, as before, as a check when
it loaded and shows nothing at an address the task saw something at. The title and word lists it read before are gone.
