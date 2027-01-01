#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { checkRules, compareWithTodo, loadProject, toTodo } from "./structure-rules.mjs";

function displayPath(filePath) {
  return path.relative(process.cwd(), filePath) || ".";
}

function reportRuleResults(comparisons, rootDirectory, todoPath) {
  const root = displayPath(path.resolve(rootDirectory));
  let failed = false;
  for (const { rule, added, fixed, unexplained } of comparisons) {
    if (added.length > 0) {
      failed = true;
      console.error(`[${rule.id}] ${rule.rule}`);
      console.error(`  理由: ${rule.reason}`);
      console.error(`  直し方: ${rule.fix}`);
      for (const key of added) {
        console.error(`  ${root}/${key}`);
      }
    }
    if (fixed.length > 0) {
      failed = true;
      console.error(
        `[${rule.id}] 直った違反が TODO（${todoPath}）に残っている。--write-todo で TODO から消す:`,
      );
      for (const key of fixed) {
        console.error(`  ${root}/${key}`);
      }
    }
    if (unexplained.length > 0) {
      failed = true;
      console.error(
        `[${rule.id}] TODO（${todoPath}）の違反に、まだ直さない理由が書かれていない。理由を書く:`,
      );
      for (const key of unexplained) {
        console.error(`  ${root}/${key}`);
      }
    }
  }
  return failed;
}

function parseArguments(args) {
  const options = { directory: null, todoPath: null, writeTodo: false };
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--todo") {
      options.todoPath = args[++index];
    } else if (args[index] === "--write-todo") {
      options.writeTodo = true;
    } else {
      options.directory = args[index];
    }
  }
  return options;
}

function readTodo(todoPath) {
  if (!todoPath || !fs.existsSync(todoPath)) {
    return {};
  }
  return JSON.parse(fs.readFileSync(todoPath, "utf8"));
}

const invokedUrl = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedUrl === import.meta.url) {
  const { directory, todoPath, writeTodo } = parseArguments(process.argv.slice(2));
  if (!directory || (writeTodo && !todoPath)) {
    console.error("Usage: check-structure <directory> [--todo <file> [--write-todo]]");
    process.exitCode = 1;
  } else {
    const results = checkRules(loadProject(directory));
    if (writeTodo) {
      const todo = toTodo(results, readTodo(todoPath));
      fs.writeFileSync(todoPath, `${JSON.stringify(todo, null, 2)}\n`);
    } else {
      const comparisons = compareWithTodo(results, readTodo(todoPath));
      if (reportRuleResults(comparisons, directory, todoPath)) {
        process.exitCode = 1;
      }
    }
  }
}
