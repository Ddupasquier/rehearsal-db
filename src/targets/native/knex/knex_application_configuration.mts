/** Keep the stable user environment separate from ephemeral Core SQL callbacks. */
import { isolatedWorkerLabel } from "../../../runtime/migrations/native/isolated_worker_label.mjs";
export const configureKnexApplication = async <
  Environment extends object,
  Result,
>({
  captureEnvironment,
  freezeEnvironment = true,
  withQueryPhase,
  configure,
  publish,
}: {
  captureEnvironment: () => Environment;
  freezeEnvironment?: boolean;
  withQueryPhase: (work: () => Result | Promise<Result>) => Promise<Result>;
  configure: (environment: Readonly<Environment>) => Result | Promise<Result>;
  publish: (
    environment: Readonly<Environment>,
    result: Result,
  ) => Promise<void>;
}): Promise<Readonly<Environment>> => {
  // Capture while the persistent application phase is current. Neither the
  // callback nor its temporary query role may replace these user credentials.
  const captured = captureEnvironment();
  const environment = freezeEnvironment
    ? Object.freeze({ ...captured })
    : captured;
  const result = await withQueryPhase(() => configure(environment));
  await publish(environment, result);
  return environment;
};

/** Connection variables Core owns; a Knex runtime adapter cannot replace them. */
export const KNEX_RESERVED_ENVIRONMENT_KEYS: readonly string[] = Object.freeze([
  "DATABASE_URL",
  "PGHOST",
  "PGPORT",
  "PGDATABASE",
  "PGUSER",
  "PGPASSWORD",
]);

/** The generated connection, rewritten to the current phase's restricted role. */
export const restrictedKnexEnvironment = <
  Environment extends {
    readonly databaseUrl: string;
    readonly database: string;
    readonly user: string;
    readonly password: string;
  },
>(
  environment: Environment,
  credentials: { user: string; password: string; database: string },
): Environment => {
  if (credentials.database !== environment.database)
    throw new Error(
      `Restricted ${isolatedWorkerLabel()} environment database changed.`,
    );
  const url = new URL(environment.databaseUrl);
  url.username = credentials.user;
  url.password = credentials.password;
  return {
    ...environment,
    user: credentials.user,
    password: credentials.password,
    databaseUrl: url.href,
  };
};
