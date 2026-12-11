# A local page's address says its query was hidden

- **PR:** #pending
- **Rules:** 73 (amended in place; no new rule number, op, argument, error code or flag, no box minor bump)

From 1.67 a tab's address in a result left out the query and fragment of a page on the box's own loopback, where a sign-in's return to a program holds its code,
and said nothing of it: a page at `http://localhost:8000/?code=...` was written `http://localhost:8000/`. Your Sylo, which had opened the address with its query,
read that the query was lost on the way and went looking for why, though the page had it whole. From this change the address says something was there:
`?[hidden]` in place of a query and `#[hidden]` in place of a fragment (`http://localhost:8000/?[hidden]`, `http://localhost:8000/cb?[hidden]#[hidden]`), none of
their text. An address with neither is written as before. The marks are only in the words a result writes (the observation's `URL:` line and its tab lines, `tabs_list`'s
lines); the box keeps the tab's address without them, and opens that again when a take-over finds the window's tabs
gone. `readObservation`, `currentTab` and `readTabLines` take the marks off the address they read, as they take off the sign-in mark, so the edge keeps and
opens a page again without them; a tab line the edge writes again keeps them as the box wrote them.
