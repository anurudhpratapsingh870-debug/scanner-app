package com.novascan.app.ocr

enum class DiffLineType {
    EQUAL,
    ADDED,
    REMOVED
}

data class DiffLine(
    val type: DiffLineType,
    val text: String
)

/**
 * Pure Longest Common Subsequence (LCS) line-by-line document comparison engine
 * for highlighting clause additions and removals between contract or invoice versions.
 */
object DocumentDiffEngine {

    fun computeLineDiff(originalText: String, revisedText: String): List<DiffLine> {
        val a = originalText.lines()
        val b = revisedText.lines()
        val m = a.size
        val n = b.size

        val dp = Array(m + 1) { IntArray(n + 1) }
        for (i in m - 1 downTo 0) {
            for (j in n - 1 downTo 0) {
                dp[i][j] = if (a[i] == b[j]) {
                    dp[i + 1][j + 1] + 1
                } else {
                    maxOf(dp[i + 1][j], dp[i][j + 1])
                }
            }
        }

        val diff = ArrayList<DiffLine>()
        var i = 0
        var j = 0
        while (i < m && j < n) {
            when {
                a[i] == b[j] -> {
                    diff.add(DiffLine(DiffLineType.EQUAL, a[i]))
                    i++
                    j++
                }
                dp[i + 1][j] >= dp[i][j + 1] -> {
                    diff.add(DiffLine(DiffLineType.REMOVED, a[i]))
                    i++
                }
                else -> {
                    diff.add(DiffLine(DiffLineType.ADDED, b[j]))
                    j++
                }
            }
        }
        while (i < m) {
            diff.add(DiffLine(DiffLineType.REMOVED, a[i++]))
        }
        while (j < n) {
            diff.add(DiffLine(DiffLineType.ADDED, b[j++]))
        }
        return diff
    }
}
