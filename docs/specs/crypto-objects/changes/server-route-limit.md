# A limit per source on the route a server proves itself on

- **PR:** (this PR)
- **Rules:** rule 370 amended in place (what a server that limits the route keeps and counts, what its 429 carries, and how a pinned install reads one), with the Security considerations' "The proof's route"; no new rule number, object type, operation, error code or vector
- **Deep-gated:** yes

Rule 370 already let a server limit the route per source and answer 429 `{"error": "rate_limited"}` with `Retry-After`, beside saying that the
server keeps nothing of a request, no count and no address among it. A server that limits must hold a count for each source, so the rule now says
so: that count is kept in memory alone, never written or logged, and weighs on no window but its own. It also says what the limit counts,
a request whose body is one nonce as the rule asks, so every refusal for a request's form is answered the same whatever the count; that a request
past the limit is refused before the core is asked, with no signature made and no count of it; and that `Retry-After` is whole seconds, from 1 to
the window's length, the time until that source is answered again or the window where that is longer (a server clock that stepped back), named in
`Access-Control-Expose-Headers` so a page of another origin can read it.

The device's side is written down as the apps already read it: a 429 is no proof and says nothing of whose server answered, so a pinned install
keeps its pin, sends nothing rule 365 holds back, and asks again for no burst until the wait is over or a proof passed since, taking the header's
seconds only within bounds of its own. The Security considerations say what a limit per source does not bound: an asker with many addresses, and a
server every device reaches from one address, where an asker who uses up that address's allowance keeps every device's proof out.
