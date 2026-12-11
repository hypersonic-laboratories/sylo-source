# A drag's ends may each be the control named at the other

- **PR:** #5826
- **Rules:** 185 (amended in place; no new rule number, op, argument, error code or flag, no box minor bump)

Before, the box held each end of a `drag` to the control named for that end: `role` and `name` for the start, `to_role` and `to_name` for the end. The
command line names them from a `click_at` probe of each end, which counts the pointing hand and the listeners for the button going down or up (rule 184);
the box's own check of a drag counts neither (a slider and a canvas show both), so it can pass over the element the probe named and find one around it.
On a slider whose track listens for a click, the probe names the handle under the start (`button ""`) and the track under the end (`button "Slide to
verify"`), and the box finds the track under both ends: the start's control was not the one named for the start, and every such drag was refused with
`wrong_kind`. Your Sylo told the task "Nothing was pressed", and in Browser Use's Stealth Bench V1 (Dec 6) it could not try the slider at all on
several checks for people that draw one.

From this change a control under either end passes when the call names it for either end. Nothing the call does not name is pressed: a control under an
end is still one the command line asked about, and a button or slider among them was judged (the commands spec, rule 85), with the same verdict whichever
end named it, since the judge reads the role, the name and the page. A drag that names nothing, or names other controls, is refused as before. A drag
that goes nowhere (within 4 pixels) is still checked with the full rule of a click's point, against the controls named for either end. The fix needs the
drag to end on the control the box finds: a drag that ends past a slider's track still meets the track unnamed under its start, and is refused.

The person's own Chrome runs `drag` by the same code, so it changes there too.
