# Blocked page recovery

A page won't load or won't show what you need: a 403, a captcha or bot check, a paywall, a blank page that needs a script, a sign-in wall. Get the fact another way, or say plainly what was blocked. Not for: filling a site's forms (use act-on-a-website).

## Before you start

1. A refused read is not the end, and not an answer: before you reply, either try a rung below or say why none can help. Read what came back first: the status, the words of the wall; it says nothing about the page's content (R12).
2. A 429 or a 5xx may pass on a second try; a 403, a paywall and a sign-in will not, so do not repeat them. Check `sylo note search --query "<the site> down"` for a way they gave you before.

## Climb the ladder

Each rung once, in order, stopping at the first that shows the page itself:
1. `sylo web read` again, after a short pause, only for a 429 or a 5xx.
2. The browser, for a script-built page, a bot check, or anything signed in or tied to a region: `sylo task start --browser --title ... --url <the page> --brief ...`. It works in their own browser when one is connected, else yours, and moves to theirs if yours is turned away. A sign-in is the sign-in step of act-on-a-website; never type a password.
3. Another source for the same fact: `sylo web search` for it, the publisher's other page, an official or press page, or a public cached or archive copy opened with `sylo web read`. Never a made-up address (R9).

## Tell it straight

1. What you read is all you may say. Never write the page's content, a quote or a figure you did not read; no summary of an unread page.
2. A page that refuses by design (an address made to answer 403, a test endpoint, a page the person says is down) has no other route: say so in a line instead of searching for a copy. Otherwise name the routes you tried ("I tried the browser and a search; both ...") and, if every rung failed, say which page was blocked, how (403, a check, a paywall), and what the fact would need (their sign-in, their own browser, a different source). A takeover is the last resort: `sylo task ask --takeover`.
3. A fact found on another source carries that source's link and is said to come from there, not from the blocked page.

## Ask

None in a live turn: say what was blocked and what would unblock it. In a task or a routine put it in `sylo task finish --note` (R4). When they say a site is always down and name another, keep that: `sylo note add --topic Tools --text "..." --importance medium` (R2).

## Done when

Either the fact is on a page you opened, or the reply names the blocked page, the wall, what you tried and what is still needed, and invents nothing.

## Sources

`sylo web read`, `sylo web search`, `sylo task start --browser --title ...`, `sylo browser open`, `sylo task ask`, `sylo note search`.

## Better results

Search for the same fact on a source that quotes it, or ask them for the text or the file if they can open it.

## Pitfalls

- Filling the gap from what such a page usually says.
- Retrying a 403 or a paywall again and again.
