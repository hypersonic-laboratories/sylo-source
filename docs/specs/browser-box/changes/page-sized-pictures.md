# A picture of a Chrome task's page is always the page's own size

- **Rules:** 49 to 52 (clarified; no new rule number, op or code, no `hello.minor`: the wire does not change)

In the person's own Chrome every picture a view shows is of the whole page: it is labelled with the page's one size (1280 by 800 CSS pixels, the tab's size
override) and a still is taken of exactly that region from the page's top-left. The viewport the page has at the moment is still what a picture is checked
against, and a picture of any other size (taken while the tab had no override) or of another shape (a window's corner) is shown to no one. A tap at the point
(x, y) of a stage drawn w by h is sent as (x / w * 1280, y / h * 800) and dispatched at exactly those CSS coordinates, which under the override are the page
viewport's, whatever size the person's window has. The tab's size is written once each time the debugger comes on it, never because of a picture, and no window
is ever resized or moved after it is made.
