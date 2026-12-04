package com.irnetfree.vpn.vpn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The hello check beside the WireGuard names (plan 04 R7(b)): prepare()
 * starts HelloCut.refresh on a thread of its own, resolves the names on its
 * own thread, then joins before CertPin reads the answer. The service needs a
 * device; the join it relies on does not.
 */
class BesideTest {

    @Test fun theTwoWaitsOverlap_andTheAnswerIsThereAfterTheJoin() {
        // the hello check holds for a while; the names take as long: both together, not one then the other
        val pathCut = AtomicBoolean(false)
        val helloStarted = CountDownLatch(1)
        val namesDone = CountDownLatch(1)
        val t0 = System.nanoTime()
        val hello = Beside.start("test-hello") {
            helloStarted.countDown()
            // it is still running while the names are resolved on the caller's thread
            assertTrue(namesDone.await(5, TimeUnit.SECONDS))
            Thread.sleep(50)
            pathCut.set(true)
        }
        assertTrue(helloStarted.await(5, TimeUnit.SECONDS))
        Thread.sleep(300)                                  // the names, on this thread
        namesDone.countDown()
        assertFalse("not read before the join", pathCut.get())
        hello.join()
        assertTrue("CertPin reads the answer only after the join", pathCut.get())
        val ms = (System.nanoTime() - t0) / 1_000_000
        assertTrue("overlapped: $ms ms", ms < 2_000)
    }

    @Test fun whatTheCheckThrowsIsThrownOnTheCallersThread_asWhenItRanThere() {
        val boom = IllegalStateException("hello check failed")
        val b = Beside.start("test-hello") { throw boom }
        try {
            b.join()
            fail("the failure is not lost")
        } catch (e: IllegalStateException) {
            assertSame(boom, e)
        }
    }

    @Test fun itRunsOnAThreadOfItsOwn_aDaemon() {
        val caller = Thread.currentThread()
        var ran: Thread? = null
        Beside.start("irnf-hellocut") { ran = Thread.currentThread() }.join()
        assertNotEquals(caller, ran)
        assertEquals("irnf-hellocut", ran?.name)
        assertTrue(ran!!.isDaemon)
    }

    @Test fun anInterruptStopsTheWait_notTheWork() {
        val release = CountDownLatch(1)
        val finished = CountDownLatch(1)
        val b = Beside.start("test-hello") { release.await(5, TimeUnit.SECONDS); finished.countDown() }
        Thread.currentThread().interrupt()
        b.join()                                           // returns at once
        assertTrue("the flag is set again", Thread.interrupted())
        release.countDown()
        assertTrue(finished.await(5, TimeUnit.SECONDS))
    }
}
