import type { DocumentRecord } from '../types/document';

type DocTable = DocumentRecord['intelligence']['tables'][number];

const textEncoder = new TextEncoder();

// Standard IEEE 802.3 CRC-32 lookup table for valid ZIP binary archives
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export interface ZipEntryInput {
  name: string;
  content: string | Uint8Array;
}

/**
 * Builds a standards-compliant uncompressed (Store method 0) ZIP archive
 * compatible with Microsoft Word (.docx), Microsoft Excel (.xlsx), LibreOffice, and Google Docs.
 */
export function buildZipArchive(entries: ZipEntryInput[]): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = textEncoder.encode(entry.name);
    const dataBytes =
      typeof entry.content === 'string' ? textEncoder.encode(entry.content) : entry.content;
    const checksum = crc32(dataBytes);

    // Local File Header (30 bytes + filename)
    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true); // Local file header signature
    lv.setUint16(4, 20, true); // Version needed (2.0)
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Compression: Store (0)
    lv.setUint16(10, 0, true); // Mod time
    lv.setUint16(12, 0x5421, true); // Mod date
    lv.setUint32(14, checksum, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, dataBytes);

    // Central Directory File Header (46 bytes + filename)
    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true); // Central directory signature
    cv.setUint16(4, 20, true); // Version made by
    cv.setUint16(6, 20, true); // Version needed
    cv.setUint16(8, 0x0800, true); // UTF-8 flag
    cv.setUint16(10, 0, true); // Store
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, checksum, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);
    centralParts.push(centralHeader);

    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true); // End of central directory signature
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const output = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of localParts) {
    output.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    output.set(part, cursor);
    cursor += part.length;
  }
  output.set(eocd, cursor);
  return output;
}

export function escapeXml(raw: string): string {
  return raw
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildDocxParagraph(text: string, opts?: { bold?: boolean; sizeHalfPt?: number; colorHex?: string }): string {
  const rPr: string[] = [];
  if (opts?.bold) rPr.push('<w:b/>');
  if (opts?.sizeHalfPt) rPr.push(`<w:sz w:val="${opts.sizeHalfPt}"/><w:szCs w:val="${opts.sizeHalfPt}"/>`);
  if (opts?.colorHex) rPr.push(`<w:color w:val="${opts.colorHex}"/>`);
  const rPrXml = rPr.length > 0 ? `<w:rPr>${rPr.join('')}</w:rPr>` : '';
  return `<w:p><w:r>${rPrXml}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

function buildDocxTable(table: DocTable): string {
  const allRows = [table.headers, ...table.rows];
  const rowsXml = allRows
    .map((row, rowIdx) => {
      const cellsXml = row
        .map((cell: string) => {
          const isHeader = rowIdx === 0;
          const shading = isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="F4F4F6"/>' : '';
          return `<w:tc><w:tcPr>${shading}</w:tcPr>${buildDocxParagraph(cell, {
            bold: isHeader,
            sizeHalfPt: 20,
          })}</w:tc>`;
        })
        .join('');
      return `<w:tr>${cellsXml}</w:tr>`;
    })
    .join('');

  return `<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/><w:bottom w:val="single" w:sz="4" w:space="0" w:color="CCCCCC"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="E4E4E7"/></w:tblBorders></w:tblPr>${rowsXml}</w:tbl>`;
}

/**
 * Generates a real Microsoft Word (.docx) OpenXML binary from a scanned document's OCR text and tables.
 */
export function buildDocxFromDocument(doc: DocumentRecord): Uint8Array {
  const paragraphs: string[] = [];
  paragraphs.push(
    buildDocxParagraph(doc.title.replace(/\.pdf$/i, ''), {
      bold: true,
      sizeHalfPt: 34,
      colorHex: '111114',
    })
  );
  paragraphs.push(
    buildDocxParagraph(
      `Document Type: ${doc.docType}  |  Folder: ${doc.folder}  |  Pages: ${doc.pages.length}  |  Exported by NOVA SCAN`,
      { sizeHalfPt: 18, colorHex: '71717A' }
    )
  );

  if (doc.intelligence.summary) {
    paragraphs.push(buildDocxParagraph('Executive Summary', { bold: true, sizeHalfPt: 24, colorHex: 'C83E14' }));
    paragraphs.push(buildDocxParagraph(doc.intelligence.summary, { sizeHalfPt: 21 }));
  }

  doc.pages.forEach((page, idx) => {
    paragraphs.push(
      buildDocxParagraph(`Page ${idx + 1}`, { bold: true, sizeHalfPt: 24, colorHex: '111114' })
    );
    const lines = (page.ocrText || '(No extracted text on this page)').split(/\r?\n/);
    for (const line of lines) {
      paragraphs.push(buildDocxParagraph(line, { sizeHalfPt: 21 }));
    }
  });

  if (doc.intelligence.tables.length > 0) {
    paragraphs.push(buildDocxParagraph('Extracted Tables', { bold: true, sizeHalfPt: 24, colorHex: 'C83E14' }));
    for (const tbl of doc.intelligence.tables) {
      if (tbl.title) {
        paragraphs.push(buildDocxParagraph(tbl.title, { bold: true, sizeHalfPt: 21 }));
      }
      paragraphs.push(buildDocxTable(tbl));
    }
  }

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs.join('\n    ')}
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  return buildZipArchive([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'word/document.xml', content: documentXml },
  ]);
}

function columnIndexToLetter(idx: number): string {
  let n = idx + 1;
  let result = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    result = String.fromCharCode(65 + rem) + result;
    n = Math.floor((n - 1) / 26);
  }
  return result;
}

/**
 * Generates a real Microsoft Excel (.xlsx) OpenXML workbook from tabular rows (or document OCR lines).
 */
export function buildXlsxFromRows(sheetName: string, headers: string[], rows: string[][]): Uint8Array {
  const safeSheet = escapeXml(sheetName.replace(/[\\/?*[\]:]/g, '').slice(0, 31) || 'Sheet1');
  const allRows = [headers, ...rows];

  const rowsXml = allRows
    .map((row, rIdx) => {
      const rowNum = rIdx + 1;
      const cellsXml = row
        .map((cell, cIdx) => {
          const ref = `${columnIndexToLetter(cIdx)}${rowNum}`;
          const trimmed = cell.trim();
          const styleAttr = rIdx === 0 ? ' s="1"' : '';
          // Detect clean numeric values (skipping formulas or formatted currency)
          if (rIdx > 0 && /^-?\d+(\.\d+)?$/.test(trimmed)) {
            return `<c r="${ref}"${styleAttr}><v>${trimmed}</v></c>`;
          }
          // Neutralize leading spreadsheet formula characters for safety
          const safeCell = /^[=+\-@]/.test(trimmed) ? `'${cell}` : cell;
          return `<c r="${ref}" t="inlineStr"${styleAttr}><is><t xml:space="preserve">${escapeXml(safeCell)}</t></is></c>`;
        })
        .join('');
      return `<row r="${rowNum}">${cellsXml}</row>`;
    })
    .join('\n    ');

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    ${rowsXml}
  </sheetData>
</worksheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="${safeSheet}" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF111114"/></patternFill></fill>
  </fills>
  <borders count="1"><border/></borders>
  <cellXfs count="2">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1"/>
  </cellXfs>
</styleSheet>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  return buildZipArchive([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
    { name: 'xl/styles.xml', content: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
  ]);
}

export function buildXlsxFromDocument(doc: DocumentRecord): Uint8Array {
  if (doc.intelligence.tables.length > 0) {
    const first = doc.intelligence.tables[0];
    return buildXlsxFromRows(first.title || doc.title, first.headers, first.rows);
  }
  if (doc.intelligence.receipt?.lineItems?.length) {
    const rows = doc.intelligence.receipt.lineItems.map((li) => [
      doc.intelligence.receipt?.merchant || doc.title,
      doc.intelligence.receipt?.date || '',
      li.description,
      li.amount,
    ]);
    return buildXlsxFromRows('Receipt Items', ['Merchant', 'Date', 'Description', 'Amount'], rows);
  }
  const rows: string[][] = [];
  doc.pages.forEach((p, idx) => {
    const lines = (p.ocrText || '').split(/\r?\n/).filter((l) => l.trim().length > 0);
    lines.forEach((line, lineIdx) => {
      rows.push([String(idx + 1), String(lineIdx + 1), line]);
    });
  });
  return buildXlsxFromRows(doc.title, ['Page', 'Line', 'Extracted Text'], rows.length ? rows : [['1', '1', '(Empty)']]);
}
