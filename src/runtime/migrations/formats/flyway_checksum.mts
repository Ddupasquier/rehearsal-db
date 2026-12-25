/**
 * Flyway 13.15.0's migration checksum (`ChecksumCalculator`), on its own so the
 * SQLite worker can compute it without the PostgreSQL parts of the Flyway format.
 */
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/**
 * Flyway's checksum: CRC-32 over each line's UTF-8 bytes, without line endings and
 * without a leading byte order mark, as a signed 32-bit integer.
 */
export const flywayChecksum = (text: string): number => {
  const lines = text.split(/\r\n|\r|\n/u);
  if (lines.at(-1) === "") lines.pop();
  if (lines.length > 0 && lines[0]!.startsWith("\ufeff"))
    lines[0] = lines[0]!.slice(1);
  let crc = 0xffffffff;
  for (const line of lines)
    for (const byte of Buffer.from(line, "utf8"))
      crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) | 0;
};
