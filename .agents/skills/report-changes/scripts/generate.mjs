#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { reportRepositoryMetrics } from "../../../../scripts/quality/metrics/report.mjs";
import * as sourceHelpers from "../../../../scripts/quality/lib/source-files.mjs";
import { architecture } from "./architecture.mjs";
import { renderReportHtml } from "./render-html.mjs";

function git(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function insideDir(dir, relPath) {
  return relPath.startsWith(`${dir}/`) ? relPath.slice(dir.length + 1) : null;
}

function unitOf(relPath) {
  const service = insideDir(architecture.serviceParentDir, relPath);
  if (service !== null && service.includes("/")) {
    return { kind: "service", name: service.split("/")[0] };
  }
  const infra = insideDir(architecture.infraParentDir, relPath);
  if (infra !== null) {
    const [first] = infra.split("/");
    return { kind: "infra", name: path.basename(first, path.extname(first)) };
  }
  return null;
}

function isFunctionNode(node) {
  return (
    node?.type === "FunctionDeclaration" ||
    node?.type === "FunctionExpression" ||
    node?.type === "ArrowFunctionExpression"
  );
}

function unwrapExpression(node) {
  let current = node;
  while (current?.type === "TSSatisfiesExpression" || current?.type === "TSAsExpression") {
    current = current.expression;
  }
  return current;
}

function isNode(v) {
  return v !== null && typeof v === "object" && typeof v.type === "string";
}

function walk(node, fn, parent = null) {
  if (!isNode(node)) {
    return;
  }
  const skip = fn(node, parent);
  if (skip === false) {
    return;
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === "start" || k === "end" || k === "loc" || k === "span") {
      continue;
    }
    if (Array.isArray(v)) {
      for (const item of v) {
        if (isNode(item)) {
          walk(item, fn, node);
        }
      }
    } else if (isNode(v)) {
      walk(v, fn, node);
    }
  }
}

function sliceText(text, node) {
  if (!node || typeof node.start !== "number" || typeof node.end !== "number") {
    return "";
  }
  return text.slice(node.start, node.end);
}

function normalizeSpace(str) {
  return str.replace(/\s+/g, " ").trim();
}

function getPropertyKeyName(node) {
  if (!node) {
    return null;
  }
  if (node.type === "Identifier") {
    return node.name;
  }
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  return null;
}

function getMemberChain(node) {
  if (!node) {
    return null;
  }
  if (node.type === "Identifier") {
    return [node.name];
  }
  if (node.type === "ThisExpression") {
    return ["this"];
  }
  if (node.type === "MemberExpression" && !node.computed) {
    const left = getMemberChain(node.object);
    const prop = getPropertyKeyName(node.property);
    if (left && prop) {
      return [...left, prop];
    }
  }
  if (node.type === "ChainExpression") {
    return getMemberChain(node.expression);
  }
  return null;
}

function extractTypeRefName(typeAnnotation) {
  let t = typeAnnotation?.typeAnnotation ?? typeAnnotation;
  if (!t) {
    return null;
  }
  if (t.type === "TSUnionType") {
    t = t.types.find((x) => x.type === "TSTypeReference") ?? t;
  }
  if (t.type === "TSTypeReference" && t.typeName?.type === "Identifier") {
    return t.typeName.name;
  }
  return null;
}

function extractImports(parseResult, fileAbs, allFilesSet, resolveRelativeModule, rootDir) {
  const targets = new Set();
  const bindings = new Map();
  const resolve = (specifier) => {
    const resolvedAbs = resolveRelativeModule(fileAbs, specifier, allFilesSet);
    return resolvedAbs ? toPosix(path.relative(rootDir, resolvedAbs)) : null;
  };
  for (const decl of parseResult.module.staticImports) {
    const target = resolve(decl.moduleRequest.value);
    if (target) {
      targets.add(target);
    }
    for (const entry of decl.entries) {
      const importedName =
        entry.importName.kind === "Name"
          ? entry.importName.name
          : entry.importName.kind === "Default"
            ? "default"
            : "*";
      bindings.set(entry.localName.value, { target, importedName });
    }
  }
  for (const decl of parseResult.module.staticExports) {
    for (const entry of decl.entries) {
      const target = entry.moduleRequest ? resolve(entry.moduleRequest.value) : null;
      if (target) {
        targets.add(target);
      }
    }
  }
  return { targets, bindings };
}

function parseContractEntry(name, spec, valueNode, text) {
  const fields = new Map();
  for (const property of valueNode.properties) {
    const key = property.type === "Property" ? getPropertyKeyName(property.key) : null;
    if (key !== null) {
      fields.set(key, property.value);
    }
  }
  const format = (key) =>
    key && fields.has(key)
      ? architecture.ipc.formatSchemaAsTypeScript(fields.get(key), text)
      : null;
  const args = format(spec.argsKey) ?? "()";
  const result = spec.resultKey ? (format(spec.resultKey) ?? "unknown") : "void";
  const error = format(spec.errorKey);
  return {
    name,
    kind: spec.kind,
    signature: `${args} → ${result}${error ? ` | Err<${error}>` : ""}`,
    raw: normalizeSpace(sliceText(text, valueNode)),
  };
}

function extractIpcContracts(filesMap) {
  const { definitionSections } = architecture.ipc;
  const contracts = new Map();
  for (const [relPath, info] of filesMap) {
    if (insideDir(architecture.ipcDefinitionDir, relPath) === null) {
      continue;
    }
    walk(info.parseResult.program, (node) => {
      const sectionKey =
        node.type === "VariableDeclarator" && node.id.type === "Identifier"
          ? node.id.name
          : node.type === "Property" && !node.computed
            ? getPropertyKeyName(node.key)
            : null;
      if (sectionKey === null || !Object.hasOwn(definitionSections, sectionKey)) {
        return;
      }
      const section = unwrapExpression(node.type === "VariableDeclarator" ? node.init : node.value);
      if (section?.type !== "ObjectExpression") {
        return;
      }
      for (const property of section.properties) {
        const name = property.type === "Property" ? getPropertyKeyName(property.key) : null;
        if (name !== null && property.value.type === "ObjectExpression" && !contracts.has(name)) {
          contracts.set(
            name,
            parseContractEntry(name, definitionSections[sectionKey], property.value, info.text),
          );
        }
      }
    });
  }
  return [...contracts.values()];
}

function extractIpcCallTarget(node) {
  if (node.type !== "CallExpression") {
    return null;
  }
  const chain = getMemberChain(node.callee);
  const fnName = chain ? chain[chain.length - 1] : null;
  const { channelArgIndexByCaller } = architecture.ipc;
  if (fnName === null || !Object.hasOwn(channelArgIndexByCaller, fnName)) {
    return null;
  }
  const arg = node.arguments[channelArgIndexByCaller[fnName]];
  return arg?.type === "Literal" && typeof arg.value === "string"
    ? { kind: fnName, channel: arg.value }
    : null;
}

function extractRendererIpcCalls(filesMap) {
  const callers = new Map();
  for (const [relPath, info] of filesMap) {
    if (insideDir(architecture.ipcCallerDir, relPath) === null) {
      continue;
    }
    const fnStack = [];
    const visit = (node) => {
      if (!isNode(node)) {
        return;
      }
      const enclosingName =
        node.type === "FunctionDeclaration" && node.id
          ? node.id.name
          : node.type === "VariableDeclarator" && node.id.type === "Identifier"
            ? node.id.name
            : node.type === "JSXAttribute" && node.name.type === "JSXIdentifier"
              ? node.name.name
              : null;
      if (enclosingName !== null) {
        fnStack.push(enclosingName);
      }
      const ipcCall = extractIpcCallTarget(node);
      if (ipcCall) {
        const list = callers.get(ipcCall.channel) ?? [];
        list.push({ file: relPath, enclosing: fnStack.at(-1) ?? null });
        callers.set(ipcCall.channel, list);
      }
      for (const [key, value] of Object.entries(node)) {
        if (key === "start" || key === "end" || key === "loc" || key === "span") {
          continue;
        }
        if (Array.isArray(value)) {
          value.forEach(visit);
        } else {
          visit(value);
        }
      }
      if (enclosingName !== null) {
        fnStack.pop();
      }
    };
    visit(info.parseResult.program);
  }
  return callers;
}

function topLevelDeclarations(program) {
  const declarations = new Map();
  for (const statement of program.body) {
    const decl =
      statement.type === "ExportNamedDeclaration" || statement.type === "ExportDefaultDeclaration"
        ? statement.declaration
        : statement;
    if ((decl?.type === "FunctionDeclaration" || decl?.type === "ClassDeclaration") && decl.id) {
      declarations.set(decl.id.name, decl);
    } else if (decl?.type === "VariableDeclaration") {
      for (const declarator of decl.declarations) {
        if (declarator.id.type === "Identifier" && declarator.init) {
          declarations.set(declarator.id.name, declarator.init);
        }
      }
    }
  }
  return declarations;
}

function containsJsx(node) {
  let found = false;
  walk(node, (n) => {
    if (found) {
      return false;
    }
    if (n.type === "JSXElement" || n.type === "JSXFragment") {
      found = true;
      return false;
    }
    return undefined;
  });
  return found;
}

function isComponentName(name) {
  return /^[A-Z]/.test(name);
}

function findComponentBodyOrAliasThroughWrappers(init) {
  if (isFunctionNode(init) || init?.type === "ClassDeclaration") {
    return { fn: init };
  }
  if (init?.type === "Identifier") {
    return { aliasOf: init.name };
  }
  if (init?.type === "CallExpression") {
    for (const arg of init.arguments) {
      const found = findComponentBodyOrAliasThroughWrappers(arg);
      if (found) {
        return found;
      }
    }
  }
  return null;
}

function isReferenceIdentifier(node, parent) {
  if (node.type !== "Identifier" || !parent) {
    return false;
  }
  if (parent.type === "MemberExpression" && parent.property === node && !parent.computed) {
    return false;
  }
  return !(
    parent.type === "Property" &&
    parent.key === node &&
    !parent.shorthand &&
    !parent.computed
  );
}

function extractReactComponents(filesMap) {
  const components = new Map();
  const keyByName = new Map();
  const aliases = [];
  const declarationsByFile = new Map();
  for (const [relPath, info] of filesMap) {
    if (insideDir(architecture.ipcCallerDir, relPath) === null) {
      continue;
    }
    const declarations = topLevelDeclarations(info.parseResult.program);
    declarationsByFile.set(relPath, declarations);
    for (const [name, node] of declarations) {
      if (!isComponentName(name)) {
        continue;
      }
      const body = findComponentBodyOrAliasThroughWrappers(node);
      if (body?.fn && containsJsx(body.fn.body)) {
        const key = `${relPath}#${name}`;
        components.set(key, { key, name, file: relPath, fn: body.fn });
        keyByName.set(key, key);
        if (body.fn.id) {
          keyByName.set(`${relPath}#${body.fn.id.name}`, key);
        }
      } else if (body?.aliasOf) {
        aliases.push([`${relPath}#${name}`, `${relPath}#${body.aliasOf}`]);
      }
    }
  }
  for (const [alias, original] of aliases) {
    if (keyByName.has(original)) {
      keyByName.set(alias, keyByName.get(original));
    }
  }

  const resolveComponent = (file, name) => {
    const local = keyByName.get(`${file}#${name}`);
    if (local) {
      return local;
    }
    const binding = filesMap.get(file).imports.bindings.get(name);
    return binding?.target
      ? (keyByName.get(`${binding.target}#${binding.importedName}`) ?? null)
      : null;
  };

  const collectIpcCalls = (file, node, visited, channels) => {
    const declarations = declarationsByFile.get(file);
    walk(node, (n, parent) => {
      const ipcCall = extractIpcCallTarget(n);
      if (ipcCall) {
        channels.add(ipcCall.channel);
      }
      if (
        isReferenceIdentifier(n, parent) &&
        declarations.has(n.name) &&
        !visited.has(n.name) &&
        !keyByName.has(`${file}#${n.name}`)
      ) {
        visited.add(n.name);
        collectIpcCalls(file, declarations.get(n.name), visited, channels);
      }
    });
    return channels;
  };

  const result = new Map();
  for (const component of components.values()) {
    const children = new Set();
    walk(component.fn.body, (n) => {
      if (
        n.type === "JSXOpeningElement" &&
        n.name.type === "JSXIdentifier" &&
        isComponentName(n.name.name)
      ) {
        const childKey = resolveComponent(component.file, n.name.name);
        if (childKey && childKey !== component.key) {
          children.add(childKey);
        }
      }
    });
    const ipcCalls = collectIpcCalls(
      component.file,
      component.fn,
      new Set([component.name]),
      new Set(),
    );
    result.set(component.key, {
      key: component.key,
      name: component.name,
      file: component.file,
      children: [...children],
      ipcCalls: [...ipcCalls],
    });
  }
  return result;
}

function extractMainDiEdges(mainIndexInfo) {
  if (!mainIndexInfo) {
    return [];
  }
  const { parseResult } = mainIndexInfo;
  const instances = [];
  const classByVar = new Map();

  for (const stmt of parseResult.program.body) {
    if (stmt.type !== "VariableDeclaration") {
      continue;
    }
    for (const decl of stmt.declarations) {
      if (decl.id?.type !== "Identifier") {
        continue;
      }
      if (decl.init?.type === "NewExpression" && decl.init.callee?.type === "Identifier") {
        const varName = decl.id.name;
        const className = decl.init.callee.name;
        classByVar.set(varName, className);
        const deps = [];
        for (const arg of decl.init.arguments) {
          if (arg.type !== "ObjectExpression") {
            continue;
          }
          for (const prop of arg.properties) {
            if (prop.type !== "Property") {
              continue;
            }
            const key = getPropertyKeyName(prop.key);
            if (!key) {
              continue;
            }
            if (prop.shorthand || prop.value?.type === "Identifier") {
              deps.push(prop.value?.name ?? key);
            }
          }
        }
        instances.push({ varName, className, deps });
      }
    }
  }

  const diEdges = [];
  for (const inst of instances) {
    for (const dep of inst.deps) {
      if (classByVar.has(dep)) {
        diEdges.push({ fromClass: inst.className, toClass: classByVar.get(dep) });
      }
    }
  }
  return diEdges;
}

function findChannelLoader(value) {
  if (value?.type !== "ObjectExpression") {
    return null;
  }
  const loader = value.properties.find(
    (property) =>
      property.type === "Property" &&
      getPropertyKeyName(property.key) === architecture.ipc.channelLoaderKey,
  );
  return isFunctionNode(loader?.value) ? loader.value : null;
}

function extractMainIpcHandlers(filesMap, contracts) {
  const kindByName = new Map(contracts.map((contract) => [contract.name, contract.kind]));
  const handlers = new Map();
  for (const [relPath, info] of filesMap) {
    if (insideDir(architecture.ipcHandlerDir, relPath) === null) {
      continue;
    }
    walk(info.parseResult.program, (node) => {
      if (node.type !== "Property" || node.computed) {
        return;
      }
      const key = getPropertyKeyName(node.key);
      if (!kindByName.has(key) || handlers.has(key)) {
        return;
      }
      const kind = kindByName.get(key);
      const fnNode =
        kind === "channel"
          ? findChannelLoader(node.value)
          : isFunctionNode(node.value)
            ? node.value
            : null;
      if (!fnNode) {
        return;
      }
      const calls = [];
      walk(fnNode.body, (inner) => {
        if (inner.type === "CallExpression") {
          const chain = getMemberChain(inner.callee);
          if (chain) {
            calls.push(chain.join("."));
          }
        }
      });
      handlers.set(key, { channel: key, kind, file: relPath, calls });
    });
  }
  return handlers;
}

function extractCallIndex(filesMap) {
  const symbols = new Map();
  const classFilesByName = new Map();
  const classByCamelVar = new Map();

  for (const [relPath, info] of filesMap) {
    for (const stmt of info.parseResult.program.body) {
      const decl = stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
      if (decl?.type === "ClassDeclaration" && decl.id?.name) {
        const cls = decl.id.name;
        classFilesByName.set(cls, relPath);
        classByCamelVar.set(cls[0].toLowerCase() + cls.slice(1), cls);
      }
    }
  }

  for (const [relPath, info] of filesMap) {
    if (insideDir(architecture.ipcHandlerDir, relPath) === null) {
      continue;
    }
    const { parseResult } = info;
    const importMap = new Map(
      [...info.imports.bindings]
        .filter(([, binding]) => binding.target)
        .map(([localName, binding]) => [
          localName,
          { targetFile: binding.target, importedName: binding.importedName },
        ]),
    );

    const collectBodyCalls = (bodyNode, fieldTypeMap, localVarTypeMap) => {
      const calls = [];
      const seen = new Set();
      walk(bodyNode, (node) => {
        if (node.type !== "CallExpression") {
          return;
        }
        const chain = getMemberChain(node.callee);
        if (!chain || chain.length === 0) {
          return;
        }
        let resolvedTarget = null;
        if (chain[0] === "this" && chain.length === 2) {
          resolvedTarget = `this.${chain[1]}`;
        } else if (chain[0] === "this" && chain.length === 3 && fieldTypeMap.has(chain[1])) {
          resolvedTarget = `class:${fieldTypeMap.get(chain[1])}.${chain[2]}`;
        } else if (chain.length === 2 && localVarTypeMap.has(chain[0])) {
          resolvedTarget = `class:${localVarTypeMap.get(chain[0])}.${chain[1]}`;
        } else if (chain.length === 2 && classByCamelVar.has(chain[0])) {
          resolvedTarget = `class:${classByCamelVar.get(chain[0])}.${chain[1]}`;
        } else if (chain.length === 3 && classByCamelVar.has(chain[1])) {
          resolvedTarget = `class:${classByCamelVar.get(chain[1])}.${chain[2]}`;
        } else if (chain.length === 1 && importMap.has(chain[0])) {
          const imp = importMap.get(chain[0]);
          resolvedTarget = `${imp.targetFile}#${imp.importedName}`;
        } else if (chain.length === 1) {
          resolvedTarget = `${relPath}#${chain[0]}`;
        } else if (chain.length === 2 && importMap.has(chain[0])) {
          const imp = importMap.get(chain[0]);
          resolvedTarget = `${imp.targetFile}#${chain[1]}`;
        }
        if (!resolvedTarget) {
          return;
        }
        const key = `${chain.join(".")}@${resolvedTarget}`;
        if (!seen.has(key)) {
          seen.add(key);
          calls.push({ resolvedTarget });
        }
      });
      return calls;
    };

    for (const stmt of parseResult.program.body) {
      const decl = stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
      if (!decl) {
        continue;
      }
      if (decl.type === "ClassDeclaration" && decl.id?.name) {
        const className = decl.id.name;
        const fieldTypeMap = new Map();
        for (const member of decl.body?.body ?? []) {
          if (member.type === "PropertyDefinition" && member.key?.type === "Identifier") {
            const tName = extractTypeRefName(member.typeAnnotation);
            if (tName) {
              fieldTypeMap.set(member.key.name, tName);
            }
            if (
              member.value?.type === "NewExpression" &&
              member.value.callee?.type === "Identifier"
            ) {
              fieldTypeMap.set(member.key.name, member.value.callee.name);
            }
          }
          if (member.type === "MethodDefinition" && member.kind === "constructor") {
            const paramTypes = new Map();
            for (const p of member.value?.params ?? []) {
              const actual = p.type === "TSParameterProperty" ? p.parameter : p;
              if (actual?.type === "Identifier") {
                const tName = extractTypeRefName(actual.typeAnnotation);
                if (tName) {
                  paramTypes.set(actual.name, tName);
                  if (p.type === "TSParameterProperty") {
                    fieldTypeMap.set(actual.name, tName);
                  }
                }
              }
            }
            walk(member.value?.body, (n) => {
              if (
                n.type === "AssignmentExpression" &&
                n.left?.type === "MemberExpression" &&
                n.left.object?.type === "ThisExpression" &&
                n.left.property?.type === "Identifier"
              ) {
                const fName = n.left.property.name;
                if (n.right?.type === "NewExpression" && n.right.callee?.type === "Identifier") {
                  fieldTypeMap.set(fName, n.right.callee.name);
                } else if (n.right?.type === "Identifier" && paramTypes.has(n.right.name)) {
                  fieldTypeMap.set(fName, paramTypes.get(n.right.name));
                }
              }
            });
          }
        }
        for (const member of decl.body?.body ?? []) {
          if (member.type === "MethodDefinition" && member.key?.type === "Identifier") {
            const mName = member.key.name;
            const localVarTypes = new Map();
            walk(member.value?.body, (n) => {
              if (n.type === "VariableDeclarator" && n.id?.type === "Identifier") {
                if (n.init?.type === "NewExpression" && n.init.callee?.type === "Identifier") {
                  localVarTypes.set(n.id.name, n.init.callee.name);
                }
              }
            });
            const calls = collectBodyCalls(member.value?.body, fieldTypeMap, localVarTypes).map(
              (c) =>
                c.resolvedTarget.startsWith("this.")
                  ? { ...c, resolvedTarget: `${relPath}#${className}.${c.resolvedTarget.slice(5)}` }
                  : c,
            );
            symbols.set(`${relPath}#${className}.${mName}`, {
              id: `${relPath}#${className}.${mName}`,
              name: `${className}.${mName}`,
              file: relPath,
              calls,
            });
          }
        }
      } else if (decl.type === "FunctionDeclaration" && decl.id?.name) {
        const fnName = decl.id.name;
        const localVarTypes = new Map();
        for (const p of decl.params ?? []) {
          if (p.type === "Identifier") {
            const tName = extractTypeRefName(p.typeAnnotation);
            if (tName) {
              localVarTypes.set(p.name, tName);
            }
          }
        }
        symbols.set(`${relPath}#${fnName}`, {
          id: `${relPath}#${fnName}`,
          name: fnName,
          file: relPath,
          calls: collectBodyCalls(decl.body, new Map(), localVarTypes),
        });
      }
    }
  }

  for (const sym of symbols.values()) {
    for (const c of sym.calls) {
      if (c.resolvedTarget.startsWith("class:")) {
        const [cls, meth] = c.resolvedTarget.slice(6).split(".");
        const targetFile = classFilesByName.get(cls);
        if (targetFile && symbols.has(`${targetFile}#${cls}.${meth}`)) {
          c.resolvedTarget = `${targetFile}#${cls}.${meth}`;
        }
      }
    }
  }
  return { symbols };
}

function serviceOrInfraOf(filePath) {
  const unit = filePath ? unitOf(filePath) : null;
  if (!unit) {
    return null;
  }
  return unit.kind === "service"
    ? { lane: unit.name, targetKind: "service" }
    : { lane: `infra/${unit.name}`, targetKind: "infra" };
}

function traceServiceSequence(channel, handler, callIndex) {
  if (!handler) {
    return [];
  }
  let entrySymId = null;
  const firstCall = handler.calls[0];
  if (firstCall && firstCall.includes(".")) {
    const [, method] = firstCall.split(".");
    const dir = path.dirname(handler.file);
    for (const [symId, sym] of callIndex.symbols) {
      if (sym.file.startsWith(`${dir}/`) && sym.name.endsWith(`.${method}`)) {
        entrySymId = symId;
        break;
      }
    }
  }

  const steps = [];
  const seenEdge = new Set();
  const pushStep = (step) => {
    const key = `${step.from}|${step.to}|${step.method}`;
    if (seenEdge.has(key)) {
      return;
    }
    seenEdge.add(key);
    steps.push(step);
  };

  if (!entrySymId) {
    const target = serviceOrInfraOf(handler.file);
    if (target) {
      pushStep({
        from: "IPC",
        to: target.lane,
        method: firstCall ?? channel,
        targetKind: target.targetKind,
      });
    }
    return steps;
  }

  const entrySym = callIndex.symbols.get(entrySymId);
  const entryOwner = serviceOrInfraOf(entrySym.file);
  if (!entryOwner) {
    return steps;
  }

  pushStep({
    from: "IPC",
    to: entryOwner.lane,
    method: entrySym.name.includes(".") ? entrySym.name.split(".")[1] : entrySym.name,
    targetKind: "service",
  });

  const visited = new Set();
  const walkSym = (symId, currentLane, serviceDepth) => {
    if (visited.has(symId) || serviceDepth > 4 || steps.length > 36) {
      return;
    }
    const sym = callIndex.symbols.get(symId);
    if (!sym) {
      return;
    }
    visited.add(symId);

    for (const call of sym.calls) {
      if (!callIndex.symbols.has(call.resolvedTarget)) {
        continue;
      }
      const targetSym = callIndex.symbols.get(call.resolvedTarget);
      const targetOwner = serviceOrInfraOf(targetSym.file);
      if (!targetOwner) {
        continue;
      }

      if (targetOwner.lane === currentLane) {
        walkSym(targetSym.id, currentLane, serviceDepth);
      } else if (targetOwner.targetKind === "service") {
        const method = targetSym.name.includes(".") ? targetSym.name.split(".")[1] : targetSym.name;
        pushStep({ from: currentLane, to: targetOwner.lane, method, targetKind: "service" });
        walkSym(targetSym.id, targetOwner.lane, serviceDepth + 1);
      } else if (targetOwner.targetKind === "infra" && serviceDepth === 0) {
        const method = targetSym.name.includes(".") ? targetSym.name.split(".")[1] : targetSym.name;
        pushStep({ from: currentLane, to: targetOwner.lane, method, targetKind: "infra" });
      }
    }
  };
  walkSym(entrySymId, entryOwner.lane, 0);
  return steps;
}

async function analyzeTree(rootDir, helpers) {
  const absFiles = helpers.listSourceFiles(path.join(rootDir, architecture.sourceDir));
  const absSet = new Set(absFiles);
  const filesMap = new Map();

  for (const abs of absFiles) {
    const relPath = toPosix(path.relative(rootDir, abs));
    const text = fs.readFileSync(abs, "utf8");
    const parseResult = helpers.parseSourceFile(abs, text);
    const imports = extractImports(
      parseResult,
      abs,
      absSet,
      helpers.resolveRelativeModule,
      rootDir,
    );
    filesMap.set(relPath, { relPath, text, parseResult, imports });
  }

  const ipcContracts = extractIpcContracts(filesMap);
  return {
    filesMap,
    ipcContracts,
    mainHandlers: extractMainIpcHandlers(filesMap, ipcContracts),
    rendererCallers: extractRendererIpcCalls(filesMap),
    components: extractReactComponents(filesMap),
    diEdges: extractMainDiEdges(filesMap.get(architecture.serviceWiringFile)),
    callIndex: extractCallIndex(filesMap),
  };
}

function assertArchitecturePathsExist(rootDir) {
  const paths = Object.values(architecture).filter((value) => typeof value === "string");
  const missing = paths.filter((relativePath) => !fs.existsSync(path.join(rootDir, relativePath)));
  if (missing.length > 0) {
    throw new Error(`architecture.mjs の前提と合いません。見つからないもの: ${missing.join(", ")}`);
  }
}

function collectChangedFiles(repoRoot, baseRef, headRef) {
  const statusMap = new Map();
  const diffRange = headRef ? `${baseRef}..${headRef}` : baseRef;
  for (const line of git(repoRoot, ["diff", "--name-status", diffRange])
    .trim()
    .split("\n")
    .filter(Boolean)) {
    const [status, ...rest] = line.split("\t");
    statusMap.set(rest[rest.length - 1], status[0]);
  }
  if (!headRef) {
    const untracked = git(repoRoot, ["ls-files", "--others", "--exclude-standard"])
      .trim()
      .split("\n")
      .filter(Boolean);
    for (const file of untracked) {
      if (!statusMap.has(file)) {
        statusMap.set(file, "A");
      }
    }
  }
  return statusMap;
}

async function generateReportData({ repoRoot, baseBranch, headRef, input }) {
  const baseRef = git(repoRoot, ["merge-base", baseBranch, headRef ?? "HEAD"]).trim();
  const branch = headRef ?? git(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  const baseHash = git(repoRoot, ["rev-parse", "--short", baseRef]).trim();
  const headHash = headRef
    ? git(repoRoot, ["rev-parse", "--short", headRef]).trim()
    : git(repoRoot, ["rev-parse", "--short", "HEAD"]).trim();
  const hasDirty = !headRef && git(repoRoot, ["status", "--porcelain"]).trim().length > 0;

  const metricsReport = reportRepositoryMetrics(repoRoot, baseRef, {
    headRef,
    notes: input.metricNotes,
  });

  const statusMap = collectChangedFiles(repoRoot, baseRef, headRef);
  const changedFiles = [...statusMap.keys()].sort();
  const changedSrcSet = new Set(
    changedFiles.filter((f) => insideDir(architecture.sourceDir, f) !== null),
  );

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-report-base-"));
  const tmpHead = headRef ? fs.mkdtempSync(path.join(os.tmpdir(), "yuru-report-head-")) : null;
  const headDir = tmpHead ?? repoRoot;
  try {
    execFileSync("sh", [
      "-c",
      `git -C ${JSON.stringify(repoRoot)} archive ${JSON.stringify(baseRef)} | tar -x -C ${JSON.stringify(tmpBase)}`,
    ]);
    if (tmpHead) {
      execFileSync("sh", [
        "-c",
        `git -C ${JSON.stringify(repoRoot)} archive ${JSON.stringify(headRef)} | tar -x -C ${JSON.stringify(tmpHead)}`,
      ]);
    }

    assertArchitecturePathsExist(headDir);
    const [base, head] = await Promise.all([
      analyzeTree(tmpBase, sourceHelpers),
      analyzeTree(headDir, sourceHelpers),
    ]);

    const baseIpcMap = new Map(base.ipcContracts.map((c) => [c.name, c]));
    const headIpcMap = new Map(head.ipcContracts.map((c) => [c.name, c]));
    const ipcDiffStatusMap = new Map();
    for (const ch of new Set([...baseIpcMap.keys(), ...headIpcMap.keys()])) {
      const b = baseIpcMap.get(ch);
      const h = headIpcMap.get(ch);
      if (b && h && b.raw === h.raw) {
        continue;
      }
      ipcDiffStatusMap.set(ch, !b ? "added" : !h ? "removed" : "modified");
    }

    const parentMap = new Map();
    for (const comp of head.components.values()) {
      for (const childKey of comp.children) {
        const set = parentMap.get(childKey) ?? new Set();
        set.add(comp.key);
        parentMap.set(childKey, set);
      }
    }
    const changedCompKeys = new Set(
      [...head.components.values()].filter((c) => changedSrcSet.has(c.file)).map((c) => c.key),
    );
    const visibleCompKeys = new Set(changedCompKeys);
    const queue = [...changedCompKeys];
    while (queue.length > 0) {
      const curr = queue.shift();
      for (const p of parentMap.get(curr) ?? []) {
        if (!visibleCompKeys.has(p)) {
          visibleCompKeys.add(p);
          queue.push(p);
        }
      }
    }

    const componentNodes = [];
    for (const key of visibleCompKeys) {
      const h = head.components.get(key);
      if (!h) {
        continue;
      }
      const b = base.components.get(key);
      const status = !b ? "added" : changedSrcSet.has(h.file) ? "modified" : "existing";
      componentNodes.push({
        key: h.key,
        name: h.name,
        file: h.file,
        status,
        ipcCalls: h.ipcCalls,
        visibleChildren: h.children.filter((c) => visibleCompKeys.has(c)),
        parents: [...(parentMap.get(key) ?? [])].filter((p) => visibleCompKeys.has(p)),
      });
    }

    for (const b of base.components.values()) {
      if (head.components.has(b.key)) {
        continue;
      }
      componentNodes.push({
        key: b.key,
        name: b.name,
        file: b.file,
        status: "removed",
        ipcCalls: [],
        visibleChildren: [],
        parents: [],
      });
    }

    const compIpcEdges = [];
    const compIpcChannels = new Set(ipcDiffStatusMap.keys());
    for (const comp of componentNodes) {
      const baseCalls = new Set(base.components.get(comp.key)?.ipcCalls ?? []);
      const headCalls = new Set(comp.ipcCalls);
      for (const ch of comp.ipcCalls) {
        compIpcChannels.add(ch);
        const triggers = (head.rendererCallers.get(ch) ?? [])
          .filter((c) => c.file === comp.file)
          .map((c) => c.enclosing)
          .filter(Boolean);
        compIpcEdges.push({
          componentKey: comp.key,
          channel: ch,
          status: !baseCalls.has(ch) ? "added" : "existing",
          triggers: [...new Set(triggers)],
        });
      }
      for (const ch of baseCalls) {
        if (!headCalls.has(ch)) {
          compIpcChannels.add(ch);
          const triggers = (base.rendererCallers.get(ch) ?? [])
            .filter((c) => c.file === comp.file)
            .map((c) => c.enclosing)
            .filter(Boolean);
          compIpcEdges.push({
            componentKey: comp.key,
            channel: ch,
            status: "removed",
            triggers: [...new Set(triggers)],
          });
        }
      }
    }
    const compIpcList = [...compIpcChannels].map((ch) => {
      const h = headIpcMap.get(ch) ?? baseIpcMap.get(ch);
      return {
        channel: ch,
        kind: h?.kind ?? "invoke",
        status: ipcDiffStatusMap.get(ch) ?? "existing",
        signature: h?.signature ?? "",
      };
    });

    const extractServiceGraph = (tree) => {
      const services = new Set();
      const edges = new Set();
      const classToService = new Map();
      for (const info of tree.filesMap.values()) {
        const unit = unitOf(info.relPath);
        if (unit?.kind !== "service") {
          continue;
        }
        const svc = unit.name;
        services.add(svc);
        for (const stmt of info.parseResult.program.body) {
          const decl = stmt.type === "ExportNamedDeclaration" ? stmt.declaration : stmt;
          if (decl?.type === "ClassDeclaration" && decl.id?.name) {
            classToService.set(decl.id.name, svc);
          }
        }
        for (const target of info.imports.targets) {
          const imp = { target };
          const targetUnit = unitOf(imp.target);
          if (targetUnit?.kind === "service" && targetUnit.name !== svc) {
            edges.add(`${svc}->${targetUnit.name}`);
          }
        }
      }
      for (const di of tree.diEdges) {
        const fromSvc = classToService.get(di.fromClass);
        const toSvc = classToService.get(di.toClass);
        if (fromSvc && toSvc && fromSvc !== toSvc) {
          edges.add(`${fromSvc}->${toSvc}`);
        }
      }
      return { services, edges };
    };

    const baseSvc = extractServiceGraph(base);
    const headSvc = extractServiceGraph(head);
    const serviceGraphNodes = [...new Set([...baseSvc.services, ...headSvc.services])]
      .sort()
      .map((name) => {
        const touched = changedFiles.some((f) => {
          const unit = unitOf(f);
          return unit?.kind === "service" && unit.name === name;
        });
        const status = !baseSvc.services.has(name)
          ? "added"
          : !headSvc.services.has(name)
            ? "removed"
            : touched
              ? "modified"
              : "existing";
        return { id: name, status };
      });
    const serviceGraphEdges = [...new Set([...baseSvc.edges, ...headSvc.edges])]
      .sort()
      .map((key) => {
        const [from, to] = key.split("->");
        const status = !baseSvc.edges.has(key)
          ? "added"
          : !headSvc.edges.has(key)
            ? "removed"
            : "existing";
        return { from, to, status };
      });

    const curatedSequences = input.sequences ?? null;
    let serviceSequences = [];
    if (!curatedSequences) {
      const seqChannels = new Set(ipcDiffStatusMap.keys());
      for (const e of compIpcEdges) {
        if (e.status !== "existing") {
          seqChannels.add(e.channel);
        }
      }
      const svcStatusById = new Map(serviceGraphNodes.map((n) => [n.id, n.status]));
      serviceSequences = [...seqChannels]
        .map((ch) => {
          const contract = headIpcMap.get(ch) ?? baseIpcMap.get(ch);
          const bSteps = traceServiceSequence(ch, base.mainHandlers.get(ch), base.callIndex);
          const hSteps = traceServiceSequence(ch, head.mainHandlers.get(ch), head.callIndex);
          const bKeySet = new Set(bSteps.map((s) => `${s.from}|${s.to}|${s.method}`));
          const hKeySet = new Set(hSteps.map((s) => `${s.from}|${s.to}|${s.method}`));
          const steps = hSteps.map((s) => ({
            ...s,
            status: !bKeySet.has(`${s.from}|${s.to}|${s.method}`) ? "added" : "existing",
          }));
          for (const bs of bSteps) {
            if (!hKeySet.has(`${bs.from}|${bs.to}|${bs.method}`)) {
              steps.push({ ...bs, status: "removed" });
            }
          }
          return {
            channel: ch,
            kind: contract?.kind ?? head.mainHandlers.get(ch)?.kind ?? "invoke",
            status: ipcDiffStatusMap.get(ch) ?? "existing",
            signature: contract?.signature ?? "",
            steps,
            laneStatuses: Object.fromEntries(
              [...new Set(steps.flatMap((s) => [s.from, s.to]))]
                .filter((l) => l !== "IPC")
                .map((l) => [l, svcStatusById.get(l) ?? "existing"]),
            ),
          };
        })
        .sort((a, b) => {
          const order = { added: 0, modified: 1, removed: 2, existing: 3 };
          return (
            (order[a.status] ?? 9) - (order[b.status] ?? 9) || a.channel.localeCompare(b.channel)
          );
        });
    }

    return {
      meta: {
        branch,
        baseHash,
        headHash: hasDirty ? `${headHash}+dirty` : headHash,
      },
      metricsReport,
      components: componentNodes,
      compIpc: { ipcs: compIpcList, edges: compIpcEdges },
      serviceGraph: { nodes: serviceGraphNodes, edges: serviceGraphEdges },
      curatedSequences,
      serviceSequences,
    };
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
    if (tmpHead) {
      fs.rmSync(tmpHead, { recursive: true, force: true });
    }
  }
}

function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: { base: { type: "string", default: "main" }, head: { type: "string" } },
  });
  return { baseBranch: values.base, headRef: values.head ?? null };
}

async function main() {
  const { baseBranch, headRef } = parseCliArgs(process.argv.slice(2));
  const repoRoot = git(process.cwd(), ["rev-parse", "--show-toplevel"]).trim();
  const reportDir = path.join(repoRoot, ".yuru", "report");
  const inputPath = path.join(reportDir, "input.json");
  const outPath = path.join(reportDir, "changes.html");
  const input = fs.existsSync(inputPath) ? JSON.parse(fs.readFileSync(inputPath, "utf8")) : {};
  const data = await generateReportData({ repoRoot, baseBranch, headRef, input });
  fs.mkdirSync(reportDir, { recursive: true });
  fs.writeFileSync(outPath, renderReportHtml(data), "utf8");
  console.log(`${data.metricsReport.table}\n\n詳細: ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
