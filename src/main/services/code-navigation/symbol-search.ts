import path from "path";
import type { CodeNavigationOrigin } from "../../../shared/code-navigation.js";
import { resolveExistingRealPath } from "../../infra/fs.js";
import type {
  FileRange,
  LanguageServer,
  OpenDocument,
} from "../../infra/language-server/language-server.js";
import { isPathWithin } from "../../infra/path.js";
import type { Language, ReferenceScope } from "./language.js";
import { SourceTexts } from "./source-texts.js";

const DEFINITION_TIMEOUT_MS = 30_000;
const REFERENCES_TIMEOUT_MS = 60_000;

type Position = FileRange["range"]["start"];

interface SymbolSearchTarget {
  languageServer: LanguageServer;
  language: Language;
  worktreePath: string;
  origin: CodeNavigationOrigin;
  signal: AbortSignal;
}

interface ReferenceSearchOutcome {
  references: FileRange[];
  sourceTexts: SourceTexts;
  truncated: boolean;
}

export async function searchDefinition(target: SymbolSearchTarget): Promise<FileRange | null> {
  const definitions = await findResolvedDefinitions(target);
  const originPoint = buildOriginPoint(target);
  if (definitions.some((definition) => containsPosition(definition, originPoint))) {
    return null;
  }
  const [first] = definitions;
  if (!first) {
    return null;
  }
  const resolvedPath = await resolveWorktreeSourcePath(target, first.path);
  return resolvedPath ? { ...first, path: resolvedPath } : null;
}

export async function searchReferences(
  target: SymbolSearchTarget,
): Promise<ReferenceSearchOutcome> {
  const { language, languageServer, worktreePath, origin, signal } = target;
  const originPoint = buildOriginPoint(target);
  const originDocument = buildOriginDocument(target);
  const sourceTexts = new SourceTexts(originPoint.path, origin.content);

  const [firstDefinition] = await findResolvedDefinitions(target);
  const resolvedDefinitionPath =
    firstDefinition && (await resolveWorktreeSourcePath(target, firstDefinition.path));
  const definition =
    firstDefinition && resolvedDefinitionPath
      ? { ...firstDefinition, path: resolvedDefinitionPath }
      : null;

  const symbolNames = Array.from(
    new Set([
      origin.symbolName,
      ...(definition ? [await sourceTexts.getRangeText(definition)] : []),
    ]),
  );
  signal.throwIfAborted();
  const scope: ReferenceScope = language.selectReferenceScope
    ? await language.selectReferenceScope({
        worktreePath,
        originPath: originPoint.path,
        definitionPath: definition?.path ?? null,
        symbolNames,
      })
    : { documents: [], truncated: false };

  const startPoints =
    definition && !isEmptyRange(definition) && !containsPosition(definition, originPoint)
      ? [originPoint, { path: definition.path, position: definition.range.start }]
      : [originPoint];

  const results = await Promise.all(
    startPoints.map((startPoint) =>
      languageServer.findReferences(
        {
          ...startPoint,
          documents: mergeDocuments(originDocument, scope.documents),
          signal,
          timeoutMs: REFERENCES_TIMEOUT_MS,
        },
        false,
      ),
    ),
  );
  const resolved = await resolveWorktreeRanges(target, results.flat());
  return {
    references: sortUniqueRanges(resolved),
    sourceTexts,
    truncated: scope.truncated,
  };
}

interface Point {
  path: string;
  position: Position;
}

function buildOriginPoint({ worktreePath, origin }: SymbolSearchTarget): Point {
  return {
    path: path.resolve(worktreePath, origin.path),
    position: { line: origin.lineNumber - 1, character: origin.utf16Column },
  };
}

function buildOriginDocument(target: SymbolSearchTarget): OpenDocument {
  const { path: originPath } = buildOriginPoint(target);
  return {
    path: originPath,
    languageId: target.language.getLanguageId(originPath),
    text: target.origin.content,
  };
}

async function findResolvedDefinitions(target: SymbolSearchTarget): Promise<FileRange[]> {
  const originPoint = buildOriginPoint(target);
  const findDefinitions = (position: Position): Promise<FileRange[]> =>
    target.languageServer.findDefinitions({
      path: originPoint.path,
      position,
      documents: [buildOriginDocument(target)],
      signal: target.signal,
      timeoutMs: DEFINITION_TIMEOUT_MS,
    });
  const definitions = await findDefinitions(originPoint.position);
  if (
    definitions.length === 0 ||
    definitions.some((definition) => containsPosition(definition, originPoint))
  ) {
    return definitions;
  }
  const [first] = definitions;
  if (first.path !== originPoint.path) {
    return definitions;
  }
  const next = await findDefinitions(first.range.start);
  const isDefinition =
    next.length === 0 ||
    next.some((range) =>
      containsPosition(range, { path: first.path, position: first.range.start }),
    );
  return isDefinition ? definitions : next;
}

async function resolveWorktreeSourcePath(
  target: SymbolSearchTarget,
  filePath: string,
): Promise<string | null> {
  const realPath = await resolveExistingRealPath(filePath);
  if (!realPath || !isPathWithin(target.worktreePath, realPath)) {
    return null;
  }
  return target.language.isSourcePath(path.relative(target.worktreePath, realPath))
    ? realPath
    : null;
}

async function resolveWorktreeRanges(
  target: SymbolSearchTarget,
  ranges: readonly FileRange[],
): Promise<FileRange[]> {
  const uniquePaths = Array.from(new Set(ranges.map((range) => range.path)));
  const resolvedByPath = new Map(
    await Promise.all(
      uniquePaths.map(
        async (filePath) => [filePath, await resolveWorktreeSourcePath(target, filePath)] as const,
      ),
    ),
  );
  return ranges.flatMap((range) => {
    const resolvedPath = resolvedByPath.get(range.path);
    return resolvedPath ? [{ ...range, path: resolvedPath }] : [];
  });
}

function comparePositions(a: Position, b: Position): number {
  return a.line - b.line || a.character - b.character;
}

function isEmptyRange({ range }: FileRange): boolean {
  return comparePositions(range.start, range.end) === 0;
}

function containsPosition(target: FileRange, point: Point): boolean {
  return (
    target.path === point.path &&
    comparePositions(target.range.start, point.position) <= 0 &&
    comparePositions(point.position, target.range.end) <= 0
  );
}

function sortUniqueRanges(ranges: readonly FileRange[]): FileRange[] {
  const byLocation = new Map(
    ranges.map((range) => [JSON.stringify([range.path, range.range.start]), range]),
  );
  return Array.from(byLocation.values()).sort(
    (a, b) => a.path.localeCompare(b.path) || comparePositions(a.range.start, b.range.start),
  );
}

function mergeDocuments(
  originDocument: OpenDocument,
  documents: readonly OpenDocument[],
): OpenDocument[] {
  return [originDocument, ...documents.filter((document) => document.path !== originDocument.path)];
}
