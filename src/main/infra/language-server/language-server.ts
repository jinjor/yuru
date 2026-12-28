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

const ERROR_OUTPUT_MAX_CHARS = 2_000;

export interface FileRange {
  path: string;
  range: Range;
}

export interface OpenDocument {
  path: string;
  languageId: string;
  text: string;
}

export interface LanguageServerCommand {
  command: string;
  args: string[];
  settings: unknown;
}

interface PositionQuery {
  documents: readonly OpenDocument[];
  path: string;
  position: Position;
  signal: AbortSignal;
  timeoutMs: number;
}

export class LanguageServerStoppedError extends Error {
  constructor() {
    super("The language server was stopped.");
    this.name = "LanguageServerStoppedError";
  }
}

export class LanguageServer {
  private readonly child: PipedChildProcess;
  private readonly connection: ProtocolConnection;
  private readonly fileChangeLog: FileChangeLog;
  private readonly initialized: Promise<void>;
  private readonly terminated: Promise<never>;
  private rejectTerminated: (reason: Error) => void = () => {};
  private hasTerminated = false;
  private readonly openDocuments = new Map<string, OpenDocument>();
  private activeQueryCount = 0;

  constructor(command: LanguageServerCommand, rootPath: string) {
    this.fileChangeLog = new FileChangeLog(rootPath);
    this.terminated = new Promise((_, reject) => {
      this.rejectTerminated = reject;
    });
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
      this.connection.sendRequest(DefinitionRequest.type, buildPositionParams(query), token),
    );
    const definitions = result === null ? [] : Array.isArray(result) ? result : [result];
    return definitions.flatMap((definition) =>
      LocationLink.is(definition)
        ? parseLocalFileRange(definition.targetUri, definition.targetSelectionRange)
        : parseLocalFileRange(definition.uri, definition.range),
    );
  }

  async findReferences(query: PositionQuery, includeDeclaration: boolean): Promise<FileRange[]> {
    const locations = await this.runQuery(query, (token) =>
      this.connection.sendRequest(
        ReferencesRequest.type,
        { ...buildPositionParams(query), context: { includeDeclaration } },
        token,
      ),
    );
    return (locations ?? []).flatMap(({ uri, range }) => parseLocalFileRange(uri, range));
  }

  needsReplacement(): boolean {
    return (
      this.hasTerminated || (this.activeQueryCount === 0 && this.fileChangeLog.hasMissedChanges())
    );
  }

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
          return this.sendRequestWithSyncedDocuments(query.documents, () =>
            send(cancellation.token),
          );
        }),
      ]);
    } catch (error) {
      if (!this.hasTerminated) {
        cancellation.cancel();
      }
      if (timeout.aborted && !query.signal.aborted) {
        void this.stop();
        throw new Error(`The language server did not respond within ${query.timeoutMs}ms.`);
      }
      throw error;
    } finally {
      this.activeQueryCount -= 1;
    }
  }

  private sendRequestWithSyncedDocuments<T>(
    documents: readonly OpenDocument[],
    send: () => Promise<T>,
  ): Promise<T> {
    this.notifyFileChanges();
    this.replaceOpenDocuments(documents);
    return send();
  }

  private async initialize(settings: unknown, rootPath: string): Promise<void> {
    this.connection.onRequest(ConfigurationRequest.type, ({ items }) => items.map(() => settings));
    this.connection.onRequest(RegistrationRequest.type, () => {});
    this.connection.onRequest(UnregistrationRequest.type, () => {});
    this.connection.listen();
    const rootUri = formatFileUri(rootPath);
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
          uri: formatFileUri(change.path),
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
            uri: formatFileUri(document.path),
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
        textDocument: { uri: formatFileUri(documentPath) },
      }),
    );
  }
}

function formatFileUri(filePath: string): string {
  return pathToFileURL(filePath).href;
}

function parseLocalFileRange(uri: string, range: Range): FileRange[] {
  return uri.startsWith("file:") ? [{ path: fileURLToPath(uri), range }] : [];
}

function buildPositionParams(query: PositionQuery): TextDocumentPositionParams {
  return { textDocument: { uri: formatFileUri(query.path) }, position: query.position };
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
