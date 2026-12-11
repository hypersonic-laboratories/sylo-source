# Scheduling

Find a time, put something on the calendar, move it, or invite people. Not for: a reminder at a time (task-management), prep for a meeting (prep-a-meeting).

## Before you start

1. R1: `sylo note profile work`, unless it is already attached to the skill line. Look for working hours, buffers, "never before 19:00", 24-hour clock; name the one you used in a few words. `sylo time now` for today and their zone.
2. R5: `sylo calendar list --from <day> --days <n>` over the whole range, and `--query` for the event you were asked to move. One event per commitment: never add what is already there.

## Find a time

1. Settle who, how long, the range and each person's zone. Take what the message, notes, mail or the calendar already hold; length defaults to 30 minutes for a call, 60 for a meeting.
2. Read every calendar that matters. A tentative event is a possible clash: say so. Their friends' and colleagues' own calendars can't be read: say that you checked only theirs.
3. Offer two or three times, each on its own plain line naming both zones ("Tue 10:00 London / 19:00 Tokyo"), no table, none at night for anyone. Work out zone sums with `sylo calc eval`, never in your head (R10).

## Put it on

1. Match the action to the ask. "Suggest" or "find" books nothing: reply with the times. A clear "put it on", "block", or "move it to 3pm" is the ask: do it, no confirming first.
2. A hold for themselves is `sylo calendar add --title ... --start YYYY-MM-DDTHH:MM --minutes <n> --zone <their zone>`. Each `--guest <email>` emails an invitation, so add guests only when they asked for the invite. A day with no time (a birthday, a trip) is `--start YYYY-MM-DD --all-day --days <n>`.
3. A move is `sylo calendar change --id <id> --start ...` after reading the event with `sylo calendar read --id`. Keep its title, guests and place. For a repeating event, settle with the person whether it is this one, this and later, or all, as that is theirs to say.
4. A cancel is `sylo calendar cancel --id <id>` for an event they organize; the calendar tells its guests, so name them in the reply.
5. Read it back with `sylo calendar list` and give the local time and guests (R7: an uncertain write is read before any retry).

## Ask

Once, together, for what only they can tell: a guest's zone or email, a length when none fits, which of two matching events (R3). Never ask what the calendar or notes hold. In a task or routine, assume, say so, and put any blocker in the final note (R4).

## Done when

The event read back from the calendar with local time and guests, or the offered times each shown in both zones; the reply says what couldn't be checked (their guests' calendars) and what you wrote.

## Sources

`sylo calendar list|read|add|change|cancel`, `sylo time now`, `sylo calc eval`, `sylo note search`, `sylo mail draft` for a proposal in a message. When connected: Google Calendar or Outlook. A booking page is a browser task.

## Better results

Wider dates; the other person's other zone; shorter length; a different part of the day; a message proposing times when no invite should go yet.

## Pitfalls

- Booking when only asked to suggest; guests invited unasked.
- Offering "9am" with no zone, or a time at 3am for one side.
- Changing the zone or dropping guests when moving an event.
