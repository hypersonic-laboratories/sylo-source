// The people area: what another person can see or send (contacts, blocks, reports, invites, groups). Its words are their own Lingui area (lingui.config.ts
// `people`), and every screen here writes them with the macros, never as bare text: scripts/people-words.guard.test.ts fails a file that doesn't. Its screens
// so far: the invite links' (InviteLinkScreen.tsx), which says invites are coming; Settings › Privacy (PrivacyScreen), Sharing with Stop all sharing (SharingScreen) and Blocked people (BlockedScreen),
// the report sheet (ReportPersonSheet), the updated Terms' sheet (TermsSheet); Settings › People (PeopleRow, PeopleScreen), a contact's page
// (ContactScreen) and My card (MyCardScreen); the Mepedia links (page-link.ts, PageLinkParts, PageContactChip on a person page); and the mute list (mutes.ts), whose switches come with the screens that name a
// person.
export {};
