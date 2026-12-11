# The Library shows a long read's pages as they come

- **PR:** #3256
- **Rules:** 438 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

A device that reads the library (`artifacts_list`) no longer takes nothing for it until every page has come, and no longer gives up after two windows of `busy`: it asks a refused page again from the same cursor for as long as the connection stays open. It shows the pages as they arrive, newest first as the server sends them, adding and updating what it holds and taking none away. It takes away a document it did not see only after a pass that reached the last page, so a long library (a flipped account holds many thousands of documents, change `docs_in_drive`) fills in page by page, and a deleted document still goes after a whole pass. A pass that stops early (a refusal, a cursor it was given before, the connection going) keeps what it read, says that some are not loaded yet, and the next read starts over. The export still waits for the whole library. A `document` or `document_gone` event that arrives during a pass lands as it always did.
