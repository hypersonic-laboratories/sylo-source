// The newest picture of a task's view, kept where nothing draws from it unasked: see views.ts and the stage's SealedPicture.
//
// A page that is changing sends a picture many times a second, faster than a phone draws them (a picture is a JPEG to decode and a stage to lay out), and a
// screen that was told of each one drew each: the phone's JavaScript never caught up, every draw met the next picture already waiting, and React gave up on
// the loop ("Maximum update depth exceeded", a blank app). So a picture that comes is only put here, and whoever draws it asks for the newest when it is
// ready for one: the stream's pace is no longer the screen's, and a screen that is busy draws nothing for the pictures it will not have time to show.

import type { Picture } from "./sealed.ts";

export class PictureSlot {
  #latest: Picture | undefined;
  #view = 0;
  #held: boolean = false;
  readonly #listeners = new Set<() => void>();

  /**
   * Which view the pictures are of: a number that moves on each time a view ends (`clear`). A stage that began on another view's pictures begins again
   * from this one's, instead of carrying the old one's layers into it.
   */
  view(): number {
    return this.#view;
  }

  /** The newest picture that came, or none since the view began (or ended). */
  latest(): Picture | undefined {
    return this.#latest;
  }

  /** A picture came: it is the newest, and whoever is waiting for one is told (they draw from `latest`, or leave it while they are busy). */
  put(picture: Picture): void {
    this.#latest = picture;
    this.#held = false;
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }

  /**
   * A picture came that nobody is looking at (the app is in the background, its view kept for a short trip): it is the newest, and nobody is told, so
   * nothing draws it. `release` tells them when the app is back in front, for a page that went still while it was away sends no picture after the return.
   */
  hold(picture: Picture): void {
    this.#latest = picture;
    this.#held = true;
  }

  /** The app is back in front: whoever waits for a picture is told of the one held, if any came meanwhile. Returns it. */
  release(): Picture | undefined {
    if (!this.#held) {
      return undefined;
    }
    this.#held = false;
    const picture = this.#latest;
    for (const listener of [...this.#listeners]) {
      listener();
    }
    return picture;
  }

  /** The view ended: its last picture is not left to be drawn as if it were live. */
  clear(): void {
    this.#latest = undefined;
    this.#held = false;
    this.#view += 1;
  }

  /** Told of every picture that comes (a light call: it is made at the stream's pace, so it only notes that one is there). */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
