import { isolatedWorkerLabel } from "../../../runtime/migrations/native/isolated_worker_label.mjs";
import {
  markKnexFailure,
  withKnexFailureBoundary,
  type KnexFailureStage,
} from "../../../runtime/migrations/native/knex/knex_failure_diagnostic.mjs";
import { performance } from "node:perf_hooks";
import { inspectKnexWorkerEngine } from "./knex_worker_engine.mjs";
/**
 * Copy exact reviewed inputs/SDK; execute only in the strictly inspected worker.
 * Knex and TypeORM share this path; the tool profile and worker spec say what differs.
 */
import { mkdir, mkdtemp, writeFile, rm, symlink } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  isolatedToolProfile,
  type IsolatedMigrationEntry,
  type IsolatedProvider,
} from "../../../runtime/migrations/native/isolated_migration_tools.mjs";
import {
  parseNativeMigrationBinding,
  type NativeMigrationBinding,
} from "../../../runtime/migrations/native/native_migration_contract.mjs";
import type {
  AnyIsolatedMigrationTool,
  IsolatedMigrationTool,
  MysqlMigrationTool,
} from "../../../project/configuration/configuration_migration_tool.mjs";
import type { MysqlEngineId } from "../../mysql/mysql_server.mjs";
import {
  isolatedWorkerSpec,
  type IsolatedWorkerSpec,
} from "../isolated_worker_tools.mjs";
import {
  getOperationCancellationSignal,
  throwIfOperationCancelled,
} from "../../../shared/cancellation.mjs";
import { assertKnexWorkerPrograms } from "./knex_worker_programs.mjs";
import {
  runKnexWorker,
  type IsolatedWorkerWire,
} from "./knex_worker_process.mjs";
import {
  endKnexMysqlAccountSession,
  withKnexMysqlRestrictedAccount,
} from "./knex_mysql_account.mjs";
import { KNEX_MYSQL_DATABASE_NAME } from "./knex_mysql_account_receipt.mjs";
import { renderKnexWorkerFailureObservation } from "./knex_worker_observation.mjs";
import {
  withKnexRestrictedRole,
  currentKnexSqlSignal,
  currentKnexSqlRemainingMs,
} from "./knex_restricted_role.mjs";
const fail = (stage: KnexFailureStage) =>
  markKnexFailure(
    new Error(
      `Reviewed ${isolatedWorkerLabel()} source, toolchain, baseline, target or isolation binding changed; native code was refused or success could not be established.`,
    ),
    { phase: "preparation", stage, reason: "guard-refused" },
  );
interface WorkerCredentials {
  readonly user: string;
  readonly password: string;
  readonly database: string;
}
/** What a deploy needs from the one database it migrates. */
interface DeployDatabase {
  readonly wire: IsolatedWorkerWire;
  readonly database: string;
  /** The loopback port the sandbox publishes. */
  readonly port: number;
  /** Hold the restricted worker account for the work, and close it afterwards. */
  withWorkerAccount<T>(
    work: (credentials: WorkerCredentials) => Promise<T>,
  ): Promise<T>;
  /**
   * Whether a session the worker opened is gone. MySQL and MariaDB keep a session
   * whose statement is still running, so there it is ended first.
   */
  sessionIsGone(id: number, user: string): boolean | Promise<boolean>;
}
interface DeployOptions {
  projectRoot: string;
  directory: string;
  runtimeWorkdir: string;
  projectId: string;
  entries: readonly IsolatedMigrationEntry[];
  binding: NativeMigrationBinding;
  assertOwnedTarget: () => string;
  assertExpectedBaseline: () => Promise<void>;
}
const deployIsolated = async ({
  projectRoot,
  tool,
  provider,
  directory,
  runtimeWorkdir,
  projectId,
  entries,
  binding,
  connect,
  assertOwnedTarget,
  assertExpectedBaseline,
}: DeployOptions & {
  tool: AnyIsolatedMigrationTool;
  provider: IsolatedProvider;
  /** The database's connection details and account, or null when they are unusable. */
  connect: () => DeployDatabase | null;
}) => {
  let failureStage: KnexFailureStage = "admission";
  const profile = isolatedToolProfile(tool.kind, provider);
  return withKnexFailureBoundary(
    () => ({
      phase: "preparation",
      stage: failureStage,
      reason: "unclassified",
    }),
    async () => {
      throwIfOperationCancelled();
      failureStage = "input-binding";
      const bound = parseNativeMigrationBinding(binding);
      if (
        (bound.kind !== "knex" && bound.kind !== "typeorm") ||
        bound.kind !== tool.kind ||
        bound.provider !== profile.provider ||
        bound.isolationPolicySha256 !== profile.isolationPolicySha256
      )
        throw fail(failureStage);
      // A tool whose driver does not serve this database has no worker for it.
      let worker: IsolatedWorkerSpec;
      try {
        worker = isolatedWorkerSpec(tool, provider);
      } catch {
        throw fail(failureStage);
      }
      const database = connect();
      // The programs must be the ones written for the protocol the broker speaks.
      if (
        !database ||
        (database.wire === "postgresql") !== (worker.protocol === "postgresql")
      )
        throw fail(failureStage);
      failureStage = "admission";
      inspectKnexWorkerEngine({ cwd: projectRoot, projectId, runtimeWorkdir });
      const workspace = await mkdtemp(
          join(runtimeWorkdir, worker.workspacePrefix),
        ),
        executionDeadline = performance.now() + 120000,
        deadline = new AbortController(),
        timer = setTimeout(() => deadline.abort(), 120000);
      timer.unref();
      const parent = getOperationCancellationSignal(),
        signal = AbortSignal.any([
          deadline.signal,
          ...(parent ? [parent] : []),
          ...(currentKnexSqlSignal() ? [currentKnexSqlSignal()!] : []),
        ]);
      let preserve = false;
      const contents = new Map<string, Buffer>();
      try {
        const roots = ["inputs", "sdk", "runner"].map((x) =>
          join(workspace, x),
        );
        for (const root of roots) await mkdir(root, { mode: 0o755 });
        const assertSource = async (root: string) => {
          const observed = await profile.readInventory(
            pathToFileURL(`${root}/`),
          );
          if (
            observed.bundleSha256 !== bound.bundleSha256 ||
            JSON.stringify(observed.entries) !== JSON.stringify(entries)
          )
            throw fail(failureStage);
          return observed;
        };
        const write = async (
          root: string,
          path: string,
          bytes: Buffer | string,
        ) => {
          const target = join(root, path);
          await mkdir(dirname(target), { recursive: true, mode: 0o755 });
          await writeFile(target, bytes, { flag: "wx", mode: 0o444 });
        };
        failureStage = "input-copy";
        const source = await profile.readInventory(
          pathToFileURL(`${directory}/`),
          {
            onBytes: (name, bytes) => {
              contents.set(name, Buffer.from(bytes));
            },
          },
        );
        if (
          source.bundleSha256 !== bound.bundleSha256 ||
          JSON.stringify(source.entries) !== JSON.stringify(entries)
        )
          throw fail(failureStage);
        for (const [name, bytes] of contents)
          await write(roots[0]!, name, bytes);
        contents.clear();
        failureStage = "toolchain";
        const toolchain = await profile.inspectToolchain({
          projectRoot,
          tool,
          onBytes: async (path, bytes) => {
            const local = relative(projectRoot, path);
            if (!local || local === ".." || local.startsWith(`..${sep}`))
              throw fail(failureStage);
            await write(roots[1]!, local, bytes);
          },
        });
        if (toolchain.sha256 !== bound.toolchainSha256)
          throw fail(failureStage);
        // pnpm-style installs: recreate each verified link with its exact
        // relative text, so the copy resolves exactly as the project does. The
        // copy is checked against the bound fingerprint below.
        for (const link of toolchain.links) {
          const local = relative(projectRoot, link.path);
          if (!local || local === ".." || local.startsWith(`..${sep}`))
            throw fail(failureStage);
          const target = join(roots[1]!, local);
          await mkdir(dirname(target), { recursive: true, mode: 0o755 });
          await symlink(link.text, target);
        }
        for (const [name, text] of worker.programs)
          await write(roots[2]!, name, text);
        const copyTool = await profile.inspectToolchain({
          projectRoot: roots[1]!,
          tool,
        });
        if (copyTool.sha256 !== bound.toolchainSha256) throw fail(failureStage);
        failureStage = "input-binding";
        await assertSource(directory);
        await assertSource(roots[0]!);
        await assertKnexWorkerPrograms(workspace, worker.programs);
        await assertExpectedBaseline();
        const target = assertOwnedTarget();
        if (signal.aborted) throw fail(failureStage);
        inspectKnexWorkerEngine({
          cwd: projectRoot,
          projectId,
          runtimeWorkdir,
        });
        failureStage = "execution";
        const workerReceipt = await database.withWorkerAccount(
          async (credentials) => {
            if (assertOwnedTarget() !== target) throw fail(failureStage);
            currentKnexSqlRemainingMs();
            if (performance.now() >= executionDeadline)
              throw fail(failureStage);
            try {
              return await runKnexWorker({
                projectRoot,
                workspace,
                projectId,
                directories: worker.directories,
                programs: worker.programs,
                applicationName: worker.applicationName,
                wire: database.wire,
                credentials,
                port: database.port,
                signal,
                executionDeadlineExceeded: () =>
                  deadline.signal.aborted ||
                  performance.now() >= executionDeadline,
                observeFailure: (observation) => {
                  const frame = renderKnexWorkerFailureObservation(
                    observation,
                    process.env.REHEARSAL_NATIVE_FAILURE_NONCE,
                  );
                  // A prior partial stderr write cannot merge a private frame into prose.
                  if (frame) console.error("\n" + frame);
                },
                assertOwnedTarget,
                assertBackendGone: async (id) => {
                  if (
                    assertOwnedTarget() !== target ||
                    !Number.isSafeInteger(id) ||
                    id <= 0 ||
                    !(await database.sessionIsGone(id, credentials.user))
                  )
                    throw fail(failureStage);
                },
              });
            } catch (error) {
              if (error instanceof AggregateError) preserve = true;
              throw error;
            }
          },
        );
        await assertSource(directory);
        await assertSource(roots[0]!);
        await assertKnexWorkerPrograms(workspace, worker.programs);
        await assertExpectedBaseline();
        if (
          assertOwnedTarget() !== target ||
          (await profile.inspectToolchain({ projectRoot, tool })).sha256 !==
            bound.toolchainSha256 ||
          (await profile.inspectToolchain({ projectRoot: roots[1]!, tool }))
            .sha256 !== bound.toolchainSha256 ||
          signal.aborted ||
          performance.now() >= executionDeadline
        )
          throw fail(failureStage);
        console.log(
          `${isolatedWorkerLabel()} isolated worker completion: ${JSON.stringify({ ...workerReceipt, inputBundleSha256: bound.bundleSha256, toolchainSha256: bound.toolchainSha256, isolationPolicySha256: bound.isolationPolicySha256, backendSessionCleanup: "confirmed" })}`,
        );
      } catch (error) {
        if (error instanceof AggregateError) preserve = true;
        if (!preserve) throwIfOperationCancelled();
        if (
          !preserve &&
          (deadline.signal.aborted || performance.now() >= executionDeadline)
        )
          throw markKnexFailure(
            new Error(
              "Native migration execution exceeded its 120-second bound; SQL and provider output are withheld.",
            ),
            { phase: "worker", stage: "execution", reason: "deadline" },
          );
        throw error;
      } finally {
        clearTimeout(timer);
        contents.clear();
        if (!preserve) await rm(workspace, { recursive: true });
      }
    },
  );
};

/** Run reviewed Knex or TypeORM migrations against the owned PostgreSQL sandbox. */
export const deployIsolatedMigrations = ({
  tool,
  databaseUrl,
  runSql,
  ...options
}: DeployOptions & {
  tool: IsolatedMigrationTool;
  databaseUrl: string;
  runSql: (sql: string) => string;
}) =>
  deployIsolated({
    ...options,
    tool,
    provider: "postgresql",
    connect: () => {
      let url: URL;
      try {
        url = new URL(databaseUrl);
      } catch {
        return null;
      }
      if (
        url.protocol !== "postgresql:" ||
        url.hostname !== "127.0.0.1" ||
        !url.password ||
        !/^\/[A-Za-z_][A-Za-z0-9_]{0,62}$/u.test(url.pathname) ||
        !/^\d{4,5}$/u.test(url.port)
      )
        return null;
      const database = url.pathname.slice(1);
      return {
        wire: "postgresql",
        database,
        port: Number(url.port),
        withWorkerAccount: (work) =>
          withKnexRestrictedRole({
            projectId: options.projectId,
            runtimeWorkdir: options.runtimeWorkdir,
            database,
            runSql,
            assertOwnedTarget: options.assertOwnedTarget,
            work,
          }),
        sessionIsGone: (pid, user) =>
          pid <= 2147483647 &&
          runSql(
            `select pg_catalog.count(*)::text from pg_catalog.pg_stat_activity where pid=${pid} and usename='${user}';`,
          ).trim() === "0",
      };
    },
  });

/**
 * Run reviewed Knex or TypeORM migrations against the owned MySQL or MariaDB sandbox.
 * The worker signs in as the project's restricted account, which this holds for the
 * run.
 */
export const deployIsolatedMysqlMigrations = ({
  tool,
  engine,
  database,
  port,
  runAdministratorSql,
  ...options
}: DeployOptions & {
  tool: MysqlMigrationTool;
  engine: MysqlEngineId;
  database: string;
  /** The loopback port the sandbox publishes. */
  port: number;
  /** Run a script as the server's administrator with no database selected. */
  runAdministratorSql: (sql: string) => Promise<string>;
}) =>
  deployIsolated({
    ...options,
    tool,
    provider: engine,
    connect: () =>
      (engine !== "mysql" && engine !== "mariadb") ||
      !KNEX_MYSQL_DATABASE_NAME.test(database) ||
      !Number.isSafeInteger(port) ||
      port < 1024 ||
      port > 65535
        ? null
        : {
            wire: engine,
            database,
            port,
            withWorkerAccount: (work) =>
              withKnexMysqlRestrictedAccount({
                engine,
                projectId: options.projectId,
                phase: "worker",
                database,
                runtimeWorkdir: options.runtimeWorkdir,
                runSql: runAdministratorSql,
                assertOwnedTarget: options.assertOwnedTarget,
                work,
              }),
            sessionIsGone: (sessionId) =>
              endKnexMysqlAccountSession({
                projectId: options.projectId,
                sessionId,
                runSql: runAdministratorSql,
              }),
          },
  });
