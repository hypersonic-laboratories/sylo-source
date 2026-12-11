# Coding sessions on the person's computers are tasks on the work ledger (lab only)

- **PR:** #3021
- **Rules:** 241 (new, claimed in #498; numbered above the changes folder's highest, 240); 82, 230 and 232 amended in place; the client protocol's rule 1033 names where a lane runs (no capability, no minor: the ledger is never on the wire). No new action, flag, frame or code; the device-host spec is unchanged.

**What changes.** In a loop mode that keeps the work ledger (lab's, on staging and local), a coding session on one of the person's computers is a lane `c1`, `c2`, ... of the ledger, beside the tasks. `sylo task peek`, `steer`, `read` and `cancel` take its id and are re-entered as `sylo remote status`, `send`, `read` and `stop`, so those actions' gates, approval, words rules, taint and refusals apply unchanged; a session the person started is still stopped only by them. The state a computer reports moves the lane, an offline computer changes no status, and a session your Sylo gave words, or that an open hold waits on, wakes the chat once when its turn ends (no transcript text in the wake; at most 30 a day).

**Not changed.** The default mode and production; the prompt for a person without Remote (the lab line about coding sessions is left out of it); the `remote` actions' own words and refusals.

241. **Coding sessions as tasks** (lab's work ledger only; no new minor). A coding session on one of the person's computers (Remote) is a lane of the
     ledger, `c1`, `c2`, ... (a number is never given twice), and the model uses `sylo task peek`, `steer`, `read` and `cancel` with its id as for any task.
     Nothing here is listed or runs for a person without Remote added, or where the host keeps no ledger (rule 230).
     1. *The lane.* It keeps the computer's host id and name, the session and/or the run your Sylo started that drives it, whose it is (`sylo` or `theirs`; for
        display only, never read to allow or refuse anything), the folder in `~/` form, its state (`working`, `idle`, `asking`, `needs_computer`, `ended`),
        when its computer was last heard from while offline, whether it read outside content, and when your Sylo last gave it words. Its title is the session's listed title. Status
        follows the state: working is `going`; idle, asking and needs_computer are `waiting`; ended is `stopped` for a run your Sylo stopped, `failed` for a run of
        its own with a nonzero exit, else `done`. An offline computer changes no status: the board says `computer offline`, and no lane is `failed` for it. A lane of a
        session that read outside content is `outside` for every reader, as any row is (rule 230), and the board shows it by its id and state alone.
     2. *Adoption*, by one function, once for each session or run: a run your Sylo started or carried on from a chat (`remote start`, `remote resume`); a session
        one of the person's own turns names (`remote send`, `status --session`, `read --session`, `answer`, `interrupt`, `stop`, or `sylo ledger lane --id <name or id>`,
        rule 232), `list` and `search` never; and, at the end of a turn that filed or added to an ask, up to 2 sessions that are not ended, were active in the last 6 hours
        and whose folder's last segment (4 or more characters, not `src`, `app`, `apps`, `web`, `code`, `dev`, `developer`, `projects`, `repos`, `work`, `home`,
        `tmp`) is a whole word of the ask's words or added lines, or is a linked lane's repository. No line of a session's transcript is ever copied into a row. At most 12 lanes are open at once: the oldest idle one is closed `done` first.
     3. *Routing.* `sylo task steer --id c3` is `sylo remote send --session <target>`, `cancel` is `remote stop`, `peek` is `remote status`, `read` is `remote read`
        (`--offset` is `--after`), where the target is the lane's run, else its session. The call is re-entered as that `remote` action, so its gate, its approval,
        its words rules (rule 175: in limited work their own words are sent instead), its taint and its refusals apply unchanged, and the stop of a session the person started is
        refused as `remote stop` refuses it. A route is followed once. A lane of another chat is not found (rule 1033). `sylo task peek` with no id adds one line for each open
        coding session of the chat. `task start` is unchanged: a session is started with `sylo remote start`, and the new run becomes a lane.
     4. *Reports.* The state a computer reports (device-host spec, rule 65) moves the lane, also for a session the edge has not listed since it was last awake; a computer
        that disconnects or reconnects sets or clears `away`. A lane idle 48 hours with no open ask linked is closed `done`; a computer away 14 days closes its lanes `stopped`;
        forgetting a computer deletes its lanes.
     5. *Wakes.* When a lane goes from working to idle or ended, the chat is woken for one turn when your Sylo gave the session words or started it since (`awaiting`), or an
        open hold has `--after` that lane (rule 232), and for no other session. The wake says the computer, the folder and that the session finished its turn, ended, or waits, then to
        read it with `sylo task read` before telling the person; it holds no line of the transcript. One wake for each finished turn: a lane that goes idle wakes (or lets a hold
        fall due) only once it has stayed idle 75 seconds, so a session that works again within that (its own background job coming back) folds into the turn that ends next, and
        an end wakes at once. A handover (`host_unit`) counts as idle only for a working lane whose computer has reported nothing for 30 minutes. At most 30 wakes a day for an
        account. A wake turn is an ordinary turn.

**`sylo remote status --session`.** `sylo remote status` takes `--session` (a session's name or id): the status of that one session in place of the list, which is how `sylo task peek --id c3` reaches a coding session lane. No other flag or action changes.
