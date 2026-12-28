import {
  chmod,
  link,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  readKnexMysqlAccountReceipt,
  writeKnexMysqlAccountReceipt,
} from "../../../../../dist/src/targets/native/knex/knex_mysql_account_receipt.mjs";
import {
  KNEX_PRIVATE_RECORD_MAXIMUM_BYTES,
  readKnexPrivateRecord,
  writeKnexPrivateRecord,
} from "../../../../../dist/src/targets/native/knex/knex_private_record.mjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});
const directory = async () => {
  const root = await mkdtemp(join(tmpdir(), "knex-mysql-receipt-"));
  roots.push(root);
  await chmod(root, 0o700);
  return root;
};
const receipt = (engine = "mysql") => ({
  schemaVersion: 1,
  kind: "knex-mysql-restricted-account",
  projectId: "shop",
  engine,
  account: `rehearsal_knex_${"a".repeat(16)}`,
  database: "my_app",
  // MySQL's server_uuid; on MariaDB the container, whose id outlives a restart.
  serverIdentity:
    engine === "mysql"
      ? "05b19659-0295-11f2-a0a4-fe0041bd4745"
      : "c".repeat(64),
});
const unverified = /account ownership is unverified/u;

it("keeps one owner-only receipt per engine and reads back exactly what it wrote", async () => {
  const root = await directory();
  expect(await readKnexMysqlAccountReceipt(root, "mysql")).toBeNull();
  await writeKnexMysqlAccountReceipt(root, receipt("mysql"));
  await writeKnexMysqlAccountReceipt(root, receipt("mariadb"));
  expect(await readKnexMysqlAccountReceipt(root, "mysql")).toEqual(
    receipt("mysql"),
  );
  expect(await readKnexMysqlAccountReceipt(root, "mariadb")).toEqual(
    receipt("mariadb"),
  );
  for (const engine of ["mysql", "mariadb"]) {
    const path = join(root, `knex-${engine}-account.json`);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect(await readFile(path, "utf8")).not.toMatch(/password/iu);
  }
});

it("never replaces a receipt", async () => {
  const root = await directory();
  await writeKnexMysqlAccountReceipt(root, receipt());
  await expect(
    writeKnexMysqlAccountReceipt(root, { ...receipt(), database: "other" }),
  ).rejects.toMatchObject({ code: "EEXIST" });
  expect(await readKnexMysqlAccountReceipt(root, "mysql")).toEqual(receipt());
});

it("refuses to write or read a receipt that is not exactly a receipt", async () => {
  const mariadb = receipt("mariadb");
  for (const invalid of [
    { ...receipt(), password: "p".repeat(64) },
    { ...receipt(), schemaVersion: 2 },
    { ...receipt(), kind: "knex-restricted-role" },
    { ...receipt(), projectId: "Shop" },
    { ...receipt(), account: "root" },
    { ...receipt(), account: `rehearsal_knex_${"a".repeat(16)}_restore` },
    { ...receipt(), database: "my-app" },
    { ...receipt(), serverIdentity: mariadb.serverIdentity },
    { ...mariadb, serverIdentity: receipt().serverIdentity },
    // MariaDB's server_uid changes with each restart, so it is no receipt's name.
    { ...mariadb, serverIdentity: "pa2XYrxBFQour08FAW946z9fwEo=" },
    { ...mariadb, serverIdentity: "C".repeat(64) },
    { ...mariadb, serverIdentity: "c".repeat(63) },
    { ...receipt(), engine: "postgresql" },
    (({ database: _dropped, ...rest }) => rest)(receipt()),
  ]) {
    const root = await directory();
    await expect(writeKnexMysqlAccountReceipt(root, invalid)).rejects.toThrow(
      unverified,
    );
    const engine = invalid.engine === "mariadb" ? "mariadb" : "mysql";
    await writeFile(
      join(root, `knex-${engine}-account.json`),
      JSON.stringify(invalid),
      { mode: 0o600 },
    );
    await expect(readKnexMysqlAccountReceipt(root, engine)).rejects.toThrow(
      unverified,
    );
  }
  const root = await directory();
  await expect(readKnexMysqlAccountReceipt(root, "postgresql")).rejects.toThrow(
    unverified,
  );
  // A MySQL receipt stored under MariaDB's name is not MariaDB's receipt.
  await writeFile(
    join(root, "knex-mariadb-account.json"),
    JSON.stringify(receipt("mysql")),
    { mode: 0o600 },
  );
  await expect(readKnexMysqlAccountReceipt(root, "mariadb")).rejects.toThrow(
    unverified,
  );
  for (const text of ["", "{", "[]", "null", '"receipt"']) {
    const other = await directory();
    await writeFile(join(other, "knex-mysql-account.json"), text, {
      mode: 0o600,
    });
    await expect(readKnexMysqlAccountReceipt(other, "mysql")).rejects.toThrow(
      unverified,
    );
  }
});

const invalid = () => new Error("record refused");
const name = "sample-record.json";

it("reads a private record only from a regular single-link owner-only file in an owner-only folder", async () => {
  const root = await directory();
  expect(await readKnexPrivateRecord(root, name, invalid)).toBeNull();
  await writeKnexPrivateRecord(root, name, '{"a":1}', invalid);
  expect(await readKnexPrivateRecord(root, name, invalid)).toBe('{"a":1}');

  // The folder is open to the group.
  await chmod(root, 0o750);
  await expect(readKnexPrivateRecord(root, name, invalid)).rejects.toThrow(
    "record refused",
  );
  await expect(
    writeKnexPrivateRecord(root, "second-record.json", "{}", invalid),
  ).rejects.toThrow("record refused");
  await chmod(root, 0o700);

  // The file is readable by others.
  await chmod(join(root, name), 0o644);
  await expect(readKnexPrivateRecord(root, name, invalid)).rejects.toThrow(
    "record refused",
  );
  await chmod(join(root, name), 0o600);

  // The file has a second name.
  await link(join(root, name), join(root, "alias-record.json"));
  await expect(readKnexPrivateRecord(root, name, invalid)).rejects.toThrow(
    "record refused",
  );
  await rm(join(root, "alias-record.json"));
  expect(await readKnexPrivateRecord(root, name, invalid)).toBe('{"a":1}');

  // The name is a link to a file elsewhere.
  const elsewhere = await directory();
  await writeFile(join(elsewhere, "target.json"), '{"b":2}', { mode: 0o600 });
  await symlink(
    join(elsewhere, "target.json"),
    join(root, "linked-record.json"),
  );
  await expect(
    readKnexPrivateRecord(root, "linked-record.json", invalid),
  ).rejects.toThrow("record refused");
  await expect(
    writeKnexPrivateRecord(root, "linked-record.json", "{}", invalid),
  ).rejects.toMatchObject({ code: "EEXIST" });
  expect(await readFile(join(elsewhere, "target.json"), "utf8")).toBe(
    '{"b":2}',
  );
});

it("bounds a private record's size and name and refuses bytes that are not text", async () => {
  const root = await directory();
  const largest = "x".repeat(KNEX_PRIVATE_RECORD_MAXIMUM_BYTES);
  await writeKnexPrivateRecord(root, "largest-record.json", largest, invalid);
  expect(
    await readKnexPrivateRecord(root, "largest-record.json", invalid),
  ).toBe(largest);
  for (const source of ["", `${largest}x`])
    await expect(
      writeKnexPrivateRecord(root, "sized-record.json", source, invalid),
    ).rejects.toThrow("record refused");
  await writeFile(join(root, "grown-record.json"), `${largest}x`, {
    mode: 0o600,
  });
  await expect(
    readKnexPrivateRecord(root, "grown-record.json", invalid),
  ).rejects.toThrow("record refused");
  await writeFile(join(root, "empty-record.json"), "", { mode: 0o600 });
  await expect(
    readKnexPrivateRecord(root, "empty-record.json", invalid),
  ).rejects.toThrow("record refused");
  await writeFile(join(root, "binary-record.json"), Buffer.from([0xff, 0xfe]), {
    mode: 0o600,
  });
  await expect(
    readKnexPrivateRecord(root, "binary-record.json", invalid),
  ).rejects.toThrow("record refused");
  for (const unsafe of [
    "../outside.json",
    "nested/record.json",
    "record.txt",
    ".hidden.json",
    "Record.json",
    "",
  ]) {
    await expect(readKnexPrivateRecord(root, unsafe, invalid)).rejects.toThrow(
      "record refused",
    );
    await expect(
      writeKnexPrivateRecord(root, unsafe, "{}", invalid),
    ).rejects.toThrow("record refused");
  }
});
