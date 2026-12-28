import { fileURLToPath, pathToFileURL } from "url";
import {
  CancellationTokenSource,
  ConfigurationRequest,
  createProtocolConnection,
  DefinitionRequest,
  DidChangeWatchedFilesNotification,
  DidCloseTextDocumentNotification,
  DidOpenTextDocumentNotification,
  FileChangeType,
  InitializedNotification,
  InitializeRequest,
  LocationLink,
  ReferencesRequest,
  RegistrationRequest,
  StreamMessageReader,
  StreamMessageWriter,
  UnregistrationRequest,
  type CancellationToken,
  type FileEvent,
  type Position,
  type ProtocolConnection,
  type Range,
  type TextDocumentPositionParams,
} from "vscode-languageserver-protocol/node";
import { killAndWait, spawnChildProcess, type PipedChildProcess } from "../exec.js";
import { FileChangeLog } from "./file-change-log.js";

// 落ちた理由として伝える標準エラー出力の、末尾の長さ。
const ERROR_OUTPUT_MAX_CHARS = 2_000;

// ファイルの中の範囲。行と文字は 0 始まりで、文字は UTF-16 で数える。
export interface FileRange {
  path: string;
  range: Range;
}

// ディスクの中身の代わりに使わせる本文。
export interface OpenDocument {
  path: string;
  languageId: string;
  text: string;
}

export interface LanguageServerCommand {
  command: string;
  args: string[];
  // サーバーが workspace/configuration で尋ねる設定。どの section にも同じものを返す。
  settings: unknown;
}

// 1 回の問い合わせ。documents は、問い合わせの時点で開いておく本文のすべて。前の問い合わせで
// 開いたものは、ここに無ければ閉じる。
interface PositionQuery {
  documents: readonly OpenDocument[];
  path: string;
  position: Position;
  signal: AbortSignal;
  timeoutMs: number;
}

// こちらの都合で止めたサーバーに、問い合わせが残っていた。
export class LanguageServerStoppedError extends Error {
  constructor() {
    super("The language server was stopped.");
    this.name = "LanguageServerStoppedError";
  }
}

// rootPath を開いた、LSP の言語サーバー 1 つ。作ると起動し、stop を呼ぶか落ちるまで動き続ける。
// rootPath の下のファイルが外で変わったことは、次の問い合わせの前に知らせる。
export class LanguageServer {
  private readonly child: PipedChildProcess;
  private readonly connection: ProtocolConnection;
  private readonly fileChangeLog: FileChangeLog;
  private readonly initialized: Promise<void>;
  // サーバーが使えなくなったら、その理由で失敗する。成功はしない。
  private readonly terminated: Promise<never>;
  private rejectTerminated: (reason: Error) => void = () => {};
  private hasTerminated = false;
  private readonly openDocuments = new Map<string, OpenDocument>();
  private activeQueryCount = 0;

  constructor(command: LanguageServerCommand, rootPath: string) {
    // 起動の途中の変更を取りこぼさないよう、監視を先に始める。
    this.fileChangeLog = new FileChangeLog(rootPath);
    this.terminated = new Promise((_, reject) => {
      this.rejectTerminated = reject;
    });
    // 問い合わせが無い間に落ちたことは、次に使うときに hasTerminated で分かる。
    this.terminated.catch(() => {});
    this.child = spawnChildProcess(command.command, command.args, {
      cwd: rootPath,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.connection = createProtocolConnection(
      new StreamMessageReader(this.child.stdout),
      new StreamMessageWriter(this.child.stdin),
    );
    this.watchTermination(command.command);
    this.initialized = this.initialize(command.settings, rootPath);
    this.initialized.catch(() => {});
  }

  async findDefinitions(query: PositionQuery): Promise<FileRange[]> {
    const result = await this.runQuery(query, (token) =>
      this.connection.sendRequest(DefinitionRequest.type, toPositionParams(query), token),
    );
    const definitions = result === null ? [] : Array.isArray(result) ? result : [result];
    return definitions.flatMap((definition) =>
      LocationLink.is(definition)
        ? toFileRange(definition.targetUri, definition.targetSelectionRange)
        : toFileRange(definition.uri, definition.range),
    );
  }

  // includeDeclaration なら、宣言している箇所も含める。
  async findReferences(query: PositionQuery, includeDeclaration: boolean): Promise<FileRange[]> {
    const locations = await this.runQuery(query, (token) =>
      this.connection.sendRequest(
        ReferencesRequest.type,
        { ...toPositionParams(query), context: { includeDeclaration } },
        token,
      ),
    );
    return (locations ?? []).flatMap(({ uri, range }) => toFileRange(uri, range));
  }

  // 次の問い合わせには使えないか。落ちているか、外の変更を伝えきれなくなっているとき。
  // 答えを待っている問い合わせがある間は、それを捨てないよう使い続ける。
  needsReplacement(): boolean {
    return (
      this.hasTerminated || (this.activeQueryCount === 0 && this.fileChangeLog.hasMissedChanges())
    );
  }

  // 止めて、プロセスが終わるまで待つ。答えを待っている問い合わせは、すぐに
  // LanguageServerStoppedError で失敗する。
  async stop(): Promise<void> {
    this.terminate(new LanguageServerStoppedError());
    await killAndWait(this.child);
  }

  private async runQuery<T>(
    query: PositionQuery,
    send: (token: CancellationToken) => Promise<T>,
  ): Promise<T> {
    const timeout = AbortSignal.timeout(query.timeoutMs);
    const signal = AbortSignal.any([query.signal, timeout]);
    const cancellation = new CancellationTokenSource();
    this.activeQueryCount += 1;
    try {
      return await Promise.race([
        this.terminated,
        rejectWhenAborted(signal),
        this.initialized.then(() => {
          signal.throwIfAborted();
          // ここから送り終えるまで待ちを挟まない。ほかの問い合わせと重なっても、サーバーは
          // それぞれの documents を開いた状態で問い合わせを受け取る。
          this.notifyFileChanges();
          this.replaceOpenDocuments(query.documents);
          return send(cancellation.token);
        }),
      ]);
    } catch (error) {
      if (!this.hasTerminated) {
        cancellation.cancel();
      }
      if (timeout.aborted && !query.signal.aborted) {
        // 答えなくなったサーバーは、次の問い合わせにも答えない見込みが高いので使い続けない。
        void this.stop();
        throw new Error(`The language server did not respond within ${query.timeoutMs}ms.`);
      }
      throw error;
    } finally {
      this.activeQueryCount -= 1;
    }
  }

  private async initialize(settings: unknown, rootPath: string): Promise<void> {
    this.connection.onRequest(ConfigurationRequest.type, ({ items }) => items.map(() => settings));
    // 外の変更はどの種類も知らせるので、サーバーが何を監視したいかは覚えない。
    this.connection.onRequest(RegistrationRequest.type, () => {});
    this.connection.onRequest(UnregistrationRequest.type, () => {});
    this.connection.listen();
    const rootUri = toFileUri(rootPath);
    await this.connection.sendRequest(InitializeRequest.type, {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: rootPath }],
      capabilities: {
        general: { positionEncodings: ["utf-16"] },
        textDocument: { definition: { linkSupport: true }, references: {} },
        workspace: {
          configuration: true,
          workspaceFolders: true,
          didChangeWatchedFiles: { dynamicRegistration: true },
        },
      },
    });
    await this.connection.sendNotification(InitializedNotification.type, {});
  }

  private watchTermination(command: string): void {
    let errorOutput = "";
    this.child.stderr.on("data", (chunk: Buffer) => {
      errorOutput = (errorOutput + chunk.toString("utf-8")).slice(-ERROR_OUTPUT_MAX_CHARS);
    });
    this.child.once("error", (error) => this.terminate(error));
    // 書きかけのまま止めたときにも起きる。受け取り手がいないと、アプリごと落ちてしまう。
    this.child.stdin.on("error", (error) => this.terminate(error));
    this.child.once("close", (code, signal) => {
      const reason = signal ? `was terminated by ${signal}` : `exited with code ${code}`;
      this.terminate(new Error(`${command} ${reason}. ${errorOutput}`.trim()));
    });
  }

  private terminate(reason: Error): void {
    if (this.hasTerminated) {
      return;
    }
    this.hasTerminated = true;
    this.fileChangeLog.close();
    this.rejectTerminated(reason);
    this.connection.dispose();
  }

  // 書き込めなくなったサーバーは、もう使えないものとして扱う。
  private terminateOnFailure(sending: Promise<void>): void {
    sending.catch((error: unknown) =>
      this.terminate(error instanceof Error ? error : new Error(String(error))),
    );
  }

  private notifyFileChanges(): void {
    const changes = this.fileChangeLog.takeChanges();
    if (changes.length === 0) {
      return;
    }
    this.terminateOnFailure(
      this.connection.sendNotification(DidChangeWatchedFilesNotification.type, {
        changes: changes.map((change): FileEvent => ({
          uri: toFileUri(change.path),
          type: change.kind === "deleted" ? FileChangeType.Deleted : FileChangeType.Changed,
        })),
      }),
    );
  }

  private replaceOpenDocuments(documents: readonly OpenDocument[]): void {
    const nextPaths = new Set(documents.map((document) => document.path));
    for (const document of documents) {
      const opened = this.openDocuments.get(document.path);
      if (opened?.text === document.text && opened.languageId === document.languageId) {
        continue;
      }
      if (opened) {
        this.closeDocument(document.path);
      }
      this.openDocuments.set(document.path, document);
      this.terminateOnFailure(
        this.connection.sendNotification(DidOpenTextDocumentNotification.type, {
          textDocument: {
            uri: toFileUri(document.path),
            languageId: document.languageId,
            version: 1,
            text: document.text,
          },
        }),
      );
    }
    for (const openedPath of Array.from(this.openDocuments.keys())) {
      if (!nextPaths.has(openedPath)) {
        this.closeDocument(openedPath);
      }
    }
  }

  private closeDocument(documentPath: string): void {
    this.openDocuments.delete(documentPath);
    this.terminateOnFailure(
      this.connection.sendNotification(DidCloseTextDocumentNotification.type, {
        textDocument: { uri: toFileUri(documentPath) },
      }),
    );
  }
}

function toFileUri(filePath: string): string {
  return pathToFileURL(filePath).href;
}

// サーバーの中にしか無いもの (同梱の型定義など、file: でない URI) は、開けないので除く。
function toFileRange(uri: string, range: Range): FileRange[] {
  return uri.startsWith("file:") ? [{ path: fileURLToPath(uri), range }] : [];
}

function toPositionParams(query: PositionQuery): TextDocumentPositionParams {
  return { textDocument: { uri: toFileUri(query.path) }, position: query.position };
}

function rejectWhenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const rejectWithReason = (): void => reject(signal.reason);
    if (signal.aborted) {
      rejectWithReason();
      return;
    }
    signal.addEventListener("abort", rejectWithReason, { once: true });
  });
}
