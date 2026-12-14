import { Fragment, type ReactNode, useEffect, useId, useState } from "react";
import { Terminal as TerminalIcon, Unlink } from "lucide-react";
import { type PrimarySessionListItem, type SuggestedSessionListItem } from "../../shared/sessions";
import type { TerminalRuntimeId } from "../../shared/terminal-runtimes";
import { AGENT_LABELS, type AgentId } from "../../shared/agents";
import { ProviderDot, SessionProviderDot } from "./SessionProviderDot";
import { ReorderGroup, ReorderIgnore, ReorderItem } from "../lib/Reorder";
import { useLive } from "../lib/useLive";
import { invoke } from "../lib/ipc";
import styles from "./sessions.module.css";

const noSuggestedSessions: SuggestedSessionListItem[] = [];
const noInstalledAgents: AgentId[] = [];

interface TerminalHomeProps {
  isMainWorktree: boolean;
  // まだ届いていなければ undefined。
  primarySessions: PrimarySessionListItem[] | undefined;
  worktreeId: string;
  onSelectPrimarySession: (terminalRuntimeId: TerminalRuntimeId) => void;
  onResumePrimarySession: (agentSessionKey: string) => void;
  onDetachPrimarySession: (agentSessionKey: string) => void;
  onReorderPrimarySessions: (agentSessionKeys: string[]) => void;
  onResumeSuggestedSession: (agentSessionKey: string) => void;
  onCreateSessionForWorktree: (provider: AgentId) => void;
  onOpenWorktreeTerminal: () => void;
}

// Terminal のホーム。primary / suggested の選択と新規 session の開始導線を常にまとめて出す。
export function TerminalHome({
  isMainWorktree,
  primarySessions,
  worktreeId,
  onSelectPrimarySession,
  onResumePrimarySession,
  onDetachPrimarySession,
  onReorderPrimarySessions,
  onResumeSuggestedSession,
  onCreateSessionForWorktree,
  onOpenWorktreeTerminal,
}: TerminalHomeProps) {
  // 新規 session で選べる agent。ホームを出すたびに main に聞く。main は見つけた結果を覚えて
  // いて、探すのに失敗した回だけ探し直す。
  const [installedAgents, setInstalledAgents] = useState(noInstalledAgents);
  useEffect(() => {
    let cancelled = false;
    void invoke("agents:listInstalled").then((result) => {
      if (!cancelled && result.ok) {
        setInstalledAgents(result.data);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);
  const primarySessionKeys = (primarySessions ?? []).flatMap((primarySession) =>
    primarySession.agentSessionKey === null ? [] : [primarySession.agentSessionKey],
  );
  const suggestedSessions =
    useLive("sessions:suggested", isMainWorktree ? null : worktreeId).value ?? noSuggestedSessions;
  return (
    <div className={styles.terminalHome} role="region" aria-label="Home">
      <div className={styles.terminalHomePanel}>
        {isMainWorktree ? (
          <OpenTerminalSection onOpen={onOpenWorktreeTerminal} />
        ) : (
          <>
            {primarySessions &&
              primarySessions.length > 0 && (
                // 並び替えられるのは Sessions の行だけ。Suggested と New session は掴めず、
                // 落とす先にもならない。
                <ReorderGroup itemIds={primarySessionKeys} onReorder={onReorderPrimarySessions}>
                  <TerminalHomeSection label="Sessions">
                    <div className={styles.terminalHomeList} role="list">
                      {primarySessions.map((primarySession) => {
                        const key =
                          primarySession.agentSessionKey ?? primarySession.activeTerminalRuntimeId;
                        const row = (
                          <PrimarySessionAction
                            primarySession={primarySession}
                            onSelectRuntime={onSelectPrimarySession}
                            onResume={onResumePrimarySession}
                            onDetach={onDetachPrimarySession}
                          />
                        );
                        // agentSessionKey が並び替えでの ID。起動直後の、まだ session id が決まっていない
                        // 行だけは持たないので掴めないが、その時この worktree の行はそれ 1 つしかない。
                        return primarySession.agentSessionKey !== null ? (
                          <ReorderItem key={key} id={primarySession.agentSessionKey}>
                            {row}
                          </ReorderItem>
                        ) : (
                          <Fragment key={key}>{row}</Fragment>
                        );
                      })}
                    </div>
                  </TerminalHomeSection>
                </ReorderGroup>
              )}
            {suggestedSessions.length > 0 && (
              <TerminalHomeSection label="Suggested">
                <div className={styles.terminalHomeList} role="list">
                  {suggestedSessions.map((suggestedSession) => (
                    <SuggestedSessionAction
                      key={suggestedSession.agentSessionKey}
                      suggestedSession={suggestedSession}
                      onSelect={() => onResumeSuggestedSession(suggestedSession.agentSessionKey)}
                    />
                  ))}
                </div>
              </TerminalHomeSection>
            )}
            <TerminalHomeSection label="New session">
              <div className={styles.newSessionActions}>
                {installedAgents.map((provider) => (
                  <button
                    type="button"
                    key={provider}
                    className={`${styles.terminalHomeRow} ${styles.newSessionAction}`}
                    onClick={() => onCreateSessionForWorktree(provider)}
                    title={`Start new ${AGENT_LABELS[provider]} session`}
                  >
                    <ProviderDot provider={provider} />
                    <span className={styles.terminalHomeRowMain}>{AGENT_LABELS[provider]}</span>
                  </button>
                ))}
              </div>
            </TerminalHomeSection>
          </>
        )}
      </div>
    </div>
  );
}

// ホームの見出し付きのまとまり。見出しがまとまりの名前になる。
function TerminalHomeSection({ label, children }: { label: string; children: ReactNode }) {
  const labelId = useId();
  return (
    <div className={styles.terminalHomeSection} role="group" aria-labelledby={labelId}>
      <div className={styles.terminalHomeLabel} id={labelId} role="heading" aria-level={3}>
        {label}
      </div>
      {children}
    </div>
  );
}

interface OpenTerminalSectionProps {
  onOpen: () => void;
}

function OpenTerminalSection({ onOpen }: OpenTerminalSectionProps) {
  return (
    <TerminalHomeSection label="Terminal">
      <button
        type="button"
        className={`${styles.terminalHomeRow} ${styles.newSessionAction}`}
        onClick={onOpen}
        title="Open a terminal in this worktree"
      >
        <TerminalIcon size={14} strokeWidth={2} aria-hidden="true" />
        <span className={styles.terminalHomeRowMain}>Open Terminal</span>
      </button>
    </TerminalHomeSection>
  );
}

interface PrimarySessionActionProps {
  primarySession: PrimarySessionListItem;
  onSelectRuntime: (terminalRuntimeId: TerminalRuntimeId) => void;
  onResume: (agentSessionKey: string) => void;
  onDetach: (agentSessionKey: string) => void;
}

function PrimarySessionAction({
  primarySession,
  onSelectRuntime,
  onResume,
  onDetach,
}: PrimarySessionActionProps) {
  const preview = primarySession.preview || "(no messages)";
  const providerName = AGENT_LABELS[primarySession.provider];
  const agentSessionKey = primarySession.agentSessionKey;
  const terminalRuntimeId = primarySession.activeTerminalRuntimeId;
  const canSelect =
    primarySession.state === "active" ? terminalRuntimeId !== null : agentSessionKey !== null;
  return (
    <div
      className={`${styles.terminalHomeRow} ${styles.primarySessionAction} ${styles.sessionHomeRow} ${primarySession.state === "inactive" ? styles.inactive : ""}`}
      role="listitem"
      aria-label={preview}
    >
      <button
        type="button"
        className={styles.sessionHomeSelect}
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
        <span className={styles.terminalHomeRowText}>
          <span className={styles.terminalHomeRowMain} title={preview}>
            {preview}
          </span>
          <span className={styles.terminalHomeRowMeta}>
            {providerName} · {primarySession.state}
          </span>
        </span>
      </button>
      {primarySession.state === "inactive" && agentSessionKey !== null && (
        <ReorderIgnore>
          <button
            type="button"
            className={styles.sessionDetachAction}
            onClick={() => onDetach(agentSessionKey)}
            title={`Detach this ${providerName} session from the worktree. History is kept.`}
          >
            <Unlink size={12} strokeWidth={2} aria-hidden="true" />
            <span>Detach</span>
          </button>
        </ReorderIgnore>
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
  const providerName = AGENT_LABELS[suggestedSession.provider];
  const isActive = suggestedSession.state === "active";
  const activityState = suggestedSession.activityState;
  const timestamp = formatSessionTimestamp(suggestedSession.timestamp);
  const meta = [providerName, isActive ? "active" : null, timestamp]
    .filter((value) => value !== null && value !== "")
    .join(" · ");
  return (
    <div role="listitem" aria-label={preview}>
      <button
        type="button"
        className={`${styles.terminalHomeRow} ${styles.suggestedSessionAction}`}
        onClick={onSelect}
        title={isActive ? `Promote active ${providerName} session` : `Resume ${providerName}`}
      >
        <SessionProviderDot
          kind="suggested"
          provider={suggestedSession.provider}
          state={suggestedSession.state}
          activityState={activityState}
        />
        <span className={styles.terminalHomeRowText}>
          <span className={styles.terminalHomeRowMain} title={preview}>
            {preview}
          </span>
          <span className={styles.terminalHomeRowMeta}>{meta}</span>
        </span>
      </button>
    </div>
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
