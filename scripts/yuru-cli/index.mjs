#!/usr/bin/env node

import { ping, reviewCommand, sessionCommand } from "./api-commands.mjs";
import { addRepo, latest, openApp } from "./local-commands.mjs";
import { fail } from "./utils.mjs";

function printHelp() {
  console.log(`Usage: yuru [command]

Commands:
  yuru        Launch ~/Applications/Yuru.app
  yuru add <directory>
              Register the directory's Git repository in Yuru
  yuru latest Download the latest build of Yuru.app and replace the installed one
  yuru ping   Check the connection to the running Yuru app
  yuru review mark --worktree <path> [--scope <committed|staged|unstaged>] <file...>
              Mark changed files in a worktree as reviewed
  yuru review unmark --worktree <path> <file...>
              Clear the reviewed mark from changed files in a worktree
  yuru session create --provider <claude|codex|devin|antigravity> [--new-topic <name>]
              [--worktree <path>] [--model <model>] [--prompt <text>]
              Create a provider session in the current or a new topic
  yuru help   Show this message
`);
}

const command = process.argv[2] ?? "open";

switch (command) {
  case "open":
    openApp();
    break;
  case "add":
    addRepo(process.argv.slice(3));
    break;
  case "latest":
    await latest(process.argv.slice(3));
    break;
  case "ping":
    await ping();
    break;
  case "review":
    await reviewCommand(process.argv.slice(3));
    break;
  case "session":
    await sessionCommand(process.argv.slice(3));
    break;
  case "help":
  case "--help":
  case "-h":
    printHelp();
    break;
  default:
    fail(`Unknown command: ${command}\n\nRun \`yuru help\` for usage.`);
}
