# A code is found across any space or dash, and beside a short number

- **PR:** #5594
- **Rules:** 32 and 34 amended in place (no rule is renumbered; no wire changes with this file); operations `strip_mail` and `mail_code` read codes so, with two new `mail_code` vectors

Rule 32's number run joined its digit groups only by an ASCII space or `-`. HTML mail often writes the space between a code's groups as a no-break space
(U+00A0), a thin space (U+2009) or a narrow no-break space (U+202F), and some senders write an en dash or a minus sign, so `482 913` written so was read as
two numbers, neither a code, and "Fill the emailed code" (rule 34) found none. A space is now any of Unicode's general category Zs, and a dash is `-`,
U+2010 to U+2015 or U+2212.

A run of more groups or digits than a code's was no code, nor any part of it, so a code a short number followed (`482913 10`, from a table of the code and
its minutes flattened into one line) was lost whole. When the run's last group is 1 to 3 digits (too short to be a code of its own) and the groups before it
are a code, that code is taken. Every other reading of rule 32 (the group counts and lengths, the letter run, what stands beside a run) is unchanged.

The code still goes only to the crypto core's seal (rule 36): this changes what is read as a code, not where it goes.
