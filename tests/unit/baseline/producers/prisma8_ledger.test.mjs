import { expect, it } from "vitest";
import {
  normalizePrisma8Ledger,
  verifyPrisma8Ledger,
} from "../../../../dist/src/baseline/producers/prisma8_ledger.mjs";
const a = "a".repeat(64),
  b = "b".repeat(64),
  c = "c".repeat(64),
  p = "d".repeat(64);
const row = (
  name,
  migration_hash,
  origin_core_hash,
  destination_core_hash,
) => ({
  space: "app",
  migration_name: name,
  migration_hash,
  origin_core_hash,
  destination_core_hash,
});
const input = () => ({
  marker: {
    space: "app",
    core_hash: c,
    profile_hash: p,
    invariants: [],
    meta: {},
  },
  ledger: [row("initial", a, null, b), row("candidate", b, b, c)],
});
const entries = [
  {
    name: "initial",
    nativeIdentity: { migrationHash: a, to: b },
    review: { from: null },
  },
  {
    name: "candidate",
    nativeIdentity: { migrationHash: b, to: c },
    review: { from: b },
  },
];
it("validates the exact app graph prefix and frozen marker without mutating input", () => {
  const x = input(),
    before = JSON.stringify(x),
    result = verifyPrisma8Ledger({
      value: x,
      entries,
      profileHash: p,
      complete: true,
    });
  expect(JSON.stringify(x)).toBe(before);
  expect(Object.isFrozen(result)).toBe(true);
  expect(Object.isFrozen(result.ledger[0])).toBe(true);
  const prefix = {
    marker: {
      space: "app",
      core_hash: b,
      profile_hash: p,
      invariants: [],
      meta: {},
    },
    ledger: x.ledger.slice(0, 1),
  };
  expect(
    verifyPrisma8Ledger({ value: prefix, entries, profileHash: p }).ledger,
  ).toHaveLength(1);
  expect(() =>
    verifyPrisma8Ledger({
      value: prefix,
      entries,
      profileHash: p,
      complete: true,
    }),
  ).toThrow();
});
it.each([
  (x) => {
    x.marker.space = "extension";
  },
  (x) => {
    x.marker.core_hash = a;
  },
  (x) => {
    x.marker.profile_hash = "empty";
  },
  (x) => {
    x.ledger.reverse();
  },
  (x) => {
    x.ledger[1].origin_core_hash = "empty";
  },
  (x) => {
    x.ledger[1].origin_core_hash = null;
  },
  (x) => {
    x.ledger[1].migration_hash = a;
  },
  (x) => {
    x.ledger[0].migration_name = "../secret";
  },
  (x) => {
    x.ledger[0].operations = "SECRET";
  },
  (x) => {
    x.ledger = [];
  },
  (x) => {
    x.marker.extra = true;
  },
])(
  "refuses malformed, divergent and unsupported ledger data with fixed errors",
  (change) => {
    const x = input();
    change(x);
    expect(() => normalizePrisma8Ledger(x)).toThrow(
      "Prisma 8 marker or migration ledger is malformed",
    );
  },
);
it("binds native names, hashes, origins, destinations and profile to reviewed source", () => {
  for (const edit of [
    (x) => (x[0].name = "other"),
    (x) => (x[0].nativeIdentity.migrationHash = c),
    (x) => (x[1].review.from = a),
    (x) => (x[1].nativeIdentity.to = a),
  ]) {
    const changed = structuredClone(entries);
    edit(changed);
    expect(() =>
      verifyPrisma8Ledger({ value: input(), entries: changed, profileHash: p }),
    ).toThrow();
  }
  expect(() =>
    verifyPrisma8Ledger({ value: input(), entries, profileHash: a }),
  ).toThrow();
});

it("normalizes only the pinned empty-origin sentinel", () => {
  const x = input();
  x.ledger[0].origin_core_hash = "empty";
  expect(normalizePrisma8Ledger(x).ledger[0].origin_core_hash).toBeNull();
});
it.each([undefined, [], false, "private", { policies: { change: "safe" } }])(
  "refuses unreviewed database marker metadata %j",
  (meta) => {
    const x = input();
    x.marker.meta = meta;
    expect(() => normalizePrisma8Ledger(x)).toThrow();
  },
);
it("accepts only default marker policy representations", () => {
  const x = input();
  x.marker.meta = null;
  expect(normalizePrisma8Ledger(x).marker.meta).toBeNull();
  x.marker.meta = {};
  expect(normalizePrisma8Ledger(x).marker.meta).toEqual({});
});
