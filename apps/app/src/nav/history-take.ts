// The browser's Back and Forward as the Code screen takes them (apps/code/data/historyEntry.ts). On the window a capture listener is no earlier than any other: the
// browser calls them in the order they were added, and the router adds its own when it mounts. So the one listener is added here, when the app's first module loads,
// before anything mounts, and the screen hands it the function to run while it is on show.
type Take = (event: PopStateEvent) => void;

let taker: Take | undefined;

/** Runs `take` on each `popstate` ahead of the router's own listener, until the returned function is called. */
export function takePops(take: Take): () => void {
  taker = take;
  return () => {
    if (taker === take) taker = undefined;
  };
}

// a document is the web: the phones have a window object with no listeners to add, and some tests mock react-native without its Platform
if (typeof document !== "undefined" && typeof window !== "undefined") window.addEventListener("popstate", (event) => taker?.(event), true);
