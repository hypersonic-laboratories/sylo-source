# The box's eyes and hands: a page settles on its own signals, and every action says what it did

- **PR:** #5749
- **Rules:** 32, 33, 34, 35, 38, 40 and 184 amended in place; no new rule number, op, argument or error code
- **Browser-box spec:** `hello.minor` 44 (`EYES_HANDS_MINOR`)

A browser task took 6 to 10 minutes, and a fixed wait was much of it: after every action the box observed only once the page's accessibility tree had
not changed for 500 milliseconds, so even a click that changed nothing cost more than half a second, and a page with a clock or a carousel cost 5. The
task also had to look again to learn whether a press did anything, read pre-drawn banners as shown, met a cover it could not name, and could not tell what a
field it typed into ended up holding.

**Settling (rule 40).** The box now settles on the page's own signals: its document parsed, no navigation of the main frame in flight, no request out that
started within 1.5 seconds (a longer one is a long poll or a beacon), the network still 80 milliseconds, and the DOM quiet 80 milliseconds since the action,
counting only mutations that change something. It waits 800 milliseconds at most after an action, 3 seconds while a document loads, and `observe` waits the
same way for a page in the middle of loading. A probe of the broker's own runs in a world of its own (no `Runtime.enable`, rule 39); the box enables
Chrome's network events for each tab, with no body kept. On the test pages a step went from a median of 847 to about 190 milliseconds.

**What an action did (rule 32), from minor 44.** Every acting op's line ends with one outcome: `navigated to <address>`, `page changed`, `no change`, or a new
page still loading. A scroll that moved is a change; a hover also compares the tree. Looks are compared only on what both have, a probe's against a tree's never
by their documents or counts. A `type` says what the field holds once typed, or only its length for a field drawn as dots, a password's, or a code's. A page someone else
changed since the connection's last result, the person who held the window or a call of another connection, is said once by the next result, so the task reads
the page again instead of acting on what it saw before.

**The page view (rules 33 to 35), from minor 44.** A ref given for the first time on a page seen before is written `*e<n>`. A plain observation too long for
one result keeps its start and its end (a dialog's Done or a form's Submit), with a gap line between, within the same 20000 code points. From this box,
words inside an element drawn fully transparent are not listed (its controls are; past 64 such elements a frame, as before), and a field drawn as dots,
found by a scan of its own with no bound, has its value hidden as a secret-class field's is, with no change to what may be typed into it. Where that
scan can't finish, every field's value in the frame is hidden.

**Hands (rules 38 and 184), from minor 44.** `select` also finds an option by its name in any case and by the one name it alone starts with. A text that is
inserted ends with its last character as a key, so suggestions and date pickers open. A combobox drawn by the page that holds no text is pressed and the
text goes into the field it opens. A point's probe names the dialog or alert it is inside, so a cover is named when it is a panel.

A connection of an earlier minor reads every result exactly as before; the settle and the words left out apply to every connection. The cloud box and the
extension run the same code.
