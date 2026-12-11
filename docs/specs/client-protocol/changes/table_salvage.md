# A table block that will not parse is still a table

- **PR:** #5127
- **Rules:** none added; rule 271 amended in place
- **Deep-gated:** no

The loop's repair of a block with nothing left to draw (rule 271) reads the whole rows of a `Table` in it, as it reads the fares or stays that read: the first whole row of strings is the header, a row of another width or a lone cell is no row, and the rows make one `Table` block (at most 6 columns and 12 rows below the header). This covers a bracket left open where the text ran out, rows written in parentheses and rows named as arguments. Only when fewer than two rows are whole does the block become the words in its strings, as before. A client's reading (rule 270) is unchanged.
