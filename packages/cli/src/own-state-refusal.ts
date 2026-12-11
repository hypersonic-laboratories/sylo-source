// What a store throws for a note it did not keep because it is about their Sylo's own working state (a login it holds or used, a browser or device it used, what
// is paired, a test or task it ran) and not about the person's life. The commands answer it in fixed words. Nothing was written.

/** What a store throws for a note that is Sylo's own working state. */
export class OwnStateNote extends Error {
  constructor() {
    super("own working state");
    this.name = "OwnStateNote";
  }
}
