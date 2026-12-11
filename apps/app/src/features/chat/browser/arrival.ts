/**
 * Whether a screen that arrives "in control" (`?control=1`: Take control or Take control again on a task's detail, a link) takes the browser now.
 * A live task's hold is the view's own: your Sylo may say the person holds it though no view of theirs does (the app restarted, or the view was
 * left), and that is taken again by this one press. Not when this view already holds it or asked for it, nor for a closed browser. A sample
 * browser has no view, so its own hold is the answer.
 */
export function takesOnArrival(
  browser: { readonly closed: boolean; readonly held: boolean },
  view: { readonly live: boolean; readonly holdsOrWants: boolean },
): boolean {
  if (browser.closed) return false;
  return view.live ? !view.holdsOrWants : !browser.held;
}

/**
 * A screen that arrives with `control=1` in its address: that is one press (the detail's Take control or Take control again, a card's), not a
 * state of the screen. It is taken off the address first, so Back or Forward to this entry, a reload, or a link saved from it, comes up watching
 * and never takes the browser from another of the person's devices. `browser` is the task's, when the chat has one.
 * `control=switch` is the same press made on "Hand back and take" (the detail's Take control while the person's hands are full): the take is told it switches, so it
 * hands the other task back first and takes this one once they are free (a press that said so in words, never any other arrival).
 */
export function arriveInControl(
  control: string | string[] | undefined,
  browser: { readonly closed: boolean; readonly held: boolean } | undefined,
  view: { readonly live: boolean; readonly holdsOrWants: boolean },
  act: { readonly take: (switching: boolean) => void; readonly strip: () => void },
): void {
  if (control !== "1" && control !== "switch") return;
  act.strip();
  if (browser !== undefined && takesOnArrival(browser, view)) act.take(control === "switch");
}
