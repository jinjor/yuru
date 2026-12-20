import { type ReactNode, useEffect, useId, useState } from "react";
import { Terminal as TerminalIcon, Unlink } from "lucide-react";
import type { TopicSessionItem } from "../../shared/sessions";
import type { TerminalRuntimeId } from "../../shared/terminal-runtimes";
import { AGENT_LABELS, type AgentId } from "../../shared/agents";
import { ProviderDot, SessionProviderDot } from "./SessionProviderDot";
import { ReorderGroup, ReorderIgnore, ReorderItem } from "../lib/Reorder";
import { invoke } from "../lib/ipc";
import styles from "./sessions.module.css";

const noInstalledAgents: AgentId[] = [];

// ホームの土台。見出し付きのまとまりを縦に並べる。
function TerminalHome({ children }: { children: ReactNode }) {
  return (
    <div className={styles.terminalHome} role="region" aria-label="Home">
      <div className={styles.terminalHomePanel}>{children}</div>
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

interface MainTerminalHomeProps {
  onOpenTerminal: () => void;
}

// main のホーム。repo のルートで素のターミナルを開く。
export function MainTerminalHome({ onOpenTerminal }: MainTerminalHomeProps) {
  return (
    <TerminalHome>
      <TerminalHomeSection label="Terminal">
        <button
          type="button"
          className={`${styles.terminalHomeRow} ${styles.newSessionAction}`}
          onClick={onOpenTerminal}
          title="Open a terminal at the repository root"
        >
          <TerminalIcon size={14} strokeWidth={2} aria-hidden="true" />
          <span className={styles.terminalHomeRowMain}>Open Terminal</span>
        </button>
      </TerminalHomeSection>
    </TerminalHome>
  );
}

interface TopicTerminalHomeProps {
  // まだ届いていなければ undefined。
  sessions: TopicSessionItem[] | undefined;
  onSelectSession: (terminalRuntimeId: TerminalRuntimeId) => void;
  onResumeSession: (sessionId: string) => void;
  onDetachSession: (sessionId: string) => void;
  onReorderSessions: (sessionIds: string[]) => void;
  onCreateSession: (provider: AgentId) => void;
}

// topic のホーム。topic の session の一覧と、新しい session の開始の導線を出す。
export function TopicTerminalHome({
  sessions,
  onSelectSession,
  onResumeSession,
  onDetachSession,
  onReorderSessions,
  onCreateSession,
}: TopicTerminalHomeProps) {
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
  return (
    <TerminalHome>
      {sessions &&
        sessions.length > 0 && (
          // 並び替えられるのは Sessions の行だけ。New session は掴めず、落とす先にもならない。
          <ReorderGroup
            itemIds={sessions.map((session) => session.sessionId)}
            onReorder={onReorderSessions}
          >
            <TerminalHomeSection label="Sessions">
              <div className={styles.terminalHomeList} role="list">
                {sessions.map((session) => (
                  <ReorderItem key={session.sessionId} id={session.sessionId}>
                    <SessionAction
                      session={session}
                      onSelectRuntime={onSelectSession}
                      onResume={onResumeSession}
                      onDetach={onDetachSession}
                    />
                  </ReorderItem>
                ))}
              </div>
            </TerminalHomeSection>
          </ReorderGroup>
        )}
      <TerminalHomeSection label="New session">
        <div className={styles.newSessionActions}>
          {installedAgents.map((provider) => (
            <button
              type="button"
              key={provider}
              className={`${styles.terminalHomeRow} ${styles.newSessionAction}`}
              onClick={() => onCreateSession(provider)}
              title={`Start new ${AGENT_LABELS[provider]} session`}
            >
              <ProviderDot provider={provider} />
              <span className={styles.terminalHomeRowMain}>{AGENT_LABELS[provider]}</span>
            </button>
          ))}
        </div>
      </TerminalHomeSection>
    </TerminalHome>
  );
}

interface SessionActionProps {
  session: TopicSessionItem;
  onSelectRuntime: (terminalRuntimeId: TerminalRuntimeId) => void;
  onResume: (sessionId: string) => void;
  onDetach: (sessionId: string) => void;
}

function SessionAction({ session, onSelectRuntime, onResume, onDetach }: SessionActionProps) {
  const preview = session.preview || "(no messages)";
  const providerName = AGENT_LABELS[session.provider];
  const terminalRuntimeId = session.terminalRuntimeId;
  return (
    <div
      className={`${styles.terminalHomeRow} ${styles.sessionAction} ${styles.sessionHomeRow} ${session.state === "inactive" ? styles.inactive : ""}`}
      role="listitem"
      aria-label={preview}
    >
      <button
        type="button"
        className={styles.sessionHomeSelect}
        onClick={() => {
          if (session.state === "active" && terminalRuntimeId) {
            onSelectRuntime(terminalRuntimeId);
          } else {
            onResume(session.sessionId);
          }
        }}
        title={
          session.state === "active"
            ? `Show ${providerName} session`
            : `Resume ${providerName} session`
        }
      >
        <SessionProviderDot
          provider={session.provider}
          state={session.state}
          activityState={session.activityState}
        />
        <span className={styles.terminalHomeRowText}>
          <span className={styles.terminalHomeRowMain} title={preview}>
            {preview}
          </span>
          <span className={styles.terminalHomeRowMeta}>
            {providerName} · {session.state}
          </span>
        </span>
      </button>
      {session.state === "inactive" && (
        <ReorderIgnore>
          <button
            type="button"
            className={styles.sessionDetachAction}
            onClick={() => onDetach(session.sessionId)}
            title={`Detach this ${providerName} session from the topic. History is kept.`}
          >
            <Unlink size={12} strokeWidth={2} aria-hidden="true" />
            <span>Detach</span>
          </button>
        </ReorderIgnore>
      )}
    </div>
  );
}
