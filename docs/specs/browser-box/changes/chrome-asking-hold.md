# A tab the person takes while its task asks for them is kept for the task

- **PR:** #2217
- **Rules:** 188 (amended in place; no new rule number, op, code or frame, `hello.minor` unchanged; deep-gated)

The desired state of a paired Chrome (rule 188) carries one more optional member, `asking`: the names of the windows (each also in `windows`) whose live task waits on the
person now, whether a question, a hand-over of the browser, or a sign-in or payment only a device's Vault answers. A task that waits for the browser (queued) waits on no one and
is not listed. A present list, empty included, is the edge's whole word and replaces what the extension had; an absent one says the edge cannot say (an edge not ready, or one from
before the change), and the extension keeps what it had. A name that is not also in the same state's `windows`, that is not a window name, or that repeats, is dropped; a list that is
not an array or lists more than the most a state may list (`MAX_DESIRED`) is read as absent. An older extension reads only `views`, `windows` and `seq` and so ignores the member;
an older edge sends none; the extension adds nothing to `box_admit`, which the edge refuses for any member it does not know.

The extension holds the tabs of the listed windows for their task, as it holds a tab the person took through Take control in a view: no path closes one, and the person who
focuses one in Chrome does not release it. Its size override is cleared so the page fits the real window they work in, and when the ask ends (or Take control, if that also held it, is
handed back) the size is written once more, scaled only if no view is watching it. The hold grants nothing the person did not do: it never gives control, brings a tab to the front or
changes who holds a view. Where the windows are told once more with every admission, the extension hands the tabs back by itself if its link has been gone for 5 minutes with no
admission, and when the link ends. A tab the person took before the ask arrived is let go of as before; a later ask does not take it back.

A state with no `asking` keeps what the extension held, less the windows that state no longer lists. A tab the person worked in is never closed when the link ends, only let go of.

Also, whatever way the debugger comes off a tab (the link ending, the idle wait, a failed wake, a recovery, a release, the worker closing), the requests Chrome holds paused for it are
failed first, so a payment hold or a navigation of Sylo's never continues because the debugger left. The idle wait does not let the debugger go while a request is held paused that is younger than 5 minutes (the payment hold's own limit, since its device may still answer); an older one is failed at the park, which also covers a request Chrome cancelled silently.
