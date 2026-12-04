package com.irnetfree.vpn.vpn

import android.content.Context
import android.util.Log
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * A core run as a child process: sing-box (SingboxCore) and Xray-PattN
 * (XrayPattnCore). Their start, watch and stop were the same eighty lines
 * twice, in the same order (plan 04 R6); what differs is the file name, the
 * command line and the environment, which each subclass says.
 *
 * The binary ships inside the APK as a jniLib (`lib….so`) because
 * nativeLibraryDir is the only place Android lets an app execute a file from;
 * filesDir is mounted noexec. It runs socks-inbound-only: the VpnService TUN
 * and hev-socks5-tunnel carry the device's packets to that port, and the app is
 * excluded from its own VPN, so the core's sockets bypass the tunnel.
 *
 * [start] returns true only once the socks port accepts a connection, so
 * "connected" never lies, and on any failure nothing it launched is left
 * running. Every failure (no binary, the port taken, an early exit, a port that
 * never opened) is written to the log (More → Logs) with the core's own output,
 * so problems can be read without adb.
 *
 * Callers are the tunnel's worker and the testers' IO threads, never the main
 * thread: the port probe connects a socket on the calling thread.
 */
abstract class SubprocessCore(
    /** How the log names the core: "sing-box", "Xray-PattN". */
    private val name: String,
    /** The executable's file name in nativeLibraryDir. */
    private val soName: String,
    /** What runs when this core is not bundled, for the log: "using Xray". */
    private val instead: String,
    /** android.util.Log's tag. */
    private val tag: String,
    private val launcher: Launcher
) {
    /** What starts a child: ProcessBuilder on a device ([DEVICE]), a fake in a JVM test. [dir] null: the app's own. */
    fun interface Launcher {
        fun launch(argv: List<String>, dir: File?, env: Map<String, String>): Process
    }

    private var proc: Process? = null
    @Volatile private var reader: Thread? = null
    @Volatile private var tail: String = ""   // most recent core output, for error reports
    @Volatile private var cfgFile: File? = null
    /** Set by stop(): an exit after it is ours, not the core's. */
    @Volatile private var stopping = false

    /**
     * The config file of a core on [socksPort], in filesDir: one per port, not
     * one fixed name. A latency test runs its own core on a port of its own
     * (XrayTester) while the tunnel may be starting one, and with one shared
     * file the second write could land before the first core had read it: that
     * core came up with the other's config.
     */
    protected abstract fun configFile(socksPort: Int): String

    /** The command line: [bin] run with [cfg]. */
    protected abstract fun argv(bin: File, cfg: File, filesDir: File): List<String>

    /** The child's environment, beside what it inherits. */
    protected open fun env(filesDir: File): Map<String, String> = mapOf("HOME" to filesDir.absolutePath)

    /**
     * Start the core and wait until its socks port is live. False on any
     * failure, and then nothing it launched is left running. [onExit] hears the
     * exit code if the core dies later on its own (not after stop()).
     */
    fun start(ctx: Context, configJson: String, socksPort: Int, onLog: (String) -> Unit, onExit: ((Int) -> Unit)? = null): Boolean {
        val libDir = File(ctx.applicationInfo.nativeLibraryDir)
        return start(executable(libDir, soName), File(libDir, soName).exists(), ctx.filesDir, configJson, socksPort, onLog, onExit)
    }

    /** [start] for a known [bin] (null: none that can run; [present]: the file is there all the same). */
    internal fun start(
        bin: File?, present: Boolean, filesDir: File, configJson: String, socksPort: Int,
        onLog: (String) -> Unit, onExit: ((Int) -> Unit)? = null, readyMs: Long = READY_MS
    ): Boolean {
        stopping = false
        if (bin == null) {
            onLog(if (!present) "$name: $soName not bundled for this device (arm64 only) — $instead"
                  else "$name: $soName present but not executable — $instead")
            return false
        }
        // "Ready" below is "the port answers", which anyone already listening
        // there satisfies too — so the port has to be ours before the launch.
        if (!LocalPort.waitFree(socksPort)) {
            onLog("$name: 127.0.0.1:$socksPort is already taken by another app — nothing launched; choose another SOCKS port in Settings")
            return false
        }
        return try {
            onLog("$name: launching ${bin.name} (${bin.length() / 1024 / 1024} MB)")
            val cfg = File(filesDir, configFile(socksPort)).apply { writeText(configJson) }
            cfgFile = cfg
            val p = launcher.launch(argv(bin, cfg, filesDir), filesDir, env(filesDir))
            proc = p
            reader = Thread {
                runCatching {
                    p.inputStream.bufferedReader().forEachLine { line ->
                        if (line.isNotBlank()) { tail = line.take(300); onLog("$name: ${line.take(300)}") }
                    }
                }
            }.also { it.isDaemon = true; it.start() }

            // Until the socks port accepts a connection, the process dies, or the time is up.
            val ready = LocalPort.waitOpen(socksPort, readyMs, PROBE_STEP_MS) { p.isAlive }
            // Anything but ready stops what was launched: a process left behind
            // holds the port and makes the next start's probe lie.
            when {
                ready && p.isAlive -> { watch(p, onExit); onLog("$name: socks ready on 127.0.0.1:$socksPort"); Log.i(tag, "$name ready"); true }
                !p.isAlive -> { onLog("$name exited (code ${runCatching { p.exitValue() }.getOrNull()}) — ${tail.ifBlank { "no output; check the config" }}"); stop(); false }
                else -> { onLog("$name: socks port $socksPort did not open in time — ${tail.ifBlank { "no output" }}; stopped it"); stop(); false }
            }
        } catch (t: Throwable) {
            Log.e(tag, "$name start failed", t)
            onLog("$name error: ${t.message ?: t}")
            stop()
            false
        }
    }

    /** A thread waiting on the child, so a core that exits later is noticed. */
    private fun watch(p: Process, onExit: ((Int) -> Unit)?) {
        if (onExit == null) return
        Thread {
            val code = try { p.waitFor() } catch (e: InterruptedException) { return@Thread }
            if (!stopping) onExit(code)
        }.also { it.isDaemon = true; it.name = soName.removePrefix("lib").removeSuffix(".so") + "-watch"; it.start() }
    }

    /**
     * Stop the core: asked to end, then waited for [STOP_GRACE_MS] at most and
     * killed if it is still there. The wait ends as soon as it has gone (plan
     * 04 R1): it used to be a fixed sleep whenever the process was alive just
     * after destroy(), which it nearly always still is, so every switch,
     * disconnect and test on a subprocess core paid the whole 300 ms.
     */
    fun stop() {
        stopping = true
        // A test's random port leaves a file per run otherwise — and each holds
        // its session's local SOCKS credentials. The process read it at launch.
        runCatching { cfgFile?.delete() }; cfgFile = null
        val p = proc
        runCatching { p?.destroy() }
        runCatching { if (p != null && !p.waitFor(STOP_GRACE_MS, TimeUnit.MILLISECONDS)) p.destroyForcibly() }
        proc = null; reader = null
    }

    companion object {
        /** How long a core has to open its socks port. */
        const val READY_MS = 6000L
        /** Between two looks at the socks port. */
        const val PROBE_STEP_MS = 200L
        /** How long a core asked to stop has before it is killed. */
        const val STOP_GRACE_MS = 300L

        /** The real one: the child's output and errors in one stream. */
        val DEVICE = Launcher { argv: List<String>, dir: File?, env: Map<String, String> ->
            val pb = ProcessBuilder(argv).redirectErrorStream(true)
            if (dir != null) pb.directory(dir)
            pb.environment().putAll(env)
            pb.start()
        }

        /** The executable [soName] in [libDir], made executable if it is not; null if not bundled or not executable. */
        fun executable(libDir: File, soName: String): File? {
            val f = File(libDir, soName)
            if (!f.exists()) return null
            if (!f.canExecute()) runCatching { f.setExecutable(true) }
            return if (f.canExecute()) f else null
        }

        /** [ctx]'s nativeLibraryDir, where every bundled executable is. */
        fun libDir(ctx: Context): File = File(ctx.applicationInfo.nativeLibraryDir)
    }
}
