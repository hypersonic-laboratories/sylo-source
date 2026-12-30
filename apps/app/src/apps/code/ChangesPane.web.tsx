/**
 * Changes as a pane of the session's right-hand panel (the desktop app; ./PanelDock.web.tsx): what differs in the session's folder from its last commit, each
 * file's diff with its unchanged runs folded, and the files listed beside them. Git is asked by the desktop app (core/desktop/changes.ts), again every few
 * seconds while the pane is in sight; what it printed is read here (./changes-parse.ts, ./diff-paint.ts). As the Changes view in the person's other app has it.
 *
 *   ┌ Changes                                   ☰  ⋯  ⤢  ✕ ┐     ☰ shows or hides the file list
 *   │ ⌄ PanelDock.web.tsx  apps/code    +12 −3 │ PanelDock… │
 *   │   12  12   const x = …                   │ Terminal…  │
 *   │   13     + const y = …                   │            │
 *   │ › TerminalPane.web.tsx           +340    │            │
 *
 * With no repository (or the folder not on this computer): "Changes need a Git repository".
 */
import { t } from "@lingui/core/macro";
import { type CSSProperties, type ReactElement, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { readDiff, readReview } from "@/core/desktop/changes";
import { face, typeScale, useTheme } from "@/design";
import { injectCSS } from "@/fx/injectCSS.web";
import { count as grouped } from "@/i18n/format";
import { useLanguageUpdates } from "@/i18n/updates";
import { type MenuItem, MenuTool } from "./CodeSidebarParts";
import { setChangesView, useChangesPanel } from "./changes-panel";
import { type ChangedFile, changedFiles, type DiffLine, parseUnifiedDiff } from "./changes-parse";
import { foldRows, langOf, paint, type Row, splitAt } from "./diff-paint";
import { setDockMenu } from "./panel-dock";

const CSS = `
.cx { display: flex; flex-direction: column; height: 100%; min-height: 0; color: var(--cx-ink); font-family: var(--cx-font); font-size: ${typeScale.footnote.fontSize}px; }
.cx-head { flex: none; display: flex; align-items: center; gap: 4px; height: 40px; box-sizing: border-box; padding: 0 8px 0 10px; border-bottom: 1px solid var(--cx-line); }
.cx-title { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 8px; padding-inline-start: 6px; white-space: nowrap; overflow: hidden; }
.cx-title b { font: 600 ${typeScale.subheadline.fontSize}px/${typeScale.subheadline.lineHeight}px var(--cx-font); }
.cx-title span { color: var(--cx-off); overflow: hidden; text-overflow: ellipsis; }
.cx-btn { flex: none; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--cx-fg); display: flex; align-items: center;
  justify-content: center; cursor: pointer; outline: none; }
.cx-btn[aria-pressed="true"] { background: var(--cx-on); color: var(--cx-ink); }
@media (hover: hover) and (pointer: fine) { .cx-btn:hover, .cx-row:hover, .cx-item:hover, .cx-fold button:hover { background: var(--cx-on); } }
.cx-btn:focus-visible, .cx-row:focus-visible, .cx-item:focus-visible, .cx-fold button:focus-visible { box-shadow: inset 0 0 0 2px var(--cx-focus); }
.cx-body { flex: 1; min-height: 0; display: flex; }
.cx-body[data-list="top"] { flex-direction: column; }
.cx-main { flex: 1; min-width: 0; min-height: 0; overflow: auto; }
.cx-list { flex: none; width: 34%; min-width: 180px; max-width: 300px; overflow: auto; border-inline-start: 1px solid var(--cx-line); padding: 6px; box-sizing: border-box; }
.cx-body[data-list="top"] .cx-list { width: auto; max-width: none; max-height: 30%; border-inline-start: 0; border-bottom: 1px solid var(--cx-line); }
.cx-item { display: flex; align-items: center; gap: 8px; width: 100%; height: 30px; padding: 0 8px; border: 0; border-radius: 7px; background: transparent; color: var(--cx-ink);
  font: inherit; font-family: var(--cx-font); text-align: start; cursor: pointer; outline: none; }
.cx-file { border-bottom: 1px solid var(--cx-line); }
.cx-row { position: sticky; top: 0; z-index: 1; display: flex; align-items: center; gap: 6px; width: 100%; height: 36px; padding: 0 10px 0 6px; border: 0; background: var(--cx-bg);
  color: var(--cx-ink); font: inherit; font-family: var(--cx-font); text-align: start; cursor: pointer; outline: none; }
.cx-row svg { flex: none; color: var(--cx-fg); transition: transform 140ms cubic-bezier(.2,.8,.2,1); }
.cx-row[aria-expanded="true"] svg { transform: rotate(90deg); }
:root[data-reduce-motion] .cx-row svg { transition: none; }
.cx-name { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 6px; white-space: nowrap; overflow: hidden; }
.cx-base { font-weight: 500; overflow: hidden; text-overflow: ellipsis; }
.cx-dir { color: var(--cx-off); overflow: hidden; text-overflow: ellipsis; direction: rtl; text-align: start; }
.cx-name[data-status="deleted"] .cx-base { text-decoration: line-through; color: var(--cx-fg); }
.cx-counts { flex: none; display: flex; gap: 6px; font-variant-numeric: tabular-nums; color: var(--cx-off); }
.cx-counts [data-kind="add"] { color: var(--cx-add-ink); }
.cx-counts [data-kind="del"] { color: var(--cx-del-ink); }
.cx-code { overflow-x: auto; padding-bottom: 6px; font: 400 ${typeScale["mono.small"].fontSize - 1}px/${typeScale["mono.small"].lineHeight}px ${typeScale["mono.small"].fontFamily}; }
.cx-table { border-collapse: collapse; min-width: 100%; }
.cx-table td { padding: 0; vertical-align: top; }
.cx-no { width: 1%; min-width: 34px; padding: 0 8px !important; text-align: end; color: var(--cx-off); user-select: none; white-space: nowrap; }
.cx-text { padding: 0 12px 0 6px !important; white-space: pre; }
.cx-code[data-wrap="true"] .cx-text { white-space: pre-wrap; word-break: break-word; }
.cx-table tr[data-kind="add"] td { background: var(--cx-add); }
.cx-table tr[data-kind="del"] td { background: var(--cx-del); }
.cx-table tr[data-kind="add"] .cx-w { background: var(--cx-add-strong); border-radius: 2px; }
.cx-table tr[data-kind="del"] .cx-w { background: var(--cx-del-strong); border-radius: 2px; }
.cx-fold td { padding: 2px 6px !important; }
.cx-fold button { display: flex; align-items: center; gap: 6px; height: 24px; padding: 0 8px; border: 0; border-radius: 6px; background: transparent; color: var(--cx-fg);
  font: inherit; font-family: var(--cx-font); cursor: pointer; outline: none; }
[data-t="comment"] { color: var(--cx-off); font-style: italic; }
[data-t="string"] { color: var(--cx-string); }
[data-t="number"] { color: var(--cx-number); }
[data-t="keyword"] { color: var(--cx-keyword); }
[data-t="tag"] { color: var(--cx-keyword); }
[data-t="fn"] { color: var(--cx-fn); }
.cx-state { margin: auto; max-width: 320px; padding: 24px; text-align: center; color: var(--cx-fg); }
.cx-state b { display: block; margin-bottom: 6px; color: var(--cx-ink); font: 600 ${typeScale.body.fontSize}px/${typeScale.body.lineHeight}px var(--cx-font); }
.cx-note { padding: 8px 12px; color: var(--cx-off); }
.cx-skeleton { margin: 14px; height: 14px; border-radius: 4px; background: var(--cx-on); animation: cx-pulse 900ms ease-in-out infinite alternate; }
@keyframes cx-pulse { from { opacity: .4; } to { opacity: 1; } }
:root[data-reduce-motion] .cx-skeleton { animation: none; }
`;

const stroke = (inner: ReactElement, size = 18) => (
  <svg
    viewBox="0 0 24 24"
    width={size}
    height={size}
    aria-hidden
    fill="none"
    stroke="currentColor"
    strokeWidth={1.7}
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {inner}
  </svg>
);
const ICON = {
  list: stroke(<path d="M9 7h11M9 12h11M9 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01" />),
  more: (
    <svg viewBox="0 0 24 24" width={18} height={18} aria-hidden fill="currentColor">
      <circle cx="5.5" cy="12" r="1.6" />
      <circle cx="12" cy="12" r="1.6" />
      <circle cx="18.5" cy="12" r="1.6" />
    </svg>
  ),
  chevron: stroke(<path d="m9 6 6 6-6 6" />, 14),
  unfold: stroke(<path d="M8 9l4-4 4 4M8 15l4 4 4-4" />, 14),
};

/** How often git is asked again while the pane is in sight (ms). */
const EVERY = 4000;

type Review = { phase: "loading" } | { phase: "none"; installed: boolean } | { phase: "ready"; branch: string | null; files: ChangedFile[]; prefix: string };

const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const dirOf = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf("/")));
const stampOf = (f: ChangedFile) => `${f.status}:${f.added ?? "?"}:${f.removed ?? "?"}`;

/** The review of `folder`, asked again every few seconds while the window is in sight; `again` asks now. */
function useReview(folder: string | undefined): { review: Review; again: () => void } {
  const [review, setReview] = useState<Review>(folder === undefined ? { phase: "none", installed: true } : { phase: "loading" });
  const [tick, setTick] = useState(0);
  const again = useCallback(() => setTick((n) => n + 1), []);
  // `tick` is the ask again
  useEffect(() => {
    if (folder === undefined) {
      setReview({ phase: "none", installed: true });
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      if (document.visibilityState === "visible") {
        const got = await readReview(folder);
        if (!live) return;
        if (got === undefined || !got.repo) setReview({ phase: "none", installed: got === undefined || got.repo || got.installed });
        else {
          const { header, files } = changedFiles(got.status, got.numstat);
          setReview((was) =>
            was.phase === "ready" && was.branch === header.branch && sameFiles(was.files, files)
              ? was
              : { phase: "ready", branch: header.branch, files, prefix: got.prefix },
          );
        }
      }
      if (live) timer = setTimeout(ask, EVERY);
    };
    void ask();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [folder, tick]);
  return { review, again };
}

function sameFiles(a: readonly ChangedFile[], b: readonly ChangedFile[]): boolean {
  return a.length === b.length && a.every((f, i) => f.path === b[i]?.path && stampOf(f) === stampOf(b[i] as ChangedFile));
}

/** Changes as a tab of the session's side panel (./PanelDock.web.tsx): how many files, the list and the options in a row of its own, then the diff. */
export function ChangesPane({ folder }: { sessionKey: string; folder: string | undefined }) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  useEffect(() => injectCSS("changes-pane", CSS), []);
  const showList = useChangesPanel((s) => s.showList);
  const wrap = useChangesPanel((s) => s.wrap);
  const { review, again } = useReview(folder);
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const seen = useRef(false);
  const blocks = useRef(new Map<string, HTMLElement>());
  const body = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(true);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWide(el.clientWidth >= 560));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const files = review.phase === "ready" ? review.files : NO_FILES;
  // the first time the list comes, small changes open by themselves
  useEffect(() => {
    if (review.phase !== "ready" || seen.current) return;
    seen.current = true;
    if (files.length > 0 && files.length <= 6) setOpened(new Set(files.filter((f) => (f.added ?? 0) + (f.removed ?? 0) <= 400).map((f) => f.path)));
  }, [review.phase, files]);
  const toggle = (path: string) =>
    setOpened((o) => {
      const n = new Set(o);
      if (n.has(path)) n.delete(path);
      else n.add(path);
      return n;
    });
  const goTo = (path: string) => {
    setOpened((o) => new Set(o).add(path));
    requestAnimationFrame(() => blocks.current.get(path)?.scrollIntoView({ block: "start" }));
  };
  const style = {
    "--cx-ink": colors.text.primary,
    "--cx-fg": colors.text.secondary,
    "--cx-off": colors.text.tertiary,
    "--cx-line": colors.separator,
    "--cx-on": colors.bg.muted,
    // the side panel's colour (./PanelDock.web.tsx), under the sticky file rows
    "--cx-bg": colors.bg.surface,
    "--cx-focus": colors.accent.border,
    "--cx-add": isDark ? "rgba(67,193,135,.12)" : "rgba(63,182,127,.12)",
    "--cx-add-strong": isDark ? "rgba(67,193,135,.30)" : "rgba(63,182,127,.30)",
    "--cx-del": isDark ? "rgba(255,107,98,.12)" : "rgba(194,51,46,.09)",
    "--cx-del-strong": isDark ? "rgba(255,107,98,.30)" : "rgba(194,51,46,.22)",
    "--cx-add-ink": colors.status.successText,
    "--cx-del-ink": colors.status.dangerText,
    "--cx-string": isDark ? "#E5B46B" : "#9A5F00",
    "--cx-number": isDark ? "#B392F0" : "#6F42C1",
    "--cx-keyword": isDark ? "#FF7B9C" : "#C2185B",
    "--cx-fn": isDark ? "#79B8FF" : "#1F64A3",
    "--cx-font": face("400").fontFamily,
  } as CSSProperties;
  const menu: MenuItem[] = [
    { key: "list", label: t`Show file list`, checked: showList, run: () => setChangesView({ showList: !showList }) },
    { key: "wrap", label: t`Wrap long lines`, checked: wrap, run: () => setChangesView({ wrap: !wrap }) },
    { key: "open", label: t`Open all`, apart: true, disabled: files.length === 0, run: () => setOpened(new Set(files.map((f) => f.path))) },
    { key: "fold", label: t`Close all`, disabled: files.length === 0, run: () => setOpened(new Set()) },
    { key: "refresh", label: t`Refresh`, apart: true, run: again },
  ];
  const count = files.length;
  const listAt = wide ? "right" : "top";
  const list =
    showList && files.length > 0 ? (
      <nav className="cx-list" aria-label={t`Changed files`}>
        {files.map((f) => (
          <button key={f.path} type="button" className="cx-item" title={f.path} onClick={() => goTo(f.path)}>
            <span className="cx-name" data-status={f.status}>
              <span className="cx-base">{nameOf(f.path)}</span>
            </span>
            <Counts file={f} />
          </button>
        ))}
      </nav>
    ) : null;
  return (
    <div className="cx" style={style} data-testid="changes-pane">
      <div className="cx-head">
        <div className="cx-title">{review.phase === "ready" && count > 0 ? <span>{count === 1 ? t`1 file` : t`${count} files`}</span> : null}</div>
        <button
          type="button"
          className="cx-btn"
          aria-pressed={showList}
          aria-label={showList ? t`Hide file list` : t`Show file list`}
          title={showList ? t`Hide file list` : t`Show file list`}
          onClick={() => setChangesView({ showList: !showList })}
        >
          {ICON.list}
        </button>
        <MenuTool icon={ICON.more} label={t`Changes options`} items={menu} onOpen={setDockMenu} />
      </div>
      <div ref={body} className="cx-body" data-list={list ? listAt : undefined}>
        {review.phase === "loading" ? (
          <div className="cx-main" role="status" aria-label={t`Loading changes`}>
            <div className="cx-skeleton" />
            <div className="cx-skeleton" style={{ width: "60%" }} />
          </div>
        ) : review.phase === "none" ? (
          <div className="cx-state">
            <b>{review.installed ? t`Changes need a Git repository` : t`Changes need Git`}</b>
            {review.installed ? t`None was found for this session, or its folder couldn’t be reached.` : t`Git isn’t installed on this computer.`}
          </div>
        ) : files.length === 0 ? (
          <div className="cx-state">
            <b>{t`No changes`}</b>
            {t`Nothing in this folder differs from its last commit.`}
          </div>
        ) : (
          <>
            {list && listAt === "top" ? list : null}
            <div className="cx-main">
              {files.map((f) => (
                <FileBlock
                  key={f.path}
                  folder={folder ?? ""}
                  file={f}
                  prefix={review.prefix}
                  open={opened.has(f.path)}
                  wrap={wrap}
                  onToggle={() => toggle(f.path)}
                  refEl={(el) => {
                    if (el) blocks.current.set(f.path, el);
                    else blocks.current.delete(f.path);
                  }}
                />
              ))}
            </div>
            {list && listAt === "right" ? list : null}
          </>
        )}
      </div>
    </div>
  );
}

const NO_FILES: readonly ChangedFile[] = [];

function Counts({ file }: { file: ChangedFile }) {
  if (file.binary) return <span className="cx-counts">{t`Binary`}</span>;
  if (file.untracked && file.added === null) return <span className="cx-counts">{t`New`}</span>;
  if (file.added === null || file.removed === null) return null;
  const added = grouped(file.added);
  const removed = grouped(file.removed);
  return (
    <span className="cx-counts" title={t`${added} added, ${removed} removed`}>
      {file.added > 0 ? <span data-kind="add">+{added}</span> : null}
      {file.removed > 0 ? <span data-kind="del">−{removed}</span> : null}
    </span>
  );
}

/** A file in the diffs: its row (opens it, its counts) and, opened, its diff. */
function FileBlock({
  folder,
  file,
  prefix,
  open,
  wrap,
  onToggle,
  refEl,
}: {
  folder: string;
  file: ChangedFile;
  prefix: string;
  open: boolean;
  wrap: boolean;
  onToggle: () => void;
  refEl: (el: HTMLElement | null) => void;
}) {
  // the path from the session's folder when the folder is inside a bigger repository
  const shown = prefix !== "" && file.path.startsWith(prefix) ? file.path.slice(prefix.length) : file.path;
  const dir = dirOf(shown);
  return (
    <section ref={refEl} className="cx-file" aria-label={shown}>
      <button type="button" className="cx-row" aria-expanded={open} title={file.path} onClick={onToggle}>
        {ICON.chevron}
        <span className="cx-name" data-status={file.status}>
          <span className="cx-base">{nameOf(shown)}</span>
          {dir ? <span className="cx-dir">{dir}</span> : null}
        </span>
        <Counts file={file} />
      </button>
      {open ? <DiffBody folder={folder} file={file} wrap={wrap} /> : null}
    </section>
  );
}

type Diff = { phase: "loading" } | { phase: "failed" } | { phase: "ready"; lines: DiffLine[]; binary: boolean; truncated: boolean };

/** A file's diff, read when it opens and again when its counts move. */
function DiffBody({ folder, file, wrap }: { folder: string; file: ChangedFile; wrap: boolean }) {
  const [diff, setDiff] = useState<Diff>({ phase: "loading" });
  const [opened, setOpened] = useState<ReadonlySet<number>>(() => new Set());
  const stamp = stampOf(file);
  useEffect(() => {
    let live = true;
    void readDiff(folder, file.path, file.untracked).then((out) => {
      if (!live) return;
      setDiff(out === undefined ? { phase: "failed" } : { phase: "ready", ...parseUnifiedDiff(out) });
    });
    return () => {
      live = false;
    };
  }, [folder, file.path, file.untracked, stamp]);
  const lines = diff.phase === "ready" ? diff.lines : NO_LINES;
  const rows = useMemo(() => foldRows(lines, opened), [lines, opened]);
  if (diff.phase === "loading") return <div className="cx-skeleton" role="status" aria-label={t`Loading the diff`} />;
  if (diff.phase === "failed") return <p className="cx-note">{t`This file’s diff couldn’t be read.`}</p>;
  if (diff.binary || file.binary) return <p className="cx-note">{t`A binary file: no diff to show.`}</p>;
  if (lines.length === 0) return <p className="cx-note">{t`No lines changed.`}</p>;
  const lang = langOf(file.path);
  const unfold = (from: number) => setOpened((o) => new Set(o).add(from));
  return (
    <div className="cx-code" data-wrap={wrap}>
      <table className="cx-table">
        <tbody>
          {rows.map((r) =>
            r.kind === "fold" ? (
              <FoldRow key={`f${r.from}`} n={r.to - r.from} onOpen={() => unfold(r.from)} />
            ) : (
              <tr key={r.at} data-kind={r.line.kind}>
                <td className="cx-no">{r.line.old ?? ""}</td>
                <td className="cx-no">{r.line.new ?? ""}</td>
                <td
                  className="cx-text"
                  aria-label={
                    r.line.kind === "add" ? t`Added` : r.line.kind === "del" ? t({ message: "Removed", context: "a line taken out of a file" }) : undefined
                  }
                >
                  <Code row={r} lang={lang} />
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
      {diff.truncated ? <p className="cx-note">{t`The diff is long: only its first lines are shown.`}</p> : null}
    </div>
  );
}

const NO_LINES: DiffLine[] = [];

function FoldRow({ n, onOpen }: { n: number; onOpen: () => void }) {
  return (
    <tr className="cx-fold">
      <td colSpan={3}>
        <button type="button" onClick={onOpen}>
          {ICON.unfold}
          <span>{n === 1 ? t`1 unchanged line` : t`${n} unchanged lines`}</span>
        </button>
      </td>
    </tr>
  );
}

/** One line's code: coloured by kind, its changed words marked. */
function Code({ row, lang }: { row: Row & { kind: "line" }; lang: ReturnType<typeof langOf> }) {
  const runs = splitAt(paint(row.line.text, lang), row.changed);
  return (
    <>
      {runs.map((r, i) => (
        // a line's runs never move: their place is their key
        <span key={i} className={r.changed ? "cx-w" : undefined} data-t={r.token}>
          {r.text}
        </span>
      ))}
      {row.line.text === "" ? " " : null}
    </>
  );
}
