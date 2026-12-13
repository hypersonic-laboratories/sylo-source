// The desktop host's copy of the session, forgotten at sign-out before the page ends the session at the backend. The hands store says how
// (`setSessionForgetter`), so the sign-out reaches it with no import of the store: nothing happens where there is no host.

/** The longest a sign-out waits for the host to forget the session: a host that doesn't answer must not hold the sign-out back. */
export const FORGET_WITHIN_MS = 5000;

let forgetter: (() => Promise<unknown>) | undefined;

/** Where the host is told to forget the session. */
export function setSessionForgetter(forget: (() => Promise<unknown>) | undefined): void {
  forgetter = forget;
}

/** Tells the host to forget the session, and waits for it for at most `FORGET_WITHIN_MS`. Never rejects. */
export async function releaseHostSession(): Promise<void> {
  const forget = forgetter;
  if (forget === undefined) {
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, FORGET_WITHIN_MS);
  });
  try {
    await Promise.race([
      forget().then(
        () => undefined,
        () => undefined,
      ),
      gaveUp,
    ]);
  } finally {
    clearTimeout(timer);
  }
}
