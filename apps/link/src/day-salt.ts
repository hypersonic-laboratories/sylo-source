// The day's salt for page-view visitors (views.ts): random, made by the first view of a UTC day and deleted when that day ends, so a visitor's
// hash cannot be rebuilt or followed across days, not even by us. One object per UTC day, named by the date.
import { DurableObject } from "cloudflare:workers";

const DAY_MS = 86_400_000;
const SALT = "salt";

export class DaySalt extends DurableObject {
  /** The salt of `day` (YYYY-MM-DD), made on the first ask; the alarm that deletes it is set with it, for the day's end. */
  async salt(day: string): Promise<string> {
    const kept = await this.ctx.storage.get<string>(SALT);
    if (kept !== undefined) {
      return kept;
    }
    const salt = [...crypto.getRandomValues(new Uint8Array(32))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    await this.ctx.storage.put(SALT, salt);
    await this.ctx.storage.setAlarm(Date.parse(`${day}T00:00:00Z`) + DAY_MS);
    return salt;
  }

  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}
