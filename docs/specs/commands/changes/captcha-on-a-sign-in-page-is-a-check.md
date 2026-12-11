# A CAPTCHA widget on a sign-in page is a check for people, not a sign-in page for the card

- **PR:** the pull request that adds this file
- **Rules:** 85 and 140 amended in place (no new rule number, action, flag or wire change, no client protocol minor or capability; deep-gated: the sign-in attempt of `browser-signin`)

**Rule 140.** A page that asks the visitor to sign in is still none of a block, a verification page and a check, with one exception: a page, a sign-in page included, that carries a CAPTCHA widget which still asks is a check for people (rule 85). The widgets are read by the names their own frames give in the page's accessibility tree: an unticked checkbox named `I'm not a robot` (reCAPTCHA), `hCaptcha checkbox...` or `I am human` (hCaptcha), or `Verify you are human` (Cloudflare Turnstile), or the words of the picture reCAPTCHA and hCaptcha show (`Select all images with...`, `Please click each image containing...`). A ticked box, Turnstile's `Success!` and reCAPTCHA's `protected by reCAPTCHA` badge alone are none. Such a page is a check on a page of any size, not only on a page of at most 1500 characters.

**Rule 85.** The task is told such a page is a check, with the line after it, and `fill`, `pay` and `upload` on it fail with the check's `not_allowed`, as on any check.

**The sign-in attempt** (`browser-signin`). A page of the attempt that carries such a widget fills nothing and goes the way of any check: the bounded wait, the tries, then the person's Chrome and the card that asks them to take over; where that fails it stops `check`, with the check's words. It is never read as a refused password (`wrong_password`) or a page with no way in (`no_way_in`), and a saved login it stopped at is not marked as refused.
