# A trace left out for a marked conversation or a quoted fact keeps its command skeleton too

- **PR:** #5618
- **Rules:** 649 (amended in place); no capability, no wire change

The command skeleton of change `trace-skeleton` was kept only for work that itself read or wrote a sensitive fact. A later turn of a conversation that may quote one (a message such work spoke into is among the latest, or such work is still going), and a trace that holds a distinctive word of a sensitive note, still kept nothing, so a failed command in any later turn of a marked conversation left nothing to read. Each now keeps the same skeleton, and every skeleton says why the rest was left out, as a code: `reason` is `sensitive_work`, `work_open`, `conversation_marked` or `quotes_sensitive_fact`. It holds no message, no model call, no command line, no flag, no result and no notice. Work that began before a deletion the person's own frame made, or before the server last started, still keeps nothing, and so does unmarked work that began before words went.
