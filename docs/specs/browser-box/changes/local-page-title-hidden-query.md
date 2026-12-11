# A local page's title hides its query as its address does

- **PR:** #pending
- **Rules:** 73 (amended in place; no new rule number, op, argument, error code or flag, no box minor bump)

Chrome names a page with no title of its own by its address, query and fragment included, usually without `http://` (`localhost:8000/?code=...`). A tab's title
equal to its address was written as none, but for a page on the box's own loopback the tab's address had lost its query and fragment, so the comparison no longer
matched and the title carried what the address hid: the code of a sign-in's return to a program. From this change a local page's title that reads as that page's own
address is cut where the address is and marked as the address is (`localhost:8000/?[hidden]`, `127.0.0.1:3334/cb?[hidden]#[hidden]`), and is written as no title
when it is the address whole, in the observation's `Page:` line and tab lines and in `tabs_list`'s lines. Any other title, and every page's anywhere else, is
written as before.
