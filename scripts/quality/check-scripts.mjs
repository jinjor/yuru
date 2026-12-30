#!/usr/bin/env node

import path from "node:path";
import { pathToFileURL } from "node:url";
import { findSiblingDirectoryCycles } from "./check-structure.mjs";
import { checkScriptsRules } from "./scripts-rules.mjs";
import { loadProject } from "./structure-rules.mjs";

function displayPath(filePath) {
  return path.relative(process.cwd(), filePath) || ".";
}

function reportCycles(cycles) {
  for (const cycle of cycles) {
    const directoryCycle = [
      ...cycle.dependencies.map((dependency) => dependency.fromDirectory),
      cycle.dependencies.at(-1).toDirectory,
    ];
    console.error(
      `${displayPath(cycle.parentDirectory)}: sibling directory cycle: ${directoryCycle.join(" -> ")}`,
    );
    for (const dependency of cycle.dependencies) {
      console.error(
        `  ${displayPath(dependency.fromFile)} imports ${displayPath(dependency.toFile)}`,
      );
    }
  }
}

function reportResults(results, rootDirectory) {
  const root = displayPath(path.resolve(rootDirectory));
  let failed = false;
  for (const { rule, violations } of results) {
    if (violations.length === 0) {
      continue;
    }
    failed = true;
    console.error(`[${rule.id}] ${rule.rule}`);
    console.error(`  理由: ${rule.reason}`);
    console.error(`  直し方: ${rule.fix}`);
    for (const key of violations) {
      console.error(`  ${root}/${key}`);
    }
  }
  return failed;
}

const invokedUrl = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedUrl === import.meta.url) {
  const [directory] = process.argv.slice(2);
  if (!directory) {
    console.error("Usage: check-scripts <directory>");
    process.exitCode = 1;
  } else {
    const cycles = findSiblingDirectoryCycles(directory);
    if (cycles.length > 0) {
      reportCycles(cycles);
      process.exitCode = 1;
    }
    const results = checkScriptsRules(loadProject(directory));
    if (reportResults(results, directory)) {
      process.exitCode = 1;
    }
  }
}
