// Where everything is inside the image: the one data volume and its folders, the folders a start writes and throws away, the users each process
// runs as, and the loopback ports. The user ids are fixed, as the volume's files are owned by them: a rebuild that changed one would leave that
// process unable to read its own data. The Dockerfile creates the same users with the same ids (`dockerfile.test.ts` holds the two together).

/** The volume, which holds everything a server keeps. */
export const DATA = "/data";

/** The volume's folders, each owned by the one process that reads it. */
export const VOLUME = {
  /** Postgres's clusters, one folder per major version (`postgres.ts`). */
  postgres: `${DATA}/postgres`,
  /** Every account's Durable Objects, as workerd keeps them in SQLite. */
  objects: `${DATA}/objects`,
  /** The backend's blobs, in a folder instead of a bucket. */
  blobs: `${DATA}/blobs`,
  /** The front door's certificates and its ACME account: losing them means new orders, which Let's Encrypt limits per address. */
  caddy: `${DATA}/caddy`,
  /** The secrets made at the first start, a file per reader (`secrets.ts`). */
  keys: `${DATA}/keys`,
} as const;

/** What a start writes for its processes and throws away at the next one. */
export const RUN = "/run/sylo";
export const RUNTIME = {
  /** Postgres's unix socket, its only way in. */
  postgresSocket: `${RUN}/postgres`,
  /** The edge's workerd configuration, beside links to the bundle's files. */
  edge: `${RUN}/edge`,
  /** The front door's Caddyfile and Caddy's own config folder. */
  front: `${RUN}/front`,
} as const;

/** What the image carries, built once: the backend, the edge's bundle and workerd, and this folder's own code. */
export const IMAGE = {
  app: "/app",
  backendEntry: "/app/apps/api/dist/main.js",
  sessionKeyTool: "/app/apps/api/dist/session-key.js",
  serviceKeyTool: "/app/apps/api/dist/service-key.js",
  serverKeyTool: "/app/apps/api/dist/server-key.js",
  serverDatabaseTool: "/app/apps/api/dist/server-database.js",
  edgeBundle: "/opt/sylo/edge",
  workerd: "/usr/local/bin/workerd",
  caddy: "/usr/bin/caddy",
  postgresBin: (major: number): string => `/usr/lib/postgresql/${major}/bin`,
} as const;

/** A process's own user. Each folder of the volume belongs to one of them; the supervisor alone runs as root, to start them as these. */
export interface User {
  readonly name: string;
  readonly uid: number;
  readonly gid: number;
}

// Postgres keeps the id the official Postgres images give it, so a data folder moves between them and this one; the others sit just below it.
export const USERS = {
  postgres: { name: "postgres", uid: 999, gid: 999 },
  backend: { name: "sylo-api", uid: 998, gid: 998 },
  edge: { name: "sylo-edge", uid: 997, gid: 997 },
  front: { name: "sylo-front", uid: 996, gid: 996 },
} as const satisfies Readonly<Record<string, User>>;

/** The supervisor's own user, which owns the keys' folder and the server's key id: it alone starts the others. */
export const ROOT: User = { name: "root", uid: 0, gid: 0 };

/** The ports on loopback. Only the front door listens beyond it, on 80 and 443. */
export const PORTS = { backend: 8080, edge: 8787, http: 80, https: 443 } as const;
