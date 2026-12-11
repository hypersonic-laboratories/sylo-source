# A cloud view's connection opens with its request and presents its session on the offer

- **PR:** #2620
- **Rules:** 340 (amended in place; no new rule number, no client protocol minor)
- **Deep-gated:** yes (the view connection's credential)

Capability `view_late_session`. A view's connection is a second WebSocket, and it could open only after the offer, because the one-time session rode in its
upgrade (`sylo.viewer.<session>`). Its setup (a TLS handshake) therefore sat in series after the offer. With this capability a client that sends `view_open`
for a task in the cloud box may open `/view` at once, offering `sylo.view` and its token (`sylo.bearer.<token>`) and no `sylo.viewer.` subprotocol.

The edge checks the token as for any `/view` connection and answers `sylo.view`. It parks the connection: at most 2 parked for an account (a third is refused
at the upgrade), each closed with 1008 if it has not joined within 10 seconds, and nothing passes on it, in either direction, until it joins. A parked
connection may open before any client connection of the account is open (a client opens one in the same moment as the chat's connection on the way back to the
app, so its setup runs under the chat's); it is bound to a view only at its join.

On the offer the client sends one text frame, `{"type":"join","session":"<the offer's session>"}`, and the view goes on as it always did (pictures or WebRTC
signalling). The server runs the same check as for a session presented in the upgrade: the session is taken once, the first presented before `expires` opens
the view, and it must be the session of a view of this account's own cloud box, opened by a connection that speaks `view_late_session`; that is checked before
the session is taken, so a refused join leaves the session for the view's own upgrade. A session that was never offered, was taken, lapsed, names a view of
the person's own Chrome (a sealed view always presents its session in the upgrade), or names a view that a connection not speaking the capability opened, and
any first frame that is not a `join`, closes the connection with 1008 before anything passes on it. What the box said before the join is passed on, in its order, once it has.

A client that does not speak the capability, or whose upgrade is refused, opens the connection after the offer with the session in the upgrade, as before.
A client sends a `join` only to a connection it opened without a session; an older edge refuses an upgrade without a session, which the client treats as
"open after the offer". The client closes a connection that was parked if the view is refused, is a different view, or no offer comes within 10 seconds.

**Amended (the way back to the app).** The edge no longer refuses the parked upgrade unless a client connection of the account speaks the capability: the
upgrade and the chat's `hello` reach the edge in either order when the app comes back, and the check that matters is the join's (above). A parked connection
that never joins passes nothing and is bounded as before (2 per account, 10 seconds). No new capability and no client protocol minor: the frames are unchanged,
and an older edge still refuses the early upgrade, which the client treats as "open after the offer".
