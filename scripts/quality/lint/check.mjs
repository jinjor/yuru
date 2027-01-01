#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { commonChecks } from "./checks/common.mjs";
import { e2eChecks } from "./checks/e2e.mjs";
import { scriptsChecks } from "./checks/scripts.mjs";
import { srcChecks } from "./checks/src.mjs";
import { compareWithTodo, loadProject, toTodo, violationKey } from "./project.mjs";
import { lintRules } from "./rules.mjs";

function collectChecks(groups) {
  const checks = new Map();
  for (const group of groups) {
    for (const [id, check] of Object.entries(group)) {
      if (checks.has(id)) {
        throw new Error(`Duplicate lint rule check implementation: ${id}`);
      }
      checks.set(id, check);
    }
  }
  return checks;
}

function buildRules() {
  const checks = collectChecks([commonChecks, srcChecks, scriptsChecks, e2eChecks]);
  const seen = new Set();
  const resolved = lintRules.map((meta) => {
    if (seen.has(meta.id)) {
      throw new Error(`Duplicate lint rule metadata: ${meta.id}`);
    }
    seen.add(meta.id);
    const check = checks.get(meta.id);
    if (!check) {
      throw new Error(`Missing check implementation for lint rule: ${meta.id}`);
    }
    return { ...meta, check };
  });
  for (const id of checks.keys()) {
    if (!seen.has(id)) {
      throw new Error(`Orphaned check implementation without metadata: ${id}`);
    }
  }
  return resolved;
}

export const rules = buildRules();

export function checkTargetRules(project, target) {
  return rules
    .filter((rule) => rule.targets.includes(target))
    .map((rule) => ({
      rule,
      violations: [
        ...new Set(rule.check(project).map((violation) => violationKey(violation))),
      ].sort(),
    }));
}

export function checkAllTargets(repoRoot) {
  const resolvedRoot = path.resolve(repoRoot);
  const targets = [...new Set(rules.flatMap((rule) => rule.targets))];
  const violationsByRuleId = new Map(rules.map((rule) => [rule.id, []]));

  for (const target of targets) {
    const targetDir = path.join(resolvedRoot, ...target.split("/"));
    if (!fs.existsSync(targetDir)) {
      continue;
    }
    const project = loadProject(targetDir);
    for (const rule of rules) {
      if (!rule.targets.includes(target)) {
        continue;
      }
      const list = violationsByRuleId.get(rule.id);
      for (const violation of rule.check(project)) {
        list.push(violationKey(violation, target));
      }
    }
  }

  return rules.map((rule) => ({
    rule,
    violations: [...new Set(violationsByRuleId.get(rule.id))].sort(),
  }));
}

function reportRuleResults(comparisons, todoPath) {
  let failed = false;
  for (const { rule, added, fixed, unexplained } of comparisons) {
    if (added.length > 0) {
      failed = true;
      console.error(`[${rule.id}] ${rule.rule}`);
      console.error(`  理由: ${rule.reason}`);
      console.error(`  直し方: ${rule.fix}`);
      for (const key of added) {
        console.error(`  ${key}`);
      }
    }
    if (fixed.length > 0) {
      failed = true;
      console.error(
        `[${rule.id}] 直った違反が TODO（${todoPath}）に残っている。--write-todo で TODO から消す:`,
      );
      for (const key of fixed) {
        console.error(`  ${key}`);
      }
    }
    if (unexplained.length > 0) {
      failed = true;
      console.error(
        `[${rule.id}] TODO（${todoPath}）の違反に、まだ直さない理由が書かれていない。理由を書く:`,
      );
      for (const key of unexplained) {
        console.error(`  ${key}`);
      }
    }
  }
  return failed;
}

function parseArguments(args) {
  const options = { root: process.cwd(), todoPath: null, writeTodo: false };
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--todo") {
      options.todoPath = args[++index];
    } else if (args[index] === "--write-todo") {
      options.writeTodo = true;
    } else if (args[index] === "--root") {
      options.root = args[++index];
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
  const { root, todoPath, writeTodo } = parseArguments(process.argv.slice(2));
  if (writeTodo && !todoPath) {
    console.error("Usage: check-lint [--root <dir>] [--todo <file> [--write-todo]]");
    process.exitCode = 1;
  } else {
    const results = checkAllTargets(root);
    if (writeTodo) {
      const todo = toTodo(results, readTodo(todoPath));
      fs.writeFileSync(todoPath, `${JSON.stringify(todo, null, 2)}\n`);
    } else {
      const comparisons = compareWithTodo(results, readTodo(todoPath));
      if (reportRuleResults(comparisons, todoPath)) {
        process.exitCode = 1;
      }
    }
  }
}
