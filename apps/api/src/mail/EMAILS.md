# Sylo's emails

Every email Sylo sends a person is drawn by one layout, `layout.ts`, from words in `templates.ts`. This page is the rule for adding one.
The contract is the backend API spec, rules 126 and 210 to 215 (`docs/specs/backend-api/v1.md`, "Emails").

## What Sylo sends

| Email | When | Can be stopped | Where |
|---|---|---|---|
| Sign-in code | `/auth/email/start` | no | `signInEmail`, sent by `auth/routes.ts` through `auth/printed-codes.ts`, which prints it instead on a standalone server with no sender |
| Welcome | the account's first head is stored (rule 211) | no, it goes once | `welcomeEmail`, queued in `v1/bundle.ts` |
| A new device joined | a device registers for the first time on an account that has another (rule 212) | no | `deviceEmail`, queued in `v1/devices.ts` |
| Recovery words changed | a recovery wrap replaces another (rule 212) | no | `recoveryEmail`, queued in `v1/ark-wraps.ts` and `v1/bundle.ts` |
| Reminder | 2 days after a sign-in that started no account, once (rule 213) | yes, `/mail/stop` (rule 214) | `nudgeEmail`, `outbox.ts` |
| Deletion asked, cancelled, done | rule 126 | no | `deletion*Email`, `v1/deletion.ts` |
| The team's answer to a report | a reviewer sends one from the review page (rule 241) | no, a reviewer writes each | `feedbackAnswerEmail`, `v1/feedback-review.ts` |
| The team's report notice | a report comes in (rule 116) | no, it goes to the team | `otherEmail`, `v1/feedback.ts` |

Queued notices go through `api.mail_outbox`: the request writes a row in its own transaction and the minute's sweep sends it (`sendNotices`).
Nothing is retried, so nothing goes twice.

## The rule for a new email

1. **Use the layout.** Write words, not HTML: add the kind to `templates.ts` as a `Words` record for `en`, `ko` and `es` side by side, drawn
   with `renderEmail`, or use `otherEmail` (a heading, a sentence or two, at most one button, at most one note). Never write an email's HTML
   by hand, and never add a second layout.
2. **One email, one point.** A heading that says what happened, a sentence or two, the facts as label and value rows if there are any. At most
   one button, for the one thing the email asks; most emails ask nothing and have none. A quieter note says what to do if it wasn't you.
3. **Plain words, honest ones.** Short sentences. Say only what the product does. Sylo is "Sylo" (`사일로` in Korean), never an assistant,
   agent or bot, and never "it" on the site. No em dash. `pnpm lint:copy` checks this folder.
4. **Nothing secret where it shows.** A code or a key never goes in the subject or the preview line, which lock screens show. An email never
   asks for a code, a password or recovery words.
5. **No tracking, ever.** No pixel, no remote image, font or stylesheet, no link that goes through a redirect or carries an id that isn't
   needed. The mark is attached (`mark.ts`). The footer says Sylo doesn't track opens, and that must stay true.
6. **Links: few, plain, https.** `checkedUrl` refuses anything else. Security and deletion emails carry no link at all, so a link in an email
   "from Sylo" about your account is always a sign of phishing. Point to the app ("open Sylo on a device you trust") instead.
7. **Say why it came.** `reason` is the footer's first line: "You got this because ...".
8. **Not about the account? It needs a stop.** Anything that isn't a code, a security notice or about the account's life (a reminder, news, a
   tip) passes `stop` with a link that really stops that kind, and the `List-Unsubscribe` headers (see `sendNudges`). Ask whether it should
   exist at all first: Sylo sends very little email.
9. **Every language.** English, Korean and Spanish, side by side. Write the date with `dayAndTime` (UTC). An email with no request to read a
   language from uses the user's stored one (`users.lang`).
10. **Preview it, then look.** Add it to `SAMPLES` in `preview.ts`, run `pnpm --filter @sylo/api mail-preview`, open
    `apps/api/mail-previews/index.html` and check it in light and dark, wide and phone width. Add a test to `templates.test.ts` (it already
    checks every sample for the mark, remote content and banned words when you add it to `emails` there).
11. **Spec it.** A new email the backend sends is a rule in the backend API spec's "Emails" section: when it goes, what it holds, what is logged.

## How the layout holds up

- Tables and inline styles; a `<style>` block only for dark mode and narrow screens, so a client that drops it still gets the light layout.
- Dark mode follows `prefers-color-scheme` (Apple Mail, iOS Mail, Outlook for Mac) and Outlook.com's `data-ogsc` marks; Gmail's apps recolour
  on their own. The mark is drawn on transparent, so it reads on both.
- Outlook for Windows gets a fixed 560 px table, a VML button, square corners and no gradient: plain, but whole.
- Colours are Sylo's tokens (`apps/app/src/design/tokens.ts`) as solid hex; the button is Sylo Light's label gradient (`deepCta.label`).
- The fonts are the reader's own: Inter if they have it, then the system face. Nothing is loaded.
