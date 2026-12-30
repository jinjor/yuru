import type {
  MobileInput,
  MobileInputRequest,
  MobileOutputMessage,
  MobilePairRequest,
  MobilePairResponse,
  TerminalSize,
} from "../shared/web/mobile-terminals";

const RECONNECT_DELAY_MS = 1_000;
const SILENCE_LIMIT_MS = 6_000;
const REQUEST_TIMEOUT_MS = 6_000;

type FinishReason = "ended" | "replaced";

interface ConnectionEvents {
  onConnected(screen: string): void;
  onOutput(data: string): void;
  onDisconnected(): void;
  onFinished(reason: FinishReason): void;
}

type SendResult = "sent" | "not-sent" | "unconfirmed";

export async function pair(request: MobilePairRequest): Promise<string | null> {
  const response = await postJson("/pair", request);
  if (response.status === 401) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`Pairing failed with HTTP ${response.status}`);
  }
  return ((await response.json()) as MobilePairResponse).connectionId;
}

export class Connection {
  private readonly basePath: string;
  private readonly events: ConnectionEvents;
  private size: TerminalSize;
  private abortController: AbortController | null = null;
  private serverClockOffset: number | null = null;
  private finished = false;
  private wake: () => void = () => undefined;

  constructor(connectionId: string, size: TerminalSize, events: ConnectionEvents) {
    this.basePath = `/terminals/${connectionId}`;
    this.size = size;
    this.events = events;
  }

  async run(): Promise<void> {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.disconnect();
      } else {
        this.wake();
      }
    });
    window.addEventListener("online", () => this.wake());
    while (!this.finished) {
      if (!document.hidden) {
        await this.readOutput();
      }
      if (!this.finished) {
        await this.waitToReconnect();
      }
    }
  }

  resize(size: TerminalSize): void {
    this.size = size;
    this.disconnect();
    this.wake();
  }

  async send(input: MobileInput): Promise<SendResult> {
    if (this.serverClockOffset === null) {
      return "not-sent";
    }
    const request: MobileInputRequest = {
      sentAt: performance.now() + this.serverClockOffset,
      input,
    };
    let response: Response;
    try {
      response = await postJson(`${this.basePath}/input`, request);
    } catch {
      this.disconnect();
      return "unconfirmed";
    }
    return response.ok ? "sent" : "not-sent";
  }

  private disconnect(): void {
    this.abortController?.abort();
  }

  private waitToReconnect(): Promise<void> {
    return new Promise((resolve) => {
      const timer = document.hidden ? undefined : setTimeout(resolve, RECONNECT_DELAY_MS);
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  private async readOutput(): Promise<void> {
    const abortController = new AbortController();
    this.abortController = abortController;
    let silenceTimer = setTimeout(() => abortController.abort(), SILENCE_LIMIT_MS);
    try {
      const response = await fetch(
        `${this.basePath}/output?cols=${this.size.cols}&rows=${this.size.rows}`,
        { cache: "no-store", signal: abortController.signal },
      );
      if (response.status === 401) {
        this.finish("ended");
        return;
      }
      if (!response.ok || !response.body) {
        return;
      }
      for await (const line of readLines(response.body)) {
        clearTimeout(silenceTimer);
        silenceTimer = setTimeout(() => abortController.abort(), SILENCE_LIMIT_MS);
        this.receive(JSON.parse(line) as MobileOutputMessage);
      }
    } catch (error) {
      if (!isConnectionLoss(error)) {
        throw error;
      }
    } finally {
      clearTimeout(silenceTimer);
      this.serverClockOffset = null;
      if (!this.finished) {
        this.events.onDisconnected();
      }
    }
  }

  private receive(message: MobileOutputMessage): void {
    switch (message.kind) {
      case "screen":
        this.serverClockOffset = message.now - performance.now();
        this.events.onConnected(message.data);
        return;
      case "output":
        this.events.onOutput(message.data);
        return;
      case "ping":
        this.serverClockOffset = message.now - performance.now();
        return;
      case "ended":
      case "replaced":
        this.finish(message.kind);
    }
  }

  private finish(reason: FinishReason): void {
    this.finished = true;
    this.events.onFinished(reason);
  }
}

function postJson(path: string, body: MobilePairRequest | MobileInputRequest): Promise<Response> {
  return fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
}

function isConnectionLoss(error: unknown): boolean {
  return (
    error instanceof TypeError || (error instanceof DOMException && error.name === "AbortError")
  );
}

async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return;
    }
    const lines = (pending + decoder.decode(value, { stream: true })).split("\n");
    pending = lines.pop() ?? "";
    yield* lines;
  }
}
