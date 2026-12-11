// The people area: what another person can see or send (contacts, blocks, reports, invites, groups). Its words are their own Lingui area (lingui.config.ts
// `people`), and every screen here writes them with the macros, never as bare text: scripts/people-words.guard.test.ts fails a file that doesn't. Its screens
// so far: the invite links' (InviteLinkScreen.tsx), which says invites are coming; Settings › Privacy (PrivacyScreen) and Blocked people (BlockedScreen),
// the report sheet (ReportPersonSheet), the updated Terms' sheet (TermsSheet); and the mute list (mutes.ts), whose switches come with the screens that name a
// person.
export {};
