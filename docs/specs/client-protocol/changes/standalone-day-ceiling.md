# A server with no plans: its meter and its one limit

- **PR:** #6122
- **Rules:** 580 (amended in place; no new rule number, no wire change, no capability, no client protocol minor)
- **Deep-gated:** yes (a spend ceiling)

A server a person runs by themselves sells no plans and gives no Sparks: its configuration sets one day ceiling over each account's paid work, and that
ceiling is the only limit there. On such a server `sparks` says `plan` `max` and `limit` the largest whole number (`Number.MAX_SAFE_INTEGER`), so `used`
never reaches it and rule 579's running out never comes from the window; the day's ceiling of rule 580 ends turns in the words of "the limit for today", as
everywhere. A client shows the meter by its numbers as it always does. No frame or member changes.
