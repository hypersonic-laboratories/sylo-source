# A view of the cloud box is its own window's pictures

- **PR:** #2348
- **Rules:** 338 to 341 (amended in place; no new rule number, no client protocol minor); browser-box change `window-views`
- **Deep-gated:** yes

Capability `box_window_view`. To a connection that speaks it, the server may answer `view_open` of a task in the cloud box with a `view_offer`
that carries `pictures: true` and an empty `ice`: the box serves the view itself from the task's own window (browser-box change `window-views`),
and no relay or peer connection is made. The view's `/view` connection then carries what a view of pictures always carried: the box's JSON events
and one binary JPEG message per picture, and the device's input as JSON events. An offer is sealed, of pictures, or neither (a relay), never two.

Each such view shows its own task's window whichever window is in front, and control is held per window: taking one task's browser never takes
another's. A view whose control another view took is told at once by the box's `control/host`, which names the other session.

A connection that does not speak the capability is never offered such a view and gets the relayed view as before; a `view_offer` with `pictures`
has no older form and is refused for it when encoded.
