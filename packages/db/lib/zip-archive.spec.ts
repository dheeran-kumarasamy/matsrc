import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { createZipArchive, sanitizeZipEntryName } from "./zip-archive";

function parseZipEntries(zip: Buffer): Array<{ name: string; content: Buffer }> {
  const entries: Array<{ name: string; content: Buffer }> = [];
  let offset = 0;

  while (offset + 4 <= zip.length) {
    const sig = zip.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;

    const method = zip.readUInt16LE(offset + 8);
    const compressedSize = zip.readUInt32LE(offset + 18);
    const uncompressedSize = zip.readUInt32LE(offset + 22);
    const nameLength = zip.readUInt16LE(offset + 26);
    const extraLength = zip.readUInt16LE(offset + 28);

    const nameStart = offset + 30;
    const name = zip.subarray(nameStart, nameStart + nameLength).toString("utf8");
    const dataStart = nameStart + nameLength + extraLength;
    const payload = zip.subarray(dataStart, dataStart + compressedSize);
    const content = method === 0 ? payload : inflateRawSync(payload);

    expect(content.length).toBe(uncompressedSize);
    entries.push({ name, content });

    offset = dataStart + compressedSize;
  }

  return entries;
}

describe("sanitizeZipEntryName", () => {
  it("strips path traversal segments and unsafe filename characters", () => {
    expect(sanitizeZipEntryName("../../invoices/INV/2026:01?.pdf")).toBe("2026_01_.pdf");
    expect(sanitizeZipEntryName("...", "fallback.pdf")).toBe("...");
    expect(sanitizeZipEntryName("..", "fallback.pdf")).toBe("fallback.pdf");
    expect(sanitizeZipEntryName("folder\\sub\\Acme_PO#1.pdf")).toBe("Acme_PO#1.pdf");
  });
});

describe("createZipArchive", () => {
  it("packs multiple binary buffers into a valid PKZIP archive and deduplicates names", () => {
    const pdfA = Buffer.from("%PDF-1.4\nInvoice A content\n%%EOF", "utf8");
    const pdfB = Buffer.from("%PDF-1.4\nInvoice B content\n%%EOF", "utf8");
    const pdfDup = Buffer.from("%PDF-1.4\nDuplicate name content\n%%EOF", "utf8");

    const zip = createZipArchive([
      { name: "INV-2026-000001.pdf", data: pdfA },
      { name: "dir/INV-2026-000002.pdf", data: pdfB },
      { name: "INV-2026-000001.pdf", data: pdfDup },
    ]);

    // Ends with EOCD signature pointing cleanly at central directory
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
    expect(zip.readUInt16LE(zip.length - 12)).toBe(3);

    const parsed = parseZipEntries(zip);
    expect(parsed.map((e) => e.name)).toEqual([
      "INV-2026-000001.pdf",
      "INV-2026-000002.pdf",
      "INV-2026-000001 (2).pdf",
    ]);
    expect(parsed[0].content.equals(pdfA)).toBe(true);
    expect(parsed[1].content.equals(pdfB)).toBe(true);
    expect(parsed[2].content.equals(pdfDup)).toBe(true);
  });
});
