# A coding-session act the person asked for goes in Sylo's own words, to a session Sylo picks, with no question

- **PR:** "Remote: a send the person asked for goes in Sylo's own words, to a session Sylo picks, with no questions"
- **Rules:** 175 amended in place; no new rule number, no wire change, no client protocol minor, no capability

"Send a test message into one of the Claude sessions on remote" became three questions and nothing sent: listing the sessions, reading a skill or having a task's reply in view made the turn limited, where only the person's exact words, naming the session, may reach a session, and every refusal told the model to ask the person, whom a tap or a card pick could never satisfy.

- The question at the boundary is now whether the person asked for the act, answered from their own words alone. Where a loop mode is in effect (staging's lab), a new judge (`model/sessions-asked-judge.ts`) reads the person's own messages of the work and answers yes or no. Yes: the words the work wrote go as your Sylo's own from limited work. No, unreadable, a spent cap, no model: not asked, and the rule stands as it was. The default mode (production) gets no judge and behaves exactly as before.
- Placement follows the places the person's messages name (one: the target must be in it; several: one of them; none: Sylo's pick). `remoteSessions.saying` is the one boundary; `RemoteSessions.ownWordsOnly` lets the command line keep `--text` as written when the same answer is yes.
- Refusal hints never ask the person: they say where to send it, or to leave it. A refusal of an asked act carries the places named (`named`) so the hint says `Send it to <A or B>, which their message names.`
- The lab conversation prompt says to do what they ask in a coding session at once, pick the session when none is named, and never ask which one or what to say.
- Not changed: the Mac's refusal of Sylo's words into a session that asks nothing (`unguarded`, device-host rule 64), the follow-up claim's second voice.
- Round 2: the yes lets Sylo's own words go only into a session of the person's own; a start, a resume and a send to a run of Sylo's keep the person's words (the desk answers a clean run's tool requests), so the yes buys placement only there. Placement is held on both paths (a start in a named place's folder; with none named, a pick only when every listing is whole). The new hints and `RemoteSessions.proactive` exist only where the judge is wired; the judge reads the work's own messages, not a cancelled task's asks.
