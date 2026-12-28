import path from "path";
import type { CodeNavigationOrigin } from "../../../shared/code-navigation.js";
import type {
  FileRange,
  LanguageServer,
  OpenDocument,
} from "../../infra/language-server/language-server.js";
import { isPathWithin } from "../../infra/path.js";
import type { Language, ReferenceScope, SymbolMention } from "./language.js";
import { SourceTexts } from "./source-texts.js";

const DEFINITION_TIMEOUT_MS = 30_000;
const REFERENCES_TIMEOUT_MS = 60_000;

// 別名をたどって範囲を広げ直す回数の上限。export し直すたびに名前を変えていても、これだけ
// たどれば足りる。
const MAX_SCOPE_ROUNDS = 4;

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
  const definition = await findFirstDefinition(target);
  if (!definition || !isInWorktreeSource(target, definition.path)) {
    return null;
  }
  return containsPosition(definition, toOriginPoint(target)) ? null : definition;
}

// 起点のシンボルを使っている箇所。宣言している箇所は含めない。
export async function searchReferences(
  target: SymbolSearchTarget,
): Promise<ReferenceSearchOutcome> {
  const { language, languageServer, worktreePath, origin, signal } = target;
  const originPoint = toOriginPoint(target);
  const originDocument = toOriginDocument(target);
  const sourceTexts = new SourceTexts(originPoint.path, origin.content);

  const firstDefinition = await findFirstDefinition(target);
  const definition =
    firstDefinition && isInWorktreeSource(target, firstDefinition.path) ? firstDefinition : null;
  // 別名で取り込んだ名前から探すと、サーバーは別名の側の参照しか返さないことがあるので、
  // 定義からも探す。範囲が空なのは定義がファイルそのもののときで、そこにシンボルは無い。
  const startPoints =
    definition && !isEmptyRange(definition) && !containsPosition(definition, originPoint)
      ? [originPoint, { path: definition.path, position: definition.range.start }]
      : [originPoint];

  const findFromStartPoints = async (
    scope: ReferenceScope,
    includeDeclaration: boolean,
  ): Promise<FileRange[]> => {
    const results = await Promise.all(
      startPoints.map((startPoint) =>
        languageServer.findReferences(
          {
            ...startPoint,
            documents: mergeDocuments(originDocument, scope.documents),
            signal,
            timeoutMs: REFERENCES_TIMEOUT_MS,
          },
          includeDeclaration,
        ),
      ),
    );
    return sortUniqueRanges(results.flat()).filter((range) =>
      isInWorktreeSource(target, range.path),
    );
  };

  let mentions: SymbolMention[] = [
    { path: originPoint.path, text: origin.symbolName },
    ...(definition ? await readMentions([definition], sourceTexts) : []),
  ];
  let scope: ReferenceScope = { documents: [], truncated: false };
  for (let round = 0; round < MAX_SCOPE_ROUNDS; round++) {
    signal.throwIfAborted();
    const nextScope = await language.selectReferenceScope({
      worktreePath,
      originPath: originPoint.path,
      definitionPath: definition?.path ?? null,
      mentions,
    });
    if (round > 0 && hasSameDocuments(scope, nextScope)) {
      break;
    }
    scope = nextScope;
    // 見つかった箇所に新しい別名があれば、次の回でその名前を使うファイルまで広げる。
    const foundRanges = await findFromStartPoints(scope, true);
    mentions = [...mentions, ...(await readMentions(foundRanges, sourceTexts))];
  }
  return {
    references: await findFromStartPoints(scope, false),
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
async function findFirstDefinition(target: SymbolSearchTarget): Promise<FileRange | null> {
  const originPoint = toOriginPoint(target);
  const findDefinitions = (position: Position): Promise<FileRange[]> =>
    target.languageServer.findDefinitions({
      path: originPoint.path,
      position,
      documents: [toOriginDocument(target)],
      signal: target.signal,
      timeoutMs: DEFINITION_TIMEOUT_MS,
    });
  const [first] = await findDefinitions(originPoint.position);
  if (!first) {
    return null;
  }
  if (first.path !== originPoint.path || containsPosition(first, originPoint)) {
    return first;
  }
  const next = await findDefinitions(first.range.start);
  const isDefinition =
    next.length === 0 ||
    next.some((range) =>
      containsPosition(range, { path: first.path, position: first.range.start }),
    );
  return isDefinition ? first : next[0];
}

function isInWorktreeSource(target: SymbolSearchTarget, filePath: string): boolean {
  return (
    isPathWithin(target.worktreePath, filePath) &&
    target.language.isSourcePath(path.relative(target.worktreePath, filePath))
  );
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

async function readMentions(
  ranges: readonly FileRange[],
  sourceTexts: SourceTexts,
): Promise<SymbolMention[]> {
  return await Promise.all(
    ranges.map(async (range) => ({
      path: range.path,
      text: await sourceTexts.getRangeText(range),
    })),
  );
}

// 起点は画面に出している本文を使うので、同じファイルが範囲に入っていても起点の方を残す。
function mergeDocuments(
  originDocument: OpenDocument,
  documents: readonly OpenDocument[],
): OpenDocument[] {
  return [originDocument, ...documents.filter((document) => document.path !== originDocument.path)];
}

function hasSameDocuments(a: ReferenceScope, b: ReferenceScope): boolean {
  const paths = new Set(a.documents.map((document) => document.path));
  return (
    a.documents.length === b.documents.length &&
    b.documents.every((document) => paths.has(document.path))
  );
}
