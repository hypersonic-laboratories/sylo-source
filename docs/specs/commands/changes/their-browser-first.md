# Their browser first, then your own: the lab place order

- **PR:** (this change)
- **Rules:** 268 (new); rule 140 and the places rule (rule 82) amended in place; no new flag, error code or wire change, no client protocol minor or capability; lab only, in a mode whose `LoopMode.theirBrowserFirst` is set; deep-gated (which browser a task works in, and the hold a Chrome start had)

**Rule 268.** In a mode with `theirBrowserFirst` (lab), a browser task that names no browser (`sylo task start --browser` or `--open`, or `sylo browser open` for a task that is in no browser yet,
with no `--in`) opens its first page in the first of these that matches, and nothing is asked:

1. **A named place:** `--in chrome`, `--in <a browser's name>` or `--in cloud`, as said (rule 140, unchanged). The model names one only when the person did.
2. **Their connected Chrome,** when it is usable: paired and answering; the task's start was the person's own (their live turn, with nothing from outside read: a routine's run, an email, a page and a card's
   outcome stay in your own browser); the person did not close it on this task (`declined`); the one Chrome line is not serving another of their browsers (passed over, never refused); it holds fewer than 4
   tasks (`CHROME_TASKS_AT_ONCE`, task windows open in that Chrome); and the first page can be reached from it (not an `http` page on your Sylo's computer, which goes in your own browser). The Chrome is chosen
   as rule 140's `pickChrome` chooses, except that with none connected on the computer the person wrote from, the choice goes on to the Chrome of any connected computer of theirs (the saved one, the
   only one, the last used, the newest) where the default mode answers none.
3. **Your own browser.** Where your Sylo lives on their computer (rule 214) there is none, and the start's refusal there stands.

The choice reads facts only (ids, counts, booleans and a named `--in`), never a word of the person's or of a page. A task in their Chrome takes no place of your own browser and counts among the tasks that go
at once, as rule 82 says; the fifth task of one Chrome goes to the next usable Chrome, else to your own browser, and takes a place there like a new one. A start in the default mode is as before.

**The hold is not used.** The hold of rule 140 and its hint that asks whether to wait are the default mode's. In lab a start whose Chrome is away, and a task whose Chrome goes away, go on in your own browser and
the hint says: `Go on with --in cloud, and say in one short line that their Chrome isn't connected, so you used Sylo's own browser. Never ask whether to wait.`

**A Chrome that goes away mid-task** is waited for 30 seconds. Then the task goes on in your own browser at the last address it read (a verification page's own address is replaced by the page that sent it
there), once, taking a place of your own browser first, and the answer to the command that found the Chrome away says: `<Chrome on name> went away, so this goes on in your own browser at the page it was on.
The command you just sent may or may not have run there: look at the page, sign in again with sylo browser signin if it asks, and never repeat a submit you already made. Say so in one short line in your final reply.` The move
opens that address and sends nothing else, so no press, send or payment is ever made twice. A task standing on a page that takes a card, or waiting on its pay or sign-in card, is not moved: it waits for the
Chrome and tells the person. A task moves once this way, and a task that already went on in their Chrome because a page refused your browser does not move again.

**What the model reads.** A start in the lab mode says where the task opened: `Started in their Chrome.` or `Started in your own browser.` (an `--open` says `Opening a tab in their Chrome` or `in your own
browser`), and the prompt's browser line says to name no `--in` unless the person named a browser or said use yours, and to say where it works in a few words, once. The cloud browser's box is started
ahead of a command only where the start would go there.

**Logs** carry `place` and `by` as words (`named`, `chrome`, `outside`, `unreachable`, `away`, `full`, `off`, `home`), never a computer's name or an address.
