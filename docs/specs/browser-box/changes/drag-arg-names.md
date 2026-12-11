# A drag's end arguments are named `to-x`, `to-y`, `to-role` and `to-name`

- **PR:** #5869
- **Rules:** 185, the op table and the action-line table (amended in place; the four arguments renamed, no new rule number, op, error code or flag, no box minor bump)

A call reaches the box in a `host_call` frame (the client protocol), whose argument names are lowercase words joined by hyphens. `drag` named its
end `to_x`, `to_y`, `to_role` and `to_name`, so no frame could carry one: your Sylo's frame check refused every drag before it was sent, and the task
read `invalid_args` as "The command failed unexpectedly." This has been so since `drag` came in at minor 26. The box's own tests call the broker
directly, with no frame between, so they never saw it. Staging's logs from a rerun of Browser Use's Stealth Bench V1 (Dec 7) show it: all 9 drags staging
logged in that hour were refused `invalid_args`, and none was sent.

From this change the four are named `to-x`, `to-y`, `to-role` and `to-name`, which the frame takes. Nothing else about `drag` changes. No box or
browser ever took a drag under the old names through a frame, so nothing that worked stops working: a box or Chrome that has not updated refuses the
new names as it refused every drag before.

A test now checks that every argument of every op in the table is a name the `host_call` frame takes, so a new argument can't be unsendable again.
