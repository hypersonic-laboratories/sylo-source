# The hands on a page's own widgets: an upload through its button, a drawn list opened, a pane scrolled

- **PR:** #5793
- **Rules:** 38 and 142, the types and result lines of `scroll` and `upload`, and the security notes on uploads, amended in place; no new rule number, op or error code
- **Browser-box spec:** `hello.minor` 46 (`HARD_WIDGETS_MINOR`; 45 is another branch's)

Errand sites rarely show a plain file field, a native `<select>` or a page that is the only thing that scrolls. A photo upload is a button over a field the
page hides, which the page view never lists; a country or a time is a list the page draws only once it is opened, often at the end of the body; results
and times sit in a pane of their own. The box answered `wrong_kind`, `not_found`, or turned the page under the pane.

**Uploads (rule 142), from minor 46.** A ref that is no file field is pressed only for a call that says `press` (your Sylo judged that press as a
`click` of the node; without it `wrong_kind`, `presses`, answered to the first part), as `click` presses it, with Chrome's file chooser intercepted
(`Page.setInterceptFileChooserDialog`) in the node's session and its tab's for the moment; the field Chrome reports the chooser for
(`Page.fileChooserOpened`) for the node's own frame, whether or not it is in the document, gets the files. Chrome reports it before it would show a dialog, so the box's
`AllowFileSelectionDialogs: false` policy doesn't stop it (checked on Chrome 158 with the policy's local-state pref set). No chooser in 2 seconds is
`wrong_kind`. Several files go to one field: each comes in its parts with `several` (`first`, `next`, `last`), the box holds the first ones written
and sets the field to all of them with the last; a field that takes one (no `multiple`, or a chooser of `selectSingle`) is `wrong_kind` with `detail`
`one_file`. The extension does the same through the same driver: the interception joins the guard's commands and `Page.fileChooserOpened` its events,
the interception is one switch of the tab's that a view holds too (on with the first who asks, off with the last), and several staged files are built
in the page at once.

**Select (rule 38), from minor 46.** A `combobox` or `listbox` the page draws that holds no option is opened as a person opens it: the options are
those of the list it names in `aria-controls` or `aria-owns`, else those that came into the document with the press; role `option` only, as a
menu's items are `click`ed. None by that name is `not_found`
with `detail` `list_open`, the list left open for your Sylo to read; a list already open is not pressed again.

**Scroll (rule 38), from minor 46.** `scroll` with both `ref` and `direction` turns the wheel over the node's middle, by the height (or width) of the
nearest box around it that scrolls that way, so a pane moves by what it shows; the pointer gets there with a `click`'s check that the node is on top.

Your Sylo sends `several` and a `scroll` with both members only to a browser of minor 46 or later, and answers such a call to an older one itself
(`unsupported`, `older_browser`). Every earlier case is unchanged.
