# Korean words for secret-class fields and a sign-in's identifier

- **Rules:** 68 (its table gains a Korean column, and its stems Korean ones) and 78's identifier words (amended in place; no new rule number, op,
  error code or flag, no wire change, no box minor bump; deep-gated)

Rule 68's words were English and Spanish. A Korean page whose password field has `type=password` was always secret-class by rule 67, but one whose
card number, expiry, security code or verification code field says so only in Korean (`카드번호`, `유효기간`, `보안코드`, `인증번호`) was not: an
observation wrote what the person typed there into it as any field's value (the mask still hides a card number by its checksum), a call could type
into it, and `look` had no reason to withhold a picture of it. The chat's own filter for a password typed into a message already reads `비밀번호`.

Korean writes a label's words together and joins its particles to them (`비밀번호를 입력하세요`, `카드번호입력`), so the Korean words are held as parts
of a word, as `password` already is in an id; their spaced forms (`카드 번호`) are phrases, and a run of Korean words in a row is also read as one word,
so a spaced label whose particle joins its last word (`카드 번호를 입력해 주세요`) holds the stem. Each is of its kind for rule 76: `비밀번호` and `패스워드` a
password's, `카드번호`, `보안코드` and `유효기간` a card's (number, code, expiry), `인증번호` and `인증코드` a one-time code's. Words that name no secret
stay none: an address (`주소`), a name (`이름`), a phone (`휴대폰 번호`), a postal code (`우편번호`), a search (`검색어`).

Rule 78's identifier words gain `아이디` (the "ID" most Korean sign-ins name their username field by, with an `id` or `name` such as `mb_id` that no
English word matches) and `이메일`, held as parts of a word; `받는` (a recipient's) and any word holding `검색` (a search), `수취인` or `수신자` (a
payee, a recipient) or `아이디어` ("idea", which starts as `아이디` does) rule a field out as `search` does. Without
them a fill on a Korean sign-in typed the password and left the username field empty.

The edge's reading of a card form (the press that enters a card asks for the person's approval, pillar 2) reads the same Korean words: `카드 번호`,
`유효 기간`, `보안 코드`, `신용 카드`, `체크 카드`, spaced or not, and a label holding `인증`, `이메일` or `로그인` (a sign-in's code step) is no card's.

The cloud box and the extension run the same code.
