import { describe, expect, it } from "vitest";
import {
  cardPart,
  factsOf,
  holdsSecretWords,
  isCardNumberField,
  isIdentifierField,
  isOneTimeCodeField,
  isSecretField,
  SECRET_AUTOCOMPLETE,
  SecretFields,
  secretKind,
  wordsOf,
} from "./secret.ts";

describe("isSecretField", () => {
  it("takes every autocomplete name of a card, a code or a password, among the grammar's other tokens", () => {
    for (const token of SECRET_AUTOCOMPLETE) {
      expect(isSecretField({ autocomplete: token }), token).toBe(true);
      expect(isSecretField({ autocomplete: `section-pay billing ${token.toUpperCase()}` }), token).toBe(true);
    }
    expect(isSecretField({ autocomplete: "shipping cc-number" })).toBe(true);
    expect(isSecretField({ autocomplete: "username current-password webauthn" })).toBe(true);
    expect(isSecretField({ autocomplete: "\tsection-a\none-time-code " })).toBe(true);
    for (const token of ["username", "email", "cc-name", "cc-type", "postal-code", "tel", "off", "on", "", "cc-numbers", "password"]) {
      expect(isSecretField({ autocomplete: token }), token).toBe(false);
    }
  });

  it("takes a password field, whatever its words", () => {
    expect(isSecretField({ type: "password" })).toBe(true);
    expect(isSecretField({ type: " PassWord ", label: "Your phrase" })).toBe(true);
    expect(isSecretField({ type: "text", label: "Full name" })).toBe(false);
  });

  it("reads the word list in a field's accessible name, its id and its name", () => {
    expect(isSecretField({ label: "Card number" })).toBe(true);
    expect(isSecretField({ id: "cardNumber" })).toBe(true);
    expect(isSecretField({ name: "cc_csc" })).toBe(true);
    expect(isSecretField({ label: "Email", id: "email", name: "email" })).toBe(false);
  });
});

describe("the word list", () => {
  const secret = [
    // English: passwords, PINs, card numbers, card codes, expiries and one-time codes, as labels and as ids.
    "Password",
    "Confirm your password",
    "newPassword",
    "j_password",
    "userpasswd",
    "pwd",
    "Passcode",
    "PIN",
    "Card PIN",
    "Card number",
    "Credit or debit card number",
    "cardnumber",
    "cardnumber2",
    "creditCardNumber",
    "txtCardNo",
    "ccNum",
    "cc-number",
    "CVC",
    "CVV2",
    "cc-csc",
    "Security code",
    "Card verification value",
    "Expiry date",
    "Expiration (MM/YY)",
    "Credit or debit card expiration date",
    "MM / YY",
    "MM/YYYY",
    // A day before the month and year leaves a card's own words secret.
    "Expiry date (DD/MM/YYYY)",
    "Valid thru dd/mm/yy",
    "exp-month",
    "ccExpYear",
    "Valid thru",
    "One-time code",
    "OneTimePassword",
    "otpCode",
    "2FA code",
    "Verification code",
    "SMS code",
    "Authenticator code",
    "Access code",
    // Spanish.
    "Contraseña",
    "Repite la contraseña",
    "Clave",
    "Clave de acceso",
    "NIP",
    "Número de tarjeta",
    "Numero de la tarjeta",
    "No. de tarjeta",
    "Tarjeta de crédito",
    "Código de seguridad",
    "Fecha de vencimiento",
    "Fecha de caducidad",
    "Expiración",
    "MM/AA",
    "Código de verificación",
    "Código SMS",
    "Código de un solo uso",
    "Clave dinámica",
    "Token",
  ];
  const plain = [
    "Search",
    "Search the shop",
    "Promo code",
    "Discount code",
    "Coupon code",
    "Gift card",
    "Postal code",
    "ZIP code",
    "Country code",
    "Email",
    "Username",
    "Full name",
    "Card holder",
    "Name on card",
    "Phone number",
    "Opinion",
    "Pinterest",
    "Spinner",
    "Address line 2",
    "Expected delivery",
    "Buscar",
    "Código postal",
    "Código promocional",
    "Código de descuento",
    "Palabra clave",
    "Palabras clave",
    "Nombre en la tarjeta",
    "Correo electrónico",
    "Teléfono",
    "Dirección",
    // A date's month and year after its day are no card's expiry: a flight's day, a birth date.
    "DD/MM/YYYY",
    "dd/mm/yy",
    "Departure (DD/MM/YYYY)",
    "Date of birth (dd.mm.yyyy)",
    "Fecha de nacimiento (DD/MM/AAAA)",
    "dd/mm/aa",
  ];

  it("takes each word in English and Spanish", () => {
    for (const text of secret) {
      expect(holdsSecretWords(text), text).toBe(true);
    }
  });

  it("leaves a search box, a promo code and an address alone", () => {
    for (const text of plain) {
      expect(holdsSecretWords(text), text).toBe(false);
    }
  });

  it("reads a text as words: marks gone, case and digits split apart, in lowercase", () => {
    expect(wordsOf("Contraseña")).toEqual(["contrasena"]);
    expect(wordsOf("ccNumber")).toEqual(["cc", "number"]);
    expect(wordsOf("OTPCode")).toEqual(["otp", "code"]);
    expect(wordsOf("CVV2 / MM-YY")).toEqual(["cvv", "2", "mm", "yy"]);
    expect(wordsOf("  ")).toEqual([]);
  });
});

describe("factsOf", () => {
  it("takes the type, autocomplete, id and name from a description's attributes, whatever their case", () => {
    const attributes = ["ID", "pw", "Type", "password", "class", "field", "name", "password", "autocomplete", "current-password", "aria-label", "x"];
    expect(factsOf(attributes, "Password")).toEqual({ id: "pw", type: "password", name: "password", autocomplete: "current-password", label: "Password" });
    expect(factsOf(["value"], "")).toEqual({ label: "" });
  });
});

describe("SecretFields", () => {
  it("remembers a field by its key", () => {
    const fields = new SecretFields();
    fields.remember("t|f|l1|7");
    expect(fields.has("t|f|l1|7")).toBe(true);
    expect(fields.has("t|f|l2|7")).toBe(false);
  });

  it("remembers a password field as a password's, and as secret-class", () => {
    const fields = new SecretFields();
    fields.rememberPassword("t|f|l1|8");
    fields.remember("t|f|l1|9");
    expect([fields.has("t|f|l1|8"), fields.wasPassword("t|f|l1|8"), fields.wasPassword("t|f|l1|9")]).toEqual([true, true, false]);
  });
});

describe("SecretFields.keysIn", () => {
  it("lists a tab's secret-class fields in documents the tab has now, and none of another tab or of a document that has gone", () => {
    const fields = new SecretFields();
    fields.remember("T1|F1|L1|7");
    fields.rememberPassword("T2|F9|L4|2");
    expect(fields.keysIn("T1", new Map([["F1", "L1"]]))).toEqual(["T1|F1|L1|7"]);
    // The document changed (a new loader), the frame is gone, or the tab is another: nothing of the field is on the page.
    expect(fields.keysIn("T1", new Map([["F1", "L2"]]))).toEqual([]);
    expect(fields.keysIn("T1", new Map([["F2", "L1"]]))).toEqual([]);
    expect(fields.keysIn("T1", new Map())).toEqual([]);
    expect(fields.keysIn("T3", new Map([["F1", "L1"]]))).toEqual([]);
    expect(
      fields.keysIn(
        "T2",
        new Map([
          ["F1", "L1"],
          ["F9", "L4"],
        ]),
      ),
    ).toEqual(["T2|F9|L4|2"]);
  });
});

describe("secretKind", () => {
  it("is a password's for a password type seen in the document or now, or a password's autocomplete, whatever its words", () => {
    expect(secretKind({ type: "text", label: "Your phrase" }, true)).toBe("password");
    expect(secretKind({ type: "password", autocomplete: "one-time-code" }, false)).toBe("password");
    expect(secretKind({ autocomplete: "section-a new-password" }, false)).toBe("password");
    expect(secretKind({ autocomplete: "current-password", label: "Card number" }, false)).toBe("password");
  });

  it("is a code's for a one-time code's autocomplete, and a card's for any cc- token", () => {
    expect(secretKind({ autocomplete: "one-time-code", label: "Password" }, false)).toBe("code");
    for (const token of ["cc-number", "cc-csc", "cc-exp", "cc-exp-month", "cc-exp-year"]) {
      expect(secretKind({ autocomplete: `billing ${token}`, label: "Code" }, false), token).toBe("card");
    }
  });

  it("goes by the words in its name, its id or its name attribute, a password's first, then a PIN's or a code's, then a card's", () => {
    expect(secretKind({ label: "Contraseña" }, false)).toBe("password");
    expect(secretKind({ id: "userPasswd" }, false)).toBe("password");
    expect(secretKind({ label: "PIN" }, false)).toBe("code");
    expect(secretKind({ name: "otp_input" }, false)).toBe("code");
    expect(secretKind({ label: "Código de verificación" }, false)).toBe("code");
    expect(secretKind({ label: "Password or PIN" }, false)).toBe("password");
    expect(secretKind({ label: "CVV2" }, false)).toBe("card");
    expect(secretKind({ id: "cardnumber" }, false)).toBe("card");
    expect(secretKind({ label: "Valid thru" }, false)).toBe("card");
    expect(secretKind({ label: "Email", id: "email" }, false)).toBeUndefined();
    expect(secretKind({ label: "Palabra clave" }, false)).toBeUndefined();
  });
});

describe("a sign-in's identifier field (rule 78)", () => {
  it("is a field of the type email, whatever else it says", () => {
    expect(isIdentifierField({ type: "email" })).toBe(true);
    expect(isIdentifierField({ type: "email", label: "Your details" })).toBe(true);
  });

  it("is a text field by an identifier's words in its name, its id or its accessible name", () => {
    expect(isIdentifierField({ type: "text", name: "login_email" })).toBe(true);
    expect(isIdentifierField({ type: "text", label: "Email or username" })).toBe(true);
    expect(isIdentifierField({ id: "user_id" })).toBe(true);
    expect(isIdentifierField({ id: "userName" })).toBe(true);
    expect(isIdentifierField({ type: "tel", label: "Sign-in name" })).toBe(true);
    expect(isIdentifierField({ type: "text", label: "E-mail address" })).toBe(true);
    expect(isIdentifierField({ type: "text", label: "Account name" })).toBe(true);
    expect(isIdentifierField({ type: "text", id: "account_email" })).toBe(true);
    expect(isIdentifierField({ type: "text", label: "Email or phone number", id: "identifier", name: "identifier" })).toBe(true);
    expect(isIdentifierField({ type: "text", label: "Username or account number" })).toBe(true);
    expect(isIdentifierField({ type: "text", label: "Login ID (no spaces)" })).toBe(true);
    expect(isIdentifierField({ type: "text", label: "Usuario o correo", autocomplete: "username" })).toBe(true);
  });

  it("is no search box, no field of a name that says nothing, and no field of another type", () => {
    expect(isIdentifierField({ type: "text", label: "Search" })).toBe(false);
    expect(isIdentifierField({ type: "text", label: "Search by email" })).toBe(false);
    expect(isIdentifierField({ type: "text", label: "Promo code", id: "promo" })).toBe(false);
    expect(isIdentifierField({ type: "checkbox", label: "Email me updates" })).toBe(false);
    expect(isIdentifierField({ type: "number", name: "account" })).toBe(false);
    for (const label of [
      "Account number",
      "Recipient account number",
      "Account no.",
      "Gift card account",
      "Account",
      "Account holder",
      "Recipient account name",
      "IBAN",
      "Routing number",
      "Recipient email",
      "Payee username",
    ]) {
      expect(isIdentifierField({ type: "text", label }), label).toBe(false);
    }
    expect(isIdentifierField({ type: "text", name: "account_number", id: "acct" })).toBe(false);
  });

  it("is never a secret-class field, whatever it is called", () => {
    expect(isIdentifierField({ type: "password", name: "username" })).toBe(false);
    expect(isIdentifierField({ type: "password", autocomplete: "username" })).toBe(false);
    expect(isIdentifierField({ type: "text", label: "Email password" })).toBe(false);
    expect(isIdentifierField({ type: "email", autocomplete: "one-time-code" })).toBe(false);
    expect(isIdentifierField({ type: "text", name: "login_otp", label: "One-time code" })).toBe(false);
    expect(isIdentifierField({ type: "text", name: "account_number", label: "Card number" })).toBe(false);
  });
});

describe("a one-time code's field", () => {
  it("is a one-time code's field by its autocomplete or its words, and no other secret-class field", () => {
    expect(isOneTimeCodeField({ autocomplete: "one-time-code" }, false)).toBe(true);
    expect(isOneTimeCodeField({ autocomplete: "section-a one-time-code", label: "Code" }, false)).toBe(true);
    expect(isOneTimeCodeField({ label: "Verification code" }, false)).toBe(true);
    expect(isOneTimeCodeField({ id: "otp" }, false)).toBe(true);
    expect(isOneTimeCodeField({ name: "sms_code" }, false)).toBe(true);
    expect(isOneTimeCodeField({ label: "2FA" }, false)).toBe(true);
  });

  it("is none for a password, a card, a PIN, a token or an access code, whatever else the field says", () => {
    expect(isOneTimeCodeField({ type: "password", autocomplete: "one-time-code" }, false)).toBe(false);
    expect(isOneTimeCodeField({ autocomplete: "one-time-code" }, true)).toBe(false);
    expect(isOneTimeCodeField({ autocomplete: "one-time-code new-password" }, false)).toBe(false);
    expect(isOneTimeCodeField({ autocomplete: "one-time-code cc-csc" }, false)).toBe(false);
    expect(isOneTimeCodeField({ autocomplete: "one-time-code", label: "Card verification code" }, false)).toBe(false);
    expect(isOneTimeCodeField({ autocomplete: "one-time-code", label: "Password" }, false)).toBe(false);
    expect(isOneTimeCodeField({ label: "Card number" }, false)).toBe(false);
    expect(isOneTimeCodeField({ label: "Security code" }, false)).toBe(false);
    expect(isOneTimeCodeField({ label: "PIN" }, false)).toBe(false);
    expect(isOneTimeCodeField({ label: "API token" }, false)).toBe(false);
    expect(isOneTimeCodeField({ label: "Access code" }, false)).toBe(false);
    expect(isOneTimeCodeField({ label: "Email" }, false)).toBe(false);
  });
});

describe("the kinds of secret-class field kept", () => {
  it("shuts a field that was a password or is found to be another secret-class field, and a code group only when every known field of it is a code's", () => {
    const fields = new SecretFields();
    fields.rememberCode("a");
    expect(fields.has("a") && !fields.isHard("a")).toBe(true);
    fields.rememberPassword("a");
    expect(fields.isHard("a")).toBe(true);
    fields.rememberCode("a");
    expect(fields.isHard("a")).toBe(true);
    fields.rememberCode("b");
    fields.rememberHard("b");
    expect(fields.isHard("b")).toBe(true);
    fields.rememberCode("c");
    fields.rememberGroup(["c", "d", "e"]);
    expect(["c", "d", "e"].map((key) => fields.isHard(key))).toEqual([false, false, false]);
    fields.remember("f");
    fields.rememberGroup(["f", "g"]);
    expect(["f", "g"].map((key) => fields.isHard(key))).toEqual([true, true]);
    expect(fields.isHard("unknown")).toBe(false);
  });
});

describe("a Korean page's fields", () => {
  it("are secret-class by their words, a particle joined or the words spaced, and each is of its kind", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["비밀번호", "password"],
      // biome-ignore lint/security/noSecrets: Korean words for a field's label, not a secret.
      ["비밀번호를 입력하세요", "password"],
      ["비밀 번호", "password"],
      ["패스워드", "password"],
      // biome-ignore lint/security/noSecrets: Korean words for a field's label, not a secret.
      ["카드번호", "card"],
      ["카드 번호 입력", "card"],
      // biome-ignore lint/security/noSecrets: Korean words for a field's label, not a secret.
      ["유효기간(MM/YY)", "card"],
      ["보안코드", "card"],
      ["인증번호 6자리", "code"],
      ["인증 코드", "code"],
      ["카드 번호를 입력해 주세요", "card"],
      // biome-ignore lint/security/noSecrets: Korean words for a field's label, not a secret.
      ["인증 번호를 입력하세요", "code"],
      ["비밀 번호를", "password"],
    ];
    for (const [label, kind] of cases) {
      expect(isSecretField({ type: "text", label }), label).toBe(true);
      expect(secretKind({ type: "text", label }, false), label).toBe(kind);
    }
  });

  it("takes a code typed with `code` only in a verification code's field, and places each card part", () => {
    // biome-ignore lint/security/noSecrets: Korean words for a field's label, not a secret.
    expect(isOneTimeCodeField({ type: "text", label: "인증번호를 입력하세요" }, false)).toBe(true);
    expect(isOneTimeCodeField({ type: "text", label: "카드 비밀번호 앞 2자리" }, false)).toBe(false);
    // biome-ignore lint/security/noSecrets: Korean words for a field's label, not a secret.
    expect(isCardNumberField({ type: "tel", label: "카드번호" }, false)).toBe(true);
    expect(isCardNumberField({ type: "tel", label: "보안코드" }, false)).toBe(false);
    // biome-ignore lint/security/noSecrets: Korean words for a field's label, not a secret.
    expect(cardPart({ type: "tel", label: "카드번호" }, false)).toBe("number");
    expect(cardPart({ type: "tel", label: "유효기간" }, false)).toBe("exp");
    expect(cardPart({ type: "tel", label: "보안코드 3자리" }, false)).toBe("code");
  });

  it("are no secret for an address, a name, a phone or a search", () => {
    for (const label of ["주소", "이름", "휴대폰 번호", "검색어 입력", "배송 메모", "우편번호"]) {
      expect(isSecretField({ type: "text", label }), label).toBe(false);
    }
  });

  it("are a sign-in's identifier by the words for an ID or an email, and never a search", () => {
    // biome-ignore lint/security/noSecrets: Korean words for a field's label, not a secret.
    for (const label of ["아이디", "아이디를 입력하세요", "이메일", "이메일 주소"]) {
      expect(isIdentifierField({ type: "text", label }), label).toBe(true);
    }
    // biome-ignore lint/security/noSecrets: Korean words for a field's label, not a secret.
    for (const label of ["검색", "검색어를 입력하세요", "아이디 검색", "아이디어", "아이디어를 적어 주세요", "수신자 이메일", "받는 분 이메일", "비밀번호"]) {
      expect(isIdentifierField({ type: "text", label }), label).toBe(false);
    }
  });
});
