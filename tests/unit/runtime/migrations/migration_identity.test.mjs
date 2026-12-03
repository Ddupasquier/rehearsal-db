import { describe, expect, it } from "vitest";
import {
  parseMigrationCutoff,
  parsePrisma8MigrationIdentity,
  sameMigrationCutoff,
  describeMigrationCutoff,
  isNativeMigrationFile,
  isDrizzleMigrationFile,
  isPrisma8MigrationFile,
  requireTimestampMigrationFiles,
  drizzleNativeEntries,
} from "../../../../dist/src/runtime/migrations/migration_identity.mjs";
const hash = "a".repeat(64),
  to = "b".repeat(64);
const prisma8 = { kind: "prisma8", migrationHash: hash, to };
const drizzle = { kind: "drizzle", idx: 0, when: 1720000000000, tag: "init" };
const file = (nativeIdentity) => ({
  nativeIdentity,
  name: "init",
  filename: "app/init",
  fileSha256: hash,
});
describe("explicit native migration identities", () => {
  it("preserves timestamp and Drizzle identities alongside frozen Prisma 8 hashes", () => {
    expect(parseMigrationCutoff("20260101000000")).toBe("20260101000000");
    expect(parseMigrationCutoff(drizzle)).toEqual(drizzle);
    const parsed = parseMigrationCutoff(prisma8);
    expect(parsed).toEqual(prisma8);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(describeMigrationCutoff(parsed)).toContain(hash);
    expect(sameMigrationCutoff(prisma8, { ...prisma8 })).toBe(true);
    expect(sameMigrationCutoff(prisma8, { ...prisma8, to: hash })).toBe(false);
    expect(
      sameMigrationCutoff(prisma8, { ...prisma8, migrationHash: to }),
    ).toBe(false);
    expect(sameMigrationCutoff(prisma8, drizzle)).toBe(false);
    expect(sameMigrationCutoff(prisma8, "20260101000000")).toBe(false);
    expect(sameMigrationCutoff(drizzle, { ...drizzle })).toBe(true);
  });
  it.each([
    null,
    [],
    {},
    { ...prisma8, migrationHash: hash.toUpperCase() },
    { ...prisma8, to: "empty" },
    { ...prisma8, extra: true },
    { ...prisma8, migrationHash: 1 },
    { ...prisma8, kind: "prisma" },
    { ...prisma8, to: `${to}\n` },
  ])("refuses invalid hash identity %j", (value) => {
    expect(() => parsePrisma8MigrationIdentity(value)).toThrow(
      "Invalid native Prisma 8 cutoff.",
    );
  });
  it("discriminates native families and refuses both in timestamp-only consumers", () => {
    expect(isNativeMigrationFile(file(prisma8))).toBe(true);
    expect(isPrisma8MigrationFile(file(prisma8))).toBe(true);
    expect(isDrizzleMigrationFile(file(prisma8))).toBe(false);
    expect(isPrisma8MigrationFile(file(drizzle))).toBe(false);
    expect(isDrizzleMigrationFile(file(drizzle))).toBe(true);
    for (const id of [prisma8, drizzle])
      expect(() => requireTimestampMigrationFiles([file(id)])).toThrow(
        "requires timestamped",
      );
    expect(() => drizzleNativeEntries([file(prisma8)])).toThrow(
      "explicit native identities",
    );
    const old = {
      version: "20260101000000",
      name: "init",
      filename: "20260101000000_init.sql",
      fileSha256: hash,
    };
    expect(requireTimestampMigrationFiles([old])).toEqual([old]);
  });
});
