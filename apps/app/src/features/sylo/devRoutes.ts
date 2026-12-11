/** Your Sylo's headless states for the lab's route list (src/dev/lab/sections.tsx spreads these into ROUTES). */
export const SYLO_ROUTES: { href: string; label: string }[] = [
  { href: "/today?at=9:41&autoplay=sylo", label: "Your Sylo · from Today: a tap on Sylo, the sheet over the app" },
  { href: "/sylo?section=journal&at=9:41", label: "Your Sylo · Journal: what Sylo did, day by day (new since your last look: the dot)" },
  {
    href: "/sylo?section=journal&journal=locked",
    label: "Your Sylo · Journal, refused: sealed (also offline, busy, unavailable, unsupported, empty, day-busy, more-offline, run-unknown)",
  },
  { href: "/sylo?section=achievements&state=some", label: "Your Sylo · Achievements: the book, with fourteen earned (also empty, all, new)" },
  {
    href: "/sylo?section=computer&at=9:41",
    label: "Your Sylo · Computers: a card per computer with its tasks (the sample build lists the sample errands' browsers; a signed-in build lists its own)",
  },
  {
    href: "/sylo?section=computer&computers=sample",
    label: "Your Sylo · Computers: a task that needs you, one in your hands, one working, an earlier one and a Mac asleep",
  },
  {
    href: "/sylo?section=computer&computers=stills",
    label:
      "Your Sylo · Computers: the same with the box's stills (four open tasks with a still, one of them old, one without; the earlier one has its last frame)",
  },
  { href: "/chat?routine=first", label: "Chat · a routine card, the first one: who holds its keys, Sign and Not now" },
  {
    href: "/chat?routine=refused",
    label: "Chat · a routine card your Sylo refuses (also again, change, zone, two, fails, slow, expires, withdrawn, stale, unavailable)",
  },
  { href: "/chat?routine=changed", label: "Chat · a routine card your Sylo sends again changed: none of its words, Not now alone" },
  { href: "/sylo?section=customize", label: "Your Sylo · Customize: the look to choose" },
  { href: "/sylo/name", label: "Name · the pencil’s page: the plate, the suggestions, Call it …" },
  { href: "/chat?state=ways", label: "Chat · “I prefer window seats …”: into Your ways, with the receipt (Undo · View)" },
  { href: "/chat?autoplay=ways", label: "Chat → Your Sylo · say a preference, then find it in Your ways" },
  { href: "/chat?state=remember", label: "Chat · “Remember that …”: kept in Mepedia, with the receipt (Undo · View)" },
  { href: "/chat?state=remember-quiet", label: "Chat · “Remember that …” with “Say when it remembers” off: kept, no receipt" },
  { href: "/chat?state=remember-off", label: "Chat · “Remember that …” with remembering off: nothing kept" },
  { href: "/chat?state=remember-leave", label: "Chat · “Remember that …” about a left-out topic (“my health”): nothing kept" },
  { href: "/chat?autoplay=remember", label: "Chat → Mepedia · say it, then find it under Recently learned" },
  // the web's shell (open at a desktop width; the narrow web keeps the bar, the pill and the sheet)
  { href: "/today?at=9:41", label: "Web · the sidebar (icons, the brand line, ≡), the page frame" },
  { href: "/today?at=9:41&sylo=journal", label: "Web · Your Sylo as the right sidebar, beside Today (two columns in the frame)" },
  { href: "/things?at=9:41&sylo=customize", label: "Web · Your Sylo beside Things: Customize" },
  { href: "/chat?sylo=achievements", label: "Web · Your Sylo beside Chat: Achievements" },
  { href: "/things?at=9:41&accessory=working", label: "Web · the live status beside the page (Working; also needs, news, undo, sealed; nothing while idle)" },
  { href: "/today?at=9:41&menu=1", label: "Web · the sidebar’s ≡ menu (Keyboard shortcuts, Report an issue, Settings)" },
  { href: "/today?at=9:41&shortcuts=1", label: "Web · the Keyboard shortcuts dialog (⌘/)" },
];
