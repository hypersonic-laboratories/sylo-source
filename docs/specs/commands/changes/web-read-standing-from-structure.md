# `sylo web read`: a check for people or a refusal on the plain fetch is found by the response's structure, never its words

- **PR:** #5768
- **Rules:** none new or amended in number (no new flag, code, operation or wire change, no client protocol minor or capability); the help pages and
  the vectors are unchanged. The browser-box spec is unchanged: its `read` (rules 64 to 66) is reached as before.

Before, `sylo web read` took a fetched page for a bot check, and read it in the browser box, by its title (`Just a moment`, `Access denied`, ...) or,
on a page with little text, its words (`are you a robot`, `unusual traffic`, `captcha`, ...); a page the box read was refused again by the same words.
So a site's own page titled "Access denied" went to the box, and a check in words no list held read as a page. From this change the plain fetch
reads the same kind of fact the box tells of a tab's page (the browser-box change `page-standing-told`), from what the site sent:

- **A check for people** (`<kind>` as there): the response's `cf-mitigated: challenge` header or a script of Cloudflare's challenge platform that
  orchestrates a challenge page (`cloudflare`); a script of Akamai's challenge path `/_sec/cp_challenge/` (`akamai`); HUMAN's `px-captcha` element
  (`human`); a script or frame of DataDome's `captcha-delivery.com` (`datadome`); a form that posts to `/errors/validateCaptcha` (`captcha`); and, on a
  response with a status of 400 or more, a script or frame of a widget's own origin: `challenges.cloudflare.com` (`turnstile`), reCAPTCHA's `/recaptcha/`
  on google.com or recaptcha.net, but not its invisible kind (`recaptcha`), `hcaptcha.com` (`hcaptcha`), `arkoselabs.com` or `funcaptcha.com` (`arkose`).
  A widget on a page that loaded (2xx) is part of that page, such as a form's, and no check.
- **A refusal by a site's bot protection** (`<kind>`): DataDome's frame with `t=bv` (`datadome`), an iframe of the site's own `/_Incapsula_Resource`
  (`imperva`), and, on a response with a status from 400 to 499, Cloudflare's own error page, which links `/cdn-cgi/styles/cf.errors.css`
  (`cloudflare`), or an Akamai edge answer (`server: AkamaiGHost`, `akamai`).
- **Neither:** what the status says, as before: 401 and 403 the site's refusal, 429 its limit, 500 or more its own error, each with the same words and
  hints as before.

A check or a refusal is read in the browser box as a bot check was, with the note `Read in a browser, as the site answered a plain fetch with a check
for people (<kind>).` or `Read in a browser, as the site's bot protection (<kind>) refused a plain fetch.`, followed by `If the text below is still
the check, ` and the route a bot check's error named before (a browser task, or in a browser task `sylo browser open`). Where the box can't take the
page it fails `not_allowed` with `The site answered with a check for people (<kind>) instead of the page.` or `The site's bot protection (<kind>)
refused the plain fetch.` What the box read is shown as it read it: no word of it is taken for a check any more. No title, word or phrase of a page
decides any of this, and none is told.
