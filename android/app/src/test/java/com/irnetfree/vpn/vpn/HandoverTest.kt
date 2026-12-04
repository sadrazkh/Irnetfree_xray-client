package com.irnetfree.vpn.vpn

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * A connect's prepared start handed to the service inside the process
 * (plan 04 R5): connect() puts it under its generation, onStartCommand takes
 * it. The service needs a device; the handover does not.
 */
class HandoverTest {
    private class Spec(val config: String)

    @Test fun theServiceTakesWhatItsOwnMoveLeft_once() {
        val h = Handover<Spec>()
        val a = Spec("{\"outbounds\":[]}")
        h.put(7L, a)
        assertSame(a, h.take(7L))
        assertNull("taken once", h.take(7L))
        assertEquals(0, h.size)
    }

    @Test fun aStartNobodyHandedAnythingTo_takesNothing_andFallsBackToItsOwnExtras() {
        val h = Handover<Spec>()
        assertNull(h.take(3L))
        h.put(5L, Spec("x"))
        assertNull("another move's is not this one's", h.take(6L))
    }

    @Test fun whatAnOlderMoveLeftGoes_nothingPilesUp() {
        // tap A, then B before A's start arrived: A is overtaken anyway
        val h = Handover<Spec>()
        h.put(1L, Spec("A"))
        h.put(2L, Spec("B"))
        assertEquals(1, h.size)
        assertNull(h.take(1L))
        // B's start arrives; one left by a newer move stays for its own start
        h.put(4L, Spec("D"))
        assertNull(h.take(2L))
        assertEquals("D", h.take(4L)?.config)
        // a start that was never sent leaves nothing behind
        h.put(9L, Spec("E"))
        h.drop(9L)
        assertEquals(0, h.size)
    }

    @Test fun aNewerMovesSpecSurvivesAnOlderStartArrivingLate() {
        val h = Handover<Spec>()
        h.put(10L, Spec("old"))
        h.put(11L, Spec("new"))
        assertNull("the old one was let go when the new one came", h.take(10L))
        assertEquals("new", h.take(11L)?.config)
    }

    @Test fun putAndTakeFromTwoThreads() {
        val h = Handover<Spec>()
        val ready = CountDownLatch(1)
        var got: Spec? = null
        val t = Thread { ready.await(5, TimeUnit.SECONDS); got = h.take(42L) }
        t.start()
        h.put(42L, Spec("big"))
        ready.countDown()
        t.join(5_000)
        assertEquals("big", got?.config)
    }
}
