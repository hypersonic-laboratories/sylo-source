// A repository in memory behind the `Github` interface, for the tests: commits are maps of path to bytes, trees and blobs are named by real hashes, and every call that changes
// something is recorded. Not part of the daemon.

import { createHash } from "node:crypto";
import { type CommitFile, type CommitResult, type Github, gitBlobSha, type MergeResult, type PullFile, type PullInfo, type TreeEntry } from "./github.ts";

export type Files = Record<string, Uint8Array | string>;
const encoder = new TextEncoder();
const bytes = (value: Uint8Array | string): Uint8Array => (typeof value === "string" ? encoder.encode(value) : value);
const sha1 = (text: string): string => createHash("sha1").update(text).digest("hex");

export interface FakePull {
  readonly info: PullInfo;
  /** The files the pull request adds on top of `main`, with GitHub's status word. */
  changes: Record<string, { status: string; bytes: Uint8Array | string }>;
}

export interface Call {
  readonly kind: "comment" | "status" | "label" | "merge" | "commit" | "blob";
  readonly pr?: number;
  readonly sha?: string;
  readonly text?: string;
  readonly paths?: readonly string[];
}

export class FakeGithub implements Github {
  readonly calls: Call[] = [];
  readonly comments = new Map<number, string>();
  readonly labels = new Map<number, string | null>();
  readonly pulls = new Map<number, FakePull>();
  readonly self_ = { id: 99, login: "hub-bot" };
  private readonly commits = new Map<string, Map<string, Uint8Array>>();
  private readonly trees = new Map<string, { commit: string; dir: string }>();
  private readonly blobs = new Map<string, Uint8Array>();
  private mainSha: string;
  private counter = 0;

  constructor(main: Files) {
    this.mainSha = this.addCommit("main", new Map(Object.entries(main).map(([path, value]) => [path, bytes(value)])));
  }

  private addCommit(label: string, files: Map<string, Uint8Array>): string {
    const sha = sha1(`${label}:${this.counter++}`);
    this.commits.set(sha, files);
    return sha;
  }

  get mainFiles(): Map<string, Uint8Array> {
    return this.commits.get(this.mainSha) as Map<string, Uint8Array>;
  }

  text(path: string): string | undefined {
    const value = this.mainFiles.get(path);
    return value === undefined ? undefined : new TextDecoder().decode(value);
  }

  open(info: Partial<PullInfo> & { number: number }, changes: FakePull["changes"]): FakePull {
    const full: PullInfo = {
      state: "open",
      draft: false,
      headSha: sha1(`head:${info.number}:${this.counter++}`),
      baseRef: "main",
      baseRepo: "owner/repo",
      authorId: 1234,
      authorLogin: "author",
      merged: false,
      mergedById: null,
      mergedByLogin: null,
      ...info,
    };
    const pull: FakePull = { info: full, changes };
    this.pulls.set(info.number, pull);
    return pull;
  }

  /** A push to the pull request: a new head, the same or other changes. */
  push(number: number, changes?: FakePull["changes"]): void {
    const pull = this.pulls.get(number) as FakePull;
    this.pulls.set(number, { info: { ...pull.info, headSha: sha1(`head:${number}:${this.counter++}`) }, changes: changes ?? pull.changes });
  }

  /** A person other than the bot merges it. */
  mergeBy(number: number, id: number, login: string): void {
    const pull = this.pulls.get(number) as FakePull;
    this.applyMerge(pull);
    this.pulls.set(number, { ...pull, info: { ...pull.info, state: "closed", merged: true, mergedById: id, mergedByLogin: login } });
  }

  private applyMerge(pull: FakePull): void {
    const next = new Map(this.mainFiles);
    for (const [path, change] of Object.entries(pull.changes)) {
      next.set(path, bytes(change.bytes));
    }
    this.mainSha = this.addCommit("main", next);
  }

  private headFiles(sha: string): Map<string, Uint8Array> | undefined {
    const known = this.commits.get(sha);
    if (known !== undefined) {
      return known;
    }
    const pull = [...this.pulls.values()].find((each) => each.info.headSha === sha);
    if (pull === undefined) {
      return undefined;
    }
    const files = new Map(this.mainFiles);
    for (const [path, change] of Object.entries(pull.changes)) {
      files.set(path, bytes(change.bytes));
    }
    this.commits.set(sha, files);
    return files;
  }

  async self() {
    return this.self_;
  }
  async listOpen() {
    return [...this.pulls.values()].map((each) => each.info).filter((each) => each.state === "open");
  }
  async listMerged() {
    return [...this.pulls.values()].map((each) => each.info).filter((each) => each.merged);
  }
  async files(pr: number): Promise<{ files: readonly PullFile[]; truncated: boolean }> {
    const pull = this.pulls.get(pr) as FakePull;
    return { files: Object.entries(pull.changes).map(([path, change]) => ({ path, status: change.status })), truncated: false };
  }
  async commitTree(sha: string): Promise<string> {
    if (this.headFiles(sha) === undefined) {
      throw new Error("no such commit");
    }
    const tree = sha1(`tree:${sha}:`);
    this.trees.set(tree, { commit: sha, dir: "" });
    return tree;
  }
  async tree(sha: string): Promise<readonly TreeEntry[]> {
    const at = this.trees.get(sha);
    if (at === undefined) {
      throw new Error("no such tree");
    }
    const files = this.headFiles(at.commit) as Map<string, Uint8Array>;
    const prefix = at.dir === "" ? "" : `${at.dir}/`;
    const entries = new Map<string, TreeEntry>();
    for (const [path, data] of files) {
      if (!path.startsWith(prefix)) {
        continue;
      }
      const rest = path.slice(prefix.length);
      const [first, ...more] = rest.split("/");
      const name = first as string;
      if (more.length === 0) {
        const blob = gitBlobSha(data);
        this.blobs.set(blob, data);
        entries.set(name, { name, type: "blob", sha: blob, size: data.length, regular: !name.startsWith("link-") });
      } else if (!entries.has(name)) {
        const dir = `${prefix}${name}`;
        const tree = sha1(`tree:${at.commit}:${dir}`);
        this.trees.set(tree, { commit: at.commit, dir });
        entries.set(name, { name, type: "tree", sha: tree, size: 0, regular: false });
      }
    }
    return [...entries.values()];
  }
  async blob(sha: string, max: number): Promise<Uint8Array> {
    const data = this.blobs.get(sha);
    if (data === undefined || data.length > max) {
      throw new Error("no such blob");
    }
    this.calls.push({ kind: "blob", sha });
    return data;
  }
  async main() {
    return { commit: this.mainSha, tree: await this.commitTree(this.mainSha) };
  }
  async comment(pr: number, _marker: string, body: string) {
    this.comments.set(pr, body);
    this.calls.push({ kind: "comment", pr, text: body });
  }
  async status(sha: string, state: "pending" | "success" | "failure", description: string) {
    this.calls.push({ kind: "status", sha, text: `${state}: ${description}` });
  }
  async label(pr: number, _managed: readonly string[], label: string | null) {
    this.labels.set(pr, label);
    this.calls.push({ kind: "label", pr, text: label ?? "" });
  }
  async merge(pr: number, sha: string): Promise<MergeResult> {
    this.calls.push({ kind: "merge", pr, sha });
    const pull = this.pulls.get(pr) as FakePull;
    if (pull.info.headSha !== sha) {
      return "head-changed";
    }
    this.applyMerge(pull);
    this.pulls.set(pr, { ...pull, info: { ...pull.info, state: "closed", merged: true, mergedById: this.self_.id, mergedByLogin: this.self_.login } });
    return "merged";
  }
  async commit(onto: string, files: readonly CommitFile[]): Promise<CommitResult> {
    this.calls.push({ kind: "commit", sha: onto, paths: files.map((each) => each.path) });
    if (onto !== this.mainSha) {
      return "moved";
    }
    const next = new Map(this.mainFiles);
    for (const file of files) {
      next.set(file.path, file.bytes);
    }
    this.mainSha = this.addCommit("main", next);
    return "committed";
  }

  merges(): Call[] {
    return this.calls.filter((each) => each.kind === "merge");
  }
  commits_(): Call[] {
    return this.calls.filter((each) => each.kind === "commit");
  }
}
