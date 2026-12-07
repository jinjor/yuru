import os from "os";
import { spawnChildProcess } from "./exec.js";

const RESOLVE_TIMEOUT_MS = 10_000;
// 解決スクリプトが最後まで走ったことを示す目印。1 つも見つからなかった正常な場合と、
// シェルが起動できずに何も出力しなかった場合を、出力の空さだけでは区別できないため。
const SENTINEL = "yuru-resolved";

// ログインシェルで見つけたコマンド。
export interface ResolvedCommand {
  // コマンドの絶対パス。
  path: string;
  // ログインシェルの PATH。実行ファイルが絶対パスでも、shebang のインタプリタは
  // PATH から探される (`#!/usr/bin/env node` など)。これを渡さないと、Finder から
  // 起動したアプリの最小の PATH を継承して起動に失敗する。
  pathEnv: string;
}

export interface ResolvedCommands {
  // 見つかったコマンド。シェルが途中で失敗したときは、それまでに見つかった分だけ。
  found: Map<string, ResolvedCommand>;
  // シェルが最後まで答えなかった理由。null なら、found に無いコマンドは入っていない。
  error: Error | null;
}

// 見つけたコマンドを起動するときの環境変数。ログインシェルの PATH に差し替える。
export function createCommandEnv(command: ResolvedCommand): NodeJS.ProcessEnv {
  return { ...process.env, PATH: command.pathEnv };
}

// コマンドがどこにあるかは、ユーザーのログインシェルの PATH で決まる。アプリ自身の PATH で
// 探すと答えが違う (Finder から起動したアプリの PATH は最小限で、実際のコマンドは
// ~/.local/bin や nvm 配下や Homebrew 配下にある)。
//
// ログインシェルの起動は 1 回 0.5 秒ほどかかるので、コマンドごとに聞かず 1 プロセスで
// まとめて探す。
export async function resolveCommandPaths(commands: readonly string[]): Promise<ResolvedCommands> {
  const run = await runLoginShell(buildResolveScript(commands));
  // 途中で止まったシェルの最後の行は書きかけかもしれないので、改行で終わった行だけを読む。
  const lines = run.output
    .split("\n")
    .slice(0, -1)
    .map((line) => line.trimEnd());
  const pathEnv = lines
    .map((line) => line.split("\t"))
    .find((fields) => fields[0] === "env" && fields[1] === "PATH")?.[2];

  const found = new Map<string, ResolvedCommand>();
  if (pathEnv !== undefined) {
    for (const line of lines) {
      const [kind, name, value] = line.split("\t");
      // command -v は alias や shell 関数にも当たり、その場合はパスではなく定義を返す。
      // パスを直接起動するので、絶対パスで返ったものだけを「見つかった」とする。
      if (kind === "cmd" && commands.includes(name) && value?.startsWith("/")) {
        found.set(name, { path: value, pathEnv });
      }
    }
  }
  return { found, error: run.error ?? findIncompleteOutputError(lines, pathEnv) };
}

function findIncompleteOutputError(
  lines: readonly string[],
  pathEnv: string | undefined,
): Error | null {
  if (!lines.includes(SENTINEL)) {
    return new Error("login shell exited before resolving commands");
  }
  if (pathEnv === undefined) {
    return new Error("login shell did not report PATH");
  }
  return null;
}

function buildResolveScript(commands: readonly string[]): string {
  const list = commands.map((command) => `'${command.replace(/'/g, "'\\''")}'`).join(" ");
  return [
    `printf 'env\\tPATH\\t%s\\n' "$PATH"`,
    `for c in ${list}; do p=$(command -v "$c") && printf 'cmd\\t%s\\t%s\\n' "$c" "$p"; done`,
    `printf '${SENTINEL}\\n'`,
  ].join("; ");
}

interface LoginShellRun {
  output: string;
  // シェルを起動できなかった、または時間内に終わらなかった理由。
  error: Error | null;
}

function runLoginShell(script: string): Promise<LoginShellRun> {
  const shell = process.env.SHELL || os.userInfo().shell || "sh";
  return new Promise((resolve) => {
    // ログインシェルにするのは、ユーザーの PATH 設定が rc / profile にあるため。
    const child = spawnChildProcess(shell, ["-i", "-l", "-c", script], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    // 最初に決まった結果だけが使われる。時間切れで止めた後の close などは捨てられる。
    const finish = (error: Error | null): void => {
      clearTimeout(timer);
      resolve({ output: Buffer.concat(chunks).toString("utf-8"), error });
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error(`${shell} did not respond within ${RESOLVE_TIMEOUT_MS}ms`));
    }, RESOLVE_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    child.on("error", (error) => {
      finish(error);
    });
    // command -v が 1 つも当たらないとシェル自体も非 0 で終わるため、終了コードは
    // 見ない。スクリプトが最後まで走ったかどうかは目印の行で判定する。
    child.on("close", () => {
      finish(null);
    });
  });
}
