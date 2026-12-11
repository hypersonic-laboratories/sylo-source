// On the web a <video>'s play() returns a promise the browser rejects when it won't play (an autoplay policy, Safari in Low Power Mode:
// NotAllowedError) or when a pause or a new source cuts the play short (AbortError). expo-video's web player calls play() and drops that
// promise, and the filmed creatures pause, pool and swap their videos all the time, so each refusal was an unhandled rejection from the
// web build (GlitchTip 6: an Error with no frames, as Safari's DOMExceptions carry no stack). Patching expo-video would change the path
// pnpm installs it at, which phones' native fingerprint reads, and cut the installed builds off from updates; so the app marks each
// play() promise handled instead. The promise is returned as it was: whoever awaits it still sees the refusal.

type Playable = { play(): Promise<void> | undefined };

/** Marks each play() promise of `media` handled, once; the same promise goes back to the caller. Answers whether it was installed. */
export function quietMediaPlay(media: { prototype: Playable } | undefined): boolean {
  if (media === undefined) {
    return false;
  }
  const proto = media.prototype as Playable & { syloQuietPlay?: true };
  if (proto.syloQuietPlay === true) {
    return false;
  }
  const play = proto.play;
  Object.defineProperty(proto, "play", {
    configurable: true,
    writable: true,
    enumerable: false,
    value(this: Playable): Promise<void> | undefined {
      const playing = play.call(this);
      // a catch marks the promise handled; the caller keeps the promise itself, refusal and all
      playing?.catch(() => undefined);
      return playing;
    },
  });
  Object.defineProperty(proto, "syloQuietPlay", { value: true, enumerable: false });
  return true;
}

/** Installs it where the platform has media elements: the web build; phones have none. */
export function installQuietMediaPlay(): void {
  quietMediaPlay(Reflect.get(globalThis, "HTMLMediaElement") as { prototype: Playable } | undefined);
}
