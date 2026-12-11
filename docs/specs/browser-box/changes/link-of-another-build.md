# A link another build made is forgotten before anything connects

- **PR:** #5238 (deep-gated)
- **Rules:** 153 (amended in place; no new rule number, op, frame, code or flag, `hello.minor` unchanged; deep-gated)

The extension kept its link's edge and backend as the pairing wrote them, and connected, renewed and signed out there whatever build it was. Chrome keeps an
extension's storage through an update in place, so a production build published over an item whose copies a staging build had paired would have gone on
working with staging's edge and backend, under production's crypto core and head checks (and a staging build put back over a production one, the reverse).

From this change a kept link is used only when its edge is one of its build's own as a URL parser reads the two: the same address to the parser (so the
host's case or a written default port makes no difference), and another address otherwise. Its build's own are the edge its pairings name and, in a
development build, the edge of the link file beside it; a store build is refused a link file. The backend is never taken from storage: a link is renewed
and its session signed out at its build's own backend for that edge, the build's first where the link file names the same edge. A kept link whose edge is
not its build's is forgotten when the worker starts, before the runner is set, its storage listener added or anything connects, and whenever one is
written while it runs, as any ended link is (the link, its refusals, a Disconnect waiting to be told, the pin, the account and the session key), with the
reason `other_edge`. Nothing is sent to the environment it names, neither `box_leave` nor a sign-out: the old Chrome stays in that environment's devices
until its grant ends or the person removes it, and its key is gone. The popup says "Not connected", unless a pairing is already under way, which it goes on
showing, and a new pairing starts by itself at its usual limits, with no day's wait, as the person ended nothing. A pairing begun before the link is
forgotten keeps the key it made for its offer, and one that keeps its login while the link is being forgotten keeps its link, pin and key. The account is
told to the person's web app (which computer this is) only while a link of the build is kept.

Moving an environment's edge to another address therefore unpairs every installed copy, unless the build lists the old address as one of its own
(`docs/ops/extension-release.md`). The edge sees nothing new, and an older extension is unchanged.
