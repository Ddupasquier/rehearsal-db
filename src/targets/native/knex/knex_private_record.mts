/**
 * Purpose: Read and write one small private record in the runtime folder, such as the
 * receipt for a database account this runtime created. A record is written once and
 * never replaced. A read takes bytes only from a regular, single-link file this user
 * owns, inside a folder only this user can open, and only when neither changed while
 * it was read. The caller checks what the record says.
 */
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join } from "node:path";
import { holdPathAncestry } from "../../../shared/held_path_ancestry.mjs";

export const KNEX_PRIVATE_RECORD_MAXIMUM_BYTES = 4096;

const FILENAME = /^[a-z0-9][a-z0-9-]{0,63}\.json$/u;

const privateParent = async (directory: string, invalid: () => Error) => {
  const value = await lstat(directory);
  if (
    !value.isDirectory() ||
    value.isSymbolicLink() ||
    value.uid !== process.getuid?.() ||
    (value.mode & 0o077) !== 0
  )
    throw invalid();
  return value;
};

/** The record's text, or null when no record was ever written. */
export const readKnexPrivateRecord = async (
  directory: string,
  filename: string,
  invalid: () => Error,
): Promise<string | null> => {
  if (!FILENAME.test(filename)) throw invalid();
  const held = await holdPathAncestry(directory);
  try {
    await privateParent(directory, invalid);
    const path = join(directory, filename);
    let leaf;
    try {
      leaf = await lstat(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw invalid();
    }
    let fd;
    try {
      fd = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } catch {
      throw invalid();
    }
    try {
      const before = await fd.stat();
      if (
        !before.isFile() ||
        before.nlink !== 1 ||
        before.uid !== process.getuid?.() ||
        (before.mode & 0o077) !== 0 ||
        before.size < 1 ||
        before.size > KNEX_PRIVATE_RECORD_MAXIMUM_BYTES ||
        before.ino !== leaf.ino ||
        before.dev !== leaf.dev
      )
        throw invalid();
      const bytes = Buffer.alloc(before.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const next = await fd.read(
          bytes,
          offset,
          bytes.length - offset,
          offset,
        );
        if (!next.bytesRead) break;
        offset += next.bytesRead;
      }
      const after = await fd.stat(),
        fresh = await lstat(path);
      if (
        offset !== before.size ||
        [after, fresh].some(
          (value) =>
            !value.isFile() ||
            value.isSymbolicLink() ||
            value.nlink !== 1 ||
            value.ino !== before.ino ||
            value.dev !== before.dev ||
            value.size !== before.size ||
            value.mtimeMs !== before.mtimeMs ||
            value.ctimeMs !== before.ctimeMs ||
            value.mode !== before.mode ||
            value.uid !== before.uid,
        )
      )
        throw invalid();
      await held.assertUnchanged();
      try {
        return new TextDecoder("utf8", { fatal: true }).decode(
          bytes.subarray(0, offset),
        );
      } catch {
        throw invalid();
      }
    } finally {
      await fd.close();
    }
  } finally {
    await held.close();
  }
};

/** Create the record; an existing one is never replaced. */
export const writeKnexPrivateRecord = async (
  directory: string,
  filename: string,
  source: string,
  invalid: () => Error,
): Promise<void> => {
  const size = Buffer.byteLength(source);
  if (
    !FILENAME.test(filename) ||
    size < 1 ||
    size > KNEX_PRIVATE_RECORD_MAXIMUM_BYTES
  )
    throw invalid();
  const held = await holdPathAncestry(directory);
  try {
    const before = await privateParent(directory, invalid);
    await held.assertUnchanged();
    const fd = await open(
      join(directory, filename),
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await fd.writeFile(source);
      await fd.sync();
    } finally {
      await fd.close();
    }
    const after = await privateParent(directory, invalid);
    if (
      before.ino !== after.ino ||
      before.dev !== after.dev ||
      (await realpath(directory)) !== directory
    )
      throw invalid();
  } finally {
    await held.close();
  }
};
