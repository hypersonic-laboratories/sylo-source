# The person's own Chrome holds each task's window on its own

- **PR:** #2363
- **Rules:** 152, and the control note of rule 150 (amended in place; no new rule number, op or code, `hello.minor` unchanged; deep-gated)

Rule 152's control is per window in the extension, as `window-views` made it in the cloud box. The extension keeps one holder for each window, the view the person holds
that window through, and no longer one for the whole Chrome. `view_control` `person` for a view of window W gives W alone: the hold of any other window, and what its view
sends and does, is untouched, so holding one task's window never blocks taking another's. A take of W that another view U holds takes it from U first, and U's device is told
in the same step by a control note that carries `moved`.

The note, `{"kind":"control","control":"sylo","moved":true}`, may carry `moved: true` only with `control: "sylo"`, and says that another view's take moved control of this view's
window away from it; a reader that does not know the member reads a plain note of Sylo holding the browser, which it does. A hand-back, a close, or the edge's state taking a
hold away sends no `moved`. A device that held and now reads `moved` shows that control moved to another screen, offers Take control again, and hands nothing back.

An input on a view is taken only while that view holds its window, and rule 152's `person_active` refusals apply in each held window and its pop-ups, so a call in a window
nobody holds runs beside any number of holds. Every `view_control` and `view_close` answer carries `holders`, `{<window>: <view>}` for every window held after the call, beside
`holder`, the holder of the call's view's window (`null` for none), as the cloud box's answers do. The desired state's guard on a hold (`held`) is one word of all the holds, so a
state that arrived before any take since is not applied. Nothing is sent to the edge that it did not already get, bar `holders`; an older edge ignores it.
