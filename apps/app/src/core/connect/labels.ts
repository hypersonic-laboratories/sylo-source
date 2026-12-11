// How this device names a connected account on an approval card (client protocol, rule 96; connectors spec, rule 11): the label of the record the
// card's `connection` names, as this device last read the person's connections. A connection it doesn't know yet makes it read them again.
import type { ConnectDevice, ConnectionView } from "./accounts.ts";

export class ConnectionLabels {
  #labels: ReadonlyMap<string, string> = new Map();
  readonly #listeners = new Set<() => void>();
  #read: (() => Promise<readonly ConnectionView[]>) | undefined;
  #reading: Promise<void> | undefined;

  /** The label of connection `id`, or undefined while this device hasn't read it; reading the connections again then, one read at a time. */
  readonly label = (id: string): string | undefined => {
    const known = this.#labels.get(id);
    if (known === undefined) {
      this.#readAgain();
    }
    return known;
  };

  /** Hears whenever the labels change, as a card's words may then: returns what stops it. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** How to read the person's connections when a card names one this device doesn't know. */
  readWith(read: () => Promise<readonly ConnectionView[]>): void {
    this.#read = read;
  }

  /** `device`, its reads also teaching these labels: the connect core's refreshes keep them current. */
  watching(device: ConnectDevice): ConnectDevice {
    return {
      ensureEpoch: () => device.ensureEpoch(),
      ...(device.listCustom === undefined ? {} : { listCustom: device.listCustom }),
      ...(device.signPermissions === undefined ? {} : { signPermissions: device.signPermissions }),
      ...(device.signPreapproval === undefined ? {} : { signPreapproval: device.signPreapproval }),
      ...(device.signPreapprovalRenewal === undefined ? {} : { signPreapprovalRenewal: device.signPreapprovalRenewal }),
      list: async () => {
        const views = await device.list();
        this.learn(views);
        return views;
      },
    };
  }

  /** Takes a read of the person's connections, telling the listeners when a label changed. */
  learn(views: readonly ConnectionView[]): void {
    const labels = new Map(views.map((view) => [view.id, view.label]));
    const same = labels.size === this.#labels.size && [...labels].every(([id, label]) => this.#labels.get(id) === label);
    this.#labels = labels;
    if (!same) {
      for (const listener of [...this.#listeners]) {
        listener();
      }
    }
  }

  #readAgain(): void {
    const read = this.#read;
    if (read === undefined || this.#reading !== undefined) {
      return;
    }
    // A read that fails leaves the card naming "your connected account" until the next one.
    this.#reading = read()
      .then((views) => this.learn(views))
      .catch(() => undefined)
      .finally(() => {
        this.#reading = undefined;
      });
  }
}
