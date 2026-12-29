/**
 * Purpose: Run one `docker` command for the MySQL or MariaDB target in an interruptible,
 * owned process with a finite budget per purpose. A signalled, failed-to-spawn,
 * timed-out or overflowing client is a transport failure, never a negative answer. A
 * client still running when its budget ends is the one transport failure with a known
 * cause, so it has its own error class.
 */
import {
  getOperationCancellationSignal,
  throwIfOperationCancelled,
} from "../../shared/cancellation.mjs";
import { withOwnedProcessDeadline } from "../../shared/owned_process_deadline.mjs";
import { runOwnedProcess } from "../../shared/owned_process.mjs";
import type { OwnedProcessResult } from "../../shared/owned_process.mjs";
import { createCleanProcessEnvironment } from "../../shared/process_environment.mjs";
import { runtimeDockerEnvironment } from "../../runtime/engines/local_docker_context.mjs";
import { captureRuntimeStartupOwnership } from "../../runtime/lifecycle/runtime_startup_ownership.mjs";

export const MYSQL_COMMAND_BUDGETS = Object.freeze({
  metadata: 10_000,
  sql: 120_000,
  migration: 120_000,
  startup: 180_000,
  cleanup: 45_000,
  restore: 900_000,
});
export type MysqlCommandPurpose = keyof typeof MYSQL_COMMAND_BUDGETS;

export class MysqlTransportError extends AggregateError {
  constructor() {
    super(
      [],
      "The local database command transport failed or was interrupted. Runtime state is unconfirmed; preserve its resources and recovery files before retrying. Provider output and command arguments are withheld.",
    );
    this.name = "MysqlTransportError";
  }
}

/**
 * The client was still running when its budget ended, and was stopped. The server may
 * still finish what it was sent, so this is no more a negative answer than any other
 * transport failure, and it reads the same unless a caller names what ran out of time.
 */
export class MysqlCommandBudgetError extends MysqlTransportError {
  readonly purpose: MysqlCommandPurpose;
  readonly budgetMilliseconds: number;
  constructor(purpose: MysqlCommandPurpose, budgetMilliseconds: number) {
    super();
    this.name = "MysqlCommandBudgetError";
    this.purpose = purpose;
    this.budgetMilliseconds = budgetMilliseconds;
  }
}

export interface MysqlCommandOptions {
  readonly cwd: string;
  readonly capture?: boolean;
  /** SQL for the client's stdin; a stream keeps a whole restore in one session. */
  readonly input?: string | AsyncIterable<string>;
  readonly allowFailure?: boolean;
  readonly purpose?: MysqlCommandPurpose;
  readonly timeoutMilliseconds?: number;
  readonly signal?: AbortSignal;
  /**
   * A database client's password for the `docker` client's own environment, which
   * `docker exec --env MYSQL_PWD` forwards into the container, so the password is
   * never a process argument.
   */
  readonly environment?: Readonly<{ MYSQL_PWD: string }>;
  readonly runProcessImplementation?: typeof runOwnedProcess;
}

export type MysqlCommandRunner = (
  command: "docker",
  args: readonly string[],
  options?: Omit<MysqlCommandOptions, "cwd">,
) => Promise<OwnedProcessResult>;

export const runMysqlCommand = async (
  command: "docker",
  args: readonly string[],
  {
    cwd,
    input,
    allowFailure = false,
    purpose = "metadata",
    timeoutMilliseconds = MYSQL_COMMAND_BUDGETS[purpose],
    signal = getOperationCancellationSignal(),
    environment,
    runProcessImplementation = runOwnedProcess,
  }: MysqlCommandOptions,
): Promise<OwnedProcessResult> => {
  if (
    !Number.isSafeInteger(timeoutMilliseconds) ||
    timeoutMilliseconds <= 0 ||
    timeoutMilliseconds > MYSQL_COMMAND_BUDGETS[purpose] ||
    (environment !== undefined &&
      (Object.keys(environment).join() !== "MYSQL_PWD" ||
        typeof environment.MYSQL_PWD !== "string" ||
        !/^[A-Za-z0-9]{1,128}$/u.test(environment.MYSQL_PWD)))
  )
    throw new MysqlTransportError();
  throwIfOperationCancelled();
  if (
    ["run", "start"].includes(args[0] ?? "") ||
    (args[0] === "container" && ["rm", "start"].includes(args[1] ?? ""))
  )
    captureRuntimeStartupOwnership();
  let budgetEnded = false;
  try {
    return await withOwnedProcessDeadline(
      {
        timeoutMilliseconds,
        ...(signal ? { signal } : {}),
        onExpired: () => {
          budgetEnded = true;
        },
      },
      async (activeSignal) => {
        let result: OwnedProcessResult;
        try {
          result = await runProcessImplementation({
            command,
            args,
            cwd,
            // The engine binding comes last: nothing may redirect the client.
            env: createCleanProcessEnvironment({
              overrides: { ...environment, ...runtimeDockerEnvironment() },
            }),
            ...(input === undefined ? {} : { input }),
            stdin: "ignore",
            signal: activeSignal,
            cancellationGraceMs: 1_000,
            closeTimeoutMilliseconds: 1_000,
            maxOutputBytes:
              purpose === "metadata" ? 1024 * 1024 : 16 * 1024 * 1024,
          });
        } catch {
          throw new MysqlTransportError();
        }
        if (
          activeSignal.aborted ||
          result.error ||
          result.signal ||
          !Number.isInteger(result.status)
        )
          throw new MysqlTransportError();
        if (!allowFailure && result.status !== 0)
          throw new MysqlTransportError();
        return result;
      },
    );
  } catch (error) {
    if (error instanceof AggregateError && budgetEnded)
      throw new MysqlCommandBudgetError(purpose, timeoutMilliseconds);
    if (
      error instanceof AggregateError &&
      !(error instanceof MysqlTransportError)
    )
      throw new MysqlTransportError();
    throw error;
  }
};
