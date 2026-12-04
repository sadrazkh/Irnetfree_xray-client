package com.irnetfree.vpn.net

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * A server test's upload leg (plan 04 R17, the owner's OQ-24, 2026-12-04):
 * 200 KB, and none at all after a download leg that failed.
 */
class DiagnosticsTest {

    @Test fun aTestUploads200KB() {
        assertEquals(200_000, Diagnostics.UPLOAD_BYTES)
    }

    @Test fun afterAFailedDownloadTheUploadIsNotRun_andSaysSo() {
        var ran = 0
        // the round trip failed: no upload, and null — "not run" — not -1 (a failure) nor 0
        assertNull(Diagnostics.uploadAfter(-1L) { ran++; 900L })
        // not measured at all: not run either
        assertNull(Diagnostics.uploadAfter(null) { ran++; 900L })
        assertEquals("the upload was never started", 0, ran)
    }

    @Test fun afterADownloadThatAnsweredTheUploadRuns_itsOwnFailureStillReadsAsOne() {
        var ran = 0
        assertEquals(900L, Diagnostics.uploadAfter(250L) { ran++; 900L })
        assertEquals(-1L, Diagnostics.uploadAfter(0L) { ran++; -1L })
        assertEquals(2, ran)
    }
}
