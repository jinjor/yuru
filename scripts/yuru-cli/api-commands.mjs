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

function parseCommandArgs(config, usage) {
  try {
    return parseArgs(config);
  } catch {
    fail(usage);
  }
}

const sessionCreateUsage =
  "Usage: yuru session create --provider <claude|codex|devin|antigravity> [--new-topic <name>] [--worktree <absolute-worktree-path>] [--model <model>] [--prompt <text>]";
const agents = new Set(["claude", "codex", "devin", "antigravity"]);

function parseSessionCreateArgs(args) {
  const { values } = parseCommandArgs(
    {
      args,
      options: {
        "new-topic": { type: "string" },
        worktree: { type: "string" },
        provider: { type: "string" },
        model: { type: "string" },
        prompt: { type: "string" },
      },
    },
    sessionCreateUsage,
  );
  const { "new-topic": topicName, worktree: worktreePath, provider, model, prompt } = values;
  if (
    !provider ||
    !agents.has(provider) ||
    (topicName !== undefined && !topicName.trim()) ||
    (model !== undefined && !model)
  ) {
    fail(sessionCreateUsage);
  }
  return { topicName, worktreePath, provider, model, prompt };
}

async function createSession(args) {
  const {
    topicName,
    worktreePath: explicitWorktreePath,
    provider,
    model,
    prompt,
  } = parseSessionCreateArgs(args);
  apiSocketPath();
  // --new-topic があれば新しい topic を作る。無ければ、topic の session の端末からならその topic に
  // session を加え、topic の外からなら --worktree か端末の repo に新しい topic を作る。
  const topicId = topicName === undefined ? process.env.YURU_TOPIC_ID || undefined : undefined;
  const repoPath = process.env.YURU_REPO_PATH || undefined;
  if (!topicId && !explicitWorktreePath && !repoPath) {
    fail("No session target is available. Pass --worktree <absolute-worktree-path>.");
  }

  let response;
  try {
    response = await requestApi("session.create", {
      topicId,
      topicName,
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
