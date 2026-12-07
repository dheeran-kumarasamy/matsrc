export type ZipArchiveEntry = {
  /** Desired filename inside the ZIP archive (sanitized automatically). */
  name: string;
  data: Buffer | Uint8Array;
};

// Standard IEEE 802.3 CRC-32 lookup table (generated once at module load).
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buffer: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC32_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Strips path separators and unsafe characters from a ZIP entry filename
 * and guarantees a clean leaf filename.
 */
export function sanitizeZipEntryName(rawName: string, fallback = "document.bin"): string {
  const leaf = rawName
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    ?.replace(/[\x00-\x1f<>:"|?*]/g, "_")
    .trim();

  if (!leaf || leaf === "." || leaf === "..") {
    return fallback;
  }
  return leaf.slice(0, 180);
}

function deduplicateEntryName(candidate: string, usedLowerNames: Set<string>): string {
  const normalizedKey = candidate.toLowerCase();
  if (!usedLowerNames.has(normalizedKey)) {
    usedLowerNames.add(normalizedKey);
    return candidate;
  }

  const dotIdx = candidate.lastIndexOf(".");
  const hasExt = dotIdx > 0;
  const stem = hasExt ? candidate.slice(0, dotIdx) : candidate;
  const ext = hasExt ? candidate.slice(dotIdx) : "";

  let counter = 2;
  while (true) {
    const attempt = `${stem} (${counter})${ext}`;
    const attemptKey = attempt.toLowerCase();
    if (!usedLowerNames.has(attemptKey)) {
      usedLowerNames.add(attemptKey);
      return attempt;
    }
    counter++;
  }
}

function toDosTimeAndDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const seconds = Math.floor(date.getSeconds() / 2);

  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Creates a standard PKZIP archive buffer using method 0 (STORE) and IEEE 802.3
 * CRC-32 checksums with zero Node built-in or external dependencies so it is
 * safe across Edge/Node bundles (already-compressed PDFs and images store
 * cleanly without double-compression overhead). Entry names are sanitized and
 * deduplicated case-insensitively.
 */
export function createZipArchive(entries: ZipArchiveEntry[], timestamp = new Date()): Buffer {
  const usedNames = new Set<string>();
  const { dosTime, dosDate } = toDosTimeAndDate(timestamp);

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (let i = 0; i < entries.length; i++) {
    const rawBuffer: Buffer = Buffer.isBuffer(entries[i].data)
      ? (entries[i].data as Buffer)
      : Buffer.from(entries[i].data);
    const safeName = deduplicateEntryName(
      sanitizeZipEntryName(entries[i].name, `file-${i + 1}.bin`),
      usedNames
    );
    const nameBytes = Buffer.from(safeName, "utf8");
    const checksum = crc32(rawBuffer);

    // Local file header (30 bytes) + filename + payload (method 0 = STORE)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // Bit 11 = UTF-8 filename flag
    localHeader.writeUInt16LE(0, 8); // Compression method: 0 = STORE
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(rawBuffer.length, 18);
    localHeader.writeUInt32LE(rawBuffer.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra field length

    localParts.push(localHeader, nameBytes, rawBuffer);

    // Central directory file header (46 bytes) + filename
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
    centralHeader.writeUInt16LE(20, 4); // Version made by
    centralHeader.writeUInt16LE(20, 6); // Version needed to extract
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(0, 10); // Compression method: 0 = STORE
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(rawBuffer.length, 20);
    centralHeader.writeUInt32LE(rawBuffer.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30); // Extra length
    centralHeader.writeUInt16LE(0, 32); // File comment length
    centralHeader.writeUInt16LE(0, 34); // Disk number start
    centralHeader.writeUInt16LE(0, 36); // Internal attributes
    centralHeader.writeUInt32LE(0, 38); // External attributes
    centralHeader.writeUInt32LE(offset, 42); // Relative offset of local header

    centralParts.push(centralHeader, nameBytes);

    offset += localHeader.length + nameBytes.length + rawBuffer.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0); // End of central directory signature
  endRecord.writeUInt16LE(0, 4); // Number of this disk
  endRecord.writeUInt16LE(0, 6); // Disk where central directory starts
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDirectory.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20); // Comment length

  return Buffer.concat([...localParts, centralDirectory, endRecord]);
}
