// The person's own desktop (the browser-box spec, rule 51): the held window goes to a second desktop the display shows alone. The window manager
// focuses no window of another desktop and opens every Chrome window on the first, so neko's keys and pointer stay in the held window.
import { spawn } from "node:child_process";

/** The window manager's desktops, counted from 0: every window lives on `HOME`; the held window, while it is held, on `PERSON`. */
const HOME = 0;
const PERSON = 1;
const RUN_MS = 3000;

/** Runs `xdotool` with these arguments and answers its output, or fails. */
export type Xdotool = (args: readonly string[]) => Promise<string>;

/** An X window: its id, and where it is and how big, in the screen's pixels. */
export interface ScreenWindow {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** `xdotool` on the box's display, with the environment the broker gives its children (it names the display). */
export function xdotool(env: Readonly<Record<string, string | undefined>>): Xdotool {
  return (args) =>
    new Promise((resolve, reject) => {
      const child = spawn("xdotool", args, { stdio: ["ignore", "pipe", "ignore"], env });
      let out = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), RUN_MS);
      child.stdout.on("data", (chunk: Buffer) => {
        out += chunk.toString("utf8");
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) {
          resolve(out);
        } else {
          reject(new Error(`xdotool ${args[0] ?? ""} exited ${code}`));
        }
      });
    });
}

export class Desktops {
  readonly #run: Xdotool;
  /** The X windows on the person's desktop, while a hold is on. */
  readonly #held = new Set<string>();
  /** Every Chrome window on the first desktop when the hold began: a window that appeared since is none of these. */
  readonly #seen = new Set<string>();
  #holding: boolean = false;
  #counted: boolean = false;

  constructor(run: Xdotool) {
    this.#run = run;
  }

  get holding(): boolean {
    return this.#holding;
  }

  /** The X window the window manager has active: the one just activated. */
  async active(): Promise<string | undefined> {
    const id = (await this.#run(["getactivewindow"]).catch(() => "")).trim();
    return /^\d+$/.test(id) ? id : undefined;
  }

  /**
   * The hold begins: `windows` go to the person's desktop and the display shows it. Undone, as far as it got, when a step fails, so the
   * display never shows the person's desktop without the held window on it.
   */
  async hold(windows: readonly string[]): Promise<void> {
    if (windows.length === 0) {
      throw new Error("no window to hold");
    }
    for (const id of await this.#chromeWindows()) {
      this.#seen.add(id);
    }
    try {
      if (!this.#counted) {
        await this.#run(["set_num_desktops", "2"]);
        this.#counted = true;
      }
      for (const id of windows) {
        await this.#run(["set_desktop_for_window", id, String(PERSON)]);
        this.#held.add(id);
      }
      await this.#run(["set_desktop", String(PERSON)]);
      this.#holding = true;
    } catch (error) {
      await this.release();
      throw error;
    }
  }

  /** A window the held window's page opened during the hold joins the person's desktop; back on the first if the hold ended meanwhile. */
  async give(id: string): Promise<void> {
    if (!this.#holding) {
      return;
    }
    await this.#run(["set_desktop_for_window", id, String(PERSON)]);
    if (this.#holding) {
      this.#held.add(id);
    } else {
      await this.#run(["set_desktop_for_window", id, String(HOME)]).catch(() => undefined);
    }
  }

  /** The Chrome windows on the first desktop that weren't there when the hold began, where they are and how big: what a page opened since. */
  async appeared(): Promise<ScreenWindow[]> {
    const found: ScreenWindow[] = [];
    for (const id of await this.#chromeWindows()) {
      const place = this.#seen.has(id) ? undefined : await this.#geometry(id);
      if (place !== undefined) {
        found.push(place);
      }
    }
    return found;
  }

  /** An X window's name, as Chrome sets it from the page's title; empty when it has gone. */
  async name(id: string): Promise<string> {
    return (await this.#run(["getwindowname", id]).catch(() => "")).replace(/\n$/, "");
  }

  /** Whether no other Chrome window on the first desktop has this one's name: one the box can tell apart by its title. */
  async unique(id: string): Promise<boolean> {
    const name = await this.name(id);
    for (const other of await this.#chromeWindows()) {
      if (other !== id && (await this.name(other)) === name) {
        return false;
      }
    }
    return name !== "";
  }

  /** Whether the display still shows the person's desktop, during a hold: nothing the person can press changes it, and this checks it. */
  async intact(): Promise<boolean> {
    return this.#holding && (await this.#run(["get_desktop"]).catch(() => "")).trim() === String(PERSON);
  }

  /** Every Chrome window back on the first desktop and the display showing it, whatever a broker before this one left: a box starts unheld. */
  async reset(): Promise<void> {
    this.#holding = false;
    this.#held.clear();
    this.#seen.clear();
    const out = await this.#run(["search", "--desktop", String(PERSON), "--class", "Google-chrome"]).catch(() => "");
    for (const id of out.split(/\s+/).filter((each) => /^\d+$/.test(each))) {
      await this.#run(["set_desktop_for_window", id, String(HOME)]).catch(() => undefined);
    }
    await this.#run(["set_desktop", String(HOME)]).catch(() => undefined);
  }

  /** The hold ends: every window goes back to the first desktop, and the display shows it. Each step is tried whatever the last did. */
  async release(): Promise<void> {
    const back = [...this.#held];
    this.#held.clear();
    this.#seen.clear();
    this.#holding = false;
    for (const id of back) {
      await this.#run(["set_desktop_for_window", id, String(HOME)]).catch(() => undefined);
    }
    await this.#run(["set_desktop", String(HOME)]).catch(() => undefined);
  }

  // Chrome's own windows the window manager keeps, on the first desktop: those a page or the box can open while the person holds another.
  async #chromeWindows(): Promise<string[]> {
    const out = await this.#run(["search", "--desktop", String(HOME), "--class", "Google-chrome"]).catch(() => "");
    return out.split(/\s+/).filter((id) => /^\d+$/.test(id));
  }

  async #geometry(id: string): Promise<ScreenWindow | undefined> {
    const out = await this.#run(["getwindowgeometry", "--shell", id]).catch(() => "");
    const value = (name: string): number => Number(out.match(new RegExp(`^${name}=(-?\\d+)$`, "m"))?.at(1) ?? Number.NaN);
    const place = { id, x: value("X"), y: value("Y"), width: value("WIDTH"), height: value("HEIGHT") };
    return Object.values(place).every((each) => typeof each === "string" || Number.isFinite(each)) ? place : undefined;
  }
}
