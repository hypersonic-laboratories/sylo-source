// Google's reCAPTCHA on the web, which Firebase requires before it texts a code: an invisible widget, rendered into an element of the page and
// run when the person asks for the text. Loaded only when the phone step shows, from Google's own address, as Firebase's own web SDK does.

const SCRIPT_URL = "https://www.google.com/recaptcha/api.js?render=explicit";
/** How long a challenge may stay open before the step gives up on it. */
const CHALLENGE_MS = 120_000;

/** Google's option names, hyphens and all. */
interface RenderOptions {
  readonly sitekey: string;
  readonly size: "invisible";
  readonly callback: (token: string) => void;
  readonly "error-callback": () => void;
  readonly "expired-callback": () => void;
}

interface Grecaptcha {
  ready(callback: () => void): void;
  render(element: string | HTMLElement, options: RenderOptions): number;
  execute(widget: number): void;
  reset(widget: number): void;
}

function grecaptcha(): Grecaptcha | undefined {
  return (globalThis as { readonly grecaptcha?: Grecaptcha }).grecaptcha;
}

let loading: Promise<Grecaptcha> | undefined;

/** Google's script, loaded once into the page. */
function load(): Promise<Grecaptcha> {
  loading ??= new Promise<Grecaptcha>((resolve, reject) => {
    const loaded = grecaptcha();
    if (loaded !== undefined) {
      loaded.ready(() => resolve(loaded));
      return;
    }
    const script = document.createElement("script");
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => {
      const api = grecaptcha();
      if (api === undefined) {
        reject(new Error("reCAPTCHA didn't load"));
      } else {
        api.ready(() => resolve(api));
      }
    };
    script.onerror = () => reject(new Error("reCAPTCHA didn't load"));
    document.head.appendChild(script);
  });
  loading.catch(() => {
    loading = undefined;
  });
  return loading;
}

/** A token from an invisible reCAPTCHA in the element with this id, for the Firebase project's site key. */
export async function recaptchaToken(elementId: string, siteKey: string): Promise<string> {
  const api = await load();
  const element = document.getElementById(elementId);
  if (element === null) {
    throw new Error("no element for reCAPTCHA");
  }
  return new Promise<string>((resolve, reject) => {
    // A challenge the person closes calls nothing back, so a deadline frees the step to try again.
    const deadline = setTimeout(() => reject(new Error("reCAPTCHA wasn't finished")), CHALLENGE_MS);
    const settle = (outcome: () => void) => () => {
      clearTimeout(deadline);
      outcome();
    };
    element.replaceChildren();
    const widget = api.render(element, {
      sitekey: siteKey,
      size: "invisible",
      callback: (token) => settle(() => resolve(token))(),
      "error-callback": settle(() => reject(new Error("reCAPTCHA couldn't run"))),
      "expired-callback": settle(() => reject(new Error("reCAPTCHA expired"))),
    });
    api.execute(widget);
  });
}
