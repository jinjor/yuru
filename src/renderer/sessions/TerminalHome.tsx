import { useEffect, useRef, useState } from "react";
import { Terminal as TerminalIcon, Unlink } from "lucide-react";
import {
  SESSION_PROVIDER_LABELS,
  type PrimarySessionListItem,
  type SuggestedSessionListItem,
  type TerminalRuntimeId,
} from "../../shared/sessions";
import { type SessionProvider } from "../../shared/arg-names";
import { SessionProviderDot } from "./SessionProviderDot";
import { useReorderDrag, type ReorderDrag } from "../lib/useReorderDrag";
import { useLive } from "../lib/useLive";
import { invoke } from "../lib/ipc";

const noSuggestedSessions: SuggestedSessionListItem[] = [];
const noInstalledAgents: SessionProvider[] = [];

interface TerminalHomeProps {
  isMainWorktree: boolean;
  primarySessions: PrimarySessionListItem[];
  // primarySessions が「まだ取得できていない」のか「1 件も無い」のかの区別。前者のうちに
  // suggested を探しに行くと、届いた後にもう一度同じ探索を走らせることになる。
  primarySessionsLoaded: boolean;
  worktreeId: string;
  onSelectPrimarySession: (terminalRuntimeId: TerminalRuntimeId) => void;
  onResumePrimarySession: (agentSessionKey: string) => void;
  onDetachPrimarySession: (agentSessionKey: string) => void;
  onReorderPrimarySessions: (agentSessionKeys: string[]) => void;
  onResumeSuggestedSession: (agentSessionKey: string) => void;
  onCreateSessionForWorktree: (provider: SessionProvider) => void;
  onOpenWorktreeTerminal: () => void;
}

// Terminal のホーム。primary / suggested の選択と新規 session の開始導線を常にまとめて出す。
export function TerminalHome({
  isMainWorktree,
  primarySessions,
  primarySessionsLoaded,
  worktreeId,
  onSelectPrimarySession,
  onResumePrimarySession,
  onDetachPrimarySession,
  onReorderPrimarySessions,
  onResumeSuggestedSession,
  onCreateSessionForWorktree,
  onOpenWorktreeTerminal,
}: TerminalHomeProps) {
  const homeRef = useRef<HTMLDivElement>(null);
  // 新規 session で選べる agent。ホームを出すたびに main に聞く。main は見つけた結果を覚えて
  // いて、探すのに失敗した回だけ探し直す。
  const [installedAgents, setInstalledAgents] = useState(noInstalledAgents);
  useEffect(() => {
    let cancelled = false;
    void invoke("agents:listInstalled").then((agentIds) => {
      if (!cancelled) {
        setInstalledAgents(agentIds);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const primarySessionKeys = primarySessions.flatMap((primarySession) =>
    primarySession.agentSessionKey === null ? [] : [primarySession.agentSessionKey],
  );
  // 走査し直すのは primary session の顔ぶれが変わった時 (detach で 1 件増え、昇格で 1 件減る) だけ。
  const suggestedSessions =
    useLive(
      "sessions:suggested",
      isMainWorktree || !primarySessionsLoaded ? null : worktreeId,
      primarySessionKeys.join("\n"),
    ).value ?? noSuggestedSessions;
  // 並び替えられるのは Sessions の行だけ。Suggested と New session は掴めず、
  // 落とす先にもならない。
  const sessionReorder = useReorderDrag({
    itemIds: primarySessionKeys,
    containerRef: homeRef,
    onReorder: onReorderPrimarySessions,
  });
  return (
    <div className="terminal-session-start" ref={homeRef}>
      <div className="terminal-session-start-panel">
        {isMainWorktree ? (
          <OpenTerminalSection onOpen={onOpenWorktreeTerminal} />
        ) : (
          <>
            {primarySessions.length > 0 && (
              <div className="action-surface-section">
                <div className="action-surface-label">Sessions</div>
                {primarySessions.map((primarySession) => (
                  <PrimarySessionAction
                    key={primarySession.agentSessionKey ?? primarySession.activeTerminalRuntimeId}
                    primarySession={primarySession}
                    reorder={sessionReorder}
                    onSelectRuntime={onSelectPrimarySession}
                    onResume={onResumePrimarySession}
                    onDetach={onDetachPrimarySession}
                  />
                ))}
              </div>
            )}
            {suggestedSessions.length > 0 && (
              <div className="action-surface-section">
                <div className="action-surface-label">Suggested</div>
                {suggestedSessions.map((suggestedSession) => (
                  <SuggestedSessionAction
                    key={suggestedSession.agentSessionKey}
                    suggestedSession={suggestedSession}
                    onSelect={() => onResumeSuggestedSession(suggestedSession.agentSessionKey)}
                  />
                ))}
              </div>
            )}
            <div className="action-surface-section">
              <div className="action-surface-label">New session</div>
              <div className="new-session-actions">
                {installedAgents.map((provider) => (
                  <button
                    type="button"
                    key={provider}
                    className="action-surface-row new-session-action"
                    onClick={() => onCreateSessionForWorktree(provider)}
                    title={`Start new ${SESSION_PROVIDER_LABELS[provider]} session`}
                  >
                    <span
                      className={`session-provider-dot provider-${provider}`}
                      aria-hidden="true"
                    />
                    <span className="action-surface-row-main">
                      {SESSION_PROVIDER_LABELS[provider]}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

interface OpenTerminalSectionProps {
  onOpen: () => void;
}

function OpenTerminalSection({ onOpen }: OpenTerminalSectionProps) {
  return (
    <div className="action-surface-section">
      <div className="action-surface-label">Terminal</div>
      <button
        type="button"
        className="action-surface-row new-session-action open-terminal-action"
        onClick={onOpen}
        title="Open a terminal in this worktree"
      >
        <TerminalIcon size={14} strokeWidth={2} aria-hidden="true" />
        <span className="action-surface-row-main">Open Terminal</span>
      </button>
    </div>
  );
}

interface PrimarySessionActionProps {
  primarySession: PrimarySessionListItem;
  reorder: ReorderDrag;
  onSelectRuntime: (terminalRuntimeId: TerminalRuntimeId) => void;
  onResume: (agentSessionKey: string) => void;
  onDetach: (agentSessionKey: string) => void;
}

function PrimarySessionAction({
  primarySession,
  reorder,
  onSelectRuntime,
  onResume,
  onDetach,
}: PrimarySessionActionProps) {
  const preview = primarySession.preview || "(no messages)";
  const providerName = SESSION_PROVIDER_LABELS[primarySession.provider];
  const agentSessionKey = primarySession.agentSessionKey;
  const terminalRuntimeId = primarySession.activeTerminalRuntimeId;
  const canSelect =
    primarySession.state === "active" ? terminalRuntimeId !== null : agentSessionKey !== null;
  return (
    <div
      className={[
        "action-surface-row primary-session-action session-home-row",
        primarySession.state,
        // agentSessionKey が並び替えでの ID。起動直後の、まだ session id が決まっていない
        // 行だけは持たないので掴めないが、その時この worktree の行はそれ 1 つしかない。
        agentSessionKey === null ? "" : reorder.itemClassName(agentSessionKey),
      ].join(" ")}
      style={agentSessionKey === null ? undefined : reorder.itemStyle(agentSessionKey)}
      data-reorder-id={agentSessionKey ?? undefined}
      onPointerDown={(event) => {
        if (agentSessionKey !== null) {
          reorder.onItemPointerDown(agentSessionKey, event);
        }
      }}
    >
      <button
        type="button"
        className="session-home-select resume-primary-action"
        data-reorder-grab=""
        disabled={!canSelect}
        onClick={() => {
          if (primarySession.state === "active" && terminalRuntimeId) {
            onSelectRuntime(terminalRuntimeId);
          } else if (primarySession.state === "inactive" && agentSessionKey) {
            onResume(agentSessionKey);
          }
        }}
        title={
          primarySession.state === "active"
            ? `Show ${providerName} session`
            : `Resume ${providerName} session`
        }
      >
        <SessionProviderDot
          kind="primary"
          provider={primarySession.provider}
          state={primarySession.state}
          activityState={primarySession.activityState}
        />
        <span className="action-surface-row-text">
          <span className="action-surface-row-main" title={preview}>
            {preview}
          </span>
          <span className="action-surface-row-meta">
            {providerName} · {primarySession.state}
          </span>
        </span>
      </button>
      {primarySession.state === "inactive" && agentSessionKey !== null && (
        <button
          type="button"
          className="session-detach-action detach-primary-action"
          onClick={() => onDetach(agentSessionKey)}
          title={`Detach this ${providerName} session from the worktree. History is kept.`}
        >
          <Unlink size={12} strokeWidth={2} aria-hidden="true" />
          <span>Detach</span>
        </button>
      )}
    </div>
  );
}

interface SuggestedSessionActionProps {
  suggestedSession: SuggestedSessionListItem;
  onSelect: () => void;
}

function SuggestedSessionAction({ suggestedSession, onSelect }: SuggestedSessionActionProps) {
  const preview = suggestedSession.preview || "(no messages)";
  const providerName = SESSION_PROVIDER_LABELS[suggestedSession.provider];
  const isActive = suggestedSession.state === "active";
  const activityState = suggestedSession.activityState;
  const timestamp = formatSessionTimestamp(suggestedSession.timestamp);
  const meta = [providerName, isActive ? "active" : null, timestamp]
    .filter((value) => value !== null && value !== "")
    .join(" · ");
  return (
    <button
      type="button"
      className={`action-surface-row suggested-session-action ${suggestedSession.state}`}
      onClick={onSelect}
      title={isActive ? `Promote active ${providerName} session` : `Resume ${providerName}`}
    >
      <SessionProviderDot
        kind="suggested"
        provider={suggestedSession.provider}
        state={suggestedSession.state}
        activityState={activityState}
      />
      <span className="action-surface-row-text">
        <span className="action-surface-row-main" title={preview}>
          {preview}
        </span>
        <span className="action-surface-row-meta">{meta}</span>
      </span>
    </button>
  );
}

function formatSessionTimestamp(timestamp: number): string {
  if (!timestamp) {
    return "";
  }
  return new Intl.DateTimeFormat(undefined, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(timestamp));
}
