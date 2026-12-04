package com.irnetfree.vpn.vpn

import android.content.Context
import java.io.File

/**
 * Runs the bundled sing-box CLI as a subprocess (the alternate per-config core):
 * `libsingbox.so`, launched with a socks-inbound-only config, exactly like the
 * Xray path. Start, watch and stop are SubprocessCore's. Only bundled for
 * arm64-v8a by default; other ABIs fall back to Xray.
 */
class SingboxCore(launcher: SubprocessCore.Launcher = SubprocessCore.DEVICE) :
    SubprocessCore("sing-box", SO_NAME, "using Xray", "SingboxCore", launcher) {

    override fun configFile(socksPort: Int): String = configName(socksPort)

    override fun argv(bin: File, cfg: File, filesDir: File): List<String> =
        listOf(bin.absolutePath, "run", "-c", cfg.absolutePath, "-D", filesDir.absolutePath)

    companion object {
        private const val SO_NAME = "libsingbox.so"

        /** The config file of a sing-box on [socksPort], in filesDir: one per port, so two cores never share one. */
        fun configName(socksPort: Int): String = "singbox-$socksPort.json"

        /** The executable shipped as a jniLib, or null if not bundled/executable. */
        fun binary(ctx: Context): File? = SubprocessCore.executable(SubprocessCore.libDir(ctx), SO_NAME)

        fun available(ctx: Context): Boolean = binary(ctx) != null
    }
}
