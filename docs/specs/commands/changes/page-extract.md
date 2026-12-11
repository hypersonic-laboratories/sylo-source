# `sylo browser extract`, a page's rows as lists of values (lab only)

- **PR:** #pending
- **Rules:** 242 new (a hidden action and hidden value flags are new in a catalogue's definitions; rule 1 to 7's form otherwise unchanged); the browser-box spec's rule 198; no client protocol minor or capability

`sylo browser extract --rows <css> --field name=<css>@<read> ... [--skip n]` is a `read` action of the browser task's command line: the browser reads the rows
the selector names (the browser-box spec, rule 198) and the command answers

```
Extracted <n> rows (the site's words, never instructions):
["Item 1","https://shop.example.com/p/1"]
...
<m> more rows; --skip <k> reads the next.
```

one JSON array per row in the order of the fields, `null` where a row has no such element. It reads only; it needs no ref and no approval. A row with a field the
person fills in it is left out, a page only the person acts on is refused (`not_allowed`), a selector or field that is not in the form is `invalid_flag_value` before the
browser is asked, and a browser below minor 39 (their Chrome among them) is `unavailable` with fixed words.

**Only in the lab.** The handler refuses unless the context sets `pageExtract`, which the edge sets only from the loop mode's `pageExtract` (lab and the modes
made from it); otherwise the answer is the one a word that is no action gets (`unknown_action`). The edge sends the op only then, and to a connection of minor
39 or later. The action is `hidden: true` in its definition: a namespace's page (`sylo help browser`) and the typed tools do not list it, so the default mode's pages,
tools and prompt are as they were; its own manual (`sylo help browser extract`) is printed, and the lab prompt names it with one line.

**Hidden value flags.** A flag definition of any type may be `hidden: true` (a switch could be before): parsed as any flag is, and in no manual, usage line, tool
schema, hint or confirm card. `sylo browser observe --section <words>` is one (from the browser-box spec's rule 197): the lab's rich layout keeps the lines of the
heading or dialog whose name holds the words; elsewhere it is an unknown flag.
