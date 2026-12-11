# Outlook: an all-day event's own zone by its Windows name

- **PR:** #5678
- **Rules:** 70 amended in place (the calendar clients); no new rule number, no wire, record or vector change

**Rule 70.** Graph usually names the zone an event was written in by its Windows name (`Tokyo Standard Time`), not its IANA one, so an all-day event's days were read in the person's zone whenever its zone differed from theirs (an organiser elsewhere, a person travelling), a day off for many. A Windows zone's name is now read as the IANA zone CLDR's `windowsZones` (release 48) maps it to for territory `001`, kept as a table in the command line's package; a name that table doesn't list still reads in the person's zone.
