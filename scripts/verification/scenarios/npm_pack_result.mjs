/** Read npm's old array and current name-keyed JSON receipts without guessing an artifact. */
const failure = () =>
  new Error("npm pack did not return exactly one valid expected package.");
const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function parseSinglePackage(
  output,
  expectedName = "@rehearsal-db/core",
) {
  try {
    if (
      typeof output !== "string" ||
      output.length > 16 * 1024 * 1024 ||
      typeof expectedName !== "string" ||
      expectedName.length === 0 ||
      expectedName.length > 214
    )
      throw failure();
    const receipt = JSON.parse(output);
    let packed;
    if (Array.isArray(receipt)) {
      if (receipt.length !== 1) throw failure();
      packed = receipt[0];
    } else {
      if (
        !isRecord(receipt) ||
        Object.keys(receipt).length !== 1 ||
        !Object.hasOwn(receipt, expectedName)
      )
        throw failure();
      packed = receipt[expectedName];
    }
    if (
      !isRecord(packed) ||
      Object.hasOwn(packed, "error") ||
      packed.name !== expectedName ||
      typeof packed.version !== "string" ||
      packed.version.length > 128 ||
      /\s/u.test(packed.version) ||
      !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.test(
        packed.version,
      ) ||
      packed.id !== `${expectedName}@${packed.version}` ||
      typeof packed.filename !== "string" ||
      packed.filename.length > 512 ||
      /\s/u.test(packed.filename) ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*\.tgz$/u.test(packed.filename)
    )
      throw failure();
    return packed;
  } catch {
    throw failure();
  }
}
