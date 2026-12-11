# A code is masked as a sign-in code unless it is plainly a locker's or a parcel's

- **PR:** #3068
- **Rules:** 13 amended in place (its one-time code clause); no new rule number, op or code; no client protocol minor; deep-gated

Rule 13 masked a run of 4 to 8 digits within three words of "code" wherever it stood, so the code of a locker, a pickup, a gate or a booking in an email never reached the person's Sylo.
The clause now reads in two parts, both applied to a text as the host reads it.

- A run of 4 to 8 digits within three words of a credential word is always masked: "PIN", "passcode", "OTP", "verification" (and verificación, verificacion, vérification, verifizierung, verifica, verificação, verificatie), "bestätigungscode", "verificatiecode", "inlogcode", "TAN", "senha" and "clave".
- A run within three words of a plain code word ("code", "codes", "código", "codigo", "codice") is masked too ("Your Uber code is 4829", "482913 is your Instagram code", "Tu código es 482913"), except when a harmless word stands right before the code word (locker, pickup or pick up, order, booking, gate, door, parcel, package, collection, reservation, and the same in the languages above) and no sign-in signal stands within twelve words of the run in the same text. The signals are: verify, verified, sign in, login, log in, logon, password, one-time, OTP, 2FA, MFA, two-factor, two-step, authentication, authenticator, auth, security, expire, expires, expiring, expiry, valid, minutes, share, account, confirm, identity, reset, device, approve, approval, payment, purchase, transaction, authorize, authorise, and the same words in the languages above (iniciar sesión, contraseña, anmelden, passwort, connexion, mot de passe, accesso, inloggen, wachtwoord, entrar). A host may widen either list and never narrow the signals.
- On a sign-in page nothing is let off: a page that shows a password field or a field the device fills in with a password or a code (in any frame), or is another company's sign-in or consent page (the commands spec, rule 85). A text whose page is not known is masked as on a sign-in page.

So "Your LK7P6K locker code is 4471. Keep this email." is shown whole, while "G-482913 is your Google verification code", "Your Uber code is 4829" and "Your locker code is 4471, valid for 10 minutes" are masked.
Card numbers, private keys and secret-like strings are unchanged, and `keep` takes what rule 13 does not mask (a locker code may be kept; a sign-in code still may not).
Masking more is always allowed: a host that still masks every digit run beside any code word conforms.
