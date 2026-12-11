# A map of a held search shows only the places the reply names

- **PR:** #5755
- **Rules:** 1102 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)

Where the words of a message named fewer than two of the places a turn's place search held, code drew every held place instead (up to 6), so a reply that listed places from other pages (a booking site, a web search) went out with a map of different places under it. Code now draws only the held places the words name, in the order they name them: one named is a map of one, and where the words name none of them code adds no map of the search, so a reply's own places (a table of them) are drawn as any table of places is. Nothing on the wire changes.
