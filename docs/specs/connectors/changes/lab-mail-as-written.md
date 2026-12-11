# In lab a mail is read as written

- **PR:** #5437
- **Rules:** none new, none renumbered; rules 31 to 33 are not applied by the `mail` actions in a mode with no gates (`LoopMode.noGates`, lab); operation `strip_mail` and its vectors are unchanged; rules 34 and 37 are unchanged; deep-gated

On the code owner's decision, the `mail` actions of a mode with no gates give a message as it is: a search's subject and snippet, a read's
subject and whole text, and an attachment's name and words hold no `[link hidden]` and no `[code hidden]`. A password-reset link, a sign-in link and a
one-time code in the person's mail therefore reach the model, and may reach the chat record, as the rest of the mail does. A reply's subject is taken from
its thread whatever it holds, since the model read it.

Why: rule 33 hides a link by the words of its path, or by a long token in it when the message says "sign in", "password" or "confirm" anywhere, so it hid
an appointment mail's "Create account" link and every tracked link beside it; rule 32 hides an order number or a postcode in any message that says "code"
or "verify". The work the person asked for (find the link, open it) stopped there.

One place decides: `shownMail` and `shownTexts` (`packages/cli/src/namespaces/mail-strip.ts`) return the text unchanged where the context's `noGates` is
set and call `strip_mail` otherwise, and the `mail` actions show a model no text but through them. Every other mode strips as rules 31 to 33 say, byte for
byte.

Unchanged: rule 34's code look and rule 37's link look read the mail in code and show their judge a masked text; a connected app's answer is stripped
(the commands spec, rule 151); the Vault's passwords and seeds and the Wallet's card numbers are no part of a mail action's text and are filled by the
device (the commands spec, rules 105 and 163 to 165).
