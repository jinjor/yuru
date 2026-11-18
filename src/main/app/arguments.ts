import type { Validator } from "typebox/compile";

// 契約のスキーマに合わない引数。renderer の不具合でしか起こらないので、想定外の失敗として扱う。
export function invalidArguments(name: string, validator: Validator, args: unknown): Error {
  const [first] = validator.Errors(args);
  return new Error(
    `Invalid arguments for ${name}: ${first ? `${first.instancePath} ${first.message}` : "unknown"}`,
  );
}
