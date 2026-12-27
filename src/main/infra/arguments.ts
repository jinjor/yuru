import type { Validator } from "typebox/compile";

export function invalidArguments(name: string, validator: Validator, args: unknown): Error {
  const [first] = validator.Errors(args);
  return new Error(
    `Invalid arguments for ${name}: ${first ? `${first.instancePath} ${first.message}` : "unknown"}`,
  );
}
