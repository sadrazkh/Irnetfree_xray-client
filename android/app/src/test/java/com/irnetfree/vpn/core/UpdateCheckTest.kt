package com.irnetfree.vpn.core

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UpdateCheckTest {
    @Test fun newerVersions() {
        assertTrue(UpdateCheck.newer("v1.18.1", "1.18.0"))
        assertTrue(UpdateCheck.newer("v1.19.0", "1.18.9"))
        assertTrue(UpdateCheck.newer("v2.0.0", "1.18.0"))
        assertTrue(UpdateCheck.newer("v1.18.0", "1.18.0-beta.1"))   // a release ranks above its pre-releases
        assertFalse(UpdateCheck.newer("v1.18.0", "1.18.0"))
        assertFalse(UpdateCheck.newer("v1.17.0", "1.18.0"))
        assertFalse(UpdateCheck.newer("v1.18.0-beta.1", "1.18.0"))
        assertFalse(UpdateCheck.newer("garbage", "1.18.0"))
        assertFalse(UpdateCheck.newer("v1.18.1", ""))
    }

    @Test fun dueOncePerDay() {
        assertTrue(UpdateCheck.due(0L, 1_000L))
        assertFalse(UpdateCheck.due(1_000L, 1_000L + UpdateCheck.EVERY_MS - 1))
        assertTrue(UpdateCheck.due(1_000L, 1_000L + UpdateCheck.EVERY_MS))
        assertTrue(UpdateCheck.due(5_000L, 1_000L))   // a clock set back: ask again
    }

    @Test fun downloadUrlPrefersTheApk() {
        val rel = JSONObject().put("html_url", "https://github.com/x/y/releases/tag/v1.18.1")
            .put("assets", JSONArray()
                .put(JSONObject().put("name", "IRNetFree-Setup-1.18.1.exe").put("browser_download_url", "https://e/exe"))
                .put(JSONObject().put("name", "IRNetFree-1.18.1.apk").put("browser_download_url", "https://e/apk")))
        assertEquals("https://e/apk", UpdateCheck.downloadUrl(rel))
        assertEquals("https://github.com/x/y/releases/tag/v1.18.1",
            UpdateCheck.downloadUrl(JSONObject().put("html_url", "https://github.com/x/y/releases/tag/v1.18.1")))
        // a release before the split: its one APK, whatever the phone
        assertEquals("https://e/apk", UpdateCheck.downloadUrl(rel, listOf("arm64-v8a", "armeabi-v7a", "armeabi")))
    }

    /** A release from v1.48.0 on, its APKs in the order GitHub lists them (by name). */
    private fun split(): JSONObject {
        val assets = JSONArray()
        for (name in listOf("IRNetFree-1.48.0-amd64.deb", "IRNetFree-1.48.0.apk", "IRNetFree-arm64-v8a-1.48.0.apk",
                "IRNetFree-armeabi-v7a-1.48.0.apk", "IRNetFree-Setup-1.48.0.exe", "IRNetFree-x86_64-1.48.0.apk"))
            assets.put(JSONObject().put("name", name).put("browser_download_url", "https://e/$name"))
        return JSONObject().put("html_url", "https://github.com/x/y/releases/tag/v1.48.0").put("assets", assets)
    }

    @Test fun downloadUrlTakesThePhonesOwnApk() {
        val rel = split()
        // Build.SUPPORTED_ABIS, best first, as phones report them
        assertEquals("https://e/IRNetFree-arm64-v8a-1.48.0.apk", UpdateCheck.downloadUrl(rel, listOf("arm64-v8a", "armeabi-v7a", "armeabi")))
        assertEquals("https://e/IRNetFree-armeabi-v7a-1.48.0.apk", UpdateCheck.downloadUrl(rel, listOf("armeabi-v7a", "armeabi")))
        assertEquals("https://e/IRNetFree-x86_64-1.48.0.apk", UpdateCheck.downloadUrl(rel, listOf("x86_64", "x86", "arm64-v8a")))
        // no APK of its own (a 32-bit x86 phone), or no ABIs known: the universal one, never another phone's
        assertEquals("https://e/IRNetFree-1.48.0.apk", UpdateCheck.downloadUrl(rel, listOf("x86")))
        assertEquals("https://e/IRNetFree-1.48.0.apk", UpdateCheck.downloadUrl(rel))
        // the ABI is read up to the version: "armeabi" is not "armeabi-v7a", nor "x86" "x86_64"
        assertEquals("https://e/IRNetFree-1.48.0.apk", UpdateCheck.downloadUrl(rel, listOf("x86", "armeabi")))
    }

    @Test fun theUniversalApkIsFoundWhereverItIsListed() {
        val assets = JSONArray()
        for (name in listOf("IRNetFree-arm64-v8a-1.48.0.apk", "IRNetFree-x86_64-1.48.0.apk", "IRNetFree-1.48.0.apk"))
            assets.put(JSONObject().put("name", name).put("browser_download_url", "https://e/$name"))
        val rel = JSONObject().put("html_url", "https://h").put("assets", assets)
        assertEquals("https://e/IRNetFree-1.48.0.apk", UpdateCheck.downloadUrl(rel, listOf("mips")))
        assertEquals("https://e/IRNetFree-arm64-v8a-1.48.0.apk", UpdateCheck.downloadUrl(rel, listOf("arm64-v8a")))
    }
}
