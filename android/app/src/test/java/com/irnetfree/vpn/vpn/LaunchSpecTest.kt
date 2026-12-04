package com.irnetfree.vpn.vpn

import com.irnetfree.vpn.core.EngineChoice
import com.irnetfree.vpn.core.GroupEvict
import com.irnetfree.vpn.core.LanShare
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * A tunnel start as one value (plan 04 R5, KI-091): prepare() hands the
 * service a LaunchSpec instead of sixteen Intent extras. The defaults live in
 * one place now; these are the ones startTunnel read the extras with before.
 */
class LaunchSpecTest {
    @Test fun theDefaults_areTheOnesStartTunnelReadTheExtrasWith() {
        val d = LaunchSpec(config = null)
        assertNull("no config: the start fails as \"empty config\"", d.config)
        assertEquals(30808, d.socksPort)
        assertEquals(listOf("1.1.1.1", "8.8.8.8"), d.dns)
        assertEquals("IRNetFree", d.label)
        assertFalse(d.ipv6)
        assertEquals("off", d.perAppMode)
        assertEquals(emptyList<String>(), d.perApps)
        assertEquals("xray", d.engine)
        assertEquals(EngineChoice.XRAY, d.engine)
        assertNull(d.socksUser)
        assertNull(d.socksPass)
        assertNull(d.lan)
        assertEquals(emptyList<String>(), d.muxTested)
        assertEquals(0, d.metricsPort)
        assertEquals(emptyList<GroupEvict.Group>(), d.groups)
        assertFalse(d.groupReload)
        assertTrue("a plan is judged by the stall watchdog unless prepare() says otherwise", d.watched)
    }

    /** prepare() hands the share itself; the service used to decode it from the extra's JSON. Both give the same share. */
    @Test fun theLanShareHandedOver_isTheOneTheServiceDecodedFromTheExtra() {
        val shares = listOf(
            LanShare(),
            LanShare(enabled = true, socksPort = 40810, httpPort = 40811, auth = true, user = "irnf-abcd", pass = "example-pass"),
            LanShare(enabled = true, auth = false)
        )
        for (s in shares) assertEquals(s, LanShare.fromJson(JSONObject(s.toJson().toString())))
    }

    /** The same for a group config's groups (GroupEvict.mapToJson / mapFromJson), as ConfigBuilder makes them: no health yet. */
    @Test fun theGroupsHandedOver_areTheOnesTheServiceDecodedFromTheExtra() {
        val members = listOf(
            GroupEvict.Member("srv-a", "A", "a.example.com", 443),
            GroupEvict.Member("srv-b", "B", "192.0.2.10", 8443, direct = false)
        )
        val groups = listOf(
            GroupEvict.Group("grp-1", "grp-1", "Group one", "leastPing", true, members),
            GroupEvict.Group("grp-2", "grp-2", "Group two", "random", false, members.take(1), GroupEvict.Fallback("srv-c", "C"))
        )
        assertEquals(groups, GroupEvict.mapFromJson(GroupEvict.mapToJson(groups)))
        assertEquals(emptyList<GroupEvict.Group>(), GroupEvict.mapFromJson(GroupEvict.mapToJson(emptyList())))
    }

    /** A rebuild replays the session's start with the group-reload mark off (the extra it used to remove), the rest as it was. */
    @Test fun aRebuildReplaysTheSessionsStart_withoutTheGroupReloadMark() {
        val spec = LaunchSpec(config = "{\"outbounds\":[]}", socksPort = 30900, dns = listOf("172.19.0.2"), label = "Example",
            engine = EngineChoice.SINGBOX, socksUser = "u", socksPass = "p", metricsPort = 41000, groupReload = true, watched = false)
        val again = spec.copy(groupReload = false)
        assertFalse(again.groupReload)
        assertEquals(spec, again.copy(groupReload = true))
    }
}
