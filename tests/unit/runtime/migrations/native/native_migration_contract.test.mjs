import { describe, expect, it } from "vitest";
import {
  parseNativeMigrationBinding,
  sameNativeMigrationBinding,
  sameNativeMigrationHistory,
} from "../../../../../dist/src/runtime/migrations/native/native_migration_contract.mjs";
const hash = "a".repeat(64),
  other = "b".repeat(64);
const prisma8 = {
  schemaVersion: 1,
  kind: "prisma8",
  ormVersion: "8.0.0-rc.25",
  provider: "postgresql",
  contractSha256: hash,
  storageHash: hash,
  profileHash: hash,
  historySha256: hash,
  toolchainSha256: hash,
};
const prisma7 = {
  schemaVersion: 1,
  kind: "prisma",
  version: "7.10.1",
  provider: "postgresql",
  lockSha256: hash,
  toolchainSha256: hash,
};
const drizzle = {
  schemaVersion: 1,
  kind: "drizzle",
  kitVersion: "0.31.11",
  ormVersion: "0.45.4",
  driver: "pg",
  driverVersion: "8.23.1",
  journalVersion: "7",
  dialect: "postgresql",
  journalSha256: hash,
  toolchainSha256: hash,
  ledger: { schema: "drizzle", table: "__drizzle_migrations" },
};
describe("Prisma 8 native binding alongside existing producers", () => {
  it.each([prisma8, prisma7, drizzle])(
    "strictly preserves and freezes its family %j",
    (binding) => {
      const result = parseNativeMigrationBinding(binding);
      expect(result).toEqual(binding);
      expect(Object.isFrozen(result)).toBe(true);
      expect(sameNativeMigrationBinding(binding, { ...binding })).toBe(true);
      expect(
        sameNativeMigrationHistory(binding, {
          ...binding,
          toolchainSha256: other,
        }),
      ).toBe(true);
      expect(
        sameNativeMigrationBinding(binding, {
          ...binding,
          toolchainSha256: other,
        }),
      ).toBe(false);
    },
  );
  it.each(["contractSha256", "storageHash", "profileHash", "historySha256"])(
    "binds portable %s without pretending an appended graph matches",
    (key) => {
      expect(
        sameNativeMigrationHistory(prisma8, { ...prisma8, [key]: other }),
      ).toBe(false);
    },
  );
  it("does not confuse existing Prisma with new compiled graph history", () => {
    expect(sameNativeMigrationHistory(prisma7, prisma8)).toBe(false);
    expect(sameNativeMigrationHistory(prisma8, drizzle)).toBe(false);
  });
  it.each([
    { ...prisma8, ormVersion: "8.0.0" },
    { ...prisma8, provider: "sqlite" },
    { ...prisma8, schemaVersion: 2 },
    { ...prisma8, version: "7.10.1" },
    { ...prisma8, storageHash: "empty" },
    { ...prisma8, profileHash: hash.toUpperCase() },
    { ...prisma8, historySha256: `${hash}\n` },
    { ...prisma8, contractSha256: null },
    Object.fromEntries(
      Object.entries(prisma8).filter(([key]) => key !== "toolchainSha256"),
    ),
  ])("refuses unsupported or incomplete bindings %j", (value) => {
    expect(() => parseNativeMigrationBinding(value)).toThrow(
      "invalid or unsupported",
    );
  });
});
