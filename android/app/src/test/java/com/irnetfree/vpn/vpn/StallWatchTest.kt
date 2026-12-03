package com.irnetfree.vpn.vpn

import com.irnetfree.vpn.core.ConnectionPlan
import com.irnetfree.vpn.core.PoolEntry
import com.irnetfree.vpn.core.RouteRule
import com.irnetfree.vpn.core.RoutingProfiles
import com.irnetfree.vpn.core.ServerConfig
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The stall watchdog's judgement (StallWatch): which readings of hev's TUN
 * counters mean the tunnel carries, which mean it is to be asked, which mean
 * it is dead without asking, and how often a stall may rebuild it. The
 * counters come from a device; what they are judged by does not.
 */
class StallWatchTest {
    private val kb = 1024L
    private val t0 = 1_000_000L
    private val tick = StallWatch.TICK_MS

    /** A judge with its baseline taken: tx/rx at 1 MB each. */
    private fun based(): StallWatch.Judge {
        val j = StallWatch.Judge()
        assertEquals("the first reading is the baseline", StallWatch.Verdict.QUIET, j.tick(1024 * kb, 1024 * kb, t0))
        return j
    }

    /** The next tick: [inKb] more into the TUN, [outKb] more back, [n] ticks after the baseline. */
    private class Counters(var tx: Long = 1024 * 1024L, var rx: Long = 1024 * 1024L)
    private fun StallWatch.Judge.next(c: Counters, inKb: Long, outKb: Long, n: Int): StallWatch.Verdict {
        c.tx += inKb * 1024L; c.rx += outKb * 1024L
        return tick(c.tx, c.rx, t0 + n * tick)
    }

    @Test fun aPhoneNotUsingTheTunnelIsNeverAskedAbout() {
        // Under 8 KB in over the whole window — the phone is not using the
        // tunnel. Even with nothing back, nothing to judge: no probe wakes the radio.
        val j = based(); val c = Counters()
        for (n in 1..20) assertEquals(StallWatch.Verdict.QUIET, j.next(c, 1, 0, n))
        assertEquals(0, j.suspect); assertEquals(0, j.dead)
    }

    @Test fun aPhoneSendingNothingIsNeverAskedAboutWhateverTheWindowHolds() {
        // A burst, then the phone sleeps: nothing in, so no ask, for as long as
        // the burst is in the window and after.
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 20, 1, 1))
        for (n in 2..20) assertEquals(StallWatch.Verdict.QUIET, j.next(c, 0, 0, n))
        assertEquals("the window has emptied, and the streak with it", 0, j.suspect)
    }

    @Test fun aDeadTunnelUnderLightUseIsAskedAbout() {
        // A few sites tried: the ClientHellos in one tick, little in the next.
        // Judged a tick at a time, the second was quiet and ended the streak.
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 20, 1, 1))
        assertEquals(StallWatch.Verdict.ASK, j.next(c, 1, 0, 2))
    }

    @Test fun smallTicksAddUpOverTheWindow() {
        val j = based(); val c = Counters()
        assertEquals("3 KB: under the 8 KB", StallWatch.Verdict.QUIET, j.next(c, 3, 0, 1))
        assertEquals("6 KB", StallWatch.Verdict.QUIET, j.next(c, 3, 0, 2))
        assertEquals("9 KB in, nothing back", StallWatch.Verdict.SUSPECT, j.next(c, 3, 0, 3))
        assertEquals(StallWatch.Verdict.ASK, j.next(c, 3, 0, 4))
        // a rebuild unasked is for ticks of real traffic with nothing back: never from this
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 3, 0, 5))
        assertEquals(0, j.dead)
    }

    @Test fun lightUseThatIsAnsweredIsFine() {
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.QUIET, j.next(c, 3, 3, 1))
        assertEquals(StallWatch.Verdict.QUIET, j.next(c, 3, 3, 2))
        assertEquals(StallWatch.Verdict.FINE, j.next(c, 3, 3, 3))
    }

    @Test fun aBurstLeavesTheWindowAfterFourTicks() {
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 20, 1, 1))
        j.answered(t0 + tick)                      // asked and answered: no ask for a minute
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 1, 0, 2))
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 1, 0, 3))
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 1, 0, 4))
        assertEquals("the burst has gone out of the window", StallWatch.Verdict.QUIET, j.next(c, 1, 0, 5))
        assertEquals(0, j.suspect)
    }

    @Test fun aBusyTunnelThatDiesIsAskedAboutAtOnce() {
        // The window is full of good answers for a minute after: the single
        // tick still counts, or a tunnel in real use waited 75 s for its ask.
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.FINE, j.next(c, 100, 5000, 1))
        assertEquals(StallWatch.Verdict.FINE, j.next(c, 100, 5000, 2))
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 20, 2, 3))
        assertEquals(StallWatch.Verdict.ASK, j.next(c, 20, 2, 4))
    }

    @Test fun aTickThatCarriedClearsWhatCameBefore() {
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 1000, 20, 1))
        assertEquals(StallWatch.Verdict.FINE, j.next(c, 20, 200, 2))
        // the 1000 KB of before would have made this one suspect
        assertEquals(StallWatch.Verdict.FINE, j.next(c, 1, 0, 3))
        assertEquals(0, j.suspect)
    }

    @Test fun browsingAndDownloadsAreFine() {
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.FINE, j.next(c, 50, 500, 1))
        assertEquals("exactly a quarter back is enough", StallWatch.Verdict.FINE, j.next(c, 100, 25, 2))
        // the last tick's figures are kept for the log
        assertEquals(100 * kb, j.inBytes); assertEquals(25 * kb, j.outBytes)
    }

    @Test fun aDeadFarEndIsAskedAboutAfterTwoTicks() {
        // The server is gone: every SYN still gets its SYN-ACK and a reset
        // from hev's own lwip, so a little comes back — never a quarter.
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 20, 2, 1))
        assertEquals(StallWatch.Verdict.ASK, j.next(c, 20, 2, 2))
        assertEquals("an ask ends the streak", 0, j.suspect)
        // The asks failed and the service rebuilt (its own rate limit): had it
        // not, two suspect ticks more ask again.
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 20, 2, 3))
        assertEquals(StallWatch.Verdict.ASK, j.next(c, 20, 2, 4))
    }

    @Test fun aLongUploadIsAskedAboutOnceAMinuteAtMost() {
        // Uploading: tx far above rx (ACKs are a few per cent) — suspect every
        // tick, but the tunnel answered the ask, so no ask for a minute.
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 1000, 20, 1))
        assertEquals(StallWatch.Verdict.ASK, j.next(c, 1000, 20, 2))
        j.answered(t0 + 2 * tick + 1_000L)
        // 45 s, 60 s: within the minute — suspect, never ASK
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 1000, 20, 3))
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 1000, 20, 4))
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 1000, 20, 5))
        // 90 s after the answer: asked again
        assertEquals(StallWatch.Verdict.ASK, j.next(c, 1000, 20, 8))
    }

    @Test fun nothingBackForThreeTicksIsDeadWithoutAsking() {
        // hev stopped writing to the TUN: data goes in, not a byte comes out.
        // TCP cannot run 45 s like that; a probe through the SOCKS port would
        // still answer (it never crosses the TUN), so asking proves nothing.
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 20, 0, 1))
        assertEquals("two ticks: asked as any suspect", StallWatch.Verdict.ASK, j.next(c, 20, 0, 2))
        j.answered(t0 + 2 * tick + 500L)           // the core answered — hev is the dead part
        assertEquals(StallWatch.Verdict.DEAD, j.next(c, 20, 0, 3))
        assertEquals("the dead streak starts over after a rebuild was asked for", 0, j.dead)
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 20, 0, 4))
    }

    @Test fun aByteBackEndsTheDeadStreakButNotTheSuspicion() {
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 20, 0, 1))
        assertEquals(1, j.dead)
        assertEquals(StallWatch.Verdict.ASK, j.next(c, 20, 1, 2))
        assertEquals("something came back: not dead", 0, j.dead)
    }

    @Test fun aHealthyTickEndsTheStreak() {
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 20, 2, 1))
        assertEquals(StallWatch.Verdict.FINE, j.next(c, 20, 200, 2))
        assertEquals("one suspect tick again, not two", StallWatch.Verdict.SUSPECT, j.next(c, 20, 2, 3))
        assertEquals(1, j.suspect)
    }

    @Test fun aLightTickThatWasAnsweredIsNoStepTowardsAnAsk() {
        // An upload has just ended (or a page timed out): its one-sided burst
        // stays in the window for a minute. The ordinary light use after it —
        // each tick answered — was counted as suspect, and a healthy tunnel
        // was probed for it.
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 100, 5, 1))
        assertEquals(StallWatch.Verdict.QUIET, j.next(c, 2, 3, 2))
        assertEquals("not a tick more towards an ask — and not cleared either", 1, j.suspect)
        // A light tick with nothing back still is one: a dead tunnel under light use is asked about.
        assertEquals(StallWatch.Verdict.ASK, j.next(c, 2, 0, 3))
    }

    @Test fun countersThatWentBackwardsAreANewBaseline() {
        // hev restarted under the session (its counters start at zero again):
        // the first reading after is a baseline, not 1 MB of nothing back.
        val j = based()
        assertEquals(StallWatch.Verdict.QUIET, j.tick(500L, 500L, t0 + tick))
        assertEquals(0, j.suspect)
        assertEquals("judged from the new baseline", StallWatch.Verdict.FINE, j.tick(500L + 20 * kb, 500L + 200 * kb, t0 + 2 * tick))
    }

    @Test fun aMissingReadingIsQuietAndKeepsTheBaseline() {
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.QUIET, j.tick(-1L, -1L, t0 + tick))
        // the next real reading is judged against the baseline before the gap
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 20, 2, 2))
    }

    @Test fun stallRebuildsWaitLongerEachTime() {
        val at = 5_000_000L
        assertEquals("never rebuilt", 0L, StallWatch.rebuildWait(0L, 0, at))
        assertEquals("the first: the network watcher's minute", 30_000L, StallWatch.rebuildWait(at, 0, at + 30_000L))
        assertEquals(0L, StallWatch.rebuildWait(at, 0, at + 60_000L))
        assertEquals("the second waits two minutes", 60_000L, StallWatch.rebuildWait(at, 1, at + 60_000L))
        assertEquals("the third four", 180_000L, StallWatch.rebuildWait(at, 2, at + 60_000L))
        assertEquals("the fourth eight", 420_000L, StallWatch.rebuildWait(at, 3, at + 60_000L))
        assertEquals("then ten at most", 540_000L, StallWatch.rebuildWait(at, 4, at + 60_000L))
        assertEquals(540_000L, StallWatch.rebuildWait(at, 9, at + 60_000L))
        assertEquals("a time from before this boot", 0L, StallWatch.rebuildWait(at, 3, at - 1L))
        assertTrue(StallWatch.REBUILD_MAX_MS >= NetWatch.REBUILD_EVERY_MS)
    }

    @Test fun sizesForTheLog() {
        assertEquals("512 B", StallWatch.size(512L))
        assertEquals("20 KB", StallWatch.size(20 * kb))
        assertEquals("3.4 MB", StallWatch.size(3 * 1024 * kb + 410 * kb))
    }

    @Test fun nothingBackIsAskedOnceAndAnAnswerStandsForAMinute() {
        // The reconnect plan's A-H3: DEAD was a rebuild without asking, and an idle
        // phone whose apps knock over UDP a server drops fits it every 45 s.
        val j = based(); val c = Counters()
        assertEquals(StallWatch.Verdict.SUSPECT, j.next(c, 20, 0, 1))
        assertEquals(StallWatch.Verdict.ASK, j.next(c, 20, 0, 2))
        assertEquals("an ask is two asks, as the network watcher's", 2, j.asksFor(StallWatch.Verdict.ASK, t0 + 2 * tick))
        val dead = j.next(c, 20, 0, 3)
        assertEquals(StallWatch.Verdict.DEAD, dead)
        assertEquals("nothing at all back: asked once before a rebuild", 1, j.asksFor(dead, t0 + 3 * tick))
        j.answered(t0 + 3 * tick + 500L)
        assertEquals("answered less than a minute ago: that answer stands", 0, j.asksFor(StallWatch.Verdict.DEAD, t0 + 6 * tick))
        assertEquals("a minute on, asked again", 1, j.asksFor(StallWatch.Verdict.DEAD, t0 + 3 * tick + 500L + StallWatch.PROBE_EVERY_MS))
        for (v in listOf(StallWatch.Verdict.QUIET, StallWatch.Verdict.FINE, StallWatch.Verdict.SUSPECT))
            assertEquals("$v asks nothing", 0, j.asksFor(v, t0 + 9 * tick))
    }

    private fun vless(id: String): ServerConfig = ServerConfig(id, "srv-$id", "vless", "$id.example", 443, JSONObject().put("protocol", "vless"))
    private fun wg(id: String, allowed: List<String>): ServerConfig {
        val ob = JSONObject().put("protocol", "wireguard").put("settings", JSONObject()
            .put("peers", JSONArray().put(JSONObject().put("publicKey", "p").put("endpoint", "wg.example:51820").put("allowedIPs", JSONArray(allowed)))))
        return ServerConfig(id, "wg-$id", "wireguard", "wg.example", 51820, ob)
    }

    @Test fun onlyAPlanWithOneWayOutIsJudged_asTheDesktopsDeadRouteNotice() {
        // routeWatch.js deadRouteNotice, case for case: the ask goes to a site no
        // rule names, which some plans can never answer — and such a session was
        // rebuilt in a loop for it.
        val a = vless("a"); val b = vless("b")
        val split = wg("w", listOf("10.0.0.0/8", "192.168.0.0/16"))
        val full = wg("f", listOf("0.0.0.0/0", "::/0"))
        assertNull(StallWatch.wayOut(null, "global"))

        // Single: judged, unless a WireGuard that carries only its own ranges
        assertEquals("srv-a", StallWatch.wayOut(ConnectionPlan.Single(a), "global"))
        assertTrue(StallWatch.watches(ConnectionPlan.Single(a), "bypass-ir"))
        assertTrue("a full-tunnel WireGuard answers", StallWatch.watches(ConnectionPlan.Single(full), "global"))
        assertFalse("a split tunnel never answers the ask", StallWatch.watches(ConnectionPlan.Single(split), "global"))
        assertFalse("Direct mode: nothing goes through a server", StallWatch.watches(ConnectionPlan.Single(a), "direct"))

        // Chain: by its last hop with an outbound, named as the chain
        assertEquals("Work", StallWatch.wayOut(ConnectionPlan.Chain("Work", listOf(a, b), "c1"), "global"))
        assertEquals("unnamed: its last hop", "srv-b", StallWatch.wayOut(ConnectionPlan.Chain("", listOf(a, b)), "global"))
        assertFalse(StallWatch.watches(ConnectionPlan.Chain("c", listOf(a, split)), "global"))
        assertFalse("no hop to leave by", StallWatch.watches(ConnectionPlan.Chain("c", emptyList()), "global"))
        assertFalse(StallWatch.watches(ConnectionPlan.Chain("Work", listOf(a, b)), "direct"))

        // Pool: every entry is its own inbound, none is "the" way out
        val byId = mapOf("a" to a, "b" to b, "w" to split)
        val chains = mapOf("c1" to listOf(a, b), "c2" to listOf(a, split))
        assertFalse(StallWatch.watches(ConnectionPlan.Pool(listOf(PoolEntry("p1", "P", "a", 60001, 60002, true)), "a", byId, chains), "global"))

        // Advanced, without a base: its default
        fun adv(def: String, base: String? = null) = ConnectionPlan.Advanced(listOf(RouteRule("domain", "x.example", "a")), def, byId, chains,
            defVia = RoutingProfiles.VIA_INHERIT, base = base)
        assertEquals("srv-b", StallWatch.wayOut(adv("b"), "global"))
        assertFalse("a direct default", StallWatch.watches(adv("direct"), "global"))
        assertFalse("a blocked default", StallWatch.watches(adv("block"), "global"))
        assertFalse("no default", StallWatch.watches(adv(""), "global"))
        assertFalse("a split-tunnel WireGuard default", StallWatch.watches(adv("w"), "global"))
        assertEquals("a chain default, by its id", "c1", StallWatch.wayOut(adv("chain:c1"), "global"))
        assertFalse("a chain that ends at a split tunnel", StallWatch.watches(adv("chain:c2"), "global"))
        assertTrue("the routing mode is the profile's business, as on the desktop", StallWatch.watches(adv("b"), "direct"))
        assertEquals("a target nothing names: judged, by its id", "gone", StallWatch.wayOut(adv("gone"), "global"))
        assertEquals("\"proxy\": the first server with an outbound (D-035)", "srv-a", StallWatch.wayOut(adv("proxy"), "global"))

        // Advanced, with a base: the default through it is still that default; direct and block ride on nothing
        assertEquals("srv-b", StallWatch.wayOut(adv("b", base = "a"), "global"))
        assertEquals("c1", StallWatch.wayOut(adv("chain:c1", base = "a"), "global"))
        assertFalse(StallWatch.watches(adv("direct", base = "a"), "global"))
        assertFalse(StallWatch.watches(adv("block", base = "a"), "global"))
        assertFalse(StallWatch.watches(adv("w", base = "a"), "global"))
        // "exit at the base" reaches here resolved to the base (Store.buildPlan → RoutingProfiles.planRoutes)
        assertEquals("srv-a", StallWatch.wayOut(adv("a", base = "a"), "global"))
    }
}
