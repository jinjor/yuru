#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  listSourceFiles,
  moduleSpecifiers,
  parseSourceFile,
  resolveRelativeModule,
} from "./source-files.mjs";
import { checkRules, compareWithBaseline, loadProject, toBaseline } from "./structure-rules.mjs";

function siblingDirectoryDependency(rootDirectory, fromFile, toFile) {
  const fromRelativeDirectory = path.relative(rootDirectory, path.dirname(fromFile));
  const toRelativeDirectory = path.relative(rootDirectory, path.dirname(toFile));
  const fromDirectories = fromRelativeDirectory ? fromRelativeDirectory.split(path.sep) : [];
  const toDirectories = toRelativeDirectory ? toRelativeDirectory.split(path.sep) : [];
  let commonLength = 0;

  while (
    commonLength < fromDirectories.length &&
    commonLength < toDirectories.length &&
    fromDirectories[commonLength] === toDirectories[commonLength]
  ) {
    commonLength++;
  }

  if (commonLength === fromDirectories.length || commonLength === toDirectories.length) {
    return null;
  }

  return {
    parentDirectory: path.join(rootDirectory, ...fromDirectories.slice(0, commonLength)),
    fromDirectory: fromDirectories[commonLength],
    toDirectory: toDirectories[commonLength],
    fromFile,
    toFile,
  };
}

function stronglyConnectedComponents(nodes, adjacency) {
  const components = [];
  const stack = [];
  const stackNodes = new Set();
  const indices = new Map();
  const lowLinks = new Map();
  let nextIndex = 0;

  function connect(node) {
    indices.set(node, nextIndex);
    lowLinks.set(node, nextIndex);
    nextIndex++;
    stack.push(node);
    stackNodes.add(node);

    for (const neighbor of [...(adjacency.get(node) ?? [])].sort()) {
      if (!indices.has(neighbor)) {
        connect(neighbor);
        lowLinks.set(node, Math.min(lowLinks.get(node), lowLinks.get(neighbor)));
      } else if (stackNodes.has(neighbor)) {
        lowLinks.set(node, Math.min(lowLinks.get(node), indices.get(neighbor)));
      }
    }

    if (lowLinks.get(node) !== indices.get(node)) {
      return;
    }

    const component = [];
    let member;
    do {
      member = stack.pop();
      stackNodes.delete(member);
      component.push(member);
    } while (member !== node);
    components.push(component.sort());
  }

  for (const node of [...nodes].sort()) {
    if (!indices.has(node)) {
      connect(node);
    }
  }

  return components;
}

function findCycle(component, adjacency, dependencies) {
  const componentNodes = new Set(component);
  const start = component[0];

  function visit(node, pathNodes, pathDependencies) {
    for (const neighbor of [...(adjacency.get(node) ?? [])].sort()) {
      if (!componentNodes.has(neighbor)) {
        continue;
      }
      const dependency = dependencies.get(`${node}\0${neighbor}`);
      if (neighbor === start) {
        return [...pathDependencies, dependency];
      }
      if (pathNodes.has(neighbor)) {
        continue;
      }
      pathNodes.add(neighbor);
      const cycle = visit(neighbor, pathNodes, [...pathDependencies, dependency]);
      if (cycle) {
        return cycle;
      }
      pathNodes.delete(neighbor);
    }
    return null;
  }

  return visit(start, new Set([start]), []);
}

export function findSiblingDirectoryCycles(rootDirectory) {
  const resolvedRoot = path.resolve(rootDirectory);
  const sourceFileList = listSourceFiles(resolvedRoot);
  const sourceFiles = new Set(sourceFileList);
  const graphs = new Map();

  for (const fromFile of sourceFileList) {
    for (const specifier of moduleSpecifiers(parseSourceFile(fromFile))) {
      const toFile = resolveRelativeModule(fromFile, specifier, sourceFiles);
      if (!toFile) {
        continue;
      }
      const dependency = siblingDirectoryDependency(resolvedRoot, fromFile, toFile);
      if (!dependency || dependency.fromDirectory === dependency.toDirectory) {
        continue;
      }
      let graph = graphs.get(dependency.parentDirectory);
      if (!graph) {
        graph = { nodes: new Set(), adjacency: new Map(), dependencies: new Map() };
        graphs.set(dependency.parentDirectory, graph);
      }
      graph.nodes.add(dependency.fromDirectory);
      graph.nodes.add(dependency.toDirectory);
      let neighbors = graph.adjacency.get(dependency.fromDirectory);
      if (!neighbors) {
        neighbors = new Set();
        graph.adjacency.set(dependency.fromDirectory, neighbors);
      }
      neighbors.add(dependency.toDirectory);
      const dependencyKey = `${dependency.fromDirectory}\0${dependency.toDirectory}`;
      if (!graph.dependencies.has(dependencyKey)) {
        graph.dependencies.set(dependencyKey, dependency);
      }
    }
  }

  const cycles = [];
  for (const [parentDirectory, graph] of [...graphs.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    for (const component of stronglyConnectedComponents(graph.nodes, graph.adjacency)) {
      if (component.length < 2) {
        continue;
      }
      cycles.push({
        parentDirectory,
        directories: component,
        dependencies: findCycle(component, graph.adjacency, graph.dependencies),
      });
    }
  }

  return cycles;
}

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

function reportRuleResults(comparisons, rootDirectory, baselinePath) {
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
        `[${rule.id}] 直った違反が baseline（${baselinePath}）に残っている。--write-baseline で baseline から消す:`,
      );
      for (const key of fixed) {
        console.error(`  ${root}/${key}`);
      }
    }
    if (unexplained.length > 0) {
      failed = true;
      console.error(
        `[${rule.id}] baseline（${baselinePath}）の違反に、まだ直さない理由が書かれていない。理由を書く:`,
      );
      for (const key of unexplained) {
        console.error(`  ${root}/${key}`);
      }
    }
  }
  return failed;
}

function parseArguments(args) {
  const options = { directory: null, baselinePath: null, writeBaseline: false };
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--baseline") {
      options.baselinePath = args[++index];
    } else if (args[index] === "--write-baseline") {
      options.writeBaseline = true;
    } else {
      options.directory = args[index];
    }
  }
  return options;
}

function readBaseline(baselinePath) {
  if (!baselinePath || !fs.existsSync(baselinePath)) {
    return {};
  }
  return JSON.parse(fs.readFileSync(baselinePath, "utf8"));
}

const invokedUrl = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedUrl === import.meta.url) {
  const { directory, baselinePath, writeBaseline } = parseArguments(process.argv.slice(2));
  if (!directory || (writeBaseline && !baselinePath)) {
    console.error("Usage: check-structure <directory> [--baseline <file> [--write-baseline]]");
    process.exitCode = 1;
  } else {
    const cycles = findSiblingDirectoryCycles(directory);
    if (cycles.length > 0) {
      reportCycles(cycles);
      process.exitCode = 1;
    }
    const results = checkRules(loadProject(directory));
    if (writeBaseline) {
      const baseline = toBaseline(results, readBaseline(baselinePath));
      fs.writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
    } else {
      const comparisons = compareWithBaseline(results, readBaseline(baselinePath));
      if (reportRuleResults(comparisons, directory, baselinePath)) {
        process.exitCode = 1;
      }
    }
  }
}
