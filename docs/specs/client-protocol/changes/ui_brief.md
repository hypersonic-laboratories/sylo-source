# A reply may hold a Brief block: the day's, week's or month's brief on one card

- **PR:** #3686
- **Rules:** capability `ui_brief` (`CAPS`), no new minor and no new rule number; the `sylo-ui` grammar gains one component, `Brief`
- **Deep-gated:** no

The morning brief of the lab mode lays the day out on one card: a sky drawn from the weather, the hours of the day as a strip, and the things that need the person from their mail,
calendar and tracked things. With the capability `ui_brief`:

- A block of `sylo-ui` may hold `Brief(period, date, place, theme?, weather?, rows)`. `period` is `"day"`, `"week"` or `"month"`; `date` is the day (the first of the seven for a week, today for a
  month); `place` is the place as the weather service names it; `theme` is a title and one of `slow`, `busy`, `travel`, `deadline` and `social`. A day's `weather` is the sky, the temperature, the
  high, the low, the chance of precipitation, the unit, whether it is night and the hours from now to midnight; its `rows` are at most six items of a kind, a title, a detail, a source (`email`,
  `calendar` or `tracking`) and a time. A week's `rows` are at most seven days, each with its sky and its items. A month's `weather` is a sky and one line, and its `rows` are at most twelve dates.
  The card holds no button, link or action: a tap on it sends and opens nothing.
- Code writes every number and the sky from a forecast, and the model chooses only the theme and the items it can cite a mail, event or tracked thing for. An item of the person's own notes,
  to-dos or reminders is never one, and an item is shown only under the same gate as any entry of a look.
- A connection that did not say the capability reads the same block as plain text: the day, the weather in a line, and each item. The gate is the capability, as `Map`'s is: no
  connection that did not say it is sent a block it cannot draw, and one that says only `ui_map` or only `ui_brief` is sent the other block as plain text.
- `sylo ui show` does not print `Brief`: it is written by code, never by the model's own block.
- The lab mode's Morning plan draws it daily; two more routines, the Weekly brief (Sunday at 18:00) and the Monthly brief (the 1st at 08:00), draw the week and the month, in the person's zone.
