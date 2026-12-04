package com.irnetfree.vpn.vpn

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.nio.file.Files
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The subprocess cores' shared start, stop and version (plan 04 R1, R3, R6),
 * against a fake process: a device's ProcessBuilder is the only thing left out.
 * The socks port is a real loopback port, as the wrappers probe it.
 */
class SubprocessCoreTest {
    /** A child process that lives until it exits, is destroyed (when it listens to that) or is killed. */
    private class FakeProcess(output: String = "", private val code: Int = 0, alive: Boolean = true, private val endsOnDestroy: Boolean = true) : Process() {
        private val done = CountDownLatch(if (alive) 1 else 0)
        private val out = ByteArrayInputStream(output.toByteArray())
        @Volatile var destroyed = false
        @Volatile var killed = false
        fun exit() = done.countDown()
        override fun getOutputStream(): OutputStream = ByteArrayOutputStream()
        override fun getInputStream(): InputStream = out
        override fun getErrorStream(): InputStream = ByteArrayInputStream(ByteArray(0))
        override fun waitFor(): Int { done.await(); return code }
        override fun waitFor(timeout: Long, unit: TimeUnit): Boolean = done.await(timeout, unit)
        override fun exitValue(): Int { if (done.count > 0L) throw IllegalThreadStateException("running"); return code }
        override fun isAlive(): Boolean = done.count > 0L
        override fun destroy() { destroyed = true; if (endsOnDestroy) done.countDown() }
        override fun destroyForcibly(): Process { killed = true; done.countDown(); return this }
    }

    private lateinit var dir: File
    private lateinit var bin: File
    private var listening: ServerSocket? = null

    @Before fun setUp() {
        dir = Files.createTempDirectory("irnf-core").toFile()
        bin = File(dir, "libxraypattn.so").apply { writeText("#!") }
    }

    @After fun tearDown() {
        runCatching { listening?.close() }
        dir.deleteRecursively()
    }

    private fun freePort(): Int = ServerSocket(0).use { s: ServerSocket -> s.localPort }

    /**
     * The lines so far, copied under the list's lock: the core's reader thread
     * may still be adding its output, and iterating a synchronizedList without
     * the lock threw ConcurrentModificationException (CI run 47314101003).
     */
    private fun seen(logs: MutableList<String>): List<String> = synchronized(logs) { logs.toList() }

    /** The core "binds" its socks port as it starts, as a real one does. */
    private fun listen(port: Int) {
        listening = ServerSocket().apply { reuseAddress = true; bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), port)) }
    }

    @Test fun aCoreIsReadyOnceItsPortAnswers_withItsConfigWrittenAndItsEnvironment() {
        val port = freePort()
        val p = FakeProcess("Xray 26.11.9 started\n")
        val asked = ArrayList<List<String>>()
        val envs = ArrayList<Map<String, String>>()
        val core = XrayPattnCore { argv: List<String>, _: File?, env: Map<String, String> -> asked.add(argv); envs.add(env); listen(port); p }
        val logs = Collections.synchronizedList(ArrayList<String>())
        assertTrue(core.start(bin, true, dir, "{\"a\":1}", port, { l: String -> logs.add(l) }))
        val cfg = File(dir, "xray-pattn-$port.json")
        assertEquals("{\"a\":1}", cfg.readText())
        assertEquals(listOf(bin.absolutePath, "run", "-c", cfg.absolutePath), asked.single())
        assertEquals(dir.absolutePath, envs.single()["XRAY_LOCATION_ASSET"])
        assertEquals(dir.absolutePath, envs.single()["HOME"])
        val lines = seen(logs)
        assertTrue(lines.joinToString(), lines.any { l: String -> l == "Xray-PattN: socks ready on 127.0.0.1:$port" })
        core.stop()
        assertFalse("the config holds the session's credentials: gone with the core", cfg.exists())
    }

    @Test fun singBoxGetsItsOwnCommandLineAndFile() {
        val port = freePort()
        val asked = ArrayList<List<String>>()
        val core = SingboxCore { argv: List<String>, _: File?, _: Map<String, String> -> asked.add(argv); listen(port); FakeProcess() }
        assertTrue(core.start(bin, true, dir, "{}", port, { _: String -> }))
        val cfg = File(dir, SingboxCore.configName(port))
        assertEquals(listOf(bin.absolutePath, "run", "-c", cfg.absolutePath, "-D", dir.absolutePath), asked.single())
        core.stop()
    }

    @Test fun aCoreThatExitsAtOnceIsSaidWithItsOutput_andNothingIsLeft() {
        val port = freePort()
        val p = FakeProcess("failed to load config\n", code = 23, alive = false)
        val core = XrayPattnCore { _: List<String>, _: File?, _: Map<String, String> -> p }
        val logs = Collections.synchronizedList(ArrayList<String>())
        val t0 = System.currentTimeMillis()
        assertFalse(core.start(bin, true, dir, "{}", port, { l: String -> logs.add(l) }))
        assertTrue("an exit is seen at once, not after the whole wait", System.currentTimeMillis() - t0 < 3000)
        val lines = seen(logs)
        assertTrue(lines.joinToString(), lines.any { l: String -> l.startsWith("Xray-PattN exited (code 23)") })
        assertFalse(File(dir, "xray-pattn-$port.json").exists())
    }

    @Test fun aPortThatNeverOpensStopsWhatWasLaunched() {
        val port = freePort()
        val p = FakeProcess()
        val core = XrayPattnCore { _: List<String>, _: File?, _: Map<String, String> -> p }
        val logs = Collections.synchronizedList(ArrayList<String>())
        assertFalse(core.start(bin, true, dir, "{}", port, { l: String -> logs.add(l) }, readyMs = 400))
        val lines = seen(logs)
        assertTrue(lines.joinToString(), lines.any { l: String -> l.contains("did not open in time") })
        assertTrue("stopped, not left holding the port", p.destroyed)
    }

    @Test fun aPortSomebodyHoldsLaunchesNothing() {
        val port = freePort()
        listen(port)
        var launched = false
        val core = SingboxCore { _: List<String>, _: File?, _: Map<String, String> -> launched = true; FakeProcess() }
        val logs = ArrayList<String>()
        assertFalse(core.start(bin, true, dir, "{}", port, { l: String -> logs.add(l) }))
        assertFalse(launched)
        assertTrue(logs.single().contains("already taken by another app"))
    }

    @Test fun noBinaryIsSaid_presentOrNot() {
        val logs = ArrayList<String>()
        val core = XrayPattnCore { _: List<String>, _: File?, _: Map<String, String> -> throw AssertionError("nothing to launch") }
        assertFalse(core.start(null, false, dir, "{}", freePort(), { l: String -> logs.add(l) }))
        assertFalse(core.start(null, true, dir, "{}", freePort(), { l: String -> logs.add(l) }))
        assertEquals(listOf(
            "Xray-PattN: libxraypattn.so not bundled for this device (arm64 only) — using the in-process core",
            "Xray-PattN: libxraypattn.so present but not executable — using the in-process core"), logs)
    }

    @Test fun aStopEndsAsSoonAsTheCoreHasGone_R1() {
        val port = freePort()
        val p = FakeProcess()
        val core = XrayPattnCore { _: List<String>, _: File?, _: Map<String, String> -> listen(port); p }
        assertTrue(core.start(bin, true, dir, "{}", port, { _: String -> }))
        val t0 = System.nanoTime()
        core.stop()
        val ms = (System.nanoTime() - t0) / 1_000_000
        assertTrue(p.destroyed)
        assertFalse("a core that went at once is not killed", p.killed)
        assertTrue("a stop no longer sleeps 300 ms for a core already gone ($ms ms)", ms < 250)
    }

    @Test fun aCoreThatIgnoresTheStopIsKilledAfterTheGrace() {
        val port = freePort()
        val p = FakeProcess(endsOnDestroy = false)
        val core = XrayPattnCore { _: List<String>, _: File?, _: Map<String, String> -> listen(port); p }
        assertTrue(core.start(bin, true, dir, "{}", port, { _: String -> }))
        val t0 = System.nanoTime()
        core.stop()
        val ms = (System.nanoTime() - t0) / 1_000_000
        assertTrue(p.killed)
        assertTrue("the grace is waited for ($ms ms)", ms >= SubprocessCore.STOP_GRACE_MS - 20)
    }

    @Test fun aCoreThatDiesLaterIsHeard_butNotAfterOurOwnStop() {
        val port = freePort()
        val first = FakeProcess(code = 2)
        val exits = Collections.synchronizedList(ArrayList<Int>())
        val core = XrayPattnCore { _: List<String>, _: File?, _: Map<String, String> -> listen(port); first }
        val heard = CountDownLatch(1)
        assertTrue(core.start(bin, true, dir, "{}", port, { _: String -> }, onExit = { c: Int -> exits.add(c); heard.countDown() }))
        first.exit()
        assertTrue(heard.await(2, TimeUnit.SECONDS))
        assertEquals(listOf(2), exits)

        listening?.close(); listening = null
        val second = FakeProcess(code = 0)
        val core2 = XrayPattnCore { _: List<String>, _: File?, _: Map<String, String> -> listen(port); second }
        assertTrue(core2.start(bin, true, dir, "{}", port, { _: String -> }, onExit = { c: Int -> exits.add(c) }))
        core2.stop()
        Thread.sleep(100)
        assertEquals("our own stop is not the core's exit", listOf(2), exits)
    }

    @Test fun theVersionIsReadOffItsOutput_R3() {
        val out = "Xray 26.11.9 (Xray, Penetrates Everything.) Custom (go1.25.4 android/arm64)\nA unified platform for anti-censorship.\n"
        val asked = ArrayList<List<String>>()
        val v = XrayPattnCore.askVersion(bin, { argv: List<String>, _: File?, _: Map<String, String> -> asked.add(argv); FakeProcess(out, alive = false) })
        assertEquals("26.11.9", v)
        assertEquals(listOf(bin.absolutePath, "version"), asked.single())
        assertEquals("", XrayPattnCore.askVersion(bin, { _: List<String>, _: File?, _: Map<String, String> -> FakeProcess("no number here\n", alive = false) }))
    }

    @Test fun aVersionThatNeverAnswersIsGivenUp_andKilled() {
        val p = FakeProcess(endsOnDestroy = false)
        val t0 = System.currentTimeMillis()
        assertEquals("", XrayPattnCore.askVersion(bin, { _: List<String>, _: File?, _: Map<String, String> -> p }, waitMs = 200))
        assertTrue(System.currentTimeMillis() - t0 < 2000)
        assertTrue(p.killed)
    }
}
