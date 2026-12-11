/**
 * Who a touch belongs to, decided once when it goes down: the node under it, the page's scroll, or the graph's pan. Pure, so the rule that
 * keeps a page's vertical scroll from ever being taken is tested without a screen.
 *
 *   grab     the touch started on a node and the graph lets nodes be held: the node follows it
 *   pan      empty space on a graph that is the whole screen: one finger moves the graph
 *   scroll   empty space on a graph that sits in a scrolling page: the page's (two fingers move the graph there)
 *
 * On the web a finger cannot be handed back to the page once the browser has taken it (the touch-action is read at the touch's start), so a
 * touch on a graph in a page there is the page's whatever it started on: only a mouse or pen holds a node in a page, and a tap opens it.
 */
export type Touch = "grab" | "pan" | "scroll";

export type RouteInput = {
  /** A node is under the touch (within reach). */
  onNode: boolean;
  /** The graph sits in a page that scrolls. */
  sharesScroll: boolean;
  /** Nodes may be held at all. */
  grab: boolean;
  /** On the web, the pointer's kind; native touches are `touch`. */
  pointer?: "touch" | "mouse" | "pen";
  /** The web: the browser decides a touch's scroll before the page sees it. */
  web?: boolean;
};

export function routeTouch({ onNode, sharesScroll, grab, pointer = "touch", web = false }: RouteInput): Touch {
  if (grab && onNode && !(web && sharesScroll && pointer === "touch")) return "grab";
  return sharesScroll ? "scroll" : "pan";
}
