import { win32 } from "node:path";
import { describe, expect, it } from "vitest";
import { bashFor, findGitBash } from "./run-bash.ts";

const execPath = "C:/Program Files/Git/mingw64/libexec/git-core";
const gitBash = win32.join("C:/Program Files/Git", "bin", "bash.exe");
const onlyGitBash = (path: string): boolean => path === gitBash;
const noFiles = (): boolean => false;

describe("run-bash", () => {
  it("finds Git for Windows' bash above git's exec path", () => {
    expect(findGitBash(execPath, onlyGitBash)).toBe(gitBash);
  });

  it("finds nothing when Git ships no bash", () => {
    expect(findGitBash(execPath, noFiles)).toBeUndefined();
  });

  it("uses Git's bash on Windows and never falls back to another one", () => {
    expect(bashFor("win32", () => execPath, onlyGitBash)).toBe(gitBash);
    expect(bashFor("win32", () => execPath, noFiles)).toBeUndefined();
  });

  it("uses bash from PATH elsewhere, without asking git", () => {
    const git = (): string => {
      throw new Error("git was asked");
    };
    expect(bashFor("linux", git)).toBe("bash");
    expect(bashFor("darwin", git)).toBe("bash");
  });
});
