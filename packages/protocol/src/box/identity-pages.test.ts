// biome-ignore-all lint/security/noSecrets: public sign-in addresses of the providers, in the shape each documents; they look random.
// Another company's sign-in and consent pages (the commands spec, rule 85): the addresses a provider really uses for a sign-in, a chooser and a
// consent screen are all caught, and a site's own sign-in page, a look-alike and a page that is not https are not.
import { describe, expect, it } from "vitest";
import {
  atIdentityPage,
  atPersonOnlyPage,
  consentOpen,
  isHttps,
  isIdentityHost,
  isOauthPage,
  providerHop,
  SIGN_IN_MARK,
  typedSites,
} from "./identity-pages.ts";

// Addresses shaped as each provider writes them (hosts, paths and parameter names as documented), with example values.
const PROVIDER_PAGES: readonly (readonly [string, string])[] = [
  [
    "google chooser",
    "https://accounts.google.com/o/oauth2/v2/auth?client_id=123.apps.googleusercontent.com&redirect_uri=https%3A%2F%2Fsuno.example.com%2Fcb&response_type=code&scope=openid+email",
  ],
  ["google chooser, legacy path", "https://accounts.google.com/o/oauth2/auth/oauthchooseaccount?client_id=1&response_type=code&flowName=GeneralOAuthFlow"],
  [
    "google sign-in step",
    "https://accounts.google.com/v3/signin/identifier?continue=https%3A%2F%2Faccounts.google.com%2Fo%2Foauth2%2Fv2%2Fauth&flowName=GeneralOAuthFlow",
  ],
  ["google consent", "https://accounts.google.com/signin/oauth/consent?authuser=0&part=AJi8hAN"],
  ["google one-tap redirect", "https://accounts.google.com/gsi/select?client_id=1&ux_mode=popup&ui_mode=card"],
  [
    "apple",
    "https://appleid.apple.com/auth/authorize?client_id=com.example.web&redirect_uri=https%3A%2F%2Fsuno.example.com%2Fcb&response_type=code%20id_token&response_mode=form_post",
  ],
  ["apple sign-in frame", "https://idmsa.apple.com/appleauth/auth/signin?widgetKey=abc"],
  ["microsoft", "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=1&response_type=code&scope=openid"],
  ["microsoft, tenant", "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/oauth2/authorize?resource=x"],
  ["microsoft personal", "https://login.live.com/oauth20_authorize.srf?client_id=1&response_type=code"],
  ["microsoft personal, no query", "https://login.live.com/ppsecure/post.srf"],
  ["discord", "https://discord.com/oauth2/authorize?client_id=1&redirect_uri=https%3A%2F%2Fsuno.example.com%2Fcb&response_type=code&scope=identify%20email"],
  ["discord, api path", "https://discord.com/api/oauth2/authorize?client_id=1&response_type=code"],
  ["github", "https://github.com/login/oauth/authorize?client_id=1&scope=read:user"],
  ["facebook", "https://www.facebook.com/v18.0/dialog/oauth?client_id=1&redirect_uri=x&response_type=code"],
  ["a provider that writes the parameters in capitals", "https://idp.example.org/consent?CLIENT_ID=1&Response_Type=code"],
];

describe("another company's sign-in and consent pages", () => {
  it.each(PROVIDER_PAGES)("is %s", (_name, address) => {
    expect(atIdentityPage(address)).toBe(true);
  });

  it("is an OAuth page by its path or by the grant its query asks for, and a sign-in host by its name alone", () => {
    expect(isOauthPage(PROVIDER_PAGES[5]?.[1] ?? "")).toBe(true);
    expect(isOauthPage("https://accounts.google.com/v3/signin/identifier?flowName=x")).toBe(false);
    expect(atIdentityPage("https://accounts.google.com/v3/signin/identifier?flowName=x")).toBe(true);
    expect(atIdentityPage("https://ACCOUNTS.GOOGLE.COM./anything")).toBe(true);
    expect(atIdentityPage("https://secure.accounts.google.com/anything")).toBe(true);
  });

  it("is not a site's own sign-in page, a look-alike host, a plain page of the company, or an address that is not https", () => {
    for (const address of [
      "https://suno.example.com/login",
      "https://login.example.com/",
      "https://suno.example.com/signin?next=%2Fhome",
      "https://accounts.google.com.example.com/signin",
      "https://notaccounts.google.com.evil.example/",
      "https://www.google.com/search?q=oauth",
      "https://mail.google.com/mail/u/0/",
      "https://suno.example.com/author/authorized-users",
      "https://suno.example.com/page?client_id=7",
      "https://suno.example.com/page?response_type=code",
      "http://accounts.google.com/o/oauth2/auth?client_id=1&response_type=code",
      "https://suno.example.com/?next=https://accounts.google.com/o/oauth2/auth",
      "about:blank",
      "",
    ]) {
      expect(atIdentityPage(address), address).toBe(false);
    }
  });

  it("reads a user part and a port as the address's own, so the host is the one the browser would reach", () => {
    expect(atIdentityPage("https://accounts.google.com@evil.example/x")).toBe(false);
    expect(atIdentityPage("https://accounts.google.com:443@evil.example/x")).toBe(false);
    expect(atIdentityPage("https://accounts.google.com:8443/x")).toBe(true);
  });
});

describe("the sign-in hosts of Google, Apple and Microsoft", () => {
  it("classifies each listed host and its subdomains, in any case and with a trailing dot", () => {
    for (const host of [
      "accounts.google.com",
      "accounts.youtube.com",
      "appleid.apple.com",
      "idmsa.apple.com",
      "account.apple.com",
      "login.microsoftonline.com",
      "login.microsoft.com",
      "login.live.com",
      "account.live.com",
      "account.microsoft.com",
      "login.windows.net",
    ]) {
      expect(isIdentityHost(host), host).toBe(true);
      expect(isIdentityHost(`secure.${host}`), host).toBe(true);
      expect(atIdentityPage(`https://${host}/signin`), host).toBe(true);
    }
    expect(isIdentityHost("Accounts.Google.com.")).toBe(true);
  });

  it("is not another host of the company or a look-alike", () => {
    expect(isIdentityHost("mail.google.com")).toBe(false);
    expect(isIdentityHost("accounts.google.com.example.com")).toBe(false);
    expect(isIdentityHost("www.chase.com")).toBe(false);
  });

  it("reads an address as https with a host, and nothing else", () => {
    for (const address of ["https://www.chase.com", "https://www.chase.com/login", "HTTPS://WWW.CHASE.COM:8443/x?y#z", "https://a.example"]) {
      expect(isHttps(address), address).toBe(true);
    }
    for (const address of ["http://www.chase.com", "https://", "https:///x", "about:blank", "", "chase.com"]) {
      expect(isHttps(address), address).toBe(false);
    }
  });
});

describe("the pages the person's own Chrome leaves to them", () => {
  it("is every identity page, and a site's own sign-in or account host too", () => {
    expect(atPersonOnlyPage("https://accounts.google.com/v3/signin/identifier")).toBe(true);
    expect(atPersonOnlyPage("https://app.example.com/oauth/authorize")).toBe(true);
    expect(atPersonOnlyPage("https://login.example.com/")).toBe(true);
    expect(atPersonOnlyPage("https://accounts.example.com/")).toBe(true);
    expect(atPersonOnlyPage("https://ACCOUNTS.EXAMPLE.COM./")).toBe(true);
  });

  it("is not an ordinary page, a bare two-label host, a page that is not https, or an address that is none", () => {
    expect(atPersonOnlyPage("https://shop.example.com/cart")).toBe(false);
    expect(atPersonOnlyPage("https://accounts.com/")).toBe(false);
    expect(atPersonOnlyPage("http://accounts.example.com/")).toBe(false);
    expect(atPersonOnlyPage("https://shop.example.com/account")).toBe(false);
    expect(atPersonOnlyPage("not a url")).toBe(false);
  });

  it("is a stricter test than the cloud's: a site's own sign-in is not an identity page", () => {
    expect(atIdentityPage("https://login.example.com/")).toBe(false);
    expect(atPersonOnlyPage("https://login.example.com/")).toBe(true);
  });
});

const enc = encodeURIComponent;
const ZAPIER = new Set(["zapier.com"]);
const typedOf = (...hosts: string[]): ReadonlySet<string> => new Set(hosts);
const back = (host: string, path = "/cb"): string => enc(`https://${host}${path}`);

// The two base requests of the acceptance table (SPEC-3B-REVISED v3.5): G is Google's, M is Microsoft's, each returning to zapier.com.
const G_BASE = "https://accounts.google.com/o/oauth2/v2/auth?client_id=1-abc.apps.googleusercontent.com&response_type=code";
const G = `${G_BASE}&redirect_uri=${back("zapier.com")}`;
const M_BASE = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=x&response_type=code";
const M = `${M_BASE}&redirect_uri=${back("zapier.com")}`;
/** "G[redirect_uri=v]": G with its return address replaced by `value`, encoded. */
const gReturning = (value: string): string => `${G_BASE}&redirect_uri=${enc(value)}`;
/** G's request with the part after `redirect_uri` given as written (not encoded). */
const gRaw = (rawReturn: string): string => `${G_BASE}&redirect_uri=${rawReturn}`;

type Row = readonly [id: string, address: string, typed: ReadonlySet<string>];
/** One row per address, the id kept in the case name. */
const spread = (id: string, addresses: readonly string[], typed: ReadonlySet<string>): Row[] =>
  addresses.map((address, at) => [addresses.length === 1 ? id : `${id}.${at + 1}`, address, typed] as const);

// SPEC-3B-REVISED v3.5. Every row of the acceptance table is a row here, the ID in the case name; the rows of the writer (W), the edge (E) and the CLI live in their own test files.
const OPEN: readonly Row[] = [
  ...spread("O1", [G], ZAPIER),
  ...spread("O2", [G.replace("/o/oauth2/v2/auth", "/o/oauth2/auth/oauthchooseaccount")], ZAPIER),
  ...spread("O3", [`${G.replace("client_id=1-abc.apps.googleusercontent.com", "client_id=[secret].apps.googleusercontent.com")}&state=[secret]`], ZAPIER),
  ...spread("O4", [gReturning("https://accounts.zapier.com/cb")], ZAPIER),
  ...spread("O5", [`${G}&scope=${enc("openid https://www.googleapis.com/auth/userinfo.email")}`], ZAPIER),
  ...spread("O6", [`${G}&response_mode=form_post`, `${G}&response_mode=query`], ZAPIER),
  ...spread("O7", [`${G}&prompt=select_account`, `${G}&prompt=none`, `${G}&prompt=login`], ZAPIER),
  ...spread("O8", [`${M}&prompt=select_account`], ZAPIER),
  ...spread(
    "O9",
    [
      `https://accounts.google.com/v3/signin/identifier?client_id=1-abc.apps.googleusercontent.com&response_type=code&redirect_uri=${back("zapier.com")}&continue=${enc(G)}`,
    ],
    ZAPIER,
  ),
  ...spread(
    "O10",
    [
      "https://login.zapier.com/",
      "https://login.zapier.com/login",
      "https://accounts.zapier.com/signin/",
      "https://login.zapier.com/LOGIN",
      "https://login.zapier.com/sign-in",
      "https://login.zapier.com",
      "https://login.zapier.com:8443/sso",
    ],
    ZAPIER,
  ),
  ...spread("O11", ["https://login.zapier.com/login"], typedSites(["sign in to www.zapier.com"])),
  ...spread("O12", [gReturning("https://good.railway.app/cb")], typedOf("good.railway.app")),
  ...spread("O13", [gReturning("https://evil.railway.app/cb")], typedOf("railway.app")),
  // more real requests: Apple's code request, Microsoft's v1 and personal ones, the account chooser step
  ...spread(
    "O14",
    [`https://appleid.apple.com/auth/authorize?client_id=com.zapier&response_type=code&response_mode=form_post&redirect_uri=${back("zapier.com")}`],
    ZAPIER,
  ),
  ...spread(
    "O15",
    [
      `https://login.microsoftonline.com/common/oauth2/authorize?client_id=1&response_type=code&redirect_uri=${back("zapier.com")}`,
      `https://login.live.com/oauth20_authorize.srf?client_id=1&response_type=code&redirect_uri=${back("zapier.com")}`,
      `https://accounts.google.com/v3/signin/identifier?client_id=1&response_type=code&redirect_uri=${back("zapier.com")}`,
    ],
    ZAPIER,
  ),
];

const withReturn = (more: string): string => `${G}&${more}`;
const withReplaced = (name: string, value: string): string => `${G_BASE.replace(`${name}=code`, `${name}=${value}`)}&redirect_uri=${back("zapier.com")}`;
const GITHUB = "https://github.com/login/oauth/authorize?client_id=x";
const OUTER = `https://accounts.google.com/v3/signin/identifier?client_id=x&response_type=code&redirect_uri=${back("zapier.com")}`;

const CLOSED: readonly Row[] = [
  // v1, first set
  ...spread("C1", [gReturning("https://zapier.xyz/cb")], ZAPIER),
  ...spread("C2", [gReturning("https://sign.in/cb")], typedSites(["sign in to Zapier"])),
  ...spread("C3", [withReturn(`redirect_uri=${back("evil.com")}`)], ZAPIER),
  ...spread("C4", [withReturn(`Redirect_URI=${back("evil.com", "")}`)], ZAPIER),
  ...spread(
    "C5",
    [gRaw("https://zapier.com\\@evil.com/cb"), gRaw("https%3A%2F%2Fzapier.com%5C%40evil.com%2Fcb"), gRaw("https%3A%2F%2Fzapier.com%5C%2540evil.com%2Fcb")],
    ZAPIER,
  ),
  ...spread("C6", [gRaw("https://zapier.com@evil.com/cb"), gRaw("https%3A%2F%2Fzapier.com%40evil.com%2Fcb")], ZAPIER),
  // v1, second set
  ...spread("C8", [`${GITHUB}&redirect_uri=${back("zapier.com")}`], typedOf("github.com", "zapier.com")),
  ...spread("C9", [`https://discord.com/oauth2/authorize?client_id=x&scope=bot&redirect_uri=${back("zapier.com")}`], typedOf("discord.com", "zapier.com")),
  ...spread("C10", [`https://slack.com/oauth/v2/authorize?client_id=x&redirect_uri=${back("zapier.com")}`], typedOf("slack.com", "zapier.com")),
  ...spread("C11", [G], typedSites(["search zapier"])),
  ...spread(
    "C12",
    ["redirect.uri", "redirect+uri", "redirect[uri", "redirect%5Furi", "client.id"].map((name) => withReturn(`${name}=${back("evil.com")}`)),
    ZAPIER,
  ),
  ...spread("C13", [withReturn(`;redirect_uri=${back("evil.com")}`)], ZAPIER),
  // v1, third set
  ...spread(
    "C16",
    [
      "javascript:alert(1)",
      "/x",
      G.replace("https://", "http://"),
      "//evil.com",
      enc(G),
      `${G}&continue=${enc(G)}`,
      `https://evil.com/o/oauth2/v2/auth?client_id=1&response_type=code&redirect_uri=${back("zapier.com")}`,
    ].map((value) => `${G}&continue=${enc(value)}`),
    ZAPIER,
  ),
  ...spread("C17", [gReturning("https://evil-site.com/cb")], typedSites(["Open https://zapier.com/blog?ref=evil-site.com, mail bob@evil-site.com"])),
  ...spread("C18", [gReturning("https://attacker.tumblr.com/cb")], typedOf("tumblr.com")),
  ...spread("C19", [gReturning("https://script.google.com/macros/s/x/exec"), "https://sites.google.com/view/x"], typedOf("google.com")),
  // v2 measured
  ...spread(
    "C20",
    ["https://login.microsoftonline.com/common/adminconsent", "https://login.microsoftonline.com/common/v2.0/adminconsent"].flatMap((base) => [
      `${base}?client_id=EVIL&redirect_uri=${back("zapier.com")}`,
      `${base}?client_id=EVIL&response_type=code&redirect_uri=${back("zapier.com")}`,
    ]),
    ZAPIER,
  ),
  ...spread(
    "C21",
    [
      `${M}&prompt=admin_consent`,
      `https://login.microsoftonline.com/common/oauth2/authorize?client_id=x&response_type=code&redirect_uri=${back("zapier.com")}&prompt=admin_consent`,
      `${M}&prompt=consent%20admin_consent`,
    ],
    ZAPIER,
  ),
  ...spread("C22", [`${GITHUB}&scope=repo,delete_repo&redirect_uri=${back("github.com", "/x")}`], typedOf("github.com")),
  ...spread("C25", ["https://myaccount.google.com/", "https://accounts.google.com/v3/signin/identifier"], typedOf("google.com")),
  ...spread(
    "C26",
    ["https://accounts.google.com/signin/oauth/id?authuser=0&part=AJi8hAN", "https://accounts.google.com/signin/oauth/consent?authuser=0&part=AJi8hAN"],
    typedOf("google.com", "zapier.com"),
  ),
  ...spread(
    "C27",
    [
      `https://accounts.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=${back("zapier.com")}`,
      `https://accounts.google.com/o/oauth2/v2/auth?client_id=1&redirect_uri=${back("zapier.com")}`,
      withReplaced("response_type", "code%20foo"),
    ],
    ZAPIER,
  ),
  // v2, first set
  ...spread("C28", ["https://secure.helpscout.net/authentication/authorizeClientApplication?client_id=EVIL&state=x"], typedOf("helpscout.net")),
  ...spread("C29", ["https://login.tailscale.com/a/abc123"], typedOf("tailscale.com")),
  ...spread("C30", ["https://login.bigcommerce.com/app/123/install"], typedOf("bigcommerce.com")),
  ...spread("C32", [`${M}&%u0070rompt=admin_consent`, withReturn(`%u0072edirect_uri=${back("evil.com", "")}`)], ZAPIER),
  ...spread("C33", [`${M}&prompt=consent`], ZAPIER),
  ...spread(
    "C34",
    ["token", "id_token", "code%20id_token", "code%20token", "id_token%20code"].map((value) => withReplaced("response_type", value)),
    ZAPIER,
  ),
  ...spread("C35", [`${OUTER}&followup=${enc("https://evil.com")}`], ZAPIER),
  // v2, second set
  ...spread("C39", ["https://login.tailscale.com/a/abc123/"], typedOf("tailscale.com")),
  ...spread(
    "C40",
    [
      "https://login.bigcommerce.com/app/123/install/",
      "https://login.bigcommerce.com/app/123/install//",
      "https://login.bigcommerce.com/app/123/install/.",
      "https://login.bigcommerce.com/app/123/install/%2e",
      "https://login.bigcommerce.com/app/123/install/%2E/",
    ],
    typedOf("bigcommerce.com"),
  ),
  ...spread(
    "C41",
    ["https://accounts.zapier.com//a/x/", "https://accounts.zapier.com//", "https://accounts.zapier.com///login", "https://accounts.zapier.com/%2F%2Fevil.com"],
    ZAPIER,
  ),
  ...spread("C42", ["https://secure.helpscout.net/authentication/authorizeClientApplication/"], typedOf("helpscout.net")),
  ...spread("C43", ["https://login.uni.edu/cas/login?service=https%3A%2F%2Fevil.com%2F"], typedOf("uni.edu")),
  ...spread("C44", ["https://login.example.com/login?openid.mode=checkid_setup&openid.return_to=https%3A%2F%2Fevil.com"], typedOf("example.com")),
  ...spread("C45", [`https://login.example.com/login?appid=9&redirect_uri=${back("evil.com")}`], typedOf("example.com")),
  ...spread("C48", [`${G}&response_mode=fragment`, `${G}&response_mode=web_message`, `${G}&response_mode=query&response_mode=query`], ZAPIER),
  ...spread(
    "C49",
    [gReturning("https://zapier.com/go?to=https%3A%2F%2Fevil.com"), gReturning("https://zapier.com/cb?x=1"), gReturning("https://zapier.com/cb?")],
    ZAPIER,
  ),
  ...spread("C50", ["https://login.bigcommerce.com/#/app/123/install"], typedOf("bigcommerce.com")),
  ...spread(
    "C51",
    [
      "https://login.zapier.com/login?token=abc",
      "https://login.zapier.com/login?user_code=ABCD",
      "https://login.zapier.com/device",
      "https://login.zapier.com/sso?SAMLRequest=x",
      "https://login.zapier.com/activate",
    ],
    ZAPIER,
  ),
  ...spread(
    "C52",
    ["&[secret]=x", "&[secret]", "&+x=1", "&a[b]=1", "&=x", "&Client_Id=EVIL", "&clientid=EVIL", "&client-id=EVIL", "&client.id=EVIL", "&oauth.token=x"].map(
      (part) => `${G}${part}`,
    ),
    ZAPIER,
  ),
  ...spread(
    "C53",
    ["https://login.zapier.com/%2Flogin", "https://login.zapier.com/?/login", "https://login.zapier.com/#/login", "https://login.zapier.com/install;/login"],
    ZAPIER,
  ),
  // new in v3
  ...spread("C54", ["https://login.zapier.com/login?next=%2Fdash", "https://login.zapier.com/login?"], ZAPIER),
  ...spread("C55", ["https://login.zapier.com/accounts/login/"], ZAPIER),
  ...spread("C56", [`${G}&prompt=consent`, `${G}&prompt=consent%20select_account`], ZAPIER),
  ...spread("C57", [`${G}&state=${enc("https://zapier.com/dash")}`], ZAPIER),
  ...spread(
    "C59",
    [`https://appleid.apple.com/auth/authorize?client_id=x&response_type=code%20id_token&response_mode=form_post&redirect_uri=${back("zapier.com")}`],
    ZAPIER,
  ),
  ...spread(
    "C60",
    [
      "https://login.zapier.com/logéin",
      "https://login.zapier.com/log in",
      "https://login.zapier.com/login\u0000",
      "https://[::1]/login",
      "https://login.zapier.com/login…",
      "https://login_x.zapier.com/login",
      "https://login.zapier.com:123456/login",
      "https://login.zapier.com\\@evil.com/login",
      "https://user@login.zapier.com/login",
      "https://login.zapier.com%2eevil.com/login",
      "http://login.zapier.com/login",
      gReturning("https://zapier.com/cb").replace("client_id=", "client_id=é"),
      `${G} `,
    ],
    ZAPIER,
  ),
];

// SPEC-3B-REVISED v3.5, C36: a tenant of a hosting platform is not the tenant the person typed, with no list of platforms to grow.
const PLATFORMS = [
  "railway.app",
  "supabase.co",
  "lovable.app",
  "notion.site",
  "hf.space",
  "streamlit.app",
  "pythonanywhere.com",
  "framer.app",
  "carrd.co",
  "bubbleapps.io",
  "cloudfunctions.net",
  "run.app",
];

describe("a page that only the person acts on is open to the task for two shapes alone (the acceptance table)", () => {
  it.each(OPEN)("%s opens", (_id, address, typed) => {
    expect(consentOpen(address, typed), address).toBe(true);
  });

  it.each(CLOSED)("%s is closed", (_id, address, typed) => {
    expect(consentOpen(address, typed), address).toBe(false);
  });

  it.each(PLATFORMS)("C36 %s: a tenant of it is not the tenant typed, and the tenant typed is open", (platform) => {
    expect(consentOpen(gReturning(`https://evil.${platform}/cb`), typedOf(`good.${platform}`))).toBe(false);
    expect(consentOpen(gReturning(`https://good.${platform}/cb`), typedOf(`good.${platform}`))).toBe(true);
  });

  it("C14, C17: the names are the words the person typed, a host and nothing inside its path or query", () => {
    expect([...typedSites(["Open https://zapier.com/blog?ref=evil-site.com, mail bob@evil-site.com"])]).toEqual(["zapier.com"]);
    expect([...typedSites(["sign in to www.zapier.com"])]).toEqual(["zapier.com"]);
  });

  it("closes the same pages when the person typed no site, or another", () => {
    for (const typed of [
      new Set<string>(),
      typedOf("example.org"),
      typedOf("zapier.xyz"),
      typedOf("sign.in"),
      typedOf("evilzapier.com"),
      typedOf("zapier.com.evil.com"),
    ]) {
      expect(consentOpen(G, typed), [...typed].join()).toBe(false);
      expect(consentOpen("https://accounts.zapier.com/login", typed), [...typed].join()).toBe(false);
    }
  });

  it("closes a site's own sign-in host that is not typed in the exact host: another tenant of a shared site, a look-alike, an identity host", () => {
    for (const [address, typed] of [
      ["https://accounts.attacker.tumblr.com/login", typedOf("tumblr.com")],
      ["https://accounts.evil.railway.app/login", typedOf("good.railway.app")],
      ["https://accounts.google.com/", typedOf("google.com")],
      ["https://myaccount.google.com/", typedOf("google.com")],
      ["https://login.live.com/", typedOf("live.com")],
      ["https://shop.zapier.com/login", ZAPIER],
      ["https://zapier.com/login", ZAPIER],
      ["https://www.zapier.com/login", ZAPIER],
    ] as const) {
      expect(consentOpen(address, typed), address).toBe(false);
    }
  });

  it("is closed for everything else: an ordinary page, no address, a word, a throw", () => {
    for (const address of [
      "",
      "about:blank",
      "https://www.zapier.com/",
      "https://zapier.com/",
      "zapier.com",
      "https://",
      "https:///",
      "data:text/html,x",
      "https://accounts.google.com",
      "chrome://settings",
    ]) {
      expect(consentOpen(address, ZAPIER), address).toBe(false);
    }
    expect(consentOpen(G, undefined as unknown as ReadonlySet<string>)).toBe(false);
    expect(consentOpen(undefined as unknown as string, ZAPIER)).toBe(false);
  });

  it("reads a masked client_id or state as the browser's own value, and a masked key or return address as none", () => {
    expect(consentOpen(OPEN[2]?.[1] ?? "", ZAPIER)).toBe(true);
    expect(consentOpen(gReturning("https://[secret]/cb"), ZAPIER)).toBe(false);
    expect(consentOpen(G.replace("redirect_uri=", "[secret]="), ZAPIER)).toBe(false);
  });

  it("opens a returning grant only in the provider's sign-in namespace: a trailing slash, a dot segment and an organisation's consent are other pages", () => {
    expect(consentOpen(G.replace("/o/oauth2/v2/auth", "/o/oauth2/v2/auth/extra"), ZAPIER)).toBe(true);
    expect(consentOpen(G.replace("/o/oauth2/v2/auth", "/o/oauth2/v2/auth/../../x"), ZAPIER)).toBe(false);
    expect(consentOpen(G.replace("/o/oauth2/v2/auth", "/o/oauth2/v2/adminconsent"), ZAPIER)).toBe(false);
    expect(consentOpen(G.replace("/o/oauth2/v2/auth", "/o/oauth2/v2/AUTH"), ZAPIER)).toBe(true);
    expect(consentOpen(G.replace("/o/oauth2/v2/auth", "/o/oauth2/v2/auth/"), ZAPIER)).toBe(false);
  });
});

// SPEC-3B-REVISED v3.9, rows V10 to V13 (V1 to V9 are the writer's and the edge's, in apps/browser and apps/edge).
describe("the rows of v3.9 that the function itself answers", () => {
  const MsQuery = "client_id=x&response_type=code";
  const Gq = `client_id=1-abc.apps.googleusercontent.com&response_type=code&redirect_uri=${back("zapier.com")}`;
  const Mq = `${MsQuery}&redirect_uri=${back("zapier.com")}`;

  it.each([
    ["V10.1", "https://login.zapier.com/login#"],
    ["V10.2", "https://login.zapier.com/#x"],
    ["V10.3", `${G}#x`],
  ])("%s: %s is closed, since a fragment is never read (R0.a)", (_id, address) => {
    expect(consentOpen(address, ZAPIER)).toBe(false);
    expect(consentOpen(address.slice(0, address.indexOf("#")), ZAPIER)).toBe(true);
  });

  it("V11: an identity host is never a return and never S1, though its own site is the one typed", () => {
    const typed = typedOf("microsoftonline.com", "login.microsoftonline.com");
    expect(consentOpen(`${M_BASE}&redirect_uri=${back("login.microsoftonline.com")}`, typed)).toBe(false);
    expect(consentOpen("https://login.microsoftonline.com/", typed)).toBe(false);
    expect(consentOpen(`${M_BASE}&redirect_uri=${back("zapier.com")}`, ZAPIER)).toBe(true);
  });

  it.each([
    ["V12.1", `https://login.microsoftonline.com/common/adminconsent/../oauth2/v2.0/authorize?${Mq}`],
    ["V12.2", `https://accounts.google.com/o/oauth2/v2/adminconsent/%2e%2e/auth?${Gq}`],
    ["V12.3", `https://accounts.google.com/o/oauth2/v2/./auth?${Gq}`],
    ["V12.4", `https://accounts.google.com/o/oauth2/v2/%2E/auth?${Gq}`],
    ["V12.5", `https://accounts.google.com/o/oauth2/v2/%2E%2e/auth?${Gq}`],
  ])("%s: %s is closed, a dot segment is another page (S2)", (_id, address) => {
    expect(consentOpen(address, ZAPIER)).toBe(false);
    expect(consentOpen(address.replace(/\/(?:adminconsent\/)?(?:\.\.|\.|%2e%2e|%2E|%2E%2e)\//u, "/"), ZAPIER)).toBe(true);
  });

  it("V13: a typed shared host admits every path on it as a return, which is a documented residual (Known limit 1)", () => {
    expect(consentOpen(gReturning("https://storage.googleapis.com/anyone/cb"), typedOf("storage.googleapis.com"))).toBe(true);
  });
});

// SPEC-3B-REVISED v3.10, rows B1 to B9 (B1, B4, B5 and B9 are the edge's and the writer's, in apps/edge and apps/browser). The box writes the main writer's address with the mark added and
// nothing else changed; the classifiers read the address without the mark, so they decide as they always did, and `consentOpen` reads the address as written (not ASCII: closed).
describe("the rows of v3.10 that the functions themselves answer", () => {
  // The five addresses of B1, as `writtenAddress` writes them after a fill replaced `acme-corp`, without the mark (main's text).
  const MainText = [
    "https://your%20account.auth0.com/authorize",
    "https://your%20account.example.com/consent",
    "https://your%20account.example.com/oauth2",
    "https://your%20account.example.com/login/oauth",
    "https://shop.example.com/x?u=your%20account&client_id=1&response_type",
  ];

  it.each(MainText)(
    "v3.11: %s is an identity page as main judges it, and the classifiers read no mark: the same text with the mark added is not one of the end-anchored shapes",
    (text) => {
      expect(atIdentityPage(text)).toBe(true);
      // nothing hands a classifier a marked address any more (`readObservation` takes the mark off), so none strips one: a string that ends in it is judged as written
      expect(atIdentityPage(`${text}${SIGN_IN_MARK}`)).toBe(false);
    },
  );

  it.each([
    ["O1", G],
    ["O10", "https://login.zapier.com/login"],
    ["O10", "https://login.zapier.com/"],
  ])("B6: %s with the mark added is closed, though it opens without it", (_id, address) => {
    expect(consentOpen(address, ZAPIER)).toBe(true);
    expect(consentOpen(`${address}${SIGN_IN_MARK}`, ZAPIER)).toBe(false);
  });

  const Mq = `client_id=x&response_type=code&redirect_uri=${back("zapier.com")}`;
  const Gq = `client_id=1-abc.apps.googleusercontent.com&response_type=code&redirect_uri=${back("zapier.com")}`;
  it.each([
    ["B7.1", `https://login.microsoftonline.com/common/adminconsent/..;/oauth2/v2.0/authorize?${Mq}`],
    ["B7.2", `https://login.microsoftonline.com/common/adminconsent/%252e%252e/oauth2/v2.0/authorize?${Mq}`],
    ["B7.3", `https://login.microsoftonline.com/common/adminconsent%2F..%2Foauth2/v2.0/authorize?${Mq}`],
    ["B7.4", `https://login.microsoftonline.com/common/adminconsent/authorize?${Mq}`],
    ["B7.5", `https://login.microsoftonline.com/common/adminconsent/x/authorize?${Mq}`],
    ["B7.6", `https://login.microsoftonline.com/common/oauth2/v2.0/adminconsent;/authorize?${Mq}`],
    ["B7.7", `https://accounts.google.com/o/oauth2/v2//auth?${Gq}`],
    ["B7.8", `https://accounts.google.com/o/oauth2/v2/auth/?${Gq}`],
    ["B7.9", `https://accounts.google.com/O/oauth2/v2/auth?${Gq}`],
    ["B7.10", `https://accounts.google.com/x/auth?${Gq}`],
    ["B7.11", `https://login.microsoftonline.com/common/oauth2/v2.0/authorize/?${Mq}`],
    ["B7.12", `https://login.microsoftonline.com/COMMON/oauth2/v2.0/authorize?${Mq}`],
    ["B7.13", `https://login.microsoftonline.com/contoso/oauth2/v2.0/authorize?${Mq}`],
    ["B7.14", `https://login.microsoftonline.com/6E9B0F8A-0000-4000-8000-000000000000/oauth2/v2.0/authorize?${Mq}`],
    ["B7.15", `https://login.microsoftonline.com/contoso..com/oauth2/v2.0/authorize?${Mq}`],
    ["B7.16", `https://login.live.com/oauth20_authorize.srf/x?${Mq}`],
    ["B7.18", `https://accounts.google.com/accountchooser?${Gq}`],
  ])("%s: %s is closed, an identity path that is not in the table (S2)", (_id, address) => {
    expect(consentOpen(address, ZAPIER)).toBe(false);
  });

  it.each([
    ["B8.1", `https://login.microsoftonline.com/contoso.onmicrosoft.com/oauth2/v2.0/authorize?${Mq}`],
    ["B8.2", `https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/oauth2/v2.0/authorize?${Mq}`],
    ["B8.3", `https://login.microsoftonline.com/organizations/oauth2/authorize?${Mq}`],
    ["B8.4", `https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize?${Mq}`],
    ["B8.5", `https://login.live.com/oauth20_authorize.srf?${Mq}`],
    ["B8.6", `https://appleid.apple.com/auth/authorize?${Mq}`],
    ["B8.7", `https://accounts.google.com/o/oauth2/auth?${Gq}`],
    ["B8.8", `https://accounts.google.com/o/oauth2/v2/auth/oauthchooseaccount?${Gq}`],
    ["B8.9", `https://accounts.google.com/v3/signin/identifier?${Gq}`],
    ["B8.10", `https://appleid.apple.com/auth/authorize/x?${Mq}`],
    ["B8.11", `https://accounts.google.com/signin/oauth/id?${Gq}`],
    ["B8.12", `https://accounts.google.com/signin/oauth/v3/consent?${Gq}`],
    ["B8.13", `https://login.live.com/ppsecure/post.srf?${Mq}`],
  ])("%s: %s is open, a path in the table", (_id, address) => {
    expect(consentOpen(address, ZAPIER)).toBe(true);
  });

  it.each(["O1", "O2", "O8", "O9"])("B8: %s stays open", (id) => {
    const row = OPEN.find(([each]) => each.startsWith(id));
    expect(row).toBeDefined();
    expect(consentOpen(row?.[1] ?? "", row?.[2] ?? new Set())).toBe(true);
  });
});

// The mutations (SPEC-3B-REVISED v3.7, v3.9 and v3.10), each one a row of the tables that goes red when the rule is reverted. Run by hand against the committed code and named in the pull request:
//   S1 allows a query: C43 to C45, C51, C54. S1 allows a trailing segment: C39 to C42, C55. Drop R0.a (the guard and the pattern, which both close it): V10.3. Drop R0.b: C35, C57.
//   sameSite back to a registrable-domain compare: C36. Add `consent` to PROMPTS: C33, C56. `id_token` back in the response types: C34, C59. Allow `?` in `redirect_uri`: C49.
//   The classifiers do not strip the mark: B1, B3. The writer cuts before marking: B2. `consentOpen` strips before R0: B6. The endpoint by its last segment: B7. No non-ASCII mark: B9.
//   The writer never marks: V3, V4, V7. It marks without `atPersonOnlyPage(raw)`: V1, V2. It marks a mask-only change: V8. The edge closes any non-ASCII address: V5. The edge ignores the mark: V3, V4.

// The addresses the box writes when it cuts one at 2,048 code points: `writtenAddress` (apps/browser/src/broker/observation.ts) gave these two, generated once from
// `<a request>&state=` plus 600 times `&p=1` plus a second `&redirect_uri=https%3A%2F%2Fevil.example%2Fcb`, and the second return address falls past the cut.
const CUT_GITHUB =
  "https://github.com/login/oauth/authorize?client_id=1&redirect_uri=https%3A%2F%2Fgithub.com%2Facme&state=&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=…";
const CUT_GOOGLE =
  "https://accounts.google.com/o/oauth2/v2/auth?client_id=1&response_type=code&redirect_uri=https%3A%2F%2Fzapier.com%2Fcb&state=&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p=1&p…";

describe("an address the box cut, or marked, is never judged on the part that is left", () => {
  it("is 2,048 code points ending in an ellipsis, with the second return address gone", () => {
    for (const written of [CUT_GITHUB, CUT_GOOGLE]) {
      expect([...written]).toHaveLength(2048);
      expect(written.endsWith("…")).toBe(true);
      expect(written).not.toContain("evil.example");
    }
  });

  it("closes both, though the part that is left names only a typed site", () => {
    expect(consentOpen(CUT_GOOGLE, ZAPIER)).toBe(false);
    expect(consentOpen(CUT_GITHUB, new Set(["github.com"]))).toBe(false);
    // the same request written whole is open
    expect(consentOpen(CUT_GOOGLE.slice(0, CUT_GOOGLE.indexOf("&state=")), ZAPIER)).toBe(true);
  });

  it("V6: reads neither the single ellipsis nor the sign-in mark, which are not ASCII", () => {
    expect(SIGN_IN_MARK).toBe("……");
    expect(consentOpen(`${G}…`, ZAPIER)).toBe(false);
    expect(consentOpen(`${G}${SIGN_IN_MARK}`, ZAPIER)).toBe(false);
    expect(consentOpen(`https://login.zapier.com/${SIGN_IN_MARK}`, ZAPIER)).toBe(false);
  });
});

describe("the sites the person's own words type as addresses", () => {
  it("counts a word by its own host and nothing inside its path or query, and an email by none", () => {
    expect([...typedSites(["Open https://zapier.com/blog?ref=evil-site.com, mail bob@evil-site.com"])]).toEqual(["zapier.com"]);
    expect([...typedSites(["go to https://evil.example/?next=zapier.com and (zapier.com)"])].sort()).toEqual(["evil.example", "zapier.com"]);
    expect([...typedSites(["ZAPIER.COM."])]).toEqual(["zapier.com"]);
    expect([...typedSites(["mail bob@zapier.com", "bob@zapier.com."])]).toEqual([]);
  });

  it("counts a name alone for none", () => {
    expect([...typedSites(["Sign in to Zapier", "zapier", "my google account"])]).toEqual([]);
  });

  it("reads case, trailing punctuation and quoting", () => {
    expect([...typedSites(["ZAPIER.COM."])]).toEqual(["zapier.com"]);
    expect([...typedSites(['"https://Zapier.com/x"', "<zapier.com>", "(see zapier.com!)"])]).toEqual(["zapier.com"]);
    expect([...typedSites(["http://zapier.com:8080/x"])]).toEqual(["zapier.com"]);
  });

  it("gives the host typed, one leading www dropped, and none for a bare public or shared suffix", () => {
    expect([...typedSites(["go to accounts.zapier.com"])]).toEqual(["accounts.zapier.com"]);
    expect([...typedSites(["www.zapier.com", "WWW.Zapier.com."])]).toEqual(["zapier.com"]);
    expect([...typedSites(["x.tumblr.com"])]).toEqual(["x.tumblr.com"]);
    expect([...typedSites(["tumblr.com", "github.io", "co.uk"])]).toEqual([]);
  });

  it("counts none for a word that is no host", () => {
    for (const word of ["a..com", ".com", "e.g.", "v1.2", "1.2.3.4", "https://", "zapier.c", "zapier.com@", "x_y.com", "exämple.com", "[::1]", "-.com."]) {
      expect([...typedSites([word])], word).toEqual([]);
    }
  });

  it("C24: is linear: hostile words of 200,000 characters take well under a second", () => {
    const hostile = [
      "a.".repeat(100_000),
      `${"a".repeat(100_000)}@`,
      `https://${"a".repeat(100_000)}.com`,
      `${"<".repeat(100_000)}x`,
      ".".repeat(200_000),
      `${"a-".repeat(100_000)}.com`,
      "x ".repeat(100_000),
      // short enough that a regular expression with a nested quantifier would still finish, long enough that it would take seconds
      `${"a".repeat(28)}_.com`,
      `${"a1".repeat(14)}_`,
      `${"a.".repeat(50_000)}zz`,
      "@".repeat(100_000),
    ];
    const started = performance.now();
    for (const word of hostile) {
      typedSites([word]);
    }
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("consentOpen is linear on hostile addresses", () => {
  it("reads a 100,000-character address of every awkward shape in well under a second", () => {
    const rows = [
      `https://accounts.google.com/o/oauth2/v2/auth?${"&".repeat(100_000)}`,
      `https://accounts.google.com/o/oauth2/v2/auth?${"a=1&".repeat(25_000)}client_id=1`,
      `https://accounts.google.com/o/oauth2/v2/auth?client_id=1&response_type=code&redirect_uri=${enc("https://zapier.com/")}${"%".repeat(100_000)}`,
      `https://${"a.".repeat(50_000)}com/`,
      `https://${"a".repeat(100_000)}_`,
      `https://${"a.a".repeat(33_000)}_`,
      `https://accounts.evil.example/${"/".repeat(100_000)}`,
      `https://accounts.zapier.com/${"oauth/".repeat(20_000)}`,
      `https://accounts.evil.example/x?${"redirect_uri=%0&".repeat(10_000)}`,
      `https://accounts.google.com/o/oauth2/v2/auth?continue=${"continue%3D".repeat(10_000)}`,
      `https://accounts.google.com/o/oauth2/v2/auth?client_id=1&response_type=${"code+".repeat(20_000)}&redirect_uri=${back("zapier.com")}`,
      `https://${"a".repeat(100_000)}.zapier.com/x`,
      "https://".repeat(10_000),
      // the values and paths read by decoding: deep and long escapes, an address hidden in a long path, a long scope, a fragment, a host that is all labels
      `https://accounts.google.com/o/oauth2/v2/auth?client_id=1&response_type=code&redirect_uri=${back("zapier.com")}&state=${"%25".repeat(50_000)}2F`,
      `https://login.zapier.com/${"%2F".repeat(30_000)}`,
      `https://login.zapier.com/${"a/".repeat(50_000)}login`,
      `https://login.zapier.com/login?${"a=%25252525".repeat(10_000)}`,
      `https://login.zapier.com/login#${"a".repeat(100_000)}`,
      `https://accounts.google.com/o/oauth2/v2/auth?client_id=1&response_type=code&redirect_uri=${enc(`https://${"a.".repeat(50_000)}zapier.com/`)}`,
      `https://accounts.google.com/o/oauth2/v2/auth?client_id=1&response_type=code&redirect_uri=${enc(`https://${"a".repeat(100_000)}.zapier.com/`)}`,
      `https://${"a.".repeat(50_000)}zapier.com/login`,
    ];
    const started = performance.now();
    for (const address of rows) {
      expect(consentOpen(address, ZAPIER), address.slice(0, 80)).toBe(false);
    }
    // a long scope and a long plain name are whole requests and open
    expect(consentOpen(`${G}&scope=${"openid+".repeat(20_000)}&${"x".repeat(50_000)}`, ZAPIER)).toBe(true);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("reads a request against 100,000 typed sites without walking them", () => {
    const many = new Set<string>(Array.from({ length: 100_000 }, (_, at) => `site${at}.example.com`));
    many.add("zapier.com");
    const started = performance.now();
    for (let round = 0; round < 50; round += 1) {
      expect(consentOpen(G, many)).toBe(true);
      expect(consentOpen(gReturning("https://evil.example.org/cb"), many)).toBe(false);
      expect(consentOpen("https://login.zapier.com/login", many)).toBe(true);
    }
    expect(performance.now() - started).toBeLessThan(500);
  });
});

// The live shapes: Google's account chooser and its hops carry the site that asked (`app_domain`) and a `continue` into the consent step, which are addresses that must agree.
describe("a provider page is open on any hop when its addresses agree with the typed site", () => {
  const Client = "123-example.apps.googleusercontent.com";
  const Return = "https://www.example.com/api/auth/callback/google";
  const consent = (extra = ""): string =>
    `https://accounts.google.com/signin/oauth/v3/consent?authuser=0&part=AJi8hAN&client_id=${Client}&redirect_uri=${enc(Return)}${extra}#`;
  const chooser = (
    over: { readonly app?: string; readonly cont?: string; readonly client?: string; readonly ret?: string; readonly path?: string } = {},
  ): string =>
    `https://accounts.google.com${over.path ?? "/v3/signin/accountchooser"}?client_id=${over.client ?? Client}&redirect_uri=${enc(over.ret ?? Return)}&response_type=code` +
    `&scope=openid&state=s1&service=lso&flowName=GeneralOAuthFlow&opparams=%253F&dsh=S1&o2v=2&app_domain=${enc(over.app ?? "https://www.example.com")}` +
    `&continue=${enc(over.cont ?? consent())}`;
  const typed = typedOf("example.com");

  it("opens the chooser, the identifier step and Microsoft's picker for the typed site", () => {
    expect(consentOpen(chooser(), typed)).toBe(true);
    expect(consentOpen(chooser({ path: "/v3/signin/identifier" }), typed)).toBe(true);
    const picker = `https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=ms-1&response_type=code&redirect_uri=${enc(Return)}&prompt=select_account`;
    expect(consentOpen(picker, typed)).toBe(true);
  });

  it.each([
    ["another site's return", chooser({ ret: "https://evil.com/cb", app: "https://evil.com" })],
    ["an app_domain off the typed site", chooser({ app: "https://evil.com" })],
    ["an app_domain with a path", chooser({ app: "https://www.example.com/x" })],
    ["a continue with another client", chooser({ cont: consent().replace(Client, "other-client") })],
    ["a continue with a return of its own", chooser({ cont: consent().replace(enc(Return), enc("https://evil.com/cb")) })],
    ["a continue off the provider", chooser({ cont: `https://evil.com/signin/oauth/v3/consent?client_id=${Client}` })],
    ["a continue outside the namespace", chooser({ cont: `https://accounts.google.com/adminconsent?client_id=${Client}` })],
    ["an adminconsent path", chooser({ path: "/signin/oauth/adminconsent" })],
  ])("is closed for %s", (_name, address) => {
    expect(consentOpen(address, typed)).toBe(false);
  });

  it("is closed when the person typed no site, or another", () => {
    expect(consentOpen(chooser(), typedOf())).toBe(false);
    expect(consentOpen(chooser(), typedOf("zapier.com"))).toBe(false);
  });
});

describe("a later page of an open provider flow", () => {
  const flow = { host: "accounts.google.com", client: "client-1" };
  const at = (query: string, path = "/signin/oauth/id") => `https://accounts.google.com${path}${query}`;

  it("is open with no query, the same client, or only Google's plain display and routing params", () => {
    for (const open of [at(""), at("?authuser=0&hl=en"), at("?client_id=client-1&flowName=GlifWebSignIn&service=lso&o2v=2&dsh=x&ifkv=y&ddm=1")]) {
      expect(providerHop(open, flow), open).toBe(true);
    }
  });

  it("is closed when it holds a request of its own, a token or any param not known to be plain", () => {
    for (const closed of [
      at("?part=AJi4"),
      at("?request_uri=urn%3Aietf%3Aparams%3Aoauth%3Arequest_uri%3Aabc", "/o/oauth2/v2/auth"),
      at("?state=x"),
      at("?login_hint=a"),
      at("?authuser=0&redirect_uri=https%3A%2F%2Fevil.example%2Fcb"),
      at("?client_id=client-2"),
      at("?Part=x"),
    ]) {
      expect(providerHop(closed, flow), closed).toBe(false);
    }
  });
});
