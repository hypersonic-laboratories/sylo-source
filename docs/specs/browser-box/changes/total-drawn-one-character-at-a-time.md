# A total drawn one character at a time is read whole

- **PR:** #4219
- **Rules:** 115 amended in place (a label's amount, which a charge label's amount after its phrase follows); no new rule number, op, code or member; `hello.minor` unchanged; deep-gated

Shopify's checkout draws its total one character per node, after a node with the currency's code (`Total`, `USD`, `$`, `1`, `.`, `0`, `0`, a
rolling-digit animation), and has since the box's screen became a desktop's (1280 CSS pixels, #1518), which shows the order summary beside the
form. A label's amount joined at most 4 nodes, and its money text could not start with a code then a symbol, so the label had no amount and
`checkout_read` answered `no_total` on a checkout whose button said `Pay now $1.00`. The run of nodes after a label now also reads:

- **5 to 20 nodes of one character each** (a digit, `.`, `,`, `'` or a one-character symbol), the first and the last of which may each be a mark
  alone. A run of 1 to 4 nodes reads any names, as before. Twenty nodes are at most 24 characters joined.
- **A code alone, then a money text whose only mark is a symbol before its number:** the money text in the code's currency when the symbol can stand
  for it (rule 114), and two marks with no currency in common (`unknown_currency`) when it can't.
- **No amount when the run may stop inside an amount or a second one follows:** the node right after the run, of any role and at any depth, has a
  name starting with a digit, a separator or a mark, or, after a run whose last name is a digit or a separator, is a text node at the label's
  depth. A run whose last name is a mark has closed its amount, so `24,99`, `€`, `TVA incluse` still reads 2499 of `EUR`. This also closes a
  misread the 4-node run had: `$`, `2`, `4`, `.`, `9`, `9` read `$24` before, and reads `$24.99` now; an amount drawn in more than 20 nodes, digits
  with a word, a deeper node or an image between them, and a run that spells two amounts are no total.

The same refusal changes some runs of 1 to 4 nodes that read before; each is now `no_total`, never a different amount:

- a label's amount, then a node of any role or depth whose name starts with a digit, a separator or a mark: `$24.99` then `1 item`, then a deeper
  `$24.99` or `USD`, and `$30.00` then `$24.99` (a struck price, then the real one), which read a certain `$30.00` beside a control with no amount;
- a run that ends in a digit or a separator, then a text at the label's depth: `$`, `5`, `Taxes included`, and `€`, `5`, `inkl. MwSt.`.

The second also means a page that draws its total one character at a time and prints a line right after it at the label's depth, as a
tax-inclusive region's `Including $0.08 in taxes`, is still `no_total`: Shopify's check reads only because its tree ends at the last digit.
One name that holds a code then a symbol, as `USD $1.00`, is still no money text (rule 113); only a code in its own node reads with the symbol after it.

Every total label and the control's name must still agree (rule 116), so the button's own amount is checked against the label as before. The box
reads the same way in every loop mode; the edge is unchanged. A box or an extension that predates this change reads Shopify's page as `no_total`, as it did.
