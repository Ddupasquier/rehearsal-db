/** Synthetic metadata only: never native SDK conformance or host migration execution. */
import { mkdir, mkdtemp, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
export { removeKnexFixture as removeTypeormFixture } from "./knex_fixture.mjs";

const module = (name) =>
  `"use strict";Object.defineProperty(exports,"__esModule",{value:true});exports.${name}=void 0;class ${name}{async up(){}async down(){}}exports.${name}=${name};\n`;

/** Two compiled migrations with their source maps, a declaration and a support file. */
export const TYPEORM_FIXTURE_LEDGER = Object.freeze([
  { id: 1, timestamp: "1700000000000", name: "Initial1700000000000" },
  { id: 2, timestamp: "1700000001000", name: "AddIndex1700000001000" },
]);

/** The exact driver version TypeORM is qualified with, by driver package. */
const DRIVER_VERSIONS = { pg: "8.23.1", mysql2: "3.25.0" };

/** `pg` in the result is the driver's folder, whichever driver was asked for. */
export const typeormFixture = async ({
  version = "1.1.4",
  builtinNamedDependency = false,
  driver = "pg",
} = {}) => {
  const driverVersion = DRIVER_VERSIONS[driver];
  const root = await realpath(
      await mkdtemp(join(tmpdir(), "typeorm-fixture-")),
    ),
    directory = join(root, "dist/migrations"),
    typeorm = join(root, "node_modules/typeorm"),
    pg = join(root, `node_modules/${driver}`);
  for (const path of [directory, typeorm, pg])
    await mkdir(path, { recursive: true });
  await writeFile(
    join(typeorm, "package.json"),
    JSON.stringify({
      name: "typeorm",
      version,
      main: "index.js",
      // TypeORM 0.3 declares npm's `buffer`, which shares a Node built-in's name.
      ...(builtinNamedDependency ? { dependencies: { buffer: "^6.0.3" } } : {}),
    }),
  );
  await writeFile(
    join(typeorm, "index.js"),
    "throw Error('MUST_NOT_EXECUTE_SDK')",
  );
  if (builtinNamedDependency) {
    const buffer = join(root, "node_modules/buffer");
    await mkdir(buffer, { recursive: true });
    await writeFile(
      join(buffer, "package.json"),
      JSON.stringify({ name: "buffer", version: "6.0.3", main: "index.js" }),
    );
    await writeFile(
      join(buffer, "index.js"),
      "throw Error('MUST_NOT_EXECUTE_BUFFER')",
    );
  }
  await writeFile(
    join(pg, "package.json"),
    JSON.stringify({ name: driver, version: driverVersion, main: "index.js" }),
  );
  await writeFile(join(pg, "index.js"), "throw Error('MUST_NOT_EXECUTE_PG')");
  await writeFile(
    join(directory, "1700000000000-Initial.js"),
    module("Initial1700000000000"),
  );
  await writeFile(join(directory, "1700000000000-Initial.js.map"), "{}\n");
  await writeFile(
    join(directory, "1700000000000-Initial.d.ts"),
    "export {};\n",
  );
  await writeFile(
    join(directory, "1700000001000-AddIndex.js"),
    module("AddIndex1700000001000"),
  );
  await writeFile(join(directory, "1700000001000-AddIndex.js.map"), "{}\n");
  await mkdir(join(directory, "support"));
  await writeFile(
    join(directory, "support/helper.js"),
    "throw Error('MUST_NOT_EXECUTE_SOURCE')",
  );
  const tool = {
    kind: "typeorm",
    version,
    driver,
    driverVersion,
    packageDirectory: "node_modules/typeorm",
    driverPackageDirectory: `node_modules/${driver}`,
  };
  return { root, directory, typeorm, pg, tool };
};
