# A hold missed by over a day is raised once, and asked about

- **PR:** #6387
- **Rules:** 232 amended in place; the page and the success line of `sylo ledger hold`; no new rule number, action, flag or protocol change

A hold needs a session's keys to wake its chat, so one that fell due with every device away waited for a device to come back, and one found over 24 hours late woke nothing and stayed on the board. The person had asked for something at a time, and nobody told them it had not happened.

Such a hold now wakes its chat once, like any other, however late it is. The turn is told it was missed and how long ago it was due: it tells the person, asks whether they still want it, and does it unasked only where being late plainly changes nothing for them. One marked `outside` is still never offered.
