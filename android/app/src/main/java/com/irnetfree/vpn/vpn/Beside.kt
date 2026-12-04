package com.irnetfree.vpn.vpn

/**
 * Work run on a thread of its own beside the caller's, waited for with
 * [join] (plan 04 R7(b)): a connect's hello check (HelloCut.refresh, two dials
 * of up to 2 s) runs while its thread resolves the WireGuard names, instead of
 * before them. What [work] throws is thrown again by [join], on the caller's
 * thread, as it was when the work ran there — never left to the thread's
 * uncaught handler, which on Android ends the process.
 */
class Beside private constructor(private val thread: Thread) {
    @Volatile private var failure: Throwable? = null

    /**
     * Waits until the work has ended, then throws what it threw. An interrupt
     * stops the wait (the thread's interrupt flag is set again); the work goes
     * on to its own end.
     */
    fun join() {
        try {
            thread.join()
        } catch (e: InterruptedException) {
            Thread.currentThread().interrupt()
            return
        }
        failure?.let { e: Throwable -> throw e }
    }

    companion object {
        /** [work] started now on a daemon thread called [name]. */
        fun start(name: String, work: () -> Unit): Beside {
            lateinit var b: Beside
            val t = Thread({
                try { work() } catch (e: Throwable) { b.failure = e }
            }, name)
            t.isDaemon = true
            b = Beside(t)
            t.start()
            return b
        }
    }
}
