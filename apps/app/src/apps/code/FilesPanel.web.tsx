/**
 * The Files panel (web, a wide window): the session's files in the right side panel, opened from the toolbar's folder button, the session rail's folder and Outputs,
 * and every file link in the thread. Its state is ./files-panel.ts's.
 *
 *   ┌ [RailFoot.web.tsx ×] [rail-fit.ts ×]                      ⤢  ✕ ┐   the open files, one tab each; Expand fills the page up to the sidebar; Close
 *   │ RailFoot.web.tsx                               </>   ⇥⇤   ☰     │   the file on show; View source (Markdown); Collapse all folders; Show file tree
 *   │ the file, drawn as it is (Markdown as a     ┃ 🔍 Filter files   │
 *   │ document, code with its colours…)           ┃ › apps            │   the line between them is dragged (the arrows step it), and kept
 *   │                                             ┃ ▢ README.md       │
 *   └─────────────────────────────────────────────┸───────────────────┘
 *
 * With no file open the file's side says where files come from. Everything named here is the computer's: names are drawn as text, never markup.
 */

import { t } from "@lingui/core/macro";
import { type CSSProperties, type ReactElement, type PointerEvent as ReactPointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { face, typeScale, useTheme } from "@/design";
import { FileBody, hasSourceView } from "@/features/chat/attachments/preview/FilePreview";
import { fractionOf } from "@/features/chat/attachments/preview/loading";
import { PendingBody } from "@/features/chat/attachments/preview/Pending";
import { injectCSS } from "@/fx/injectCSS.web";
import { useLanguageUpdates } from "@/i18n/updates";
import {
  closeTab,
  collapseAll,
  relist,
  setSplit,
  showFile,
  TREE,
  toggleFolder,
  toggleSource,
  toggleTree,
  treeRows,
  treeWidth,
  useFilesPanel,
  usePanelFile,
} from "./files-panel";
import type { Session } from "./model";

const CSS = `
.fp { display: flex; flex-direction: column; height: 100%; min-height: 0; color: var(--fp-ink); font-family: var(--fp-font); font-size: ${typeScale.footnote.fontSize}px; }
.fp-head { flex: none; display: flex; align-items: center; gap: 4px; height: 40px; box-sizing: border-box; padding: 0 8px 0 10px; border-bottom: 1px solid var(--fp-line); }
.fp-tabs { flex: 1; min-width: 0; display: flex; gap: 4px; overflow-x: auto; }
.fp-tab { flex: none; display: flex; align-items: center; gap: 2px; height: 30px; padding: 0 4px 0 10px; border-radius: 8px; color: var(--fp-fg); max-width: 220px; }
.fp-tab[data-on="true"] { background: var(--fp-on); color: var(--fp-ink); }
.fp-tab-name { border: 0; background: transparent; color: inherit; font: inherit; font-style: italic; cursor: pointer; padding: 0; white-space: nowrap; overflow: hidden;
  text-overflow: ellipsis; outline: none; font-family: var(--fp-font); }
.fp-btn { flex: none; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 8px; background: transparent; color: var(--fp-fg); display: flex; align-items: center;
  justify-content: center; cursor: pointer; outline: none; }
.fp-btn.fp-x { width: 22px; height: 22px; border-radius: 6px; }
.fp-btn[aria-pressed="true"] { background: var(--fp-on); color: var(--fp-ink); }
@media (hover: hover) and (pointer: fine) { .fp-btn:hover, .fp-tab:not([data-on="true"]):hover { background: var(--fp-on); } }
.fp-btn:focus-visible, .fp-tab-name:focus-visible, .fp-row:focus-visible, .fp-divider:focus-visible, .fp-filter input:focus-visible { box-shadow: 0 0 0 2px var(--fp-focus); }
.fp-sub { flex: none; display: flex; align-items: center; gap: 2px; height: 44px; padding: 0 8px 0 16px; border-bottom: 1px solid var(--fp-line); }
.fp-sub-name { flex: 1; min-width: 0; color: var(--fp-fg); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fp-body { flex: 1; min-height: 0; display: flex; flex-direction: row; }
.fp-file { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.fp-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; padding: 24px; text-align: center; color: var(--fp-fg); }
.fp-empty b { color: var(--fp-ink); font-size: ${typeScale.body.fontSize}px; font-weight: 600; margin-top: 6px; }
.fp-pic { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center; padding: 16px; }
.fp-pic img { max-width: 100%; max-height: 100%; object-fit: contain; border-radius: 8px; }
.fp-divider { flex: none; width: 9px; margin: 0 -4px; position: relative; z-index: 1; cursor: col-resize; outline: none; touch-action: none; }
.fp-divider::after { content: ""; position: absolute; top: 0; bottom: 0; left: 4px; width: 1px; background: var(--fp-line); transition: background 120ms, width 120ms, left 120ms; }
.fp-divider:hover::after, .fp-divider[data-drag="true"]::after { left: 3px; width: 3px; background: var(--fp-accent); }
.fp-tree { flex: none; min-width: 0; display: flex; flex-direction: column; padding: 10px 8px; box-sizing: border-box; }
.fp-filter { display: flex; align-items: center; gap: 8px; height: 34px; padding: 0 10px; margin-bottom: 8px; border-radius: 9px; background: var(--fp-on); color: var(--fp-off); }
.fp-filter input { flex: 1; min-width: 0; border: 0; outline: none; background: transparent; color: var(--fp-ink); font: inherit; font-family: var(--fp-font); border-radius: 4px; }
.fp-filter input::placeholder { color: var(--fp-off); }
.fp-rows { flex: 1; min-height: 0; overflow-y: auto; }
.fp-row { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 30px; padding: 0 8px; border: 0; border-radius: 8px; background: transparent;
  color: var(--fp-ink); font: inherit; font-family: var(--fp-font); text-align: start; cursor: pointer; outline: none; box-sizing: border-box; }
.fp-row[data-on="true"] { background: var(--fp-on); }
@media (hover: hover) and (pointer: fine) { .fp-row:hover { background: var(--fp-on); } }
.fp-row-ic { flex: none; width: 16px; display: flex; justify-content: center; color: var(--fp-fg); }
.fp-row-name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.fp-note { padding: 6px 10px; color: var(--fp-off); font-size: ${typeScale.caption.fontSize}px; }
.fp-note button { border: 0; background: none; color: var(--fp-accent); font: inherit; cursor: pointer; padding: 0; margin-inline-start: 6px; }
@media (forced-colors: active) { .fp-divider::after { background: CanvasText; } .fp-btn:focus-visible, .fp-row:focus-visible { outline: 2px solid Highlight; } }
`;

const stroke = (body: ReactElement, size = 18) => (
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
    {body}
  </svg>
);
const ICON = {
  x: stroke(<path d="M7 7l10 10M17 7 7 17" />, 14),
  expand: stroke(<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />),
  collapse: stroke(<path d="M20 4l-6 6M14 4v6h6M4 20l6-6M10 20v-6H4" />),
  code: stroke(<path d="M9 7l-5 5 5 5M15 7l5 5-5 5" />),
  eye: stroke(<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z" />),
  fold: stroke(<path d="M12 3v6m0 0 3-3m-3 3-3-3M12 21v-6m0 0 3 3m-3-3-3 3M5 12h14" />),
  tree: stroke(<path d="M9 7h11M9 12h11M9 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01" />),
  folder: stroke(<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />, 16),
  file: stroke(<path d="M7 3.5h7l4 4V20a.5.5 0 0 1-.5.5h-10.5a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5zM14 3.5V8h4" />, 16),
  search: stroke(<path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" />, 16),
  chevron: (open: boolean) => stroke(<path d={open ? "m7 10 5 5 5-5" : "m10 7 5 5-5 5"} />, 14),
};

/** One of the panel's glyph buttons: its words are its label and tooltip. */
function Btn({
  label,
  onPress,
  pressed,
  icon,
  className = "fp-btn",
}: {
  label: string;
  onPress: () => void;
  pressed?: boolean;
  icon: ReactElement;
  className?: string;
}) {
  return (
    <button type="button" className={className} aria-label={label} title={label} aria-pressed={pressed} onClick={onPress}>
      {icon}
    </button>
  );
}

/** Files as a tab of the session's side panel (./PanelDock.web.tsx): the files open in it in a row of their own, then the file and the tree. */
export function FilesPane({ session }: { session: Session }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  useEffect(() => injectCSS("files-panel", CSS), []);
  const style = {
    "--fp-ink": colors.text.primary,
    "--fp-fg": colors.text.secondary,
    "--fp-off": colors.text.tertiary,
    "--fp-line": colors.separator,
    "--fp-on": colors.bg.muted,
    "--fp-accent": colors.accent.solid,
    "--fp-focus": colors.accent.border,
    "--fp-font": face("400").fontFamily,
  } as CSSProperties;
  return (
    <div className="fp" style={style} data-testid="files-panel">
      <Head session={session} />
      <Body session={session} />
    </div>
  );
}

function Head({ session }: { session: Session }) {
  const tabs = useFilesPanel((s) => s.tabs);
  const active = useFilesPanel((s) => s.active);
  if (tabs.length === 0) return null;
  return (
    <div className="fp-head">
      <div className="fp-tabs" role="tablist" aria-label={t`Open files`}>
        {tabs.map((tab) => (
          <div key={tab.path} className="fp-tab" data-on={tab.path === active} title={tab.path}>
            <button type="button" role="tab" aria-selected={tab.path === active} className="fp-tab-name" onClick={() => showFile(session, tab.path)}>
              {tab.name}
            </button>
            <Btn className="fp-btn fp-x" label={t`Close ${tab.name}`} onPress={() => closeTab(session, tab.path)} icon={ICON.x} />
          </div>
        ))}
      </div>
    </div>
  );
}

function Body({ session }: { session: Session }) {
  const active = useFilesPanel((s) => s.active);
  const showTree = useFilesPanel((s) => s.showTree);
  const split = useFilesPanel((s) => s.split);
  const source = useFilesPanel((s) => (active === undefined ? false : s.source.has(active)));
  const opened = usePanelFile((s) => s.opened);
  const retry = usePanelFile((s) => s.retry);
  const frame = useRef<HTMLDivElement>(null);
  const [panelW, setPanelW] = useState(0);
  const [dragging, setDragging] = useState(false);
  // read before the first paint: starting from 0, the tree was drawn at its narrowest for a frame, then jumped to its width
  useLayoutEffect(() => {
    const el = frame.current;
    if (el === null) return;
    setPanelW(el.clientWidth);
    const watch = new ResizeObserver(([entry]) => setPanelW(entry?.contentRect.width ?? 0));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const width = treeWidth(panelW, split);
  const name = active?.split("/").pop() ?? "";
  const ready = opened.phase === "ready" ? opened : undefined;
  const sourceable = ready !== undefined && hasSourceView(ready.name, ready.mime);
  // the line between the file and the tree: dragged, or stepped with the arrows (Shift for bigger steps)
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const right = frame.current?.getBoundingClientRect().right;
    if (dragging && right !== undefined) setSplit(treeWidth(panelW, right - e.clientX), false);
  };
  const up = () => {
    if (!dragging) return;
    setDragging(false);
    setSplit(width, true);
  };
  const key = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 64 : 16;
    const next = e.key === "ArrowLeft" ? width + step : e.key === "ArrowRight" ? width - step : undefined;
    if (next === undefined) return;
    e.preventDefault();
    setSplit(treeWidth(panelW, next), true);
  };
  return (
    <>
      <div className="fp-sub">
        <div className="fp-sub-name" title={active}>
          {name}
        </div>
        {sourceable && active !== undefined ? (
          <Btn label={source ? t`View rendered` : t`View source`} onPress={() => toggleSource(active)} icon={source ? ICON.eye : ICON.code} />
        ) : null}
        {showTree ? <Btn label={t`Collapse all folders`} onPress={collapseAll} icon={ICON.fold} /> : null}
        <Btn label={showTree ? t`Hide file tree` : t`Show file tree`} onPress={toggleTree} pressed={showTree} icon={ICON.tree} />
      </div>
      <div className="fp-body" ref={frame}>
        <div className="fp-file">
          {active === undefined || opened.phase === "idle" || opened.phase === "folder" ? (
            <div className="fp-empty">
              {ICON.folder}
              <b>{t`Open files appear here`}</b>
              <span>{t`Pick a file in the tree, or click a file path in the conversation.`}</span>
            </div>
          ) : opened.phase === "loading" || opened.phase === "failed" ? (
            <View style={{ flex: 1 }}>
              <PendingBody
                pending={
                  opened.phase === "failed"
                    ? { phase: "failed", words: opened.words, ...(opened.again ? { onRetry: retry } : {}) }
                    : { phase: "loading", ...fractionField(fractionOf(opened.got, opened.parts)) }
                }
                name={opened.name}
                onClose={() => closeTab(session, active)}
              />
            </View>
          ) : opened.picture ? (
            <div className="fp-pic">
              <img src={opened.held.uri} alt={opened.name} />
            </div>
          ) : (
            <View style={{ flex: 1, minHeight: 0 }}>
              <FileBody
                key={`${active}:${source ? "source" : "drawn"}`}
                file={{ name: opened.name, mime: opened.mime, size: opened.size, source: opened.held.source, folder: opened.folder }}
                source={source}
              />
            </View>
          )}
        </div>
        {showTree ? (
          <>
            {/* biome-ignore lint/a11y/useSemanticElements: a draggable separator between two panes is the ARIA separator role, which no element has */}
            <div
              className="fp-divider"
              role="separator"
              aria-orientation="vertical"
              aria-label={t`Resize the file tree`}
              aria-valuenow={width}
              aria-valuemin={TREE.min}
              tabIndex={0}
              data-drag={dragging}
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
              onKeyDown={key}
            />
            <Tree session={session} width={width} />
          </>
        ) : null}
      </div>
    </>
  );
}

function Tree({ session, width }: { session: Session; width: number }) {
  const listings = useFilesPanel((s) => s.listings);
  const expanded = useFilesPanel((s) => s.expanded);
  const active = useFilesPanel((s) => s.active);
  const [filter, setFilter] = useState("");
  const root = session.folder.replace(/\/+$/, "");
  const rows = useMemo(() => treeRows(root, listings, expanded, filter), [root, listings, expanded, filter]);
  const top = listings[root];
  return (
    <div className="fp-tree" style={{ width }}>
      <label className="fp-filter">
        {ICON.search}
        <input value={filter} onChange={(e) => setFilter(e.currentTarget.value)} placeholder={t`Filter files`} aria-label={t`Filter files`} />
      </label>
      <div className="fp-rows" role="tree" aria-label={t`Files in ${root}`}>
        {top?.phase === "loading" ? <div className="fp-note">{t`Listing the folder…`}</div> : null}
        {top?.phase === "failed" ? (
          <div className="fp-note">
            {top.words}
            <button type="button" onClick={() => relist(session, root)}>
              {t`Try again`}
            </button>
          </div>
        ) : null}
        {top?.phase === "ready" && rows.length === 0 ? <div className="fp-note">{filter === "" ? t`This folder is empty.` : t`No file matches.`}</div> : null}
        {rows.map((row) => {
          const folder = row.kind === "folder" || row.kind === "guarded";
          const listing = folder && row.open ? listings[row.path] : undefined;
          return (
            <div key={row.path}>
              <button
                type="button"
                role="treeitem"
                aria-expanded={folder ? row.open : undefined}
                aria-selected={row.path === active}
                className="fp-row"
                data-on={row.path === active}
                style={{ paddingInlineStart: 8 + row.depth * 16 }}
                title={row.path}
                onClick={() => (folder ? toggleFolder(session, row.path) : showFile(session, row.path))}
              >
                <span className="fp-row-ic">{folder ? ICON.chevron(row.open) : ICON.file}</span>
                <span className="fp-row-name">{row.name}</span>
              </button>
              {listing?.phase === "loading" ? (
                <div className="fp-note" style={{ paddingInlineStart: 30 + row.depth * 16 }}>
                  {t`Listing…`}
                </div>
              ) : listing?.phase === "failed" ? (
                <div className="fp-note" style={{ paddingInlineStart: 30 + row.depth * 16 }}>
                  {listing.words}
                  <button type="button" onClick={() => relist(session, row.path)}>
                    {t`Try again`}
                  </button>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The progress a pending file view shows, only once the host has said how long the file is. */
const fractionField = (fraction: number | undefined) => (fraction === undefined ? {} : { fraction });
