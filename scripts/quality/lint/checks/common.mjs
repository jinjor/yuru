// 複数ターゲットで共有する独自 lint ルールの check 実装。メタ情報は ../rules.mjs にある。

import path from "node:path";
import { moduleSpecifiers, resolveRelativeModule } from "../../lib/source-files.mjs";
import { lineNumberAt, visitNodes } from "../project.mjs";

function siblingDirectoryDependency(fromFile, toFile) {
  const fromDir = path.posix.dirname(fromFile);
  const toDir = path.posix.dirname(toFile);
  const fromDirectories = fromDir === "." ? [] : fromDir.split("/");
  const toDirectories = toDir === "." ? [] : toDir.split("/");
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
    parentDirectory: fromDirectories.slice(0, commonLength).join("/"),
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

function findSiblingDirectoryCyclesInProject(project) {
  const relativeByAbsolute = new Map(
    project.files.map(({ file }) => [path.join(project.root, ...file.split("/")), file]),
  );
  const sourceFiles = new Set(relativeByAbsolute.keys());
  const graphs = new Map();

  for (const { file: fromFile, parseResult } of project.files) {
    const absoluteFrom = path.join(project.root, ...fromFile.split("/"));
    for (const specifier of moduleSpecifiers(parseResult)) {
      const absoluteTo = resolveRelativeModule(absoluteFrom, specifier, sourceFiles);
      if (!absoluteTo) {
        continue;
      }
      const toFile = relativeByAbsolute.get(absoluteTo);
      if (!toFile) {
        continue;
      }
      const dependency = siblingDirectoryDependency(fromFile, toFile);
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

export const commonChecks = {
  "sibling-directory-cycles"(project) {
    const violations = [];
    for (const cycle of findSiblingDirectoryCyclesInProject(project)) {
      const directoryCycle = [
        ...cycle.dependencies.map((dependency) => dependency.fromDirectory),
        cycle.dependencies.at(-1).toDirectory,
      ].join(" -> ");
      for (const dependency of cycle.dependencies) {
        violations.push({
          file: dependency.fromFile,
          detail: `imports ${dependency.toFile} (sibling directory cycle: ${directoryCycle})`,
        });
      }
    }
    return violations;
  },
  "no-in-operator"(project) {
    const violations = [];
    for (const { file, text, parseResult } of project.files) {
      visitNodes(parseResult.program, (node) => {
        if (node.type === "BinaryExpression" && node.operator === "in") {
          violations.push({
            file,
            detail: `uses "in" operator at line ${lineNumberAt(text, node.start)}`,
          });
        }
      });
    }
    return violations;
  },
};
