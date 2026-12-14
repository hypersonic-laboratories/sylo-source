// biome-ignore-all lint/security/noSecrets: made-up Checkout and portal session ids, which only look random to the check.
// What a response could name as Stripe's page, for the tests of what the app opens (./stripe-page.ts and the openers that take it). "The parser" is the
// WHATWG URL parser that checks it; "RFC 3986" is how iOS reads an address it is handed, percent-encoding what that grammar does not allow.

/** A URL the app opens nothing for, and what each parser reads in it. */
export type Refused = { readonly url: string; readonly why: string };

export const REFUSED: readonly Refused[] = [
  {
    url: "https://checkout.stripe.com\\@evil.example/c/pay",
    why: "the parser reads `\\` as `/` (host checkout.stripe.com); RFC 3986 encodes it, so checkout.stripe.com%5C is user info and evil.example the host",
  },
  { url: "https://checkout.stripe.com\\\\@evil.example", why: "two backslashes: the same two readings" },
  { url: "https://evil.example\\@checkout.stripe.com/c/pay", why: "the parser's host is evil.example, RFC 3986's checkout.stripe.com" },
  { url: "https://checkout.stripe.com/c/pay\\..\\..\\x", why: "the parser reads `\\` in the path as `/`, `..` included (it opens /x); RFC 3986 encodes it" },
  { url: "https://checkout.stripe.com:443/c/pay", why: "the parser drops the default port it was given; RFC 3986 keeps it" },
  { url: "https://checkout.stripe.com:8443/c/pay", why: "another port" },
  { url: "https://checkout.stripe.com:/c/pay", why: "an empty port: the parser drops it, RFC 3986 keeps the colon" },
  { url: "https://nobody@checkout.stripe.com/c/pay", why: "user info" },
  { url: "https://@checkout.stripe.com/c/pay", why: "empty user info: the parser drops it, RFC 3986 keeps it" },
  { url: "https://:@checkout.stripe.com/c/pay", why: "an empty name and password" },
  { url: "https://checkout.stripe.com@evil.example/c/pay", why: "the host is evil.example to every parser" },
  { url: "https://CHECKOUT.stripe.com/c/pay", why: "the parser lowercases the host, RFC 3986 keeps it as written" },
  { url: "HTTPS://checkout.stripe.com/c/pay", why: "a mixed-case scheme, which the parser lowercases" },
  { url: "https://checkout%2Estripe.com/c/pay", why: "the parser decodes %2E in the host (checkout.stripe.com); RFC 3986 keeps the escape in the name" },
  { url: "https://checkout.stripe.com%2eevil.example/c/pay", why: "the decoded host is checkout.stripe.com.evil.example" },
  { url: "https://checkout.stripe.com./c/pay", why: "a trailing dot: the parser keeps it, and the host is not one of Stripe's two" },
  { url: "https:checkout.stripe.com/c/pay", why: "the parser supplies the slashes of a special scheme; RFC 3986 reads no host at all" },
  { url: "https:/checkout.stripe.com/c/pay", why: "one slash: the same" },
  { url: "https:///checkout.stripe.com/c/pay", why: "three slashes: the parser skips the third, RFC 3986 reads an empty host" },
  {
    url: "https://checkout.stripe.com?x=@evil.example",
    why: "an authority not closed by a slash: the parser and RFC 3986 end it at `?` or `#`, a lenient parser may not",
  },
  { url: "https://checkout.stripe.com#@evil.example", why: "the same, at a fragment" },
  { url: " https://checkout.stripe.com/c/pay", why: "a leading space, which the parser trims" },
  { url: "https://checkout.stripe.com/c/pay ", why: "a trailing space" },
  { url: "https://checkout.stri\tpe.com/c/pay", why: "the parser drops a tab anywhere (host checkout.stripe.com); RFC 3986 encodes it into the host" },
  { url: "https://checkout.stripe.co\nm/c/pay", why: "the parser drops a newline anywhere; the same" },
  { url: "https://checkout.stripe.c\rom/c/pay", why: "a carriage return: the same" },
  { url: "https://checkout.stripe.com/c/pay\u007f", why: "DEL, which the parser encodes" },
  { url: "https://checkout.stripe.com/c/pay\u0000", why: "a NUL, which a string trim keeps, the parser encodes and a C string ends at" },
  {
    url: "https://checkout.str\u0456pe.com/c/pay",
    why: "a Cyrillic look-alike letter: Node's parser writes the host as punycode, the one the app runs on keeps the letter",
  },
  {
    url: "https://\uff43heckout.stripe.com/c/pay",
    why: "a full-width letter: Node's parser maps it to `c` (host checkout.stripe.com), the one the app runs on keeps it",
  },
  { url: "https://xn--checkut-ejg.stripe.com/c/pay", why: "the punycode of a look-alike with a Cyrillic letter, which is another host" },
  { url: "https://checkout.stripe.com.evil.example/c/pay", why: "another host that starts with Stripe's" },
  { url: "https://stripe.com.example/x", why: "another host" },
  { url: "https://evilstripe.com/x", why: "another host" },
  { url: "https://dashboard.stripe.com/x", why: "a host of Stripe's that serves no page the backend hands back" },
  { url: "https://CHECKOUT.STRIPE.COM.EVIL/X", why: "another host" },
  { url: "http://checkout.stripe.com/c/pay", why: "not https" },
  { url: "javascript://checkout.stripe.com/%0aalert(1)", why: "a script whose host reads as Stripe's" },
  { url: "intent://checkout.stripe.com/#Intent;scheme=https;end", why: "Android's intent scheme" },
  { url: "data:text/html,x", why: "a data URL" },
  { url: "javascript:alert(1)", why: "a script" },
  { url: "sylo://settings/plan", why: "the app's own scheme" },
  { url: "not a url", why: "no URL" },
  { url: "", why: "nothing" },
];

/** Ordinary Checkout and portal URLs, a path, a query and a fragment among them, already written as the parser writes them: opened exactly as given. */
export const ACCEPTED: readonly string[] = [
  "https://checkout.stripe.com/c/pay/cs_test_a1B2c3D4#fidkdWxOYHwnPyd1blpxYHZxWjA0",
  "https://checkout.stripe.com/c/pay/cs_test_a1B2c3D4?locale=es#fid%2FabC%3D",
  "https://billing.stripe.com/p/session/test_YWNjdF8x",
  "https://billing.stripe.com/p/session/test_YWNjdF8x/flow?step=confirm",
  // an `@` after the first slash is in the path, query or fragment to every parser
  "https://checkout.stripe.com/c/pay/cs_test_1?a=b@c#d@e",
];

/** Stripe's pages, written with the bare host, whose path, query or fragment the parser writes otherwise: opened as the parser writes them. */
export const NORMALIZED: readonly { readonly url: string; readonly opened: string }[] = [
  { url: "https://checkout.stripe.com/c/x/../pay/cs_test_1", opened: "https://checkout.stripe.com/c/pay/cs_test_1" },
  { url: "https://checkout.stripe.com/c/pay/{cs_test_1}", opened: "https://checkout.stripe.com/c/pay/%7Bcs_test_1%7D" },
  { url: 'https://billing.stripe.com/p/session/test_1?to="plan"', opened: "https://billing.stripe.com/p/session/test_1?to=%22plan%22" },
  { url: "https://checkout.stripe.com/c/pay/cs_test_1#<b>", opened: "https://checkout.stripe.com/c/pay/cs_test_1#%3Cb%3E" },
];
