# A browser task is told when its actions go round, and an act step re-finds an element the page drew again

- **PR:** #5791
- **Rules:** 83 and 88 (amended in place); no new rule number, no wire change, no box minor, no client protocol minor or capability

**Going round (rule 83).** The box says each action's outcome (the browser-box spec, rule 32), but a task that clicks the same control again and again, or
makes action after action that changes nothing, was never told so: only the watch on the task (no new page for a long while) noticed, and it puts the
task to the person. The command line now keeps, per task, how many actions in a row said `Outcome: no change.` and how many times in a row the same
action (op and arguments, ref and window left out) came out on the same page (address and node lines, refs left out). At 5 unchanged in a row, or 3 of
the same, the action's result (an act's, after its last step) ends with a blank line and one line saying so in our words, so the model can try another
way before the person is asked. It is information only: nothing waits, is refused, held or limited by it, and no word of the page or the call is shown.

**A redrawn element (rule 88).** A page that draws a form again after a step (a field typed into, a list filtered) gives its elements new refs, so the
next step of the same act was refused `stale_ref` and the act stopped, though nothing the person would see had moved. A step after the first that the
box refuses `stale_ref` is now taken once more, after the one observation the stop already made, when that page is the same document (same current tab
and address, and the step before did not go to another page), is listed whole, and holds exactly one element with the role and name the model chose:
the step runs again on that element's ref, through the same function and gates as every step (the judge of a press, a field only the person fills, the
box's own checks of rule 37 on the role and name), under the key `:step<k>:redrawn`, and its line says it went to the new ref. Anything else, or a
second refusal, stops the act as before. No model is asked to find the element; the comparison is the same role and name equality the box keeps for refs.
A single command is unchanged: it answers with the page, and the model chooses again.
