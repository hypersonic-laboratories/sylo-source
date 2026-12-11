# In lab, a page job's page exists from its first write with words, never empty at the start

- **PR:** the pull request that adds this file
- **Rules:** amends change `lab-page-job` (the page is no longer made empty when the task starts); no new rule number, action, flag, code or wire member, no capability and no client protocol minor. Lab only (where cards at ready is on): the default mode and production are unchanged.

**Why.** A page job made its page at the start, `writing` and empty, and the client drew "X is writing..." over an empty preview for the two minutes the task took to write its first words: a document that did not exist.

**The change.** The desk still reserves the page's id at the start (`run_start.page` and the task's instructions name it) and nothing else: no row, no `artifact` frame, no sync frame. The job's first write that has words (a piece or the whole) makes the page with that id; a write that names the reserved id before any row exists makes it too. A write with no words is refused `invalid` and makes nothing, in either state. A job that ends without writing leaves no page and tells no failed card; one that ends with a page still `writing` fails it as before. A client draws no card for an unhung page that is `writing` with no words.

**One page, one writer.** While a task is going, a write by another task to the page it owns is refused `busy_elsewhere`, with a hint naming that task and `sylo task steer`. The owner's task, and any task once the owner has ended, write as before. A document on a connector or an MCP server cannot be locked this way.
