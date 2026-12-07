package com.novascan.app.export

import android.content.Context
import com.novascan.app.data.local.DocumentWithPages
import dagger.hilt.android.qualifiers.ApplicationContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream
import javax.inject.Inject
import javax.inject.Singleton

/**
 * Native offline Microsoft Word (.docx) and Microsoft Excel (.xlsx) OpenXML exporter.
 * Writes standards-compliant OOXML ZIP archives using Android's built-in ZipOutputStream
 * with strict XML escaping and spreadsheet formula-injection neutralization.
 */
@Singleton
class NativeOfficeExporter @Inject constructor(
    @ApplicationContext private val context: Context
) {
    private val exportDir: File by lazy {
        File(context.cacheDir, "exports").apply { mkdirs() }
    }

    suspend fun exportToDocx(docWithPages: DocumentWithPages): File = withContext(Dispatchers.IO) {
        val baseName = docWithPages.document.title.removeSuffix(".pdf").replace(Regex("[^a-zA-Z0-9._-]"), "_")
        val outFile = File(exportDir, "$baseName.docx")
        val tmpFile = File(exportDir, "$baseName.docx.tmp")

        val bodyXml = buildString {
            append(docxParagraph(docWithPages.document.title.removeSuffix(".pdf"), bold = true, sizeHalfPt = 34, colorHex = "111114"))
            append(
                docxParagraph(
                    "Type: ${docWithPages.document.docType} | Folder: ${docWithPages.document.folder} | Pages: ${docWithPages.orderedPages.size}",
                    sizeHalfPt = 18,
                    colorHex = "71717A"
                )
            )
            docWithPages.orderedPages.forEachIndexed { idx, page ->
                append(docxParagraph("Page ${idx + 1}", bold = true, sizeHalfPt = 24, colorHex = "C83E14"))
                val lines = page.ocrText.ifBlank { "(No extracted text)" }.lines()
                lines.forEach { line -> append(docxParagraph(line, sizeHalfPt = 21)) }
            }
        }

        val documentXml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    $bodyXml
    <w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>
  </w:body>
</w:document>"""

        val contentTypes = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"""

        val rootRels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"""

        writeZipAtomically(
            tmpFile,
            outFile,
            listOf(
                "[Content_Types].xml" to contentTypes,
                "_rels/.rels" to rootRels,
                "word/document.xml" to documentXml
            )
        )
        outFile
    }

    suspend fun exportRowsToXlsx(
        fileNamePrefix: String,
        sheetName: String,
        headers: List<String>,
        rows: List<List<String>>
    ): File = withContext(Dispatchers.IO) {
        val cleanPrefix = fileNamePrefix.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        val outFile = File(exportDir, "$cleanPrefix.xlsx")
        val tmpFile = File(exportDir, "$cleanPrefix.xlsx.tmp")

        val safeSheet = escapeXml(sheetName.replace(Regex("[\\\\/?*\\[\\]:]"), "").take(31).ifBlank { "Sheet1" })
        val allRows = listOf(headers) + rows
        val rowsXml = allRows.mapIndexed { rIdx, row ->
            val rowNum = rIdx + 1
            val cells = row.mapIndexed { cIdx, raw ->
                val ref = "${colLetter(cIdx)}$rowNum"
                val trimmed = raw.trim()
                val styleAttr = if (rIdx == 0) """ s="1"""" else ""
                if (rIdx > 0 && trimmed.matches(Regex("^-?\\d+(\\.\\d+)?$"))) {
                    """<c r="$ref"$styleAttr><v>$trimmed</v></c>"""
                } else {
                    val neutralized = neutralizeFormula(raw)
                    """<c r="$ref" t="inlineStr"$styleAttr><is><t xml:space="preserve">${escapeXml(neutralized)}</t></is></c>"""
                }
            }.joinToString("")
            """<row r="$rowNum">$cells</row>"""
        }.joinToString("\n")

        val sheetXml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>$rowsXml</sheetData>
</worksheet>"""

        val workbookXml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="$safeSheet" sheetId="1" r:id="rId1"/></sheets>
</workbook>"""

        val wbRels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"""

        val stylesXml = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
  <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF111114"/></patternFill></fill></fills>
  <borders count="1"><border/></borders>
  <cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1"/></cellXfs>
</styleSheet>"""

        val contentTypes = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>"""

        val rootRels = """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"""

        writeZipAtomically(
            tmpFile,
            outFile,
            listOf(
                "[Content_Types].xml" to contentTypes,
                "_rels/.rels" to rootRels,
                "xl/workbook.xml" to workbookXml,
                "xl/_rels/workbook.xml.rels" to wbRels,
                "xl/styles.xml" to stylesXml,
                "xl/worksheets/sheet1.xml" to sheetXml
            )
        )
        outFile
    }

    private fun writeZipAtomically(tmp: File, target: File, entries: List<Pair<String, String>>) {
        ZipOutputStream(FileOutputStream(tmp)).use { zos ->
            entries.forEach { (name, content) ->
                zos.putNextEntry(ZipEntry(name))
                zos.write(content.toByteArray(Charsets.UTF_8))
                zos.closeEntry()
            }
        }
        if (target.exists()) target.delete()
        tmp.renameTo(target)
    }

    companion object {
        fun escapeXml(raw: String): String = raw
            .replace(Regex("[\\x00-\\x08\\x0B\\x0C\\x0E-\\x1F]"), "")
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
            .replace("\"", "&quot;")
            .replace("'", "&apos;")

        fun neutralizeFormula(raw: String): String {
            val t = raw.trimStart()
            return if (t.isNotEmpty() && (t[0] == '=' || t[0] == '+' || t[0] == '-' || t[0] == '@')) {
                "'$raw"
            } else {
                raw
            }
        }

        private fun colLetter(idx: Int): String {
            var n = idx + 1
            val sb = StringBuilder()
            while (n > 0) {
                val rem = (n - 1) % 26
                sb.insert(0, ('A'.code + rem).toChar())
                n = (n - 1) / 26
            }
            return sb.toString()
        }

        private fun docxParagraph(
            text: String,
            bold: Boolean = false,
            sizeHalfPt: Int? = null,
            colorHex: String? = null
        ): String {
            val rPr = buildString {
                if (bold) append("<w:b/>")
                if (sizeHalfPt != null) append("""<w:sz w:val="$sizeHalfPt"/><w:szCs w:val="$sizeHalfPt"/>""")
                if (colorHex != null) append("""<w:color w:val="$colorHex"/>""")
            }
            val rPrTag = if (rPr.isNotEmpty()) "<w:rPr>$rPr</w:rPr>" else ""
            return """<w:p><w:r>$rPrTag<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>"""
        }
    }
}
