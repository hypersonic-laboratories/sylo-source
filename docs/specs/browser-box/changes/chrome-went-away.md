# A Chrome that went away by itself: its windows are said gone, the task's page opens again, and the logins come back

- **PR:** #5795
- **Rules:** 61, 63, 120, 121 and 123 amended in place; no new rule number, op or code; `detail` `chrome_restarted` of `not_found`
- **Browser-box spec:** `hello.minor` 48 (`CHROME_GONE_MINOR`; 45 to 47 are other branches')

Chrome in the cloud box can exit without the box stopping it: a crash, or the kernel's out-of-memory kill when a coding program or a run on the computer
shares the box's memory with it. The box then started a new Chrome for the next call with one blank tab and said nothing: every running task's window was
`not_found` from then on, a task in the first window worked on in a blank page it had not asked for, the session cookies were gone, and the edge reopened
nothing, as its reopening ran only for the person's own Chrome.

From minor 48 the box says it. It logs Chrome's exit with its exit code and signal alone. A call naming a window of the Chrome that went away, or naming none
once its first window went with it, is `not_found` with `detail` `chrome_restarted`; window numbers are still never used twice (rule 120), so the first window
of the Chrome started again is no task's and is reached only by its name. The Chrome started again is still started by the next call that needs it, and on no
timer: a Chrome that keeps going away costs one start for each such call, which the loop's own bounds bound. It is given the logins the box kept from its
last load or save in this start, the way a load gives them, so the session cookies come back; they are only what this start's Chrome already held.

On such an answer the edge gives up the task's window and counts the first window gone, opens the task's page again in a window of its own at the address
its last look showed, the path that already serves a window closed from outside in the person's own Chrome, and the task reads that page with one line
saying Sylo's own browser stopped and was started again with the sign-ins as last saved, and that anything typed into the page before is gone. Nothing typed
or pressed is done again, and a fill, a payment or a checkout pending in the dead Chrome lapsed with it. A connection below minor 48 reads every window of a
Chrome started again as rule 120 always said.
