# A lone email field is a sign-in's only where the page says sign-in

- **PR:** #2988
- **Rules:** 78 (amended in place; no new rule number, op, error code or flag, no wire change, no box minor bump; browser-box 1.88; deep-gated)

The box marked any lone email field `fills-username`, whatever the page was. An invite dialog's email (one field, "Send invite", "Close"), a newsletter's, a
waitlist's or a share's passed every test of rule 78, so the edge refused the model's typing there (`type_refused` why `mark`) and read the whole page as
a sign-in. The rig's case 32 (inviting a user) failed 0 of 2 for it.

- A username step with no password field to show counts only with a **sign-in cue**, decided in `stepOf` and nowhere else, so the mark and the offer
  (`fill_offer`, including `step: "identifier"`) cannot differ. A field without one is `wrong_kind`.
- The cue is any of: the field's own `autocomplete` holding `username` or `webauthn` (`email` alone is not one); its frame's or the page's address a
  sign-in page (a person-only page, or a sign-in path segment, one list for the box and the edge); a password input of any visibility in its scope
  (Google and Zapier keep a hidden one on the identifier page); the field in a shadow root, open or closed (a page's text does not give a widget's
  words, so it is not told apart); sign-in words in its scope's text (`sign in`, `log in`, `sign up`, `create an account`, `continue with`, `password`,
  `passkey` and the forms of Spanish, Portuguese, German, French, Russian, Turkish, Indonesian, Malay, Vietnamese, Arabic, Japanese, Chinese and Korean;
  never `sign out`, `invite` or `email`).
- The scope is the field's nearest dialog (`<dialog>`, `role` `dialog` or `alertdialog`, `aria-modal`), else its document. Its text is read by a fixed
  script in the box's own world (the scope's text and the text of the open shadow roots under it, the value of its submit and plain buttons, the
  `aria-label` of its buttons and links, a dialog's label, a document's title; never a field's value), and only decided on after the cheap cues.
- Every doubt keeps the mark: a script that fails or returns nothing, a frame the box cannot read, a scope over 20000 characters.
- Accepted limit: the words `sign up`, `register`, `create an account` and `password` are sign-in words, so a newsletter or waitlist field on a page that
  says one of them stays marked. A doubt keeps the mark.
- A form that shows one password field, password and code marks (rule 76), code groups and the edge's typing gate are unchanged. The edge only imports
  the sign-in path list the box now shares (`signInPath` moved to the protocol package).

The cloud box and the extension run the same code; nothing changes on the wire.
