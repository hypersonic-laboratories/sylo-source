# @sylo/mepedia

Mepedia's article grammar. Each page in Mepedia has one Markdown article, and that article is the only thing anyone writes. Facts, links,
the infobox, the sections and the summary are all read from it by one pure function, so throwing them away and reading again gives the same
page. This package is that function, the page's address, and the pure helpers that write an article. No I/O, no clock, no randomness, no
storage. It runs on Workers, Node and Hermes.

## An article

```md
[fact role]: <Product designer [^n1]>
[fact based_in]: <Porto [^n2]> {2024-08..}
[fact subject_connection]: <Your sister [^n1]>
[link owns]: <pet/biscuit [^n3]>
[link works-at]: <org/lumen-works [^n1]>

Mira Ostrova is a product designer at [[org/lumen-works|Lumen Works]].[^n1] She lives in Porto with [[pet/biscuit|Biscuit]].[^n2]

## Career

She joined Lumen Works in 2022 after five years at [[org/tidewater|Tidewater]].[^n4]
```

- **Metadata rows** come first. They are shaped as CommonMark link reference definitions, so a renderer shows nothing for them.
  - `[fact <predicate>]: <value [^ref]> {from..to}`: a fact. The predicate is snake_case and names a *kind* of fact (`allergy`), never its
    value (`severe_allergy_shellfish`). One value per predicate per article. The span is optional: each end a year, a year and month, or a
    date, either end open, not both.
  - `[link <relation>]: <type/slug [^ref]>`: a typed link to another page. The relations are a closed list (`relations.ts`), each with its
    inverse, label and group. A link has no span.
- **The lead** is the prose before the first `##` heading. Its first sentence is the page's summary.
- **Sections** are `## Title` headings and what follows each, up to the next. A `###` heading belongs to its section.
- **Wikilinks** `[[type/slug|Label]]` in the prose link pages more weakly: each derives a `relates-to` link, unless a row already links the
  same page.
- **Citations** `[^ref]` follow what they support. A sentence carries the footnotes written in it and straight after it.

A line that starts `[fact ` or `[link ` (in any case, since a renderer hides `[Fact x]: <y>` too) is a row: it parses, or the article is
refused with the line named. Inside a fenced code block it is code, not a row, as a `## ` line there is code, not a section, and a wikilink
there links nothing. Two spellings are repaired because their meaning is unambiguous: a citation written after the closing `>` is folded
back inside it, and a value with no angle brackets is wrapped. A key that names its value is rewritten for the personal kinds (health, diet, faith, birthday, home):
`[fact is_vegetarian]: <yes>` is read as `[fact diet]: <vegetarian>`, and two rows that land on one list kind that way fold into one, but
only when they state the same span (folded, one item would take a span nobody gave it). Every repair is reported. A span's dates must be
days the calendar has.

## What each module gives

| Module | Gives |
|---|---|
| `address` | `PAGE_TYPES` (the ten kinds), `isPageType`, `isSlug`, `parseAddress`, `formatAddress`, `sameAddress`, `slugify` |
| `article` | `deriveArticle`, `parseArticle`, and the pieces they use: `canonicalRow`, `parseValidity`, `formatFactRow`, `formatLinkRow`, `rowsOf`, `composeArticle`, `outline`, `summaryOf`, `wikilinksIn`, `predicateLabel`, `isRowLine` |
| `write` | `appendToArticle`, `replaceSection`, `mergeMetaRows`, `removeFactRow`, `removeLinkRow`, `renameTarget`, `forgetCitation`, `sectionTitle` |
| `fact-keys` | `canonicalFact`, `indexKey`, `isListKind`, `mergeFactItems` |
| `relations` | `RELATIONS`, `RELATION_GROUPS`, `RELATES_TO`, `relation`, `isRelation`, `isRelationPredicate` |
| `sentences` | `sentenceSpans`, `splitSentences`, `citationsIn`, `withoutCitations`, `plainSentence` |
| `infobox` | `INFOBOX_TEMPLATES` (the fields of each kind's box), `infoboxView` (the box of a page, ages and distances worked out against a `now`), `parseDate`, `formatDate`, `birthdayWords`, `whenWords`, `spanWords`, `formatValue`, `isPrivateKey`, `templateGuide` |
| `limits` | `ARTICLE_NOTICE_BYTES` (32 KiB), `ARTICLE_MAX_BYTES` (128 KiB), `INFOBOX_ROW_LIMIT` (24), `SLUG_MAX_LENGTH` (80), `articleSize`, `utf8Length` |
| `seed` | The articles a new person's Mepedia starts with: `youArticle` and `syloArticle` (written by name, in the third person), `seedNotes`, the addresses (`YOU_PAGE_ADDRESS`, `SYLO_PAGE_ADDRESS`), `OWN_PAGE_IMPORTANCE` |
| `seed-guide` | The two reference articles every Mepedia starts with, `Sylo` and `Pod`: `GUIDE_PAGES`, `GUIDE_SOURCE` ("About Sylo"), `GUIDE_REVISION` |
| `person-voice` | `inThirdPerson(text, name)` (a fact said to the person, said of them by name: "You live in Porto" is "Mira lives in Porto"), `asSecondPerson(text, names)` (back, for the readings that look for "you"), `readAsSaidTo`, `personNames` |
| `relevance` | `lookedUp(text)`: whether a fact reads as what was looked up for the person on an errand (a shop's prices, the cheapest found, the press) rather than a fact of their life; the sweep, an import and `sylo note add` keep no such fact |
| `voice` | `voiceProblems(article, subject)`: whether an article is written as an encyclopedia writes (a lead that says what the subject is, no second person, no dashes), `hasSecondPerson` |

**`deriveArticle(article)`** never throws. It answers:

- `ok`: no refusal. `canonical`: the article with every repair made and the rows on top, facts then links; `null` when anything was refused.
- `facts`: predicate, value, citations, and `validFrom`/`validTo` when the row has a span.
- `links`: the typed rows, then a `relates-to` link for each wikilinked page no row links. Each says whether it came from a row or a wikilink.
- `wikilinks`: every page the prose links, once, with its label.
- `infobox`: the first 24 facts in the order the article states them (`infoboxView` in `infobox` orders and types them by the page's kind), each labelled from its predicate (`based_in` reads "Based in");
  `subject_connection` carries `callout`, which the app draws first.
- `lead`, `summary` (the lead's first sentence without footnotes or wikilink brackets), `sections` (title and text).
- `citations`: every reference the article uses, once.
- `problems`: refusals (a code, the line, the line's text and a message saying how to write it) and repairs (a code, the line, before and
  after). A stored article that no longer parses still derives what it can, so a reader can show it.

**The writing helpers** each take an article and answer `{ ok: true, article, derived }`, where `article` is canonical and `derived` is its
derivation, or `{ ok: false, code, message, problems }`. None keeps the old words anywhere.

- `appendToArticle(article, text)`: rows in `text` merged, prose added at the end (prose already there word for word is not added again).
- `replaceSection(article, section, body)`: one `##` section's body replaced, or added at the end; "lead", "introduction" and the like name
  the lead unless the article has a section of that name; a body that brings its own heading renames the section.
- `mergeMetaRows(article, rows)`: a fact for a stated predicate replaces that row where it stood, a new one is added; a row whose key named
  an item of a list kind (allergies, medications) joins the items already stated. `{ citation }` stamps rows that cite nothing.
- `removeFactRow(article, predicate)`, `removeLinkRow(article, relation, target)`: refused with `fact_not_stated` or `link_not_stated` when
  there is no such row.
- `renameTarget(article, from, to)`: link rows and wikilinks (in prose and in fact values) pointed at another address; two rows that become
  the same are one.
- `forgetCitation(article, ref)`: every row, sentence and block citing `ref`, or leaning on one that does, cut. The article is read as a
  reader sees it: a sentence with no footnote of its own leans on the next cited sentence of its paragraph, or after the last one on the
  one before; a list item takes its continuation lines and nested items, and an uncited one leans on its parent, then its list, then the
  sentence introducing the list; table rows likewise; a quote, a code block or a footnote definition goes whole when anything in it cites
  `ref` or, citing nothing, when the sentence introducing it does; a heading at any level citing `ref` takes everything under it, and a
  heading left with nothing under it goes too. `[ ^ref ]` and `[^REF]` count as citing it. Where what a line leans on is unclear it goes:
  cutting too much is the safe failure. The rules are written at the top of `forget.ts`. Answers the article and what was cut. Never refuses
  and never throws.

## The info box by kind

`infobox` holds a template for each kind of page (the ten kinds, and the person's own page): the fields of its box, in the order they are
drawn, each with a format (`text`, `date`, `age`, `when`, `page`, `list`, `enum`, `span`). A row whose key is in the template takes the
template's label and place; any other row is still drawn after them, in the article's order. A date is written `YYYY-MM-DD`, `--MM-DD`
(no year), `YYYY-MM` or `YYYY` and drawn "3 May 1990 (36)": the age, the "turning 37" in the last fortnight, and an event's "in 12 days"
are worked out when the box is drawn from a `now` the caller passes, and never stored. A page value is `[[type/slug|Label]]`, a list's
items are separated by `;`. A row the template marks private (health, medication, conditions, an exact address) or the floor does
(religion, sexuality, money and account numbers, government ids) is in the box's private group, which the app hides until shown.

## Where this differs from the earlier implementation it follows

- **No old words.** There is no history and no superseded row: a new value replaces the row, a removed row is gone, and the article is all
  there is. When a fact changes over time, the article says so in a sentence, or a span on the current row.
- **The forget cascade is synchronous.** Forgetting a note cuts what cites it from the article in the same write, not in a later pass.
- **The ten types are ours:** person, pet, place, event, project, decision, work, org, interest, concept. `PAGE_TYPES` is protocol's
  `noteSubjectKinds` re-exported (the package's one dependency), so a note's subject always has a page to be.
- **The relations are a closed list,** with family relations and `interested-in` added; a registry that admits new ones at runtime would
  need storage, which this package has none of.
- **A row keeps every citation it carries,** not only the first.
- **Folding rows** that land on one predicate happens only for a list kind where a key named an item, and only with the same span; any
  other second value for a predicate is refused, since which one was meant is not clear. A merged addition keeps the items' citations.
- **The slug fold** covers Latin Extended-B and Extended Additional (`Șerban`, `Nguyễn`) and full-width letters, spells out letters that are
  a ligature, a digraph or carry a stroke (`Łukasz` is `lukasz`, `Straße` is `strasse`, `Guðrún` is `gudrun`), drops combining marks so a
  decomposed name folds like its precomposed twin, and gives a name with nothing to fold a hashed `page-` slug. Two names can fold to one
  slug (`José` and `Jose`, or two people named alike): `slugify` answers the same slug for both, and telling them apart is the write gate's.
- **Code fences** are code: no rows, sections or wikilinks inside one. Sylo 3 had no rule for them.
- **The index key fails closed:** `indexKey` shows a key outside the kind vocabulary only when every word of it names a kind, since a key
  like `is_gay` or `takes_prozac` is its own value.
