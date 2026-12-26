#!/usr/bin/env node

import path from "node:path";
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
  console.log(`Created ${response.data.provider} session in topic ${response.data.topicId}`);
}

export async function sessionCommand(args) {
  if (args[0] === "create") {
    await createSession(args.slice(1));
    return;
  }
  fail("Usage: yuru session create ...");
}

const reviewMarkUsage =
  "Usage: yuru review mark --worktree <absolute-worktree-path> [--scope <committed|staged|unstaged>] <file...>";
const reviewUnmarkUsage =
  "Usage: yuru review unmark --worktree <absolute-worktree-path> <file...>";
const reviewScopes = new Set(["committed", "staged", "unstaged"]);

function parseReviewArgs(args, action) {
  const isMark = action === "mark";
  const usage = isMark ? reviewMarkUsage : reviewUnmarkUsage;
  const options = isMark
    ? {
        worktree: { type: "string" },
        scope: { type: "string" },
      }
    : {
        worktree: { type: "string" },
      };
  const { values, positionals } = parseCommandArgs(
    {
      args,
      options,
      allowPositionals: true,
    },
    usage,
  );
  const { worktree: worktreePath, scope } = values;
  if (
    !worktreePath ||
    !path.isAbsolute(worktreePath) ||
    positionals.length === 0 ||
    positionals.some((filePath) => !filePath) ||
    (isMark && scope !== undefined && !reviewScopes.has(scope))
  ) {
    fail(usage);
  }
  return { worktreePath, scope, paths: positionals };
}

async function updateReview(args, action) {
  const { worktreePath, scope, paths } = parseReviewArgs(args, action);
  apiSocketPath();

  let response;
  try {
    response = await requestApi(
      `review.${action}`,
      action === "mark" ? { worktreePath, scope, paths } : { worktreePath, paths },
    );
  } catch (error) {
    fail(`Could not connect to Yuru: ${errorMessage(error)}`);
  }

  if (!response.ok) {
    fail(response.error.message);
  }
  const count = response.data.paths.length;
  const noun = count === 1 ? "file" : "files";
  if (action === "mark") {
    console.log(`Marked ${count} ${noun} as reviewed`);
  } else {
    console.log(`Unmarked ${count} ${noun}`);
  }
}

export async function reviewCommand(args) {
  if (args[0] === "mark" || args[0] === "unmark") {
    await updateReview(args.slice(1), args[0]);
    return;
  }
  fail("Usage: yuru review <mark|unmark> ...");
}
