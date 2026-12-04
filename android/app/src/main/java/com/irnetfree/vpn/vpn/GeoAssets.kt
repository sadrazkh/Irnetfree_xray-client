package com.irnetfree.vpn.vpn

import android.content.Context
import java.io.File

/**
 * The single answer to "can the core resolve geosite:/geoip: rules?".
 *
 * Xray needs the routing data files geoip.dat / geosite.dat. The APK carries
 * them as assets (android/scripts/fetch-libs.sh fetches them beside libv2ray);
 * XrayCore.prepareAssets copies them into the app's files dir, which is where
 * the core is told to look. Both the config builder and the Routing screen ask
 * here, so a build without the files degrades honestly: the geo rules are
 * dropped and the screen says so.
 */
object GeoAssets {
    const val GEOIP = "geoip.dat"
    const val GEOSITE = "geosite.dat"
    /** Holds the package's lastUpdateTime for which the two files were copied (XrayCore.prepareAssets). */
    const val STAMP = "geo.stamp"

    /** True only when BOTH data files are actually there and non-empty. */
    fun available(ctx: Context): Boolean = inFilesDir(ctx) || inApkAssets(ctx)

    fun inFilesDir(ctx: Context): Boolean = runCatching {
        File(ctx.filesDir, GEOIP).length() > 0L && File(ctx.filesDir, GEOSITE).length() > 0L
    }.getOrDefault(false)

    fun inApkAssets(ctx: Context): Boolean = runCatching {
        val names = ctx.assets.list("")?.toList() ?: emptyList()
        names.contains(GEOIP) && names.contains(GEOSITE)
    }.getOrDefault(false)
}
