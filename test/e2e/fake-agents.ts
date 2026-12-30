import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

// 本物の agent CLI の代わりに PATH の先頭へ置く、codex と claude の偽物。Yuru が session ID を
// 見つけられるように、それぞれの CLI と同じ場所・形で session の記録を書く。
//
// 端末の入力 1 行を命令として受ける:
//   say <text>                  最新メッセージとして <text> を記録し、作業中 → 待機に戻る
//   git <args>                  git を直接動かす (worktree を作るなど)
//   child <provider> <prompt>   yuru CLI で子 session を始める
//   yuru <base64>               JSON 配列の引数で yuru CLI を動かす
//   print <base64>              デコードした文字列を出力する (入力の echo と同じ文字列にしない)
//   print-later <ms> <base64>  <ms> ミリ秒後に、デコードした文字列を出力する
//   record                      以降の入力を命令として受けず、届いたまま fake-agent-log.jsonl に残す。
//                               端末の幅が変わるたびに WIDTH_<桁数> を出力する
//   full-screen <n>             本物の CLI のように全画面を自分で描く。R1_〜R<n>_ のうち入る分を上から、
//                               INPUT を下端に置き、余った行は空ける
//   transcript <n>              本物の Claude（tui: default）のように、R1_〜R<n>_ の行を端末の幅で書き込む。
//                               大きさが変わると、画面に入る分だけを今の幅で描き直し、履歴は消さない
//   exit                        終わる
// 起動と再開は、HOME の fake-agent-log.jsonl に 1 行ずつ残す。
const FAKE_AGENT_SOURCE = String.raw`
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");

const home = os.homedir();
const args = process.argv.slice(2);
const cwd = process.cwd();

// 端末の外からの呼び出しは session にしない。利用枠の問い合わせには、ログインしていない CLI
// として答える。codex は app-server (stdio の JSON-RPC)、claude は stream-json の control request
// と auth status で聞かれる。
function answerJsonLines(respond) {
  let buffered = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffered += chunk;
    let newline;
    while ((newline = buffered.indexOf("\n")) !== -1) {
      const reply = respond(JSON.parse(buffered.slice(0, newline)));
      buffered = buffered.slice(newline + 1);
      if (reply !== null) {
        process.stdout.write(JSON.stringify(reply) + "\n");
      }
    }
  });
  process.stdin.on("end", () => process.exit(0));
}

if (!process.stdin.isTTY) {
  if (PROVIDER === "codex" && args[0] === "app-server") {
    const results = { initialize: {}, "account/read": { account: null } };
    answerJsonLines((message) =>
      message.id === undefined ? null : { id: message.id, result: results[message.method] ?? null },
    );
  } else if (PROVIDER === "claude" && args.includes("--print")) {
    answerJsonLines((message) =>
      message.type !== "control_request"
        ? null
        : {
            type: "control_response",
            response: {
              subtype: "success",
              request_id: message.request_id,
              response: { rate_limits_available: false, rate_limits: null },
            },
          },
    );
  } else if (PROVIDER === "claude" && args[0] === "auth") {
    process.stdout.write(JSON.stringify({ loggedIn: false }) + "\n");
    process.exit(1);
  } else {
    process.exit(0);
  }
} else {
  runSession();
}

function runSession() {
function log(entry) {
  fs.appendFileSync(
    path.join(home, "fake-agent-log.jsonl"),
    JSON.stringify({
      provider: PROVIDER,
      pid: process.pid,
      cwd,
      topicId: process.env.YURU_TOPIC_ID ?? null,
      args,
      ...entry,
    }) + "\n",
  );
}

// Codex の session ID は UUID v7 で、記録の日付ディレクトリを ID の時刻から引く。
function createSessionId() {
  const hex = Date.now().toString(16).padStart(12, "0");
  const random = crypto.randomUUID().replace(/-/g, "").slice(12);
  const id = hex + "7" + random.slice(1);
  return [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20, 32)].join("-");
}

function codexSessionFile(id) {
  const date = new Date(Number.parseInt(id.replace(/-/g, "").slice(0, 12), 16));
  const pad = (value) => String(value).padStart(2, "0");
  return path.join(
    home, ".codex", "sessions", String(date.getFullYear()), pad(date.getMonth() + 1), pad(date.getDate()),
    "rollout-" + id + ".jsonl",
  );
}

function claudeSessionFile(project, id) {
  return path.join(home, ".claude", "projects", project.replace(/[/.]/g, "-"), id + ".jsonl");
}

function setTitle(title) {
  process.stdout.write("\x1b]0;" + title + "\x07");
}

let sessionId;
let sessionFile;
const resumeIndex = PROVIDER === "codex" ? (args[0] === "resume" ? 2 : -1) : args.indexOf("--resume") + 1;
if (resumeIndex > 0) {
  sessionId = args[resumeIndex];
  sessionFile = PROVIDER === "codex" ? codexSessionFile(sessionId) : claudeSessionFile(cwd, sessionId);
  log({ kind: "resume", sessionId });
  process.stdout.write("FAKE_" + PROVIDER.toUpperCase() + " resumed " + sessionId + "\r\n");
} else {
  sessionId = createSessionId();
  const timestamp = new Date().toISOString();
  if (PROVIDER === "codex") {
    sessionFile = codexSessionFile(sessionId);
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    fs.writeFileSync(
      sessionFile,
      JSON.stringify({ type: "session_meta", timestamp, payload: { id: sessionId, cwd, timestamp } }) + "\n",
    );
  } else {
    sessionFile = claudeSessionFile(cwd, sessionId);
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    fs.writeFileSync(sessionFile, JSON.stringify({ sessionId, cwd, type: "system", timestamp }) + "\n");
    fs.appendFileSync(
      path.join(home, ".claude", "history.jsonl"),
      JSON.stringify({ sessionId, project: cwd, display: "", timestamp: Date.now() }) + "\n",
    );
    fs.mkdirSync(path.join(home, ".claude", "sessions"), { recursive: true });
    fs.writeFileSync(path.join(home, ".claude", "sessions", process.pid + ".json"), JSON.stringify({ sessionId }));
  }
  log({ kind: "start", sessionId });
  process.stdout.write("FAKE_" + PROVIDER.toUpperCase() + " started " + sessionId + "\r\n");
}
setTitle("Ready");

function appendMessage(text) {
  const timestamp = new Date().toISOString();
  const line =
    PROVIDER === "codex"
      ? { type: "response_item", timestamp, payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] } }
      : { type: "assistant", timestamp, sessionId, message: { role: "assistant", content: text } };
  fs.appendFileSync(sessionFile, JSON.stringify(line) + "\n");
}

function runYuru(cliArgs) {
  const result = spawnSync(process.execPath, [process.env.YURU_CLI, ...cliArgs], { encoding: "utf8" });
  process.stdout.write((result.stdout + result.stderr).replace(/\n/g, "\r\n"));
}

let recording = false;
process.stdout.on("resize", () => {
  if (recording) {
    process.stdout.write("WIDTH_" + process.stdout.columns + "\r\n");
  }
});

function showFullScreen(count) {
  const draw = () => {
    const bodyRows = process.stdout.rows - 1;
    const first = Math.max(count - bodyRows, 0) + 1;
    const body = Array.from({ length: bodyRows }, (_, row) =>
      first + row <= count ? "R" + (first + row) + "_" : "",
    );
    process.stdout.write(
      [...body, "INPUT"].map((line, row) => "\x1b[" + (row + 1) + ";1H\x1b[2K" + line).join(""),
    );
  };
  process.stdout.on("resize", draw);
  process.stdout.write("\x1b[?1049h\x1b[?1000h\x1b[?1006h");
  draw();
}

function showTranscript(count) {
  const readLines = () =>
    Array.from({ length: count }, (_, index) => ("R" + (index + 1) + "_").padEnd(process.stdout.columns - 1, "-"));
  const draw = (lines) => process.stdout.write(lines.join("\r\n") + "\r\n> \r\nFOOTER\x1b[A");
  process.stdout.on("resize", () => {
    process.stdout.write("\x1b[H\x1b[J");
    draw(readLines().slice(-Math.max(process.stdout.rows - 2, 1)));
  });
  draw(readLines());
}

let pending = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  if (recording) {
    log({ kind: "input", data: chunk });
    return;
  }
  pending += chunk;
  let newline;
  while ((newline = pending.search(/[\r\n]/)) !== -1) {
    const line = pending.slice(0, newline).trim();
    pending = pending.slice(newline + 1);
    if (!line) {
      continue;
    }
    const [command, ...rest] = line.split(" ");
    if (command === "say") {
      setTitle("Working");
      appendMessage(rest.join(" "));
      setTimeout(() => setTitle("Ready"), 1500);
    } else if (command === "git") {
      const result = spawnSync("git", rest, { cwd, encoding: "utf8" });
      process.stdout.write((result.stdout + result.stderr).replace(/\n/g, "\r\n"));
    } else if (command === "child") {
      runYuru(["session", "create", "--provider", rest[0], "--prompt", rest.slice(1).join(" ")]);
    } else if (command === "yuru") {
      runYuru(JSON.parse(Buffer.from(rest[0], "base64").toString("utf8")));
    } else if (command === "print") {
      process.stdout.write(Buffer.from(rest[0], "base64").toString("utf8") + "\r\n");
    } else if (command === "print-later") {
      setTimeout(() => {
        process.stdout.write(Buffer.from(rest[1], "base64").toString("utf8") + "\r\n");
      }, Number(rest[0]));
    } else if (command === "record") {
      recording = true;
      process.stdin.setRawMode(true);
      process.stdout.write("RECORDING\r\n");
    } else if (command === "full-screen") {
      showFullScreen(Number(rest[0]));
    } else if (command === "transcript") {
      showTranscript(Number(rest[0]));
    } else if (command === "exit") {
      process.exit(0);
    }
  }
});
setInterval(() => {}, 1000);
}
`;

export type FakeProvider = "codex" | "claude";

// 偽物の CLI を置いたディレクトリ。launchWindow の env で PATH の先頭に足す。
export async function createFakeAgentBin(home: string): Promise<string> {
  const binDir = path.join(home, "fake-bin");
  await mkdir(binDir, { recursive: true });
  for (const provider of ["codex", "claude"] satisfies FakeProvider[]) {
    const executablePath = path.join(binDir, provider);
    await writeFile(
      executablePath,
      `#!/usr/bin/env node\nconst PROVIDER = ${JSON.stringify(provider)};\n${FAKE_AGENT_SOURCE}`,
    );
    await chmod(executablePath, 0o755);
  }
  return binDir;
}

export function fakeAgentEnv(binDir: string): NodeJS.ProcessEnv {
  return { PATH: `${binDir}:${process.env.PATH ?? ""}` };
}

export interface FakeAgentLaunch {
  provider: FakeProvider;
  pid: number;
  kind: "start" | "resume";
  sessionId: string;
  cwd: string;
  topicId: string | null;
  args: string[];
}

interface FakeAgentInput {
  kind: "input";
  pid: number;
  data: string;
}

async function readFakeAgentLog(home: string): Promise<Array<FakeAgentLaunch | FakeAgentInput>> {
  const logPath = path.join(home, "fake-agent-log.jsonl");
  if (!existsSync(logPath)) {
    return [];
  }
  return (await readFile(logPath, "utf8"))
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as FakeAgentLaunch | FakeAgentInput);
}

export async function readFakeAgentLaunches(home: string): Promise<FakeAgentLaunch[]> {
  return (await readFakeAgentLog(home)).filter((entry) => entry.kind !== "input");
}

// record 中の agent に届いた入力を、つなげて返す。
export async function readFakeAgentInput(home: string, pid: number): Promise<string> {
  return (await readFakeAgentLog(home))
    .flatMap((entry) => (entry.kind === "input" && entry.pid === pid ? [entry.data] : []))
    .join("");
}

// fake の agent に、text をそのまま出力させる命令。
export function fakePrintCommand(text: string): string {
  return `print ${Buffer.from(text, "utf8").toString("base64")}`;
}

// fake の agent に、delayMs ミリ秒後に text を出力させる命令。
export function fakePrintLaterCommand(text: string, delayMs: number): string {
  return `print-later ${delayMs} ${Buffer.from(text, "utf8").toString("base64")}`;
}

// fake の agent に、任意の引数で yuru CLI を実行させる命令。
export function fakeYuruCommand(args: readonly string[]): string {
  return `yuru ${Buffer.from(JSON.stringify(args), "utf8").toString("base64")}`;
}
