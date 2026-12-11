# An action that only takes power away is never held back as a step a check sent back

- **PR:** the follow-up to #2496, #2516, #2486 and #2539 (a trial of the trusted start)
- **Rules:** 175 (`interrupt`, `stop` and `answer --deny` "are unchanged"); no new rule number, no wire change, no client protocol minor

The loop holds a step that only exists because a check sent Sylo's reply back (`provoked.ts`) to reads once outside content is in its view. That hold also refused `sylo remote interrupt` and `sylo remote stop`: a person who said "interrupt it, then stop it" in a chat that had read a page found the run still going, though rule 175 says those two only take power away and are unchanged. The catalogue now marks such an action (`stops: true`: it ends a coding run's turn or the run, or says no to a tool it asks for; it starts, sends and changes nothing else), and the tool boundary (`syloAgentTool`, `onlyReadsOrStops`) lets a held-back step run a read, a manual, or such an action. `remote interrupt`, `remote stop` and `remote answer` carry it; nothing that gives a session, a task or a routine anything to do does.

Two sentences of copy that sent the model to tell the person the wrong thing are corrected: the held-back step's refusal now says to ask again in this chat (it said only that their next message could ask), and `sylo remote start --mode` no longer says `default asks before it edits files`: since 1.197 your Sylo answers a session's tool requests itself and shows the person nothing (client protocol rule 845).
