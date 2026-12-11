// The words that name a sign-in's identifier field, read once for the box (which marks the field) and the edge (which keeps the model's typing out of it).
import { describe, expect, it } from "vitest";
import { holdsIdentifierWords, holdsSignInCue, holdsWords, namesIdentifier, signInPath, wordsOf } from "./sign-in-words.ts";

describe("wordsOf", () => {
  it("reads a text as rule 68 reads it", () => {
    expect(wordsOf("Contraseña")).toEqual(["contrasena"]);
    expect(wordsOf("userEmail")).toEqual(["user", "email"]);
    expect(wordsOf("E-mail address*")).toEqual(["e", "mail", "address"]);
    expect(wordsOf("  ")).toEqual([]);
  });
});

describe("holdsWords", () => {
  it("finds a phrase as whole words in a row and a stem inside a word, and not a phrase after a word that makes it no secret", () => {
    expect(holdsWords(["sign", "in", "name"], [["sign", "in", "name"]], [])).toBe(true);
    expect(holdsWords(["signin", "name"], [["sign", "in", "name"]], [])).toBe(false);
    expect(holdsWords(["loginname"], [], ["login"])).toBe(true);
    expect(holdsWords(["palabra", "clave"], [["clave"]], [])).toBe(false);
    expect(holdsWords(["clave"], [["clave"]], [])).toBe(true);
  });
});

describe("the identifier words", () => {
  it.each([
    "Email*",
    "Email address",
    "E-mail",
    "Phone number or email address",
    "Email address or Username",
    "Username",
    "User name",
    "User ID",
    "Login ID",
    "Log in with your email",
    "useremail",
    "Account name",
    "Email or phone number",
    "Username or account number",
    "Login ID (no spaces)",
  ])("%s is an identifier", (name) => {
    expect(holdsIdentifierWords(name)).toBe(true);
    expect(namesIdentifier(name)).toBe(true);
  });

  it.each(["Search", "Search by email", "Find a user name", "Recipient email", "Payee email", "Coupon code", "Account number", "Message", "Headphones"])(
    "%s is no identifier",
    (name) => {
      expect(holdsIdentifierWords(name)).toBe(false);
      expect(namesIdentifier(name)).toBe(false);
    },
  );

  it("takes a phone number as an account for the edge's gate only, never for the box's mark", () => {
    for (const name of ["Phone", "Mobile number", "Phone number", "Your mobile"]) {
      expect(holdsIdentifierWords(name)).toBe(false);
      expect(namesIdentifier(name)).toBe(true);
    }
    expect(namesIdentifier("Search by phone")).toBe(false);
    expect(namesIdentifier("Recipient phone")).toBe(false);
    expect(namesIdentifier("Headphones")).toBe(false);
  });
});

describe("the sign-in cue's words", () => {
  it.each([
    "Sign in or create an account",
    "Log in",
    "Login",
    "Welcome back",
    "Continue with Google",
    "Sign up for free",
    "Enter your password",
    "Anmelden",
    "Se connecter",
    "Iniciar sesión",
    "Войти",
    "ログイン",
    "登录",
    "로그인",
    "Inicia sesión",
    "Ingresar a tu cuenta",
    "Entrar",
    "Acceder",
    "Acceda a su cuenta",
    "Anmeldung",
    "Identifiez-vous",
    "Identifiez vous",
    "Вход",
    "Giriş Yap",
    "giris yap",
    "Masuk",
    "Đăng nhập",
    "Dang nhap",
    "تسجيل الدخول",
  ])("reads %s as a sign-in's", (text) => {
    expect(holdsSignInCue(text)).toBe(true);
  });

  it.each(["Invite user Email Send invite Close", "Sign out", "Log out", "Account settings", "Subscribe to our newsletter", "Share with email", ""])(
    "reads %s as no sign-in's",
    (text) => {
      expect(holdsSignInCue(text)).toBe(false);
    },
  );
});

describe("a sign-in's own path", () => {
  it("is a whole segment of the closed set, with or without an extension or a parameter, in the path or a hash route", () => {
    expect(signInPath("https://example.com/Login.aspx")).toBe(true);
    expect(signInPath("https://example.com/app#!/sign-in")).toBe(true);
    expect(signInPath("https://example.com/login.jsp;jsessionid=x")).toBe(true);
    expect(signInPath("https://example.com/people")).toBe(false);
    expect(signInPath("https://example.com/loginfo")).toBe(false);
    expect(signInPath("not an address")).toBe(false);
  });
});
