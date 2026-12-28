export type ErrorExit = 1 | 2 | 3 | 4 | 5;

export class CliError extends Error {
  readonly code: string;
  readonly exitCode: ErrorExit;
  readonly recovery: string | null;

  constructor(code: string, message: string, exitCode: ErrorExit, recovery: string | null = null) {
    super(message);
    this.name = "CliError";
    this.code = code;
    this.exitCode = exitCode;
    this.recovery = recovery;
  }
}

export function usage(message: string, recovery: string | null = null): CliError {
  return new CliError("usage", message, 1, recovery);
}

export function guard(code: string, message: string, recovery: string | null = null): CliError {
  return new CliError(code, message, 3, recovery);
}

export function integrity(code: string, message: string, recovery: string | null = null): CliError {
  return new CliError(code, message, 5, recovery);
}
