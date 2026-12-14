package com.irnetfree.vpn.vpn

import android.content.Context
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * Runs the bundled Xray-PattN CLI as a subprocess — the second Xray-format core,
 * the one the desktop offers per config.
 *
 * PattN (patterniha/Xray-core) is upstream Xray with one change that matters
 * here: it does not refuse plaintext VLESS/Trojan to a public address, which
 * upstream rejects outright (validateOutboundTransportSecurity). Plenty of
 * Iranian configs are exactly that, and so is any chain with one plaintext hop —
 * on the official core they fail at config load, with an error that reads like a
 * bug in this app.
 *
 * It takes the SAME JSON ConfigBuilder already produces, so unlike sing-box it
 * needs no translator and works for every plan shape: single, chain, pool,
 * advanced. What it cannot do is take the TUN fd — a subprocess has no handle on
 * it — so it runs socks-inbound-only, exactly like the sing-box path, and
 * hev-socks5-tunnel carries the device's packets to that port (XrayVpnService).
 * Start, watch and stop are SubprocessCore's.
 *
 * arm64 only by default, so `available()` is the question every caller has to
 * ask first — everywhere else the in-process core runs instead, and says so.
 */
class XrayPattnCore(launcher: SubprocessCore.Launcher = SubprocessCore.DEVICE) :
    SubprocessCore("Xray-PattN", SO_NAME, "using the in-process core", "XrayPattnCore", launcher) {

    override fun configFile(socksPort: Int): String = "xray-pattn-$socksPort.json"

    override fun argv(bin: File, cfg: File, filesDir: File): List<String> = listOf(bin.absolutePath, "run", "-c", cfg.absolutePath)

    // The geo files live in filesDir (XrayCore.prepareAssets put them there
    // for the in-process core); a separate process finds them only through
    // XRAY_LOCATION_ASSET, and without it every geosite:/geoip: rule in the
    // config is a load error rather than a silent miss.
    override fun env(filesDir: File): Map<String, String> =
        mapOf("XRAY_LOCATION_ASSET" to filesDir.absolutePath, "HOME" to filesDir.absolutePath)

    companion object {
        private const val SO_NAME = "libxraypattn.so"

        /** How long `version` may take before it is given up (it used to be waited for without a limit). */
        const val VERSION_WAIT_MS = 3000L

        private val VERSION = Regex("Xray[^\\n]*?(\\d+\\.\\d+\\.\\d+)")

        /** The executable shipped as a jniLib, or null if not bundled/executable. */
        fun binary(ctx: Context): File? = SubprocessCore.executable(SubprocessCore.libDir(ctx), SO_NAME)

        fun available(ctx: Context): Boolean = binary(ctx) != null

        /** What `version` said once in this process; the APK's binary does not change while it runs. Blank: not asked yet, or no answer. */
        @Volatile private var known: String = ""

        /**
         * The core's own version string (More, Settings, and CoreCompat for
         * nearly every config: the server's form, Mux, mKCP, Hysteria). Blank if
         * it cannot be asked — CoreCompat then writes the newest form. Asked once
         * per process (plan 04 R3): every connect, every test that needed it and
         * the screens each started a process of their own, and waited for it
         * without a limit. A failed ask is not remembered: the next caller asks again.
         */
        fun version(ctx: Context): String {
            known.let { v: String -> if (v.isNotEmpty()) return v }
            val bin = binary(ctx) ?: return ""
            return askVersion(bin, SubprocessCore.DEVICE).also { v: String -> if (v.isNotEmpty()) known = v }
        }

        /**
         * `[bin] version`, its number, or blank — given [waitMs] to finish, then
         * killed. Its output (a few lines) is read once it has exited: far
         * below a pipe's buffer, so it cannot block on a reader.
         */
        internal fun askVersion(bin: File, launcher: SubprocessCore.Launcher, waitMs: Long = VERSION_WAIT_MS): String = try {
            val p = launcher.launch(listOf(bin.absolutePath, "version"), null, emptyMap())
            if (!p.waitFor(waitMs, TimeUnit.MILLISECONDS)) { runCatching { p.destroyForcibly() }; "" }
            else VERSION.find(p.inputStream.bufferedReader().use { r -> r.readText() })?.groupValues?.get(1) ?: ""
        } catch (t: Throwable) { "" }
    }
}
