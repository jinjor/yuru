#!/usr/bin/env node

import { parseArgs } from "node:util";
import { apiSocketPath, requestApi } from "./api-client.mjs";
import { errorMessage, fail } from "./utils.mjs";

export async function ping() {
  let response;
  try {
    response = await requestApi("ping", {});
  } catch (error) {
    fail(`Could not connect to Yuru: ${errorMessage(error)}`);
  }

  if (!response.ok) {
    fail(response.error.message);
  }
  if (response.data !== "pong") {
    fail("Yuru returned an invalid ping response.");
  }
  console.log(response.data);
}

const worktreeCreateUsage =
  "Usage: yuru worktree create <branch-name> [--repo <absolute-repo-path>]";

function parseCommandArgs(config, usage) {
  try {
    return parseArgs(config);
  } catch {
    fail(usage);
  }
}

function parseWorktreeCreateArgs(args) {
  const { values, positionals } = parseCommandArgs(
    {
      args,
      allowPositionals: true,
      options: { repo: { type: "string" } },
    },
    worktreeCreateUsage,
  );
  if (positionals.length !== 1 || !positionals[0]) {
    fail(worktreeCreateUsage);
  }
  return { branchName: positionals[0], repoPath: values.repo };
}

async function createTaskWorktree(args) {
  const { branchName, repoPath: explicitRepoPath } = parseWorktreeCreateArgs(args);
  apiSocketPath();
  const repoPath = explicitRepoPath ?? process.env.YURU_REPO_PATH;
  if (!repoPath) {
    fail("No repository target is available. Pass --repo <absolute-repo-path>.");
  }

  let response;
  try {
    response = await requestApi("worktree.create", {
      repoPath,
      branchName,
      // topic の session の端末から作った worktree は、その topic に紐づく。
      ...(process.env.YURU_TOPIC_ID ? { topicId: process.env.YURU_TOPIC_ID } : {}),
    });
  } catch (error) {
    fail(`Could not connect to Yuru: ${errorMessage(error)}`);
  }

  if (!response.ok) {
    fail(response.error.message);
  }
  if (
    !response.data ||
    typeof response.data !== "object" ||
    Array.isArray(response.data) ||
    typeof response.data.worktreePath !== "string" ||
    typeof response.data.branchName !== "string"
  ) {
    fail("Yuru returned an invalid worktree create response.");
  }
  console.log(
    `Created worktree ${response.data.worktreePath} on branch ${response.data.branchName}`,
  );
}

export async function worktree(args) {
  if (args[0] !== "create") {
    fail(worktreeCreateUsage);
  }
  await createTaskWorktree(args.slice(1));
}

const sessionCreateUsage =
  "Usage: yuru session create --provider <claude|codex|devin|antigravity> [--worktree <absolute-worktree-path>] [--model <model>] [--prompt <text>]";
const agents = new Set(["claude", "codex", "devin", "antigravity"]);

function parseSessionCreateArgs(args) {
  const { values } = parseCommandArgs(
    {
      args,
      options: {
        worktree: { type: "string" },
        provider: { type: "string" },
        model: { type: "string" },
        prompt: { type: "string" },
      },
    },
    sessionCreateUsage,
  );
  const { worktree: worktreePath, provider, model, prompt } = values;
  if (!provider || !agents.has(provider) || (model !== undefined && !model)) {
    fail(sessionCreateUsage);
  }
  return { worktreePath, provider, model, prompt };
}

async function createSession(args) {
  const {
    worktreePath: explicitWorktreePath,
    provider,
    model,
    prompt,
  } = parseSessionCreateArgs(args);
  apiSocketPath();
  // topic の session の端末からなら、その topic に session を加える。そうでなければ、--worktree か
  // 端末の repo に新しい topic を作る。
  const topicId = process.env.YURU_TOPIC_ID || undefined;
  const repoPath = process.env.YURU_REPO_PATH || undefined;
  if (!topicId && !explicitWorktreePath && !repoPath) {
    fail("No session target is available. Pass --worktree <absolute-worktree-path>.");
  }

  let response;
  try {
    response = await requestApi("session.create", {
      topicId,
      repoPath,
      worktreePath: explicitWorktreePath,
      provider,
      model,
      prompt,
    });
  } catch (error) {
    fail(`Could not connect to Yuru: ${errorMessage(error)}`);
  }

  if (!response.ok) {
    fail(response.error.message);
  }
  if (
    !response.data ||
    typeof response.data !== "object" ||
    Array.isArray(response.data) ||
    typeof response.data.topicId !== "string" ||
    response.data.provider !== provider
  ) {
    fail("Yuru returned an invalid session create response.");
  }
  console.log(`Created ${response.data.provider} session in topic ${response.data.topicId}`);
}

export async function sessionCommand(args) {
  if (args[0] === "create") {
    await createSession(args.slice(1));
    return;
  }
  fail("Usage: yuru session create ...");
}
