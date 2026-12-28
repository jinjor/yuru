import path from "path";
import type { CodeNavigationOrigin } from "../../../shared/code-navigation.js";
import { realpathExisting } from "../../infra/fs.js";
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
  // シンボリックリンクをたどった、worktree の実体のパス。サーバーが返すパスと同じ形。
  worktreePath: string;
  origin: CodeNavigationOrigin;
  signal: AbortSignal;
}

interface ReferenceSearchOutcome {
  references: FileRange[];
  sourceTexts: SourceTexts;
  truncated: boolean;
}

// 起点のシンボルの定義。複数あれば先頭。起点そのものが定義のときと、画面から開けない場所に
// あるときは null。
export async function searchDefinition(target: SymbolSearchTarget): Promise<FileRange | null> {
  const definitions = await findResolvedDefinitions(target);
  const originPoint = toOriginPoint(target);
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

// 起点のシンボルを使っている箇所。宣言している箇所は含めない。
export async function searchReferences(
  target: SymbolSearchTarget,
): Promise<ReferenceSearchOutcome> {
  const { language, languageServer, worktreePath, origin, signal } = target;
  const originPoint = toOriginPoint(target);
  const originDocument = toOriginDocument(target);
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

  // 別名で取り込んだ名前から探すと、サーバーは別名の側の参照しか返さないことがあるので、
  // 定義からも探す。範囲が空なのは定義がファイルそのもののときで、そこにシンボルは無い。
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

function toOriginPoint({ worktreePath, origin }: SymbolSearchTarget): Point {
  return {
    path: path.resolve(worktreePath, origin.path),
    position: { line: origin.line - 1, character: origin.column },
  };
}

function toOriginDocument(target: SymbolSearchTarget): OpenDocument {
  const { path: originPath } = toOriginPoint(target);
  return {
    path: originPath,
    languageId: target.language.getLanguageId(originPath),
    text: target.origin.content,
  };
}

// 同じファイルの取り込みの宣言が返ることがある (省略記法のプロパティなど) ので、その先まで
// たどる。自分自身を定義に含む箇所に着いたら、そこが定義。
async function findResolvedDefinitions(target: SymbolSearchTarget): Promise<FileRange[]> {
  const originPoint = toOriginPoint(target);
  const findDefinitions = (position: Position): Promise<FileRange[]> =>
    target.languageServer.findDefinitions({
      path: originPoint.path,
      position,
      documents: [toOriginDocument(target)],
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

// シンボリックリンクをたどった実体が worktree 内のソースなら、その実体パス。対象外なら null。
async function resolveWorktreeSourcePath(
  target: SymbolSearchTarget,
  filePath: string,
): Promise<string | null> {
  const realPath = await realpathExisting(filePath);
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

// 起点は画面に出している本文を使うので、同じファイルが範囲に入っていても起点の方を残す。
function mergeDocuments(
  originDocument: OpenDocument,
  documents: readonly OpenDocument[],
): OpenDocument[] {
  return [originDocument, ...documents.filter((document) => document.path !== originDocument.path)];
}
