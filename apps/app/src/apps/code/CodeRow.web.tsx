/**
 * A session's row in Code's sidebar on a wide window: one line, a small mark of how it stands, its name, and how long ago at the end, the session's menu taking
 * the time's place while a pointer is over the row (./SessionRow.tsx is a phone's, two lines with a swipe).
 *
 *   •  Fix the sync bug in the offline queue          2m      at rest: amber (needs you), blinking grey (working), blue (a new reply), none (done)
 *   •  Fix the sync bug in the offline queue         [⋯]      under a pointer: Pin, Rename, Move to section ›, Archive, Delete
 */
import { t } from "@lingui/core/macro";
import { type CSSProperties, memo, useEffect } from "react";
import { face, typeScale, useTheme } from "@/design";
import { injectCSS } from "@/fx/injectCSS.web";
import { useLanguageUpdates } from "@/i18n/updates";
import { CS_ICON, type MenuItem, MenuTool } from "./CodeSidebarParts";
import { activeAt, ago, type Host, needsYou, type Session, stateWords, unread, unreadableStatus } from "./model";
import { awayOf, awayWords } from "./presence";

const CSS = `
.cr { position: relative; display: flex; align-items: center; min-height: 34px; margin: 1px 0; border-radius: 9px; font-family: var(--cr-font); }
.cr[data-on="true"] { background: var(--cr-on); }
@media (hover: hover) and (pointer: fine) { .cr:not([data-on="true"]):hover { background: var(--cr-hover); } }
.cr-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px; height: 34px; padding: 0 6px 0 12px; border: 0; background: transparent; cursor: pointer;
  outline: none; text-align: start; color: var(--cr-ink); font: 400 ${typeScale.subheadline.fontSize}px/${typeScale.subheadline.lineHeight}px var(--cr-font); }
.cr-main:focus-visible { box-shadow: inset 0 0 0 2px var(--cr-focus); border-radius: 9px; }
.cr[data-dim="true"] .cr-main { color: var(--cr-off); }
.cr-dot { flex: none; width: 6px; height: 6px; border-radius: 3px; }
.cr-dot[data-kind="ask"] { background: var(--cr-ask); }
.cr-dot[data-kind="new"] { background: var(--cr-new); }
.cr-dot[data-kind="work"] { background: var(--cr-work); animation: cr-blink 1.2s ease-in-out infinite; }
@keyframes cr-blink { 0%, 100% { opacity: 1; } 50% { opacity: .25; } }
:root[data-reduce-motion] .cr-dot[data-kind="work"] { animation: none; }
.cr-name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cr-end { flex: none; position: relative; min-width: 36px; height: 28px; padding-inline-start: 6px; margin-inline-end: 4px; display: flex; align-items: center; justify-content: flex-end; }
.cr-age { padding-inline-end: 6px; color: var(--cr-off); font: 400 ${typeScale.footnote.fontSize}px/${typeScale.footnote.lineHeight}px var(--cr-font); white-space: nowrap; }
.cr-end .cs-tools { position: absolute; inset-inline-end: 0; top: 0; opacity: 0; }
.cr:hover .cr-end .cs-tools, .cr:focus-within .cr-end .cs-tools, .cr-end .cs-tools[data-open="true"] { opacity: 1; }
.cr:hover .cr-age, .cr:focus-within .cr-age, .cr[data-menu="true"] .cr-age { opacity: 0; }
@media (hover: none) { .cr-end .cs-tools { opacity: 1; } .cr-age { display: none; } }
.cr-folder { flex: none; color: var(--cr-fg); display: flex; }
`;

export interface CodeRowProps {
  session: Session;
  host: Host | undefined;
  off: boolean;
  away: boolean;
  selected: boolean;
  now: number;
  seenAt: number | undefined;
  name: string;
  /** The row's menu (Pin, Rename, Move to section, Archive, Delete): the sidebar builds it, it knows the sections. */
  menu: readonly MenuItem[];
  menuOpen: boolean;
  onMenuOpen: (open: boolean) => void;
  onOpen: () => void;
}

/** How the row's mark stands: needs you, working, a new reply, or none. */
function markOf(session: Session, isUnread: boolean): "ask" | "work" | "new" | "none" {
  if (needsYou(session.state)) return "ask";
  if (session.state === "working") return "work";
  return isUnread ? "new" : "none";
}

export const CodeRow = memo(function CodeRow({ session, host, off, away, selected, now, seenAt, name, menu, menuOpen, onMenuOpen, onOpen }: CodeRowProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  useEffect(() => injectCSS("code-row", CSS), []);
  const isUnread = unread(session, seenAt, selected);
  const hostName = host?.label ?? t`Your computer`;
  const gone = awayOf(host);
  const status =
    session.readable === false
      ? unreadableStatus(session, off, hostName)
      : gone !== undefined
        ? awayWords(gone, hostName, host?.asleep === true)
        : isUnread
          ? t`New reply`
          : stateWords(session.state).line;
  const style = {
    "--cr-ink": colors.text.primary,
    "--cr-off": colors.text.tertiary,
    "--cr-on": colors.bg.muted,
    "--cr-hover": colors.bg.sunken,
    "--cr-focus": colors.accent.border,
    "--cr-ask": colors.status.warningSolid,
    "--cr-new": colors.accent.solid,
    "--cr-work": colors.text.tertiary,
    "--cr-font": face("400").fontFamily,
  } as CSSProperties;
  return (
    <div className="cr" style={style} data-on={selected} data-dim={away || gone !== undefined} data-menu={menuOpen} data-testid="code-row">
      <button
        type="button"
        className="cr-main"
        aria-label={`${name}, ${status}`}
        aria-current={selected ? "page" : undefined}
        title={`${name} · ${status}`}
        onClick={onOpen}
      >
        <span className="cr-dot" data-kind={markOf(session, isUnread)} aria-hidden />
        <span className="cr-name">{name}</span>
      </button>
      <span className="cr-end">
        {away ? null : <span className="cr-age">{ago(activeAt(session, now), now)}</span>}
        <span className="cs-tools" data-open={menuOpen}>
          <MenuTool icon={CS_ICON.more} label={t`Options for ${name}`} items={menu} onOpen={onMenuOpen} />
        </span>
      </span>
    </div>
  );
});

/** A project's row in Code's sidebar on a wide window: the session rows' size, a folder (open while its sessions show) and its name; a press shows or folds them. */
export function ProjectRow({ name, open, onToggle }: { name: string; open: boolean; onToggle: () => void }) {
  const { colors } = useTheme();
  useEffect(() => injectCSS("code-row", CSS), []);
  const style = {
    "--cr-ink": colors.text.primary,
    "--cr-fg": colors.text.secondary,
    "--cr-hover": colors.bg.sunken,
    "--cr-focus": colors.accent.border,
    "--cr-font": face("400").fontFamily,
  } as CSSProperties;
  return (
    <div className="cr" style={style} data-testid="code-project">
      <button type="button" className="cr-main" aria-expanded={open} onClick={onToggle}>
        <span className="cr-folder" aria-hidden>
          <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinejoin="round">
            {open ? (
              <path d="M3.5 18.5V7a2 2 0 0 1 2-2h3.8l2 2h6.2a2 2 0 0 1 2 2v1.5M3.5 18.5l2.6-6.4a1.5 1.5 0 0 1 1.4-.9h13.1a1 1 0 0 1 .9 1.4l-2.4 5.9H3.5Z" />
            ) : (
              <path d="M3.5 7.5a2 2 0 0 1 2-2h3.8l2 2h7.2a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-9Z" />
            )}
          </svg>
        </span>
        <span className="cr-name">{name}</span>
      </button>
    </div>
  );
}
