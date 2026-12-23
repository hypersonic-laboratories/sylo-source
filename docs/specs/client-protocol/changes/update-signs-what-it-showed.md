# An app update signs exactly the schedules it showed

- **PR:** #6317
- **Rules:** 1094 amended in place; no frame, member or capability changes. The text of a `run` add's `to` (change `pod_app_update`) says an entry's days
- **Deep-gated:** yes

The update sheet signs the schedules it showed (change `update-sheet-signs-schedules`), but its line left out an entry's days, so one that differed only in its days was signed on a line that did not say them. A `run` add's `to` now names the days of an
entry that has any, after its times: `every 6h`, `at 08:00, 12:00` or `at 08:00 on Mon, Fri` (Monday first, the English three-letter names, which the app writes in the person's language), and the device signs an entry only where the function, the
times and the days are the ones listed. An app from before this shows the text as it comes. An update a pod had put aside before this names no days, so an entry of it with days is not signed for from the sheet; the app's page offers it.

An app may run one function on several entries. Your Sylo used to check a signed schedule against the first entry of the function, so a second time for the same function was refused, from the grant sheet too. It now finds the entry by its times and
days, keeps a routine for each, and says in `app_routines` where each stands.
