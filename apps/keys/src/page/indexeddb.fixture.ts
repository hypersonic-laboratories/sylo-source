// An IndexedDB for the store's tests: one database, one object store, and the parts of the API `store.ts` uses. It is event-driven as the real
// one is (every callback comes on a later microtask), and it can do what a browser does to a page's storage: be deleted or upgraded by another
// tab (`versionchange`), be closed under the page (`close`), refuse a write for quota, and hold a commit or an open.

interface Log {
  readonly mode: string;
  readonly wrote: string[];
  outcome: "pending" | "committed" | "aborted";
}

type Handler = (() => void) | null;

class FakeRequest<T> {
  result!: T;
  error: DOMException | null = null;
  onsuccess: Handler = null;
  onerror: Handler = null;
  onupgradeneeded: Handler = null;
  onblocked: Handler = null;
}

class FakeTransaction {
  error: DOMException | null = null;
  oncomplete: Handler = null;
  onerror: Handler = null;
  onabort: Handler = null;
  readonly #writes = new Map<string, Uint8Array | CryptoKey>();
  readonly #adds = new Set<string>();
  readonly #deletes = new Set<string>();
  #over: boolean = false;

  readonly fake: FakeIdb;
  readonly log: Log;

  constructor(fake: FakeIdb, log: Log) {
    this.fake = fake;
    this.log = log;
    queueMicrotask(() => void this.#commit());
  }

  objectStore(): {
    add(value: Uint8Array | CryptoKey, key: string): void;
    put(value: Uint8Array | CryptoKey, key: string): void;
    get(key: string): FakeRequest<Uint8Array | CryptoKey | undefined>;
    delete(key: string): void;
  } {
    return {
      add: (value, key) => {
        this.log.wrote.push(key);
        this.#adds.add(key);
        this.#writes.set(key, value instanceof Uint8Array ? new Uint8Array(value) : value);
      },
      put: (value, key) => {
        this.log.wrote.push(key);
        this.#writes.set(key, value instanceof Uint8Array ? new Uint8Array(value) : value);
      },
      delete: (key) => {
        this.log.wrote.push(key);
        this.#writes.delete(key);
        this.#deletes.add(key);
      },
      get: (key) => {
        const request = new FakeRequest<Uint8Array | CryptoKey | undefined>();
        queueMicrotask(() => {
          request.result = this.fake.data?.get(key);
          request.onsuccess?.();
        });
        return request;
      },
    };
  }

  abort(): void {
    this.#end("aborted", new DOMException("The transaction was aborted.", "AbortError"));
  }

  #end(outcome: "committed" | "aborted", error?: DOMException): void {
    if (this.#over) {
      return;
    }
    this.#over = true;
    this.log.outcome = outcome;
    if (outcome === "committed") {
      for (const key of this.#deletes) {
        this.fake.data?.delete(key);
      }
      for (const [key, value] of this.#writes) {
        this.fake.data?.set(key, value);
      }
      this.oncomplete?.();
    } else {
      this.error = error ?? null;
      this.onabort?.();
    }
  }

  async #commit(): Promise<void> {
    if (this.log.mode !== "readwrite") {
      this.#over = true;
      this.log.outcome = "committed";
      return;
    }
    const held = this.fake.nextCommit.shift();
    await this.fake.commitGate;
    await held;
    if ([...this.#adds].some((key) => this.fake.data?.has(key))) {
      // An add of a name that is stored: the request fails, and the transaction with it.
      this.error = new DOMException("A record with that key exists.", "ConstraintError");
      this.onerror?.();
      this.#end("aborted", this.error);
    } else if (this.fake.quotaExceeded) {
      this.#end("aborted", new DOMException("The quota has been exceeded.", "QuotaExceededError"));
    } else {
      this.#end("committed");
    }
  }
}

class FakeConnection {
  closed: boolean = false;
  onversionchange: Handler = null;
  onclose: Handler = null;
  readonly objectStoreNames = { contains: (name: string) => this.fake.data !== undefined && name === "keys" };

  readonly fake: FakeIdb;

  constructor(fake: FakeIdb) {
    this.fake = fake;
  }

  createObjectStore(): void {
    this.fake.data ??= new Map();
  }

  transaction(_name: string, mode: string): FakeTransaction {
    if (this.closed) {
      throw new DOMException("The database connection is closing.", "InvalidStateError");
    }
    const log: Log = { mode, wrote: [], outcome: "pending" };
    this.fake.transactions.push(log);
    return new FakeTransaction(this.fake, log);
  }

  close(): void {
    this.closed = true;
    this.fake.connections.delete(this);
  }
}

export class FakeIdb {
  /** The object store's records; undefined while the database doesn't exist. */
  data: Map<string, Uint8Array | CryptoKey> | undefined;
  readonly connections = new Set<FakeConnection>();
  readonly transactions: Log[] = [];
  /** Commits wait for this. */
  commitGate: Promise<void> = Promise.resolve();
  quotaExceeded: boolean = false;
  /** Holds the next write's commit alone, whatever follows it. */
  readonly nextCommit: Promise<void>[] = [];
  /** While true, an open reports `blocked` and goes on: it succeeds when `finishOpen` is called. */
  blockOpens: boolean = false;
  /** While true, an open does nothing at all until `finishOpen`. */
  hangOpens: boolean = false;
  readonly #waiting: (() => void)[] = [];

  /** Holds every commit until the returned function is called. */
  holdCommits(): () => void {
    let release: () => void = () => {};
    this.commitGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return release;
  }

  holdNextCommit(): () => void {
    let release: () => void = () => {};
    this.nextCommit.push(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    return release;
  }

  open(_name: string, _version: number): FakeRequest<FakeConnection> {
    const request = new FakeRequest<FakeConnection>();
    const finish = (): void => {
      const connection = new FakeConnection(this);
      request.result = connection;
      this.connections.add(connection);
      if (this.data === undefined) {
        request.onupgradeneeded?.();
        this.data ??= new Map();
      }
      request.onsuccess?.();
    };
    queueMicrotask(() => {
      if (this.hangOpens) {
        this.#waiting.push(finish);
      } else if (this.blockOpens) {
        request.onblocked?.();
        this.#waiting.push(finish);
      } else {
        finish();
      }
    });
    return request;
  }

  /** Lets every open that was held go on to success. */
  finishOpen(): void {
    this.blockOpens = false;
    this.hangOpens = false;
    for (const finish of this.#waiting.splice(0)) {
      finish();
    }
  }

  /** Another tab deletes the database (a sign-out): every connection hears `versionchange`. Whether any stayed open, which would block it. */
  deleteFromOtherTab(): boolean {
    for (const connection of [...this.connections]) {
      connection.onversionchange?.();
    }
    const blocked = this.connections.size > 0;
    if (!blocked) {
      this.data = undefined;
    }
    return blocked;
  }

  /** `deleteDatabase`: every connection hears `versionchange` and (as store.ts does) closes; the data then goes. */
  deleteDatabase(_name: string): FakeRequest<undefined> {
    const request = new FakeRequest<undefined>();
    queueMicrotask(() => {
      for (const connection of [...this.connections]) {
        connection.onversionchange?.();
      }
      this.data = undefined;
      request.onsuccess?.();
    });
    return request;
  }

  /** The browser clears the origin's data, or evicts it: the connections are closed under the page, with `close`. */
  clearData(): void {
    this.data = undefined;
    for (const connection of [...this.connections]) {
      connection.closed = true;
      this.connections.delete(connection);
      connection.onclose?.();
    }
  }

  /** A connection closed under the page with no event reaching it. */
  closeQuietly(): void {
    for (const connection of this.connections) {
      connection.closed = true;
    }
  }

  asFactory(): IDBFactory {
    return this as unknown as IDBFactory;
  }
}
