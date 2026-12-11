/** The helpers icon's headless states for the lab's route list (src/dev/lab/sections.tsx spreads these into ROUTES). */
export const HELPERS_ROUTES: { href: string; label: string }[] = [
  { href: "/chat?helpers=none", label: "Background tasks · nothing in the background: the icon at rest, quiet, no badge (tap it: the empty sheet)" },
  {
    href: "/chat?helpers=one",
    label: "Background tasks · one working: the ring turns, a 1 on the icon (tap it: the sheet; tap a task: what I did, tell it, Stop)",
  },
  { href: "/chat?helpers=three", label: "Background tasks · three working: a 3 on the icon" },
  { href: "/chat?helpers=ask", label: "Background tasks · one asks which dinner: a ? on the icon, the question is in the chat too" },
  { href: "/chat?helpers=done", label: "Background tasks · one finishes: its result lands in the chat and under Done in the sheet" },
  {
    href: "/chat?helpers=tasks",
    label: "Tasks · a long errand with a bar and two parts of its own, one waiting, one done (tap the hourglass, then a row: the task detail)",
  },
  {
    href: "/chat?helpers=away",
    label: "Tasks · a long errand that holds a key of its own (tap the hourglass, then the row: the card says it keeps going while you're away, with Stop)",
  },
  {
    href: "/chat?helpers=runs",
    label:
      "Tasks · two long ones: 20 steps with three that didn't work, quiet; one that failed where it ended, red, saying the week's Sparks ran out (tap the hourglass, then a row)",
  },
  { href: "/chat?helpers=three&side=1", label: "Background tasks · a side chat on screen: its own three, never the main chat's" },
  { href: "/chat?helpers=none&side=1", label: "Background tasks · a side chat with nothing working (the main chat has none either)" },
  { href: "/chat?helpers=one&side=1", label: "Background tasks · a side chat with one working" },
];
