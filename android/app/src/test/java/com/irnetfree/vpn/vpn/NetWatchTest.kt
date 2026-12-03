package com.irnetfree.vpn.vpn

import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The network watcher's judgement (NetWatch): which of Android's
 * default-network callbacks are a change worth asking the tunnel about, what a
 * change that has settled comes to, and how often the tunnel may be rebuilt.
 * The callbacks themselves need a device; what they are judged by does not.
 */
class NetWatchTest {
    private val wifi = setOf(NetWatch.WIFI)
    private val mobile = setOf(NetWatch.CELLULAR)

    @Test fun aFullUplinkGivesTheAsksLonger() {
        assertEquals(NetWatch.PROBE_TIMEOUT_MS, NetWatch.probeTimeout(0L))
        // changed on purpose (the reconnect plan's A-H3): just under 1 MB a tick was 6 s, now all but the full 15
        assertEquals(14_999, NetWatch.probeTimeout(NetWatch.BUSY_IN_BYTES - 1L))
        assertEquals(15_000, NetWatch.probeTimeout(NetWatch.BUSY_IN_BYTES))
    }

    @Test fun aSlowUplinkGivesTheAsksLongerInProportion() {
        // A slow line is full long before 1 MB in 15 s: its asks waited behind the
        // upload, timed out at 6 s, and a busy tunnel was rebuilt for it.
        assertEquals(10_500, NetWatch.probeTimeout(NetWatch.BUSY_IN_BYTES / 2))
        assertEquals(NetWatch.PROBE_TIMEOUT_MS, NetWatch.probeTimeout(-1L))
        assertEquals(NetWatch.PROBE_TIMEOUT_BUSY_MS, NetWatch.probeTimeout(50L * NetWatch.BUSY_IN_BYTES))
        var last = 0
        for (k in 0..1100 step 50) {
            val t = NetWatch.probeTimeout(k * 1024L)
            assertTrue("$k KB: $t ms, less than before", t >= last)
            last = t
        }
    }

    @Test fun theAskIsOneHostThenAnotherAfterTheGap() {
        // plan 04 R12: one way to ask, for the network watcher, the stall watchdog and a rebuild's check
        runBlocking {
            val asked = ArrayList<String>()
            var waited = 0L
            var missed = 0
            fun answers(vararg ms: Long): (String, Int) -> Long {
                val left = ms.toMutableList()
                return { url: String, t: Int -> asked.add("$url $t"); left.removeAt(0) }
            }
            val first = NetWatch.askTwice(6_000, onFirstMiss = { missed++ }, pause = { ms: Long -> waited += ms }, probe = answers(120L))
            assertTrue(first.ok); assertFalse(first.second); assertEquals(120L, first.ms)
            assertEquals(listOf("${NetWatch.FIRST_PROBE_URL} 6000"), asked)
            assertEquals("answered at once: no gap, nothing said", 0L, waited); assertEquals(0, missed)

            asked.clear()
            val second = NetWatch.askTwice(9_000, onFirstMiss = { missed++ }, pause = { ms: Long -> waited += ms }, probe = answers(-1L, 80L))
            assertTrue(second.ok); assertTrue(second.second); assertEquals(80L, second.ms)
            assertEquals(listOf("${NetWatch.FIRST_PROBE_URL} 9000", "${NetWatch.SECOND_PROBE_URL} 9000"), asked)
            assertEquals(NetWatch.PROBE_GAP_MS, waited); assertEquals(1, missed)

            val neither = NetWatch.askTwice(6_000, pause = { _: Long -> }, probe = answers(-1L, -1L))
            assertFalse(neither.ok)

            // once only (a DEAD tick), or the asks no longer wanted after the first: no second ask
            asked.clear(); waited = 0L
            assertFalse(NetWatch.askTwice(6_000, second = false, pause = { ms: Long -> waited += ms }, probe = answers(-1L)).ok)
            assertFalse(NetWatch.askTwice(6_000, still = { false }, pause = { ms: Long -> waited += ms }, probe = answers(-1L)).ok)
            assertEquals(2, asked.size); assertEquals(0L, waited)
        }
    }

    @Test fun theTwoAsksFitTheWakeLock() {
        // settle, a full-uplink ask, the gap, the other ask: all inside the one hold
        assertTrue(NetWatch.SETTLE_MS + 2 * NetWatch.PROBE_TIMEOUT_BUSY_MS + NetWatch.PROBE_GAP_MS < NetWatch.WAKE_MS)
    }

    @Test fun theSecondAskIsAnotherHostsNoContentPage() {
        assertTrue(NetWatch.SECOND_PROBE_URL.endsWith("/generate_204"))
        assertFalse("the first ask's host is Diagnostics.httpLatency's default", NetWatch.SECOND_PROBE_URL.contains("cp.cloudflare.com"))
    }

    @Test fun theNetworkTheWatchBeganOnIsNoChange() {
        // Registering delivers the current default at once: onAvailable, then
        // its capabilities — neither is a move.
        val t = NetWatch.Tracker()
        t.begin("100")
        assertFalse(t.available("100"))
        assertFalse("its transport named for the first time is learnt, not a move", t.capabilities("100", wifi))
        assertEquals(NetWatch.Settled.NOTHING, t.settle())
    }

    @Test fun withoutABaselineTheFirstNetworkNamedIsIt() {
        val t = NetWatch.Tracker()
        assertFalse(t.available("100"))
        assertFalse(t.capabilities("100", wifi))
        assertEquals(NetWatch.Settled.NOTHING, t.settle())
        assertTrue("the next one is a change", t.available("101"))
    }

    @Test fun wifiToMobileDataIsAskedAboutOnceItSettles() {
        val t = NetWatch.Tracker(); t.begin("100"); t.capabilities("100", wifi)
        assertTrue(t.available("101"))
        assertEquals("not told yet", emptySet<String>(), t.transports)
        assertFalse("the new network's transport, learnt", t.capabilities("101", mobile))
        assertEquals("mobile data", NetWatch.label(t.transports))
        assertEquals(NetWatch.Settled.ASK, t.settle())
        // judged: it is asked once, and the same network again is nothing more
        assertEquals(NetWatch.Settled.NOTHING, t.settle())
        assertFalse(t.available("101"))
    }

    @Test fun aNetworkThatGoesAndComesBackIsStillAskedAbout() {
        // Wi-Fi drops and comes back: the end looks like the start, but every
        // socket the core held died with the link (netWatcher.js tick).
        val t = NetWatch.Tracker(); t.begin("100")
        assertTrue(t.lost("100"))
        assertNull(t.id)
        assertTrue(t.available("100"))
        assertEquals(NetWatch.Settled.ASK, t.settle())
    }

    @Test fun noNetworkHoldsTheQuestionUntilOneComes() {
        // Nothing to rebuild onto: the tunnel is not asked (it cannot answer)
        // and the move is not forgotten either.
        val t = NetWatch.Tracker(); t.begin("100")
        assertTrue(t.lost("100"))
        assertEquals(NetWatch.Settled.NO_NETWORK, t.settle())
        assertTrue("still owed", t.moved)
        assertEquals(NetWatch.Settled.NO_NETWORK, t.settle())
        assertTrue(t.available("102"))
        assertEquals(NetWatch.Settled.ASK, t.settle())
        assertFalse(t.moved)
    }

    @Test fun aWatchBegunWithNoNetworkCountsTheFirstOne() {
        // The tunnel came up in a gap: the network that comes after is a change.
        val t = NetWatch.Tracker(); t.begin(null)
        assertTrue(t.available("100"))
        assertEquals(NetWatch.Settled.ASK, t.settle())
    }

    @Test fun onlyATransportChangeOfTheDefaultNetworkCounts() {
        val t = NetWatch.Tracker(); t.begin("100")
        assertFalse(t.capabilities("100", wifi))
        assertFalse("signal strength, validation: the same transports", t.capabilities("100", wifi))
        assertFalse("not the default network", t.capabilities("200", mobile))
        assertFalse("not the default network", t.lost("200"))
        assertEquals(NetWatch.Settled.NOTHING, t.settle())
        assertTrue(t.capabilities("100", setOf(NetWatch.WIFI, NetWatch.CELLULAR)))
        assertEquals(NetWatch.Settled.ASK, t.settle())
    }

    @Test fun atMostOneRebuildAMinute() {
        assertEquals("never rebuilt", 0L, NetWatch.rebuildWait(0L, 5_000L))
        val at = 1_000_000L
        assertEquals(50_000L, NetWatch.rebuildWait(at, at + 10_000L))
        assertEquals(1L, NetWatch.rebuildWait(at, at + 59_999L))
        assertEquals(0L, NetWatch.rebuildWait(at, at + 60_000L))
        assertEquals("a time from before this boot", 0L, NetWatch.rebuildWait(at, at - 1L))
    }

    @Test fun theNetworkIsNamedForTheLog() {
        assertEquals("Wi-Fi", NetWatch.label(wifi))
        assertEquals("mobile data", NetWatch.label(mobile))
        assertEquals("Ethernet", NetWatch.label(setOf(NetWatch.ETHERNET)))
        assertEquals("the new network", NetWatch.label(emptySet()))
        assertEquals("a network", NetWatch.label(setOf(NetWatch.OTHER)))
    }
}
