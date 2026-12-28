import { expect, it } from "vitest";
import { requirePrismaTargetBinding } from "../../../../dist/src/targets/native/prisma_target_binding.mjs";
const expected = {
  image: "postgres:17-alpine",
  imageId: "sha256:" + "a".repeat(64),
  volume: "owned-postgresql-data",
  port: 54322,
};
const projection = () => ({
  id: "b".repeat(64),
  running: true,
  image: expected.image,
  imageId: expected.imageId,
  ports: { "5432/tcp": [{ HostIp: "127.0.0.1", HostPort: "54322" }] },
  mounts: [
    {
      Type: "volume",
      Name: expected.volume,
      Destination: "/var/lib/postgresql/data",
      RW: true,
    },
  ],
});
it("permits host SQL only for the exact running image, loopback publication and owned data volume", () => {
  expect(requirePrismaTargetBinding(projection(), expected)).toBe(
    "b".repeat(64),
  );
});
it("accepts a retained shell recreated from the same immutable resolved image ID", () => {
  const x = projection();
  x.image = expected.imageId;
  expect(requirePrismaTargetBinding(x, expected)).toBe(x.id);
  x.imageId = "sha256:" + "c".repeat(64);
  expect(() => requirePrismaTargetBinding(x, expected)).toThrow();
});
it.each([
  (x) => {
    x.running = false;
  },
  (x) => {
    x.id = "short";
  },
  (x) => {
    x.image = "postgres:16-alpine";
  },
  (x) => {
    x.imageId = "sha256:" + "c".repeat(64);
  },
  (x) => {
    x.ports["5432/tcp"][0].HostIp = "0.0.0.0";
  },
  (x) => {
    x.ports["5432/tcp"][0].HostPort = "54323";
  },
  (x) => {
    x.ports["5432/tcp"].push({ HostIp: "::", HostPort: "54322" });
  },
  (x) => {
    x.ports = {};
  },
  (x) => {
    x.mounts[0].Name = "foreign-data";
  },
  (x) => {
    x.mounts[0].Type = "bind";
  },
  (x) => {
    x.mounts[0].Destination = "/wrong";
  },
  (x) => {
    x.mounts[0].RW = false;
  },
  (x) => {
    x.mounts.push({ Type: "bind", Destination: "/extra" });
  },
])(
  "refuses mismatched or ambiguous native TCP target evidence (%#)",
  (change) => {
    const x = projection();
    change(x);
    expect(() => requirePrismaTargetBinding(x, expected)).toThrow();
  },
);

const mysqlExpected = {
  image: "mysql:8.4@sha256:" + "d".repeat(64),
  imageId: "sha256:" + "a".repeat(64),
  volume: "owned-mysql-data",
  port: 55521,
  containerPort: "3306/tcp",
  dataDirectory: "/var/lib/mysql",
};
const mysqlProjection = () => ({
  id: "b".repeat(64),
  running: true,
  image: mysqlExpected.image,
  imageId: mysqlExpected.imageId,
  // The MySQL image also exposes its X protocol port; nothing publishes it.
  ports: {
    "3306/tcp": [{ HostIp: "127.0.0.1", HostPort: "55521" }],
    "33060/tcp": null,
  },
  mounts: [
    {
      Type: "volume",
      Name: mysqlExpected.volume,
      Destination: "/var/lib/mysql",
      RW: true,
    },
  ],
});
it("takes a MySQL-family target by its own server port and data folder", () => {
  expect(requirePrismaTargetBinding(mysqlProjection(), mysqlExpected)).toBe(
    "b".repeat(64),
  );
});
it("takes neither database's container for the other's", () => {
  const { containerPort, dataDirectory, ...postgresqlDefaults } = mysqlExpected;
  for (const asked of [
    postgresqlDefaults,
    { ...postgresqlDefaults, containerPort },
    { ...postgresqlDefaults, dataDirectory },
  ])
    expect(() => requirePrismaTargetBinding(mysqlProjection(), asked)).toThrow(
      "Native target image, loopback port or volume binding differs.",
    );
  for (const asked of [
    { ...expected, containerPort, dataDirectory },
    { ...expected, containerPort },
    { ...expected, dataDirectory },
  ])
    expect(() => requirePrismaTargetBinding(projection(), asked)).toThrow(
      "Native target image, loopback port or volume binding differs.",
    );
});
it.each([
  (x) => {
    x.running = false;
  },
  (x) => {
    x.ports["3306/tcp"][0].HostIp = "0.0.0.0";
  },
  (x) => {
    x.ports["3306/tcp"][0].HostPort = "3306";
  },
  (x) => {
    x.ports = { "5432/tcp": x.ports["3306/tcp"] };
  },
  (x) => {
    x.ports["3306/tcp"] = null;
    x.ports["33060/tcp"] = [{ HostIp: "127.0.0.1", HostPort: "55521" }];
  },
  (x) => {
    x.mounts[0].Destination = "/var/lib/postgresql/data";
  },
  (x) => {
    x.mounts[0].Name = "foreign-data";
  },
  (x) => {
    x.mounts.push({
      Type: "bind",
      Source: "/host",
      Destination: "/docker-entrypoint-initdb.d",
      RW: false,
    });
  },
])(
  "refuses a MySQL-family container that is not the exact one (%#)",
  (change) => {
    const x = mysqlProjection();
    change(x);
    expect(() => requirePrismaTargetBinding(x, mysqlExpected)).toThrow(
      "Native target image, loopback port or volume binding differs.",
    );
  },
);
