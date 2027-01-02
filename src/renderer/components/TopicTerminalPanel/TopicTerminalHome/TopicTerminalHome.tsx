import { type ReactNode, useEffect, useId, useState } from "react";
import { Terminal as TerminalIcon, Unlink } from "lucide-react";
import { AGENT_LABELS, type AgentId } from "../../../../shared/agents";
import type { TopicSessionItem } from "../../../../shared/sessions";
import type { TerminalRuntimeId } from "../../../../shared/terminal-runtimes";
import { ReorderGroup, ReorderIgnore, ReorderItem } from "../../../lib/Reorder";
import { invoke } from "../../../lib/ipc";
import { ProviderDot } from "../../ProviderDot";
import { SessionProviderDot } from "../../SessionProviderDot";
import styles from "./TopicTerminalHome.module.css";

const noInstalledAgents: AgentId[] = [];

interface TopicTerminalHomeProps {
  sessions: TopicSessionItem[] | undefined;
  onSelectSession: (terminalRuntimeId: TerminalRuntimeId) => void;
  onResumeSession: (sessionId: string) => void;
  onDetachSession: (sessionId: string) => void;
  onReorderSessions: (sessionIds: string[]) => void;
  onCreateSession: (provider: AgentId) => void;
  onOpenTerminal: () => void;
}

export function TopicTerminalHome({
  sessions,
  onSelectSession,
  onResumeSession,
  onDetachSession,
  onReorderSessions,
  onCreateSession,
  onOpenTerminal,
}: TopicTerminalHomeProps) {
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
    <div className={styles.topicTerminalHome} role="region" aria-label="Home">
      <div className={styles.topicTerminalHomePanel}>
        {sessions && sessions.length > 0 && (
          <ReorderGroup
            itemIds={sessions.map((session) => session.sessionId)}
            onReorder={onReorderSessions}
          >
            <HomeSection label="Sessions">
              <div className={styles.sessionList} role="list">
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
            </HomeSection>
          </ReorderGroup>
        )}
        <HomeSection label="New session">
          <div className={styles.homeActions}>
            {installedAgents.map((provider) => (
              <HomeAction
                key={provider}
                icon={<ProviderDot provider={provider} />}
                label={AGENT_LABELS[provider]}
                title={`Start new ${AGENT_LABELS[provider]} session`}
                onClick={() => onCreateSession(provider)}
              />
            ))}
          </div>
        </HomeSection>
        <HomeSection label="Terminal">
          <div className={styles.homeActions}>
            <HomeAction
              icon={<TerminalIcon size={14} strokeWidth={2} aria-hidden="true" />}
              label="Open Terminal"
              title="Open a terminal at the repository root"
              onClick={onOpenTerminal}
            />
          </div>
        </HomeSection>
      </div>
    </div>
  );
}

function HomeSection({ label, children }: { label: string; children: ReactNode }) {
  const labelId = useId();
  return (
    <div className={styles.homeSection} role="group" aria-labelledby={labelId}>
      <div className={styles.homeSectionLabel} id={labelId} role="heading" aria-level={3}>
        {label}
      </div>
      {children}
    </div>
  );
}

interface HomeActionProps {
  icon: ReactNode;
  label: string;
  title: string;
  onClick: () => void;
}

function HomeAction({ icon, label, title, onClick }: HomeActionProps) {
  return (
    <button type="button" className={styles.homeAction} onClick={onClick} title={title}>
      {icon}
      <span className={styles.homeActionLabel}>{label}</span>
    </button>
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
      className={`${styles.sessionAction} ${session.state === "inactive" ? styles.inactive : ""}`}
      role="listitem"
      aria-label={preview}
    >
      <button
        type="button"
        className={styles.sessionActionSelect}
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
        <span className={styles.sessionActionText}>
          <span className={styles.sessionActionMain} title={preview}>
            {preview}
          </span>
          <span className={styles.sessionActionMeta}>
            {providerName} · {session.state}
          </span>
        </span>
      </button>
      {session.state === "inactive" && (
        <ReorderIgnore>
          <button
            type="button"
            className={styles.sessionActionDetach}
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
