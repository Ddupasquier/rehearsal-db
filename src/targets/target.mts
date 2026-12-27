/**
 * Purpose: Define the small, closed set of database runtimes Rehearsal can select.
 * Runtime implementations stay behind this boundary so the shared CLI does not
 * need target-specific branches.
 */
import { RehearsalError } from "../shared/diagnostics.mjs";

const TARGETS = Object.freeze({
  supabase: Object.freeze({
    id: "supabase",
    label: "Supabase",
  }),
  postgresql: Object.freeze({
    id: "postgresql",
    label: "PostgreSQL",
  }),
  sqlite: Object.freeze({
    id: "sqlite",
    label: "SQLite",
  }),
  mysql: Object.freeze({
    id: "mysql",
    label: "MySQL",
  }),
  mariadb: Object.freeze({
    id: "mariadb",
    label: "MariaDB",
  }),
});

export type RehearsalRuntimeTargetId = keyof typeof TARGETS;
export type RehearsalRuntimeTarget = (typeof TARGETS)[RehearsalRuntimeTargetId];
/** MySQL and MariaDB share one driver; each engine's differences are its profile. */
export type MysqlFamilyTargetId = "mysql" | "mariadb";

export const isMysqlFamilyTarget = (
  value: unknown,
): value is MysqlFamilyTargetId => value === "mysql" || value === "mariadb";

/** The display name of a known target, such as `MariaDB`. */
export const runtimeTargetLabel = (id: RehearsalRuntimeTargetId): string =>
  TARGETS[id].label;
/** Targets that run in one or more Docker containers the project owns. */
export type ContainerRuntimeTargetId = Exclude<
  RehearsalRuntimeTargetId,
  "sqlite"
>;

/**
 * Container-only owners must refuse embedded targets before Docker inspection.
 * A SQLite project asking for one is a valid request that does not apply, not a fault.
 */
export const requireContainerTarget = (
  value: RehearsalRuntimeTargetId,
): ContainerRuntimeTargetId => {
  if (value === "sqlite")
    throw new RehearsalError({
      category: "configuration_invalid",
      code: "CONTAINER_TARGET_REQUIRED",
      message:
        "This command manages Docker containers, and this SQLite project runs none.",
      refused: "Rehearsal did not inspect Docker or change any file.",
      suggestions: [
        "For SQLite, rehearsal status shows the sandbox, rehearsal stop retires its connection export, and rehearsal discard --confirm-candidates=<digest> removes it.",
      ],
    });
  return value;
};

export interface RuntimeInvocation {
  readonly action: string;
  readonly configPath: string | undefined;
  readonly confirmation: string | undefined;
  readonly structuredResult: boolean;
}

export interface RuntimeManagerArguments {
  managerPath: string;
  action: string;
  configPath?: string;
  confirmation?: string;
  structuredResult?: boolean;
}

export const REHEARSAL_RUNTIME_TARGETS = Object.freeze(
  Object.keys(TARGETS) as RehearsalRuntimeTargetId[],
);

export const parseRuntimeInvocation = (
  arguments_: readonly string[] = process.argv.slice(2),
): RuntimeInvocation => {
  const action = arguments_.find((argument) => !argument.startsWith("--"));
  const valueAfter = (prefix: string): string | undefined =>
    arguments_
      .find((argument) => argument.startsWith(prefix))
      ?.slice(prefix.length);
  return Object.freeze({
    action: action ?? "status",
    configPath: valueAfter("--config="),
    confirmation: valueAfter("--confirm-candidates="),
    structuredResult: arguments_.includes("--structured-result"),
  });
};

export const buildRuntimeManagerArguments = ({
  managerPath,
  action,
  configPath,
  confirmation,
  structuredResult = false,
}: RuntimeManagerArguments): string[] => [
  managerPath,
  action,
  ...(configPath ? [`--config=${configPath}`] : []),
  ...(confirmation ? [`--confirm-candidates=${confirmation}`] : []),
  ...(structuredResult ? ["--structured-result"] : []),
];

export const resolveRuntimeTarget = (
  value: unknown = "supabase",
): RehearsalRuntimeTarget => {
  if (typeof value !== "string" || !Object.hasOwn(TARGETS, value)) {
    throw new Error(
      `Unsupported Rehearsal runtime target: ${String(value)}. Supported targets: ${REHEARSAL_RUNTIME_TARGETS.join(", ")}.`,
    );
  }
  return TARGETS[value as RehearsalRuntimeTargetId];
};
