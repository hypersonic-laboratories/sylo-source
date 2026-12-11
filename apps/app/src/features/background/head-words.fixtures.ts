/** Real shapes of what a task closes with, and the head each must give (./head-words.test.ts). `summary` is the stored one line (rule 634), as the server made it. */
export type HeadFixture = {
  readonly name: string;
  readonly summary?: string;
  readonly debrief?: string;
  /** The whole closing message as written. */
  readonly closing?: string;
  readonly line?: string;
  readonly paragraph?: string;
};

const TABLE_BLOCK = ["```sylo-ui", "root = Stack([t])", 't = Table([["Capital", "Founded"], ["Lisbon", "c. 8th c. BC"], ["Rome", "753 BC"]])', "```"].join(
  "\n",
);
const TEXT_AND_TABLE = [
  "```sylo-ui",
  "root = Stack([a, t, b])",
  'a = Text("Oldest is Lisbon, with a founding date near the 8th century BC. Rome follows.")',
  't = Table([["Capital", "Founded"], ["Lisbon", "c. 8th c. BC"], ["Rome", "753 BC"]])',
  'b = Text("Dates before 500 BC are traditional, not recorded.")',
  "```",
].join("\n");

export const FIXTURES: readonly HeadFixture[] = [
  {
    name: "a reply that opens with its one line and goes on in the same paragraph",
    summary: "Longest is the Golden Gate, and it's the highest over the water too",
    closing:
      "Longest is the Golden Gate, and it's the highest over the water too. Height and length are separate things, so here's both.\nThe Golden Gate is 2.7 km.",
    line: "Longest is the Golden Gate, and it's the highest over the water too",
    paragraph: "Height and length are separate things, so here's both. The Golden Gate is 2.7 km.",
  },
  {
    name: "the stored line is the reply's first sentence and a blank line follows",
    summary: "All eight checked, each against NASA's fact sheets and its Wikipedia article.",
    closing:
      "All eight checked, each against NASA's fact sheets and its Wikipedia article.\n\nSidereal periods, ranked shortest to longest (years from dividing by 365.25): Mercury, Venus, Earth.",
    line: "All eight checked, each against NASA's fact sheets and its Wikipedia article.",
    paragraph: "Sidereal periods, ranked shortest to longest (years from dividing by 365.25): Mercury, Venus, Earth.",
  },
  {
    name: "a reply of one sentence is the line and has no paragraph",
    summary: "No visa needed for 90 days",
    closing: "No visa needed for 90 days.",
    line: "No visa needed for 90 days",
  },
  {
    name: "no stored line: the first sentence of the reply is the line, the next is the paragraph",
    closing: "You don't need a visa. The official page says 90 days.",
    line: "You don't need a visa.",
    paragraph: "The official page says 90 days.",
  },
  {
    name: "a junk stored line (a fence's tag) is replaced by the reply's first sentence",
    summary: "sylo-ui",
    closing: TEXT_AND_TABLE,
    line: "Oldest is Lisbon, with a founding date near the 8th century BC.",
    paragraph: "Rome follows.",
  },
  {
    name: "a reply that is a table alone: the record's cells run is no line, and there is no paragraph (the table is the reply's, one tap away)",
    summary: "Capital · Founded · Lisbon · c. 8th c. BC · Rome · 753 BC",
    closing: TABLE_BLOCK,
  },
  {
    name: "a stored line from the task's first message stands when its closing message is another one (the reply does not repeat it)",
    summary: "All eight checked, each against NASA's fact sheets and its Wikipedia article.",
    closing: "NASA's per-planet sheets are Mercury, Venus and Earth. Watch out: the periods differ by source.",
    line: "All eight checked, each against NASA's fact sheets and its Wikipedia article.",
    paragraph: "NASA's per-planet sheets are Mercury, Venus and Earth. Watch out: the periods differ by source.",
  },
  {
    name: "a Markdown table's header cells, as the server's reader stores them with pipes, are no line",
    summary: "Capital | Founded",
    closing: "| Capital | Founded |\n| --- | --- |\n| Lisbon | c. 8th c. BC |\n| Rome | 753 BC |",
  },
  {
    name: "an intro text before a laid-out table is the line; the table's cells are not",
    summary: "Here are the six capitals:",
    closing: [
      "```sylo-ui",
      "root = Stack([a, t])",
      'a = Text("Here are the six capitals:")',
      't = Table([["Capital", "Founded"], ["Lisbon", "c. 8th c. BC"]])',
      "```",
    ].join("\n"),
    line: "Here are the six capitals",
  },
  {
    name: "a stored line stands when the closing message is a table alone",
    summary: "All six opened in order.",
    closing: TABLE_BLOCK,
    line: "All six opened in order.",
  },
  {
    name: "a stored line with no reply to check it against stands as it is",
    summary: "Fifteen capitals with their founding years",
    line: "Fifteen capitals with their founding years",
  },
  {
    name: "a markdown table and a list are structure, never joined into a sentence",
    summary: "Two were found",
    closing: "Two were found.\n\n| Capital | Founded |\n| --- | --- |\n| Lisbon | c. 8th c. BC |\n\n- Lisbon\n- Rome",
    line: "Two were found",
  },
  {
    name: "prose that only introduces a list is not the paragraph",
    summary: "Four options",
    closing: "Four options.\n\nThe main headings:\n\n- Food\n- Drink\n\nAll prices are in euros.",
    line: "Four options",
    paragraph: "All prices are in euros.",
  },
  {
    name: "a debrief is the paragraph, whole, in place of the reply",
    summary: "Three flights found",
    debrief: "I searched four sites. I compared the cheapest three. I kept the one with a bag included.",
    closing: "Three flights found.\n\nThe 07:10 is cheapest.",
    line: "Three flights found",
    paragraph: "I searched four sites. I compared the cheapest three. I kept the one with a bag included.",
  },
  {
    name: "a written line the reply never says, and its account, over a reply that is a lead-in and a table (the task's end wrote them from its closing words)",
    summary: "Athens is the oldest, founded around 1400 BC; Rome followed in 753 BC.",
    debrief: "The dates before 500 BC are traditional ones, so sources differ on Athens.",
    closing: `Found them.\n\n${TABLE_BLOCK}`,
    line: "Athens is the oldest, founded around 1400 BC; Rome followed in 753 BC.",
    paragraph: "The dates before 500 BC are traditional ones, so sources differ on Athens.",
  },
  {
    name: "an abbreviation the record cut the line at: the reply's whole sentence is the line",
    summary: "Booked for 7 p.m.",
    closing: "Booked for 7 p.m. Thursday. Confirmation sent to you, e.g. by mail. Table 4.",
    line: "Booked for 7 p.m. Thursday.",
    paragraph: "Confirmation sent to you, e.g. by mail. Table 4.",
  },
  {
    name: "a line the server cut at 160 characters with an ellipsis is a prefix of its sentence",
    summary: "Oldest is Lisbon, with a founding date near the eighth century BC that the sources agree on, though the exact year is…",
    closing:
      "Oldest is Lisbon, with a founding date near the eighth century BC that the sources agree on, though the exact year is not recorded. Rome follows.",
    line: "Oldest is Lisbon, with a founding date near the eighth century BC that the sources agree on, though the exact year is not recorded.",
    paragraph: "Rome follows.",
  },
  {
    name: "marks in the reply are never in the head",
    closing: "**Found** two flights. The [07:10](https://example.com) is *cheaper*.",
    line: "Found two flights.",
    paragraph: "The 07:10 is cheaper.",
  },
  {
    name: "no reply and no line: nothing",
  },
  {
    name: "a one-word capitalised line is a line (no reply to check it against)",
    summary: "Pangolin",
    line: "Pangolin",
  },
  {
    name: "a lone lowercase token is no line and there is no reply to take one from",
    summary: "sylo-ui",
  },
];
