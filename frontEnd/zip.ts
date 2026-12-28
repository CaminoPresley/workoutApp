// Writes an uncompressed .zip, just enough for the two files in the docs download.

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Each number is written little-endian as [value, byte count]. */
function pack(...fields: [number, number][]): Uint8Array {
  const out: number[] = [];
  for (const [value, size] of fields) for (let i = 0; i < size; i++) out.push((value >>> (8 * i)) & 0xff);
  return Uint8Array.from(out);
}

export function zip(files: readonly { path: string; text: string }[]): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const body: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.path);
    const data = encoder.encode(file.text);
    // Version 2.0, UTF-8 names, stored, 1 January 2026, then the checksum and sizes.
    const common: [number, number][] = [[20, 2], [0x0800, 2], [0, 2], [0, 2], [0x5c21, 2], [crc32(data), 4], [data.length, 4], [data.length, 4], [name.length, 2], [0, 2]];
    const header = pack([0x04034b50, 4], ...common);
    body.push(header, name, data);
    directory.push(pack([0x02014b50, 4], [20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]), name);
    offset += header.length + name.length + data.length;
  }
  const directorySize = directory.reduce((sum, part) => sum + part.length, 0);
  const end = pack([0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [directorySize, 4], [offset, 4], [0, 2]);
  const parts = [...body, ...directory, end];
  const result = new Uint8Array(offset + directorySize + end.length);
  let at = 0;
  for (const part of parts) {
    result.set(part, at);
    at += part.length;
  }
  return result;
}
