import { randomBytes } from "node:crypto";
import type { MobileTerminalState } from "../../../shared/mobile-terminals.js";
import type { Result } from "../../../shared/result.js";
import type { TerminalRuntimeId } from "../../../shared/terminal-runtimes.js";
import type {
  MobileInput,
  MobileInputRequest,
  MobilePairRequest,
  TerminalSize,
} from "../../../shared/web/mobile-terminals.js";
import type { Errors } from "../errors/index.js";
import type { TerminalRuntimes } from "../terminal-runtimes/index.js";
import { loadCertificate } from "./certificate.js";
import { findLanAddress } from "./lan-address.js";
import { MobileConnection } from "./mobile-connection.js";
import type { MobileOutputStream } from "./mobile-output-stream.js";
import { loadPageFiles, MobileServer } from "./mobile-server.js";
import { isSameSecret } from "./secret.js";

const MAX_INPUT_AGE_MS = 3_000;
const ENTER = "\r";
const ESCAPE = "\u001b";
const SINGLE_DIGIT = /^[0-9０-９]$/;

interface Pairing {
  pairingKey: string;
  url: string;
}

interface MobileTerminalsEvents {
  onStateChanged(terminalRuntimeId: TerminalRuntimeId): void;
}

export class MobileTerminals {
  private readonly events: MobileTerminalsEvents;
  private readonly directories: { page: string; certificate: string };
  private readonly services: { terminalRuntimes: TerminalRuntimes; errors: Errors };
  private readonly pairings = new Map<TerminalRuntimeId, Pairing>();
  private readonly connections = new Map<TerminalRuntimeId, MobileConnection>();
  private running: { address: string; starting: Promise<MobileServer> } | null = null;

  constructor(
    events: MobileTerminalsEvents,
    directories: { page: string; certificate: string },
    services: { terminalRuntimes: TerminalRuntimes; errors: Errors },
  ) {
    this.events = events;
    this.directories = directories;
    this.services = services;
    services.terminalRuntimes.addTerminalRuntimeListener({
      onOutput: (terminalRuntimeId, data) => {
        const mobileConnection = this.connections.get(terminalRuntimeId);
        mobileConnection?.sendOutput(data);
      },
      onExited: (terminalRuntimeId) => {
        this.pairings.delete(terminalRuntimeId);
        this.connections.get(terminalRuntimeId)?.end();
        this.connections.delete(terminalRuntimeId);
      },
    });
  }

  getMobileState(terminalRuntimeId: TerminalRuntimeId): MobileTerminalState | null {
    const mobileConnection = this.connections.get(terminalRuntimeId);
    if (mobileConnection) {
      return { kind: "controlled", size: mobileConnection.getSize() };
    }
    const pairing = this.pairings.get(terminalRuntimeId);
    return pairing ? { kind: "pairing", url: pairing.url } : null;
  }

  async startPairing(
    terminalRuntimeId: TerminalRuntimeId,
  ): Promise<Result<void, { kind: "not-running" } | { kind: "no-network" }>> {
    const address = findLanAddress();
    if (address === null) {
      return { ok: false, error: { kind: "no-network" } };
    }
    const mobileServer = await this.ensureServer(address);
    if (!this.services.terminalRuntimes.getInfos().has(terminalRuntimeId)) {
      return { ok: false, error: { kind: "not-running" } };
    }
    if (!this.connections.has(terminalRuntimeId)) {
      const pairingKey = randomBytes(16).toString("base64url");
      this.pairings.set(terminalRuntimeId, {
        pairingKey,
        url: `${mobileServer.getOrigin()}/#${pairingKey}`,
      });
      this.events.onStateChanged(terminalRuntimeId);
    }
    return { ok: true, data: undefined };
  }

  cancelPairing(terminalRuntimeId: TerminalRuntimeId): void {
    if (this.pairings.delete(terminalRuntimeId)) {
      this.events.onStateChanged(terminalRuntimeId);
    }
  }

  async takeBackTerminal(terminalRuntimeId: TerminalRuntimeId): Promise<void> {
    const mobileConnection = this.connections.get(terminalRuntimeId);
    if (!mobileConnection) {
      return;
    }
    this.connections.delete(terminalRuntimeId);
    mobileConnection.end();
    await this.services.terminalRuntimes.restorePtySize(terminalRuntimeId);
    this.events.onStateChanged(terminalRuntimeId);
  }

  async stopForShutdown(): Promise<void> {
    this.endAll();
    const running = this.running;
    this.running = null;
    await (await running?.starting)?.stop();
  }

  private endAll(): void {
    for (const terminalRuntimeId of this.pairings.keys()) {
      this.cancelPairing(terminalRuntimeId);
    }
    for (const terminalRuntimeId of this.connections.keys()) {
      this.takeBackTerminal(terminalRuntimeId).catch((error: unknown) => this.recordError(error));
    }
  }

  private async ensureServer(address: string): Promise<MobileServer> {
    if (this.running?.address !== address) {
      const previous = this.running;
      this.endAll();
      this.running = { address, starting: this.replaceServer(address, previous?.starting) };
    }
    const running = this.running;
    try {
      return await running.starting;
    } catch (error) {
      if (this.running === running) {
        this.running = null;
      }
      throw error;
    }
  }

  private async replaceServer(
    address: string,
    previous: Promise<MobileServer> | undefined,
  ): Promise<MobileServer> {
    const [certificate, pageFiles] = await Promise.all([
      loadCertificate(this.directories.certificate, address),
      loadPageFiles(this.directories.page),
      previous?.then((mobileServer) => mobileServer.stop()),
    ]);
    const mobileServer = new MobileServer(certificate, pageFiles, {
      pairMobile: (request) => this.pairMobile(request),
      findConnection: (connectionId) => this.findConnection(connectionId),
      openOutput: (mobileConnection, size, mobileOutputStream) =>
        this.openOutput(mobileConnection, size, mobileOutputStream),
      acceptInput: (mobileConnection, request) => this.acceptInput(mobileConnection, request),
      recordError: (error) => this.recordError(error),
    });
    await mobileServer.listen(address);
    return mobileServer;
  }

  private pairMobile({ pairingKey, size }: MobilePairRequest): MobileConnection | null {
    for (const [terminalRuntimeId, pairing] of this.pairings) {
      if (isSameSecret(pairingKey, pairing.pairingKey)) {
        this.pairings.delete(terminalRuntimeId);
        const mobileConnection = new MobileConnection(terminalRuntimeId, size);
        this.connections.set(terminalRuntimeId, mobileConnection);
        this.services.terminalRuntimes.overridePtySize(terminalRuntimeId, size);
        this.events.onStateChanged(terminalRuntimeId);
        return mobileConnection;
      }
    }
    return null;
  }

  private findConnection(connectionId: string): MobileConnection | null {
    return (
      [...this.connections.values()].find(
        (mobileConnection) => mobileConnection.getId() === connectionId,
      ) ?? null
    );
  }

  private async openOutput(
    mobileConnection: MobileConnection,
    size: TerminalSize,
    mobileOutputStream: MobileOutputStream,
  ): Promise<void> {
    const terminalRuntimeId = mobileConnection.getTerminalRuntimeId();
    const previousSize = mobileConnection.getSize();
    if (previousSize.cols !== size.cols || previousSize.rows !== size.rows) {
      mobileConnection.setSize(size);
      this.services.terminalRuntimes.overridePtySize(terminalRuntimeId, size);
      this.events.onStateChanged(terminalRuntimeId);
    }
    mobileConnection.replaceOutputStream(mobileOutputStream);
    mobileOutputStream.sendScreen(
      await this.services.terminalRuntimes.captureScreen(terminalRuntimeId),
    );
  }

  private acceptInput(
    mobileConnection: MobileConnection,
    { sentAt, input }: MobileInputRequest,
  ): boolean {
    if (Date.now() - sentAt > MAX_INPUT_AGE_MS) {
      return false;
    }
    mobileConnection
      .runInput(() => this.writeInput(mobileConnection.getTerminalRuntimeId(), input))
      .catch((error: unknown) => this.recordError(error));
    return true;
  }

  private async writeInput(
    terminalRuntimeId: TerminalRuntimeId,
    input: MobileInput,
  ): Promise<void> {
    const { terminalRuntimes } = this.services;
    const writeKeys = (keys: string): void => {
      terminalRuntimes.writePty(terminalRuntimeId, Buffer.from(keys));
    };
    if (input.kind === "escape") {
      writeKeys(ESCAPE);
      return;
    }
    const trimmedText = input.text.trim();
    if (trimmedText === "") {
      writeKeys(ENTER);
    } else if (SINGLE_DIGIT.test(trimmedText)) {
      writeKeys(trimmedText.normalize("NFKC"));
    } else {
      await terminalRuntimes.submitInput(terminalRuntimeId, input.text);
    }
  }

  private recordError(error: unknown): void {
    this.services.errors.recordAppError(this.services.errors.formatAppError(error));
  }
}
