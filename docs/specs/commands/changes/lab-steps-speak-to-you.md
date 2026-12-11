# Lab: the steps you see under a task speak to you

- **Rules:** none changed (no new flag, no wire change, no client protocol minor or capability; not deep-gated)

In the lab loop mode (and the modes derived from it), the step a task shows for a command with no hand-made words is put to the person: the action's own `says` when the catalogue gives one (the `remote` actions do), else the first clause of its model-facing summary through `toThem`. "List the events in the person's calendars" shows as "List the events in your calendars for some days", "List their own details" as "List your own details", "Start Claude Code in a folder on one of their computers" as "Start a session in a folder you chose". The summary is written to the model, so its own "you" reads as Sylo ("the documents you wrote for the person" is "the documents Sylo wrote for you"), and a verb after the person as its subject takes "you"'s form ("when the person asks" is "when you ask").

The default mode and production show the catalogue's words exactly as before. The switch is `LoopMode.stepVoice`, which `withModeTool` gives the tool (`SyloTool.stepVoice`); `genericStep` reads it.
