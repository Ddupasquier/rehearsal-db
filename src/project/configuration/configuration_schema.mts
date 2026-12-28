/** Validate the raw object shape and known keys before applying defaults. */

import {
  isMysqlFamilyTarget,
  resolveRuntimeTarget,
  runtimeTargetLabel,
} from "../../targets/target.mjs";
import type { RehearsalRuntimeTargetId } from "../../targets/target.mjs";
import { REHEARSAL_CONFIG_VERSION } from "./configuration_contract.mjs";
import {
  assertKnownKeys,
  assertPlainObject,
  type PlainObject,
} from "./configuration_validation.mjs";

export interface ValidatedConfigurationSchema {
  root: PlainObject;
  project: PlainObject;
  runtime: PlainObject;
  runtimeTarget: RehearsalRuntimeTargetId;
  supabase: PlainObject | null;
  postgresql: PlainObject | null;
  sqlite: PlainObject | null;
  /** The MySQL-family block: config.mysql or config.mariadb, by target. */
  mysql: PlainObject | null;
  baseline: PlainObject;
  containerRuntime: PlainObject;
  lifecycle: PlainObject;
  cleanup: PlainObject;
  resources: PlainObject;
  profiles: PlainObject[];
  preparation: PlainObject | null;
  dependentTargets: PlainObject[];
  application: PlainObject;
  readiness: PlainObject | null;
  httpProofs: PlainObject[];
  safety: PlainObject;
  verification: PlainObject;
  authentication: PlainObject | null;
}

const assertObjectArray = (value: unknown, path: string): PlainObject[] => {
  if (!Array.isArray(value)) throw new Error(`${path} must be an array.`);
  return value.map((entry, index) =>
    assertPlainObject(entry, `${path}[${index}]`),
  );
};

export const validateConfigurationSchema = (
  input: unknown,
): ValidatedConfigurationSchema => {
  const root = assertPlainObject(input, "config");
  assertKnownKeys(
    root,
    [
      "schemaVersion",
      "project",
      "supabase",
      "postgresql",
      "sqlite",
      "mysql",
      "mariadb",
      "baseline",
      "containerRuntime",
      "lifecycle",
      "cleanup",
      "resources",
      "profiles",
      "preparation",
      "runtimePolicy",
      "identityPolicy",
      "dependentTargets",
      "application",
      "runtime",
      "safety",
      "verification",
    ],
    "config",
  );
  if (root.schemaVersion !== REHEARSAL_CONFIG_VERSION) {
    throw new Error(
      `Unsupported Rehearsal configuration version: ${String(root.schemaVersion)}. Expected ${REHEARSAL_CONFIG_VERSION}.`,
    );
  }

  const project = assertPlainObject(root.project, "config.project");
  assertKnownKeys(project, ["name"], "config.project");

  const runtime = assertPlainObject(root.runtime ?? {}, "config.runtime");
  assertKnownKeys(
    runtime,
    [
      "displayName",
      "protected",
      "target",
      "applicationUrl",
      "projectId",
      "apiPort",
      "databasePort",
      "studioPort",
    ],
    "config.runtime",
  );
  const runtimeTarget = resolveRuntimeTarget(runtime.target).id;
  const supabase =
    runtimeTarget === "supabase"
      ? assertPlainObject(root.supabase, "config.supabase")
      : null;
  const postgresql =
    runtimeTarget === "postgresql"
      ? assertPlainObject(root.postgresql, "config.postgresql")
      : null;
  const sqlite =
    runtimeTarget === "sqlite"
      ? assertPlainObject(root.sqlite, "config.sqlite")
      : null;
  const mysql = isMysqlFamilyTarget(runtimeTarget)
    ? assertPlainObject(root[runtimeTarget], `config.${runtimeTarget}`)
    : null;
  for (const family of [
    "supabase",
    "postgresql",
    "sqlite",
    "mysql",
    "mariadb",
  ] as const) {
    if (family !== runtimeTarget && root[family] !== undefined)
      throw new Error(
        `config.${family} is not allowed for the selected runtime target.`,
      );
  }
  if (sqlite) {
    assertKnownKeys(
      sqlite,
      [
        "sourceDatabase",
        "migrationDirectory",
        "migrationFormat",
        "runtimeWorkdir",
        "expectedVersion",
        "maximumBytes",
        "timeoutSeconds",
      ],
      "config.sqlite",
    );
    for (const key of ["apiPort", "databasePort", "studioPort"])
      if (runtime[key] !== undefined)
        throw new Error(
          "SQLite is file-backed and does not accept database service ports.",
        );
    for (const key of [
      "supabase",
      "postgresql",
      "preparation",
      "runtimePolicy",
      "identityPolicy",
      "containerRuntime",
      "cleanup",
    ])
      if (root[key] !== undefined)
        throw new Error(`config.${key} is not supported by the SQLite target.`);
  }
  if (mysql) {
    const label = runtimeTargetLabel(runtimeTarget);
    assertKnownKeys(
      mysql,
      [
        "migrationDirectory",
        "runtimeWorkdir",
        "database",
        "user",
        "sqlMode",
        "collation",
        "bufferPoolMiB",
        "migrationTool",
        "migrationFormat",
      ],
      `config.${runtimeTarget}`,
    );
    for (const key of ["apiPort", "studioPort"])
      if (runtime[key] !== undefined)
        throw new Error(
          `config.runtime.${key} is not used by the ${label} target; it publishes only config.runtime.databasePort.`,
        );
    // Source preparation, runtime policies and identity claims are PostgreSQL SQL.
    for (const key of ["preparation", "runtimePolicy", "identityPolicy"])
      if (root[key] !== undefined)
        throw new Error(
          `config.${key} is not supported by the ${label} target yet.`,
        );
  }
  if (runtimeTarget === "supabase" && root.postgresql !== undefined) {
    throw new Error(
      "config.postgresql is not allowed when config.runtime.target is supabase.",
    );
  }
  if (runtimeTarget === "postgresql" && root.supabase !== undefined) {
    throw new Error(
      "config.supabase is not allowed when config.runtime.target is postgresql.",
    );
  }
  if (supabase) {
    assertKnownKeys(
      supabase,
      [
        "workdir",
        "migrationDirectory",
        "rehearsalConfig",
        "runtimeWorkdir",
        "serviceProfile",
        "authentication",
        "serviceEnvironmentFile",
        "serviceEnvironmentVariables",
      ],
      "config.supabase",
    );
  }
  if (postgresql) {
    assertKnownKeys(
      postgresql,
      [
        "migrationDirectory",
        "migrationTool",
        "migrationFormat",
        "runtimeWorkdir",
        "image",
        "database",
        "user",
      ],
      "config.postgresql",
    );
  }

  const baseline = assertPlainObject(root.baseline, "config.baseline");
  assertKnownKeys(
    baseline,
    ["artifactDirectory", "sanitizationPolicy"],
    "config.baseline",
  );
  const containerRuntime = assertPlainObject(
    root.containerRuntime ?? {},
    "config.containerRuntime",
  );
  assertKnownKeys(
    containerRuntime,
    [
      "autoStartColima",
      "stopOwnedColimaWhenIdle",
      "diskWarningPercent",
      "minimumFreeBytes",
    ],
    "config.containerRuntime",
  );
  const lifecycle = assertPlainObject(root.lifecycle ?? {}, "config.lifecycle");
  assertKnownKeys(
    lifecycle,
    ["run", "open", "openIdleTimeoutSeconds"],
    "config.lifecycle",
  );
  const cleanup = assertPlainObject(root.cleanup ?? {}, "config.cleanup");
  assertKnownKeys(cleanup, ["retainBaselineGenerations"], "config.cleanup");
  const resources = assertPlainObject(root.resources ?? {}, "config.resources");
  assertKnownKeys(
    resources,
    [
      "staleAfterSeconds",
      "retainedEnvironmentCount",
      "maximumBytes",
      "cleanupSchedule",
      "workloadQueue",
      "capacityAdmission",
      "restoreCache",
    ],
    "config.resources",
  );
  const preparation =
    root.preparation === undefined
      ? null
      : assertPlainObject(root.preparation, "config.preparation");
  if (preparation) {
    assertKnownKeys(
      preparation,
      [
        "sourcePolicy",
        "shapePolicy",
        "privacyKey",
        "batchRows",
        "maximumRows",
        "maximumBytes",
        "diskHeadroomBytes",
      ],
      "config.preparation",
    );
  }

  const dependentTargets = assertObjectArray(
    root.dependentTargets ?? [],
    "config.dependentTargets",
  );
  dependentTargets.forEach((target, index) =>
    assertKnownKeys(
      target,
      ["name", "configPath", "prepareCommand"],
      `config.dependentTargets[${index}]`,
    ),
  );
  const profiles = assertObjectArray(root.profiles ?? [], "config.profiles");
  if (profiles.length > 20)
    throw new Error("config.profiles allows at most 20 profiles.");
  profiles.forEach((profile, index) =>
    assertKnownKeys(
      profile,
      ["name", "targets", "applicationUrl"],
      `config.profiles[${index}]`,
    ),
  );

  const application = assertPlainObject(root.application, "config.application");
  if (sqlite && application.runtimeAdapter !== undefined)
    throw new Error("SQLite does not execute project runtime adapters.");
  if (mysql && application.runtimeAdapter !== undefined)
    throw new Error(
      `The ${runtimeTargetLabel(runtimeTarget)} target does not run project runtime adapters yet.`,
    );
  assertKnownKeys(
    application,
    [
      "startCommand",
      "requiredServices",
      "proofCommand",
      "proofOutput",
      "environmentFile",
      "environmentVariables",
      "readiness",
      "activity",
      "httpProofs",
      "runtimeAdapter",
    ],
    "config.application",
  );
  const readiness =
    application.readiness === undefined
      ? null
      : assertPlainObject(
          application.readiness,
          "config.application.readiness",
        );
  if (readiness) {
    assertKnownKeys(
      readiness,
      ["url", "expectedStatus", "timeoutSeconds"],
      "config.application.readiness",
    );
  }
  const httpProofs = assertObjectArray(
    application.httpProofs ?? [],
    "config.application.httpProofs",
  );
  httpProofs.forEach((proof, index) => {
    const path = `config.application.httpProofs[${index}]`;
    assertKnownKeys(
      proof,
      ["name", "kind", "url", "method", "expectedStatus", "json"],
      path,
    );
    if (proof.json !== undefined) {
      assertKnownKeys(
        assertPlainObject(proof.json, `${path}.json`),
        ["path", "equals", "notEquals", "minimumItems"],
        `${path}.json`,
      );
    }
  });

  const safety = assertPlainObject(root.safety ?? {}, "config.safety");
  assertKnownKeys(
    safety,
    [
      "allowedHosts",
      "blockedEnvironmentVariables",
      "authenticationProviders",
      "hostedAccess",
      "outboundNetwork",
    ],
    "config.safety",
  );
  const verification = assertPlainObject(
    root.verification ?? {},
    "config.verification",
  );
  assertKnownKeys(verification, ["commands"], "config.verification");

  const authentication =
    supabase?.authentication === undefined
      ? null
      : assertPlainObject(
          supabase.authentication,
          "config.supabase.authentication",
        );
  if (authentication) {
    assertKnownKeys(
      authentication,
      ["enableLocalSignup", "environmentFile", "providers"],
      "config.supabase.authentication",
    );
    if (Array.isArray(authentication.providers)) {
      const providers = assertObjectArray(
        authentication.providers,
        "config.supabase.authentication.providers",
      );
      providers.forEach((provider, index) =>
        assertKnownKeys(
          provider,
          [
            "name",
            "clientIdEnvironmentVariable",
            "clientSecretEnvironmentVariable",
            "skipNonceCheck",
            "emailOptional",
          ],
          `config.supabase.authentication.providers[${index}]`,
        ),
      );
    }
  }

  return {
    root,
    project,
    runtime,
    runtimeTarget,
    supabase,
    postgresql,
    sqlite,
    mysql,
    baseline,
    containerRuntime,
    lifecycle,
    cleanup,
    resources,
    profiles,
    preparation,
    dependentTargets,
    application,
    readiness,
    httpProofs,
    safety,
    verification,
    authentication,
  };
};
