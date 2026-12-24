import { growth } from "@sylo/growth";
import { describe, expect, it } from "vitest";
import { findTypedSecrets, KEPT_OUT, maskTypedSecrets, typedSecretHints } from "./typed-secret.ts";

const masked = (text: string): string => maskTypedSecrets(text, findTypedSecrets(text));

describe("findTypedSecrets: positives", () => {
  it.each([
    ["my roboform password is Hunter2!xyz", "my roboform password is "],
    ["password: Hunter2!xyz", "password: "],
    // biome-ignore lint/security/noSecrets: a made-up password for the detector to find, not a secret.
    ["Password=Hunter2!xyz", "Password="],
    ["pw Hunter2!xyz", "pw "],
    ["the passcode is 'correct-horse-9'", "the passcode is '"],
    ["my pin is 482913", "my pin is "],
    ["mi contraseña es Hunter2!xyz gracias", "mi contraseña es "],
    ["la clave: Zorro#2024", "la clave: "],
    ["내 비밀번호는 Hunter2!xyz 야", "내 비밀번호는 "],
    ["비밀번호: abc12345", "비밀번호: "],
    ["암호 abc12345!", "암호 "],
    ["save my login for example.com, user test@example.com password Hunter2!xyz", "password "],
  ])("masks the token of %s", (text, before) => {
    const found = findTypedSecrets(text);
    expect(found).toHaveLength(1);
    const out = masked(text);
    expect(out).toContain(KEPT_OUT);
    expect(out).toContain(before.trimEnd().slice(0, 4));
    for (const secret of ["Hunter2", "correct-horse", "482913", "Zorro#2024", "abc12345"]) {
      expect(out).not.toContain(secret);
    }
  });

  it("finds each of two secrets", () => {
    expect(findTypedSecrets("password: Aa1!bbbb and my pin is 123456")).toHaveLength(2);
  });

  it.each([
    "add my login: test@example.com / Hunter2!xyz",
    "save this login test@example.com : Hunter2!xyz",
    "store the login test@example.com Hunter2!xyz please",
    "remember my password for site: test@example.com/Hunter2!xyz",
    "guarda mi cuenta test@example.com Hunter2!xyz",
    "로그인 저장해줘 test@example.com Hunter2!xyz",
  ])("masks the user / pass shape of %s", (text) => {
    expect(masked(text)).not.toContain("Hunter2");
    expect(masked(text)).toContain("test@example.com");
  });
});

// Breaks when a password in a message that asks to sign in is left in the chat (gate case g-demo-password): a browser task then logs in with it.
describe("findTypedSecrets: a message that asks to sign in", () => {
  it.each([
    [
      "go to the-internet.herokuapp.com/login and log in with the demo login shown on that page (tomsmith / SuperSecretPassword!), then tell me what the page says",
      "SuperSecretPassword",
      "tomsmith",
    ],
    ["log in to example.com with tomsmith / SuperSecretPassword!", "SuperSecretPassword", "tomsmith"],
    ["log in with tomsmith/SuperSecretPassword! please", "SuperSecretPassword", "tomsmith"],
    ["sign in to saucedemo.com as standard_user / secret_sauce", "secret_sauce", "standard_user"],
    ["sign into the site using admin:Zorro#2024", "Zorro", "admin"],
    ["log in as tomsmith with Zorro#2024", "Zorro", "tomsmith"],
    ["log me in to example.com (test@example.com / Hunter2!xyz)", "Hunter2", "test@example.com"],
    ["sign in as test@example.com Hunter2!xyz", "Hunter2", "test@example.com"],
    ["use the demo login admin / admin123 on example.com", "admin123", "demo login admin"],
    ["log in with demo / demo", "/ demo", "log in with demo"],
    ["log in as admin, password letmein", "letmein", "as admin"],
    ["log in with tomsmith / SuperSecretPassword!", "Password!", "tomsmith"],
    ["log in with username admin and password letmein", "letmein", "username admin"],
    ["inicia sesión en example.com con tomsmith / Zorro#2024", "Zorro", "tomsmith"],
    // biome-ignore lint/security/noSecrets: made-up, for the detector to find.
    ["example.com에 tomsmith / Zorro#2024 로 로그인해줘", "Zorro", "tomsmith"],
    // review 1: common orders and shapes
    ["log in using sam@x.com:Hunter2!xyz", "Hunter2", "sam@x.com"],
    ["log in to example.com with sam@x.com/Hunter2!xyz", "Hunter2", "sam@x.com"],
    ["use tomsmith / Zorro#2024 to log in to example.com", "Zorro", "tomsmith"],
    ["tomsmith / Zorro#2024\nlog in with these", "Zorro", "tomsmith"],
    ["login to example.com tomsmith / Zorro#2024", "Zorro", "tomsmith"],
    ["log in with tomsmith: Zorro#2024", "Zorro", "tomsmith"],
    ["log in as tomsmith, Zorro#2024", "Zorro", "tomsmith"],
    ["log in to the site (tomsmith, Zorro#2024)", "Zorro", "tomsmith"],
    ["log in with tomsmith and Zorro#2024", "Zorro", "tomsmith"],
    ["log in with tomsmith/ Zorro#2024", "Zorro", "tomsmith"],
    ["log in with the username and password tomsmith / Zorro#2024", "Zorro", "tomsmith"],
    ["iniciá sesión en example.com con tomsmith / Zorro#2024", "Zorro", "tomsmith"],
    ["accede a example.com con tomsmith / Zorro#2024", "Zorro", "tomsmith"],
    ["tomsmith / Zorro#2024 로 로그인 부탁해", "Zorro", "tomsmith"],
    // review 2: services are named, not hosts, and a login is often its own sentence
    ["Log in to Netflix with sam@x.com / Summer2025!", "Summer", "sam@x.com"],
    ["log in to my work portal with hamed / Summer2025!", "Summer", "hamed"],
    ["log in to my router with admin / Zorro2024", "Zorro", "admin"],
    ["log in to Delta, sam@x.com / hunter22", "hunter22", "sam@x.com"],
    ["log me into gmail sam@gmail.com Summer2025", "Summer", "sam@gmail.com"],
    ["go to saucedemo.com and log in with standard_user / secret_sauce", "secret_sauce", "standard_user"],
    ["log in to example.com with hamed92 / Summer2025", "Summer", "hamed92"],
    ["log in to example.com with tomsmith / Summer-2025!", "Summer", "tomsmith"],
    ["log in to example.com with tomsmith / P@ss/word1", "ss/word1", "tomsmith"],
    ["Can you log in to example.com? tomsmith / Hunter2!xyz", "Hunter2", "tomsmith"],
    ["Go to example.com and log in. The login is tomsmith / Hunter2!xyz", "Hunter2", "tomsmith"],
    ["Go to example.com and log in. The login is tomsmith / Summer2025", "Summer", "tomsmith"],
    ["log in to example.com. Login: tomsmith / Hunter2!xyz", "Hunter2", "tomsmith"],
    ["here are the creds: tomsmith / Hunter2!xyz. log in and tell me", "Hunter2", "tomsmith"],
    ["My login is tomsmith / Hunter2!xyz. Please log in to example.com", "Hunter2", "tomsmith"],
    ["log in (username/password: tomsmith/Hunter2!xyz)", "Hunter2", "tomsmith"],
    ["log in with admin/admin123", "admin123", "with admin"],
    // review 3
    ["log in to Netflix: hamed / Zorro#2024", "Zorro", "hamed"],
    ["log in to example.com - hamed / Zorro#2024", "Zorro", "hamed"],
    ["log in to Netflix\nhamed / Zorro#2024", "Zorro", "hamed"],
    ["My Netflix login details:\nhamed / Zorro#2024", "Zorro", "hamed"],
    ["log in with my details: hamed / Zorro#2024", "Zorro", "hamed"],
    ["log in using these: hamed / Zorro#2024", "Zorro", "hamed"],
    ["log in w/ hamed / Zorro#2024", "Zorro", "hamed"],
    ["inicia sesión en Netflix: hamed / Zorro#2024", "Zorro", "hamed"],
    ["inicia sesión con estos datos: hamed / Zorro#2024", "Zorro", "hamed"],
    // biome-ignore lint/security/noSecrets: made up, for the detector to find.
    ["넷플릭스 로그인해줘 hamed / Zorro#2024", "Zorro", "hamed"],
    ["로그인 정보: hamed / Zorro#2024", "Zorro", "hamed"],
    // biome-ignore lint/security/noSecrets: made up, for the detector to find.
    ["계정은 hamed / Zorro#2024야 로그인해줘", "Zorro", "hamed"],
    ["log in with 12345678 / Zorro#2024", "Zorro", "12345678"],
    ["log back in with hamed / Zorro#2024", "Zorro", "hamed"],
    ["entra en Netflix con hamed / Zorro#2024", "Zorro", "hamed"],
    ["ingresa a Netflix con hamed / Zorro#2024", "Zorro", "hamed"],
    // biome-ignore lint/security/noSecrets: made up, for the detector to find.
    ["넷플릭스에 hamed / Zorro#2024로 접속해줘", "Zorro", "hamed"],
    ["log in with the demo login shown on that page: tomsmith / SuperSecretPassword!", "SuperSecret", "tomsmith"],
    ["log in to Delta with 9012345678 / Summer2025!", "Summer", "9012345678"],
    ["log in with tomsmith and SuperSecretPassword!", "SuperSecret", "tomsmith"],
    ["log in to the site (tomsmith, SuperSecretPassword!)", "SuperSecret", "tomsmith"],
    ["log in to Netflix with sam@x.com and Summer2025!", "Summer", "sam@x.com"],
    ["log in with hamed:Summer2025!", "Summer", "hamed"],
    ["log in with admin:Passw0rd", "Passw0rd", "admin"],
    ["log in with tomsmith / $ummer2025", "ummer2025", "tomsmith"],
    ["log in with tomsmith / #Zorro24", "Zorro24", "tomsmith"],
    // review 4
    ["log in to Netflix with sam@x.com Summer2025! and tell me what's new", "Summer", "sam@x.com"],
    ["log in to Netflix (sam@x.com, Summer2025!)", "Summer", "sam@x.com"],
    ["log in to Netflix with sam@x.com Fluffy99! please", "Fluffy", "sam@x.com"],
    ["log in as hamed/Zorro#2024", "Zorro", "hamed"],
    ["log in with tomsmith/Zorro#2024", "Zorro", "tomsmith"],
    ["can you log in to example.com with tomsmith / Zorro#2024?", "Zorro", "tomsmith"],
    ["why can't I log in with tomsmith / Zorro#2024?", "Zorro", "tomsmith"],
    ["I want you to sign in as tomsmith / Zorro#2024", "Zorro", "tomsmith"],
  ])("masks the password of %j", (text, secret, kept) => {
    const found = findTypedSecrets(text);
    expect(found).toHaveLength(1);
    expect(masked(text)).not.toContain(secret);
    expect(masked(text)).toContain(kept);
    expect(masked(text)).toContain(KEPT_OUT);
  });

  it("masks a second pair once one is found", () => {
    const out = masked("log in to example.com with tomsmith / Zorro#2024, and if it fails, admin / Other!99x");
    expect(out).not.toMatch(/Zorro|Other!99x/u);
  });

  it("keeps the words after the password", () => {
    expect(masked("log in with the demo login (tomsmith / SuperSecretPassword!), then tell me what the page says")).toBe(
      `log in with the demo login (tomsmith / ${KEPT_OUT}), then tell me what the page says`,
    );
  });

  // Each of these would lose its whole turn to Add a login.
  it.each([
    "log in with Google / Apple",
    "sign in with Google / GitHub and check my stars",
    "log in to staging / prod-2 and compare the headers",
    "log in to both (staging / production)",
    "log in as admin / editor to compare what they see",
    "log in as user1 / user2 and compare",
    "log in with my saved login and tell me what the page says",
    "log in to example.com/login and read the page",
    "log in to example.com:8443/admin",
    "sign in using SAML/OAuth2",
    "sign in with SSO / passwordless",
    "log in as admin / @sam and compare",
    "log in (login / forgot-password)",
    "log in with the password manager",
    "log in and change the password please",
    "sign in to the app / site-2 I use for work",
    "log in as test@example.com and tell me what's new",
    "log in to test@example.com about. the invoice",
    "what's the login / sign-up conversion rate?",
    // review 1: each of these lost its answer
    "Users can't log in. Error: boom\n    at check (apps/api/src/auth.ts:42:7)\n    at process.processTicksAndRejections (node:internal/process/task_queues:95:5)",
    "users can't log in, look at: apps/api/src/auth.ts:42",
    "we can't log in since the deploy, image: acme/web:v2.1",
    "time: 2026-11-29T10:32:11Z, I couldn't log in",
    "I can't log in to the site (error:0x80070005)",
    "log in to GitHub and merge branch: lane/gate_bugs2",
    "log in to Drive, open file: Taxes/2026_W2.pdf",
    "How do I log in with user:pass@host:5432/db style URLs?",
    "should we log in users with JWT / OAuth2?",
    "sign in with Okta / Auth0 — which is better?",
    "log in with Microsoft / Office365",
    "log in with Apple / Disney+",
    "log in with Apple / Apple ID",
    "log in with Chrome / Safari17 and compare",
    "log in as tester1 / editor2 and compare",
    "log in with client_id / client_secret",
    "log in and find the confirmation as: ABC123 / DEF456",
    "log in and list my courses: CS / MATH2001",
    "log in and check the dates: Dec24 / Jan2nd",
    "log in as sam@acme.com 10:30pm",
    "log in as sam@acme.com example.com:8443",
    "New sign in to your Google Account: sam@gmail.com Nov29,2026 at 10:32. is this phishing?",
    // biome-ignore lint/security/noSecrets: made up, not a secret.
    "log in as admin with window=1920x1080",
    "> log in with tomsmith / Zorro#2024\n\nWhy did this fail?",
    "log in to portal.example.com with Microsoft / Office365",
    "log in to app.example.com and open PR acme/web#42",
    "sign in to example.com and tell me if v2.1 / v2.2 is live",
    "log in to the bank and check if $1,200 / month still goes out",
    "please log in to example.com and find order A1B2C3 / D4E5F6",
    "log in to example.com and read the thread about C++ / C#",
    "log in and star github.com/acme/web",
    "log in to united.com with confirmation: GX7KLM2",
    "log in to chase.com and use account: Checking4421",
    "log in to united.com as member: MP12345",
    "log in to github.com with branch: feature2",
    "log in to github.com: hamed/sylo2 and star it",
    "log in to my github account: hamed/sylo2 has the issue",
    "log in to the server and use acme/web@2.1",
    "can users log in with username / passwords or only passkeys?",
    "should we let people sign in with passkeys / passwords?",
    "use supabase/signInWithPassword for the login screen",
    "the login route is auth/resetPassword, why does it 404?",
    "log in to GitHub, is acme/web#42 merged?",
    "log in to GitHub with acme/web#42 open",
    "I can't sign in. sam@x.com iPhone15 Pro",
    "New sign-in to your account sam@gmail.com Windows11",
    "login hashing with md5 / sha256",
    // review 5: timestamps with an offset
    "email,login_at\nsam@x.com,2026-11-29T10:00:00+00:00\nlee@x.com,2026-11-29T11:00:00+00:00\nwho logged in first?",
    "| user | login at |\n| sam@x.com | 2026-11-29T10:00:00+00:00 |\nwhat time zone is this?",
    "why does login fail?\n2026-11-29T10:00:00.000000+00:00 app[web.1]: login failed for sam@x.com\n2026-11-29T10:00:01.000000+00:00 app[web.1]: 401",
    "created_at: 2026-11-29T10:00:00+00:00\nevent: login\nuser: sam@x.com",
    "time: 2026-11-29T10:32:11+02:00, I couldn't log in",
    // review 4: markdown, hours, money, product talk
    "| Login | **Passed** |\n| Billing | **Failed** |\nSummarise it",
    "- Login / **Sign-up** flow",
    "Where is the login toggle? Settings / **Security**",
    "Tabs: **Login** | **Sign-up**",
    "로그인 점검 시간 토요일 / 02:00~06:00 맞아?",
    "로그인 오류가 오전 / 10~11시에 있었어",
    "로그인 이벤트 기간: 11월 / 1일~15일",
    "접속 시간은 평일 / 09:00~18:00 이야?",
    "log in hours: Sat / 10am~2pm",
    "sign-in options: Google / Email+Password",
    "should we let users sign in with Passkey / Email+Password?",
    "the login page stack: Next / React+TypeScript",
    "log in to Netflix, is it Basic / US$7.99?",
    "el precio de entrada a Disney / US$120",
    "sign in to github and open acme / web#42",
    "I'll log in later, meet at 10:30 / room 4B",
    "the login page / 404-error thing is broken",
    "log in on 10 / 2026 and check the report",
  ])("leaves %j alone", (text) => {
    expect(findTypedSecrets(text)).toEqual([]);
  });

  it("names the site of the sign-in and never the password", () => {
    const out = masked("go to the-internet.herokuapp.com/login and log in with (tomsmith / SuperSecretPassword!)");
    expect(typedSecretHints(out)).toEqual({ site: "the-internet.herokuapp.com" });
  });
});

describe("findTypedSecrets: negatives", () => {
  it.each([
    "I forgot my password",
    "I need a password manager",
    "please do a password reset",
    "password is required",
    "what is my password?",
    "my password is wrong",
    "go to https://example.com/password/reset",
    "password: https://example.com/login?x=1",
    "the pin is on the wall",
    "my pin is 12",
    "contact test@example.com about the login",
    "save my login for example.com, user test@example.com",
    "add example.com test@example.com to my notes",
    "my card number is 4242 4242 4242 4242",
    "your code is 123456",
    "",
  ])("leaves %j alone", (text) => {
    expect(findTypedSecrets(text)).toEqual([]);
  });
});

// Each of these reached the model as typed: nothing but its place says it is a password.
describe("findTypedSecrets: plain words that are a password by their place", () => {
  it.each([
    ["password is correct horse battery staple", `password is ${KEPT_OUT}`],
    ["my roboform password is correct horse battery staple.", `my roboform password is ${KEPT_OUT}.`],
    ["password: correct horse battery staple", `password: ${KEPT_OUT}`],
    ["the passcode = 'Correct Horse Battery Staple'", `the passcode = '${KEPT_OUT}'`],
    ["my password is correct horse battery staple and the user is ana", `my password is ${KEPT_OUT} and the user is ana`],
    ["password is correct horse battery staple\nsave it for me", `password is ${KEPT_OUT}\nsave it for me`],
    ["la contraseña es correcto caballo batería grapa", `la contraseña es ${KEPT_OUT}`],
  ])("masks %j", (text, out) => {
    expect(masked(text)).toBe(out);
  });

  it("says so of the span, and of no other password's", () => {
    const byPlace = (text: string) => findTypedSecrets(text).map((each) => each.byPlace === true);
    expect(byPlace("password is correct horse battery staple")).toEqual([true]);
    expect(byPlace("my password is Hunter2!xyz")).toEqual([false]);
    // a first word that is masked on its own already takes the rest of the passphrase with it
    expect(byPlace("password is purple horse battery staple")).toEqual([false]);
    expect(masked("password is purple horse battery staple")).toBe(`password is ${KEPT_OUT}`);
    expect(byPlace("password is correct horse battery staple\nnetflix password Hunter2!xyz")).toEqual([true, false]);
  });

  it.each([
    "password is correct",
    "password is correct and it still fails",
    "password is correct but the page says otherwise",
    "password is wrong again according to them",
    "password is changed every few months",
    "the password is saved somewhere safe already",
    "password is the same as last year",
    "la contraseña es la misma de siempre",
    "비밀번호는 절대 다른 사람에게 알려주지 마",
    "password manager",
    "password reset",
    "roboform password manager",
    "netflix password reset",
    "netflix password sharing",
    "chrome password autofill",
    "change password tomorrow",
    "forgot password again",
    "wifi password please",
    "my password expert",
    "best password generator",
    "I need the roboform password today",
    "why does the login password field clear itself",
    "email ana@example.com password instructions",
    "the user admin password expired",
    "boarding pass gate",
    "palabra clave principal",
    "contraseña nueva",
    // a plain word after "password" with nothing joining the two: one that is a password reads the same as one that isn't, so it stays as typed
    "roboform password hunter",
    "Zoom password nightmare",
    "Meeting password agenda",
    "username field password clears",
    "wifi password sorted",
    "ana@example.com password bounced",
    "Spotify password drama and more",
    "router password sticker",
    "mom password joke",
    "work password rant",
    "iPhone password trouble",
  ])("leaves %j alone", (text) => {
    expect(findTypedSecrets(text)).toEqual([]);
  });
});

describe("hints", () => {
  it("names the site and the username, never the password", () => {
    const out = masked("save my login for example.com, user test@example.com password Hunter2!xyz");
    expect(typedSecretHints(out)).toEqual({ site: "example.com", username: "test@example.com" });
    expect(JSON.stringify(typedSecretHints(out))).not.toContain("Hunter2");
  });

  it("gives no site for an app name", () => {
    expect(typedSecretHints(masked("save my roboform login password Hunter2!xyz"))).toEqual({});
  });
});

describe("bounds", () => {
  // Each input is built to n characters. Ten times the characters, done once, is set against the n done ten times over: a linear pass reads
  // about even, a backtracking or quadratic scan ten times slower or worse, however loaded the runner is.
  const small = 8 * 1024;
  const readIn = (text: string) => () => {
    typedSecretHints(maskTypedSecrets(text, findTypedSecrets(text)));
  };

  it("reads a long message of ordinary words well under a backtracking blow-up", () => {
    const words = (n: number) => "I would like to save the login for my bank, and the password is below. ".repeat(Math.ceil(n / 70)).slice(0, n);
    const { small: little, large, ratio } = growth((n) => readIn(words(n)), small);
    expect(ratio, `8 KiB ten times over took ${little} ms, 80 KiB took ${large} ms`).toBeLessThan(4);
  });

  it.each<[string, (n: number) => string]>([["password is and plain words, repeated", (n) => "password is horse battery staple purple ".repeat(n / 40)]])(
    "reads %s in one linear pass",
    (_name, build) => {
      const { small: little, large, ratio } = growth((n) => readIn(build(n)), small);
      expect(ratio, `8 KiB ten times over took ${little} ms, 80 KiB took ${large} ms`).toBeLessThan(4);
    },
  );

  it("reads a message of each hostile shape in one linear pass", () => {
    const shapes: readonly (readonly [string, (n: number) => string])[] = [
      ["a run of letters", (n) => "a".repeat(n)],
      ["dots", (n) => "a.".repeat(n / 2)],
      ["ats", (n) => "a@".repeat(n / 2)],
      ["an address then a long path", (n) => `a@b.c/${"x".repeat(n)}`],
      ["password said over and over", (n) => "password ".repeat(n / 9)],
      ["save login and an address, repeated", (n) => "save login a@b.c/".repeat(n / 17)],
      ["log in with a1 and a slash, repeated", (n) => "log in with a1 / ".repeat(n / 17)],
      ["log in with a name, a slash and bangs", (n) => `log in with ab/${"!".repeat(n)}`],
      ["log in with a name, a slash and brackets", (n) => `log in with ab / ${"(".repeat(n)}`],
      ["log in as two users, repeated", (n) => "log in as user1 / user2 ".repeat(n / 24)],
      ["log in, repeated", (n) => "log in ".repeat(n / 7)],
      ["log in with an address and a colon, repeated", (n) => "log in with a@b.co:".repeat(n / 19)],
      ["login phrases around a long gap", (n) => `${"log in ".repeat(20)}${"x".repeat(n / 2)}${"!".repeat(n / 4)}/a ${"log in with ".repeat(20)}`],
      ["use login and an open bracket, repeated", (n) => "use login ( ".repeat(n / 12)],
      ["password and a colon, repeated", (n) => "password: ".repeat(n / 10)],
      ["a long run then save login and an address", (n) => `${"x ".repeat(n / 2 - 20)}save login test@example.com`],
      ["save login, an address, a domain and dots", (n) => `save login test@example.com example.com ${".".repeat(n)}x`],
      ["a password then dots and commas", (n) => `password: Hunter2!xyz ${"a.".repeat(n / 4)} ${",".repeat(n / 2)}x`],
    ];
    for (const [name, build] of shapes) {
      const { small: little, large, ratio } = growth((n) => readIn(build(n)), small);
      expect(ratio, `${name}: 8 KiB ten times over took ${little} ms, 80 KiB took ${large} ms`).toBeLessThan(4);
    }
  });
});
