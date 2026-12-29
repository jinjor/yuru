import "./mobile.css";
import type { MobileInput } from "../shared/mobile-terminals";
import { Connection, pair } from "./connection";
import { TerminalView } from "./terminalView";

const IME_KEY_CODE = 229;
const CONNECTION_PATH = /^\/terminals\/([0-9a-f]+)\/$/;

const app = getElement("app", HTMLElement);
const status = getElement("status", HTMLElement);
const viewport = getElement("terminal", HTMLElement);
const composer = getElement("composer", HTMLFormElement);
const input = getElement("input", HTMLInputElement);
const escapeButton = getElement("escape", HTMLButtonElement);

let connection: Connection | null = null;
let connected = false;
let sending = false;
let unconfirmed = false;

const terminalView = new TerminalView(viewport, (data) => {
  if (connected) {
    void connection?.send({ kind: "scroll", data });
  }
});

function getElement<T extends HTMLElement>(id: string, type: abstract new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof type)) {
    throw new Error(`Missing element: ${id}`);
  }
  return element;
}

function showStatus(text: string, tone: "normal" | "warning"): void {
  status.textContent = text;
  status.dataset.tone = tone;
}

function showConnected(): void {
  if (unconfirmed) {
    showStatus("Couldn't confirm it was sent. Check the terminal before retrying.", "warning");
  } else {
    showStatus("Connected", "normal");
  }
}

function setConnected(value: boolean): void {
  connected = value;
  escapeButton.disabled = !value;
}

function fitTerminal(): { cols: number; rows: number } {
  const height =
    document.documentElement.clientHeight - status.offsetHeight - composer.offsetHeight;
  return terminalView.fit(height);
}

function followVisualViewport(): void {
  const visualViewport = window.visualViewport;
  if (!visualViewport) {
    return;
  }
  app.style.height = `${visualViewport.height}px`;
  app.style.transform = `translateY(${visualViewport.offsetTop}px)`;
  terminalView.revealContent();
}

async function send(message: MobileInput): Promise<boolean> {
  if (!connection || !connected) {
    showStatus("Not sent. Waiting for the connection.", "warning");
    return false;
  }
  const result = await connection.send(message);
  unconfirmed = result === "unconfirmed";
  if (connected && result === "not-sent") {
    showStatus("Not sent. Try again.", "warning");
  } else if (connected) {
    showConnected();
  }
  return result === "sent";
}

async function submit(): Promise<void> {
  if (sending) {
    return;
  }
  sending = true;
  const text = input.value;
  try {
    if ((await send({ kind: "text", text })) && input.value === text) {
      input.value = "";
    }
  } finally {
    sending = false;
  }
}

async function connect(): Promise<void> {
  const pairingKey = location.hash.slice(1);
  const size = fitTerminal();
  let connectionId = CONNECTION_PATH.exec(location.pathname)?.[1] ?? null;
  if (pairingKey !== "") {
    connectionId = await pair({ pairingKey, size });
    history.replaceState(null, "", connectionId === null ? "/" : `/terminals/${connectionId}/`);
  }
  if (connectionId === null) {
    showStatus("This QR code can't be used. Open a new one in Yuru.", "warning");
    return;
  }
  connection = new Connection(connectionId, size, {
    onConnected(screen) {
      setConnected(true);
      showConnected();
      terminalView.showScreen(screen);
    },
    onOutput(data) {
      terminalView.write(data);
    },
    onDisconnected() {
      setConnected(false);
      showStatus("Reconnecting…", "warning");
    },
    onFinished(reason) {
      setConnected(false);
      input.disabled = true;
      showStatus(
        reason === "ended"
          ? "Disconnected. Open a new QR code in Yuru to reconnect."
          : "This terminal is open in another tab.",
        "warning",
      );
    },
  });
  await connection.run();
}

composer.addEventListener("submit", (event) => {
  event.preventDefault();
  void submit();
});
input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.isComposing || event.keyCode === IME_KEY_CODE)) {
    event.preventDefault();
  }
});
escapeButton.addEventListener("pointerdown", (event) => event.preventDefault());
escapeButton.addEventListener("click", () => void send({ kind: "escape" }));
window.visualViewport?.addEventListener("resize", followVisualViewport);
window.visualViewport?.addEventListener("scroll", followVisualViewport);

let fittedWidth = window.innerWidth;
window.addEventListener("resize", () => {
  if (window.innerWidth !== fittedWidth) {
    fittedWidth = window.innerWidth;
    connection?.resize(fitTerminal());
  }
});

setConnected(false);
connect().catch((error: unknown) => {
  showStatus("Can't reach Yuru. Reload this page to try again.", "warning");
  throw error;
});
