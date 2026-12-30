import type { ResolvedCommand } from "../../infra/command-paths.js";
import type { AgentId } from "../../../shared/agents.js";

export type AgentActivityState = "working" | "waiting";

export interface PlanUsageWindow {
  usedPercent: number;
  resetsAt: number | null;
}

export interface SessionSnapshot {
  provider: AgentId;
  agentSessionId: string;
  project: string;
  lastMessage: string;
  timestamp: number;
}

export interface SessionPreview {
  lastMessage: string;
  timestamp: number;
}

export interface AgentTerminal {
  hasExited(): boolean;
}

export interface StartedAgent {
  terminal: AgentTerminal;
  pid: number;
  startedAt: number;
}

export interface Launch {
  cwd: string;
  args: string[];
}

export interface SessionLaunch extends Launch {
  waitForSessionId(started: StartedAgent): Promise<string>;
}

export interface SessionContext {
  sessionId: string;
  repoPath: string;
  topicName: string;
  worktrees: readonly { label: string; worktreePath: string; branch: string | null }[];
  focusWorktreePath: string | null;
  initialPrompt?: string;
  model?: string;
}

interface ResumeSessionTarget {
  provider: AgentId;
  agentSessionId: string;
  cwd: string;
}

export type PlanUsage =
  | {
      state: "ok";
      fiveHour: PlanUsageWindow | null;
      weekly: PlanUsageWindow | null;
    }
  | { state: "logged-out" }
  | { state: "no-plan-limits" }
  | { state: "unavailable" };

export interface Agent {
  id: AgentId;
  command: string;
  listParentSessionEnvNames(): readonly (string | RegExp)[];
  loadStoredSessions(): Promise<SessionSnapshot[]>;
  loadStoredSessionPreview(agentSessionId: string): Promise<SessionPreview | null>;
  hasStoredSession(agentSessionId: string): Promise<boolean>;
  loadPlanUsage(command: ResolvedCommand): Promise<PlanUsage>;
  installYuruSkill?(sourceSkillPath: string): Promise<void>;
  createResumeLaunch(session: ResumeSessionTarget): Promise<Launch>;
  createSessionLaunch(context: SessionContext): Promise<SessionLaunch>;
  detectActivityState?(
    terminalTitle: string,
    readVisibleText: () => string,
  ): AgentActivityState | null;
  isStoppedByRateLimit?(agentSessionId: string): Promise<boolean>;
}
