package com.irnetfree.vpn.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.json.JSONObject
import java.io.File

/**
 * A subscription refresh against the servers it already gave you (SubRefresh).
 * The shapes are the owner's: a chain whose first hop is an xhttp + REALITY
 * server from a subscription, and a panel that sometimes answers with nothing.
 */
class SubRefreshTest {
    private val sub = Subscription("sub-1", "panel", "https://panel.example/sub")
    private fun link(host: String, name: String, uuid: String = "u-$host", path: String = "/x", sni: String = "www.google.com") =
        "vless://$uuid@$host:443?type=xhttp&path=${path.replace("/", "%2F")}&host=$host&mode=auto&security=reality&sni=$sni&pbk=K&sid=ab#$name"
    private fun parse(l: String) = LinkParser.parseLink(l).copy(subId = sub.id)
    /** What the edit sheet does: read, change, save. */
    private fun edited(s: ServerConfig, edit: (ServerEditor.Fields) -> Unit): ServerConfig {
        val f = ServerEditor.read(s); edit(f); return ServerEditor.apply(s, f)
    }
    private fun realitySni(s: ServerConfig) = s.outbound.getJSONObject("streamSettings").getJSONObject("realitySettings").getString("serverName")
    private fun vnextAddress(s: ServerConfig) = s.outbound.getJSONObject("settings").getJSONArray("vnext").getJSONObject(0).getString("address")

    /*
     * What the user edited on a subscription server — above all a clean
     * Cloudflare IP in place of the panel's address, which is how half of Iran
     * gets through — is the user's, and a refresh must not revert it. What the
     * panel changed where the user edited nothing is the panel's. The test for
     * "the user's" is the same as for fragment/noise/core: it differs from
     * what the old server's own link gives.
     */
    @Test fun whatTheUserEditedOnTheConnectionSurvivesARefresh() {
        val orig = parse(link("a.example", "A · 12 GB left"))
        val mine = edited(orig) { it.address = "104.16.1.1"; it.path = "/mine"; it.sni = "www.speedtest.net" }
        assertEquals("104.16.1.1", mine.address)
        // the panel renames it (so its link changed) and changes nothing else
        val out = SubRefresh.merge(listOf(mine), listOf(LinkParser.parseLink(link("a.example", "A · 11 GB left"))), sub.id).servers[0]
        assertEquals(mine.id, out.id)
        assertEquals("104.16.1.1", out.address); assertEquals("104.16.1.1", vnextAddress(out))
        assertEquals("/mine", out.outbound.getJSONObject("streamSettings").getJSONObject("xhttpSettings").getString("path"))
        assertEquals("www.speedtest.net", realitySni(out))
        assertEquals("A · 11 GB left", out.name)   // the name was never the user's: the panel's
        // ...and the user's own name, when they gave one, is theirs too
        val named = edited(orig) { it.name = "Work" }
        assertEquals("Work", SubRefresh.merge(listOf(named), listOf(LinkParser.parseLink(link("a.example", "A · 11 GB left"))), sub.id).servers[0].name)
    }

    @Test fun whatThePanelChangedWinsWhereTheUserEditedNothing() {
        val old = parse(link("a.example", "A"))
        // a new SNI from the panel: still the same server (same address, key, transport), the panel's SNI
        val out = SubRefresh.merge(listOf(old), listOf(LinkParser.parseLink(link("a.example", "A", sni = "www.apple.com"))), sub.id).servers[0]
        assertEquals(old.id, out.id); assertEquals("www.apple.com", realitySni(out))
        // a new address from the panel: the panel's address (a new server by X1's identity)
        val moved = SubRefresh.merge(listOf(old), listOf(LinkParser.parseLink(link("b.example", "A", uuid = "u-a.example"))), sub.id).servers[0]
        assertEquals("b.example", moved.address); assertEquals("b.example", vnextAddress(moved))
        // the user edited only the SNI: the panel's new address is still the panel's
        val sniOnly = edited(old) { it.sni = "www.speedtest.net" }
        val both = SubRefresh.merge(listOf(sniOnly), listOf(LinkParser.parseLink(link("a.example", "A", sni = "www.apple.com", path = "/x"))), sub.id).servers[0]
        assertEquals(old.id, both.id); assertEquals("www.speedtest.net", realitySni(both)); assertEquals("a.example", both.address)
    }

    /*
     * What an OLDER PARSER got wrong is not an edit. WireGuard subscription
     * servers were always stored with their link, and the parser before this
     * update read a WARP key's '+' as a space and `host:2408/` as no port
     * (51820). Today's parser reads the same link right; the stored record still
     * differs from it — and must be replaced by it, not "kept as the user's".
     */
    @Test fun anOldParsersMistakeIsNotAnEdit() {
        val priv = "wCRT5GCO6QRAo7s1SYq2ETD69SF+RSq9E8GArbhOUrY="
        val pub = "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo="
        val raw = "wireguard://$priv@engage.cloudflareclient.com:2408/?publickey=$pub&address=172.16.0.2/32&mtu=1280#warp"
        val legacy = ServerConfig("s-warp", "warp", "wireguard", "engage.cloudflareclient.com", 51820,
            LinkParser.buildWireguardOutbound(priv.replace('+', ' '), pub.replace('+', ' '), "engage.cloudflareclient.com:51820",
                "172.16.0.2/32", "", "1280", null, null),
            raw, subId = sub.id)
        val out = SubRefresh.merge(listOf(legacy), listOf(LinkParser.parseLink(raw)), sub.id).servers[0]
        assertEquals("s-warp", out.id)
        assertEquals(2408, out.port)
        val set = out.outbound.getJSONObject("settings")
        assertEquals(priv, set.getString("secretKey"))
        val peer = set.getJSONArray("peers").getJSONObject(0)
        assertEquals(pub, peer.getString("publicKey")); assertEquals("engage.cloudflareclient.com:2408", peer.getString("endpoint"))
    }

    /* A new handshake from the panel takes the user's address, never their SNI or keys for the old one. */
    @Test fun aNewHandshakeFromThePanelTakesNothingOfTheOldOne() {
        val mine = edited(parse(link("a.example", "A"))) { it.address = "104.16.1.1"; it.sni = "www.speedtest.net"; it.pbk = "MINE" }
        // the panel moves the same server (same address, uuid, transport) from REALITY to TLS
        val tls = "vless://u-a.example@a.example:443?type=xhttp&path=%2Fx&host=a.example&mode=auto&security=tls&sni=cdn.example&fp=chrome#A"
        val out = SubRefresh.merge(listOf(mine), listOf(LinkParser.parseLink(tls)), sub.id).servers[0]
        assertEquals(mine.id, out.id)
        assertEquals("104.16.1.1", out.address); assertEquals("104.16.1.1", vnextAddress(out))
        val st = out.outbound.getJSONObject("streamSettings")
        assertEquals("tls", st.getString("security")); assertFalse(st.has("realitySettings"))
        assertEquals("cdn.example", st.getJSONObject("tlsSettings").getString("serverName"))
        // The record keeps only what was carried. It kept "sni" and "pbk" as well,
        // and the next refresh — the same handshake now — carried the SNI the
        // record's server held, which by then was the PANEL's: frozen for good.
        assertEquals(listOf("address"), out.edited)
        val tls2 = tls.replace("sni=cdn.example", "sni=cdn2.example")
        val out2 = SubRefresh.merge(listOf(out), listOf(LinkParser.parseLink(tls2)), sub.id).servers[0]
        assertEquals(mine.id, out2.id); assertEquals("104.16.1.1", out2.address)
        assertEquals("cdn2.example", out2.outbound.getJSONObject("streamSettings").getJSONObject("tlsSettings").getString("serverName"))
    }

    @Test fun theSheetsOwnNoiseSpellingIsNotAnEdit() {
        // noise=fakehello in the link; the sheet writes it back as "faketls" on any save
        val raw = "vless://u-a@a.example:443?type=tcp&security=tls&sni=a.example&noise=fakehello#A"
        val saved = edited(parse(raw)) { it.noise = "faketls" }
        assertEquals("faketls", saved.outbound.getString("_noise"))
        // the panel moves the SNI and the noise: both are the panel's
        val fresh = LinkParser.parseLink("vless://u-a@a.example:443?type=tcp&security=tls&sni=b.example&noise=random#A2")
        val out = SubRefresh.merge(listOf(saved), listOf(fresh), sub.id).servers[0]
        assertEquals(saved.id, out.id)
        assertEquals("random", out.outbound.getString("_noise"))
        assertEquals("b.example", out.outbound.getJSONObject("streamSettings").getJSONObject("tlsSettings").getString("serverName"))
        assertEquals("A2", out.name); assertEquals("a.example", out.address)
    }

    @Test fun anUnchangedServerKeepsItsId() {
        val old = listOf(parse(link("a.example", "A")), parse(link("b.example", "B")))
        val fresh = listOf(LinkParser.parseLink(link("a.example", "A")), LinkParser.parseLink(link("b.example", "B")))
        assertNotEquals(old[0].id, fresh[0].id)   // the parser always hands out a new one
        val m = SubRefresh.merge(old, fresh, sub.id)
        assertEquals(old.map { it.id }, m.servers.map { it.id })
        assertTrue(m.servers.all { it.subId == sub.id })
        assertEquals(2, m.kept); assertEquals(0, m.added); assertEquals(0, m.dropped)
    }

    @Test fun aRenamedServerIsStillTheSameServer() {
        // a new name changes the link, not the server: matched by identity
        val old = listOf(parse(link("a.example", "A · 12 GB left")))
        val m = SubRefresh.merge(old, listOf(LinkParser.parseLink(link("a.example", "A · 11 GB left"))), sub.id)
        assertEquals(old[0].id, m.servers[0].id)
        assertEquals("A · 11 GB left", m.servers[0].name)
        // a store from before links were kept (raw "") is matched the same way
        val legacy = listOf(parse(link("a.example", "A")).copy(raw = ""))
        assertEquals(legacy[0].id, SubRefresh.merge(legacy, listOf(LinkParser.parseLink(link("a.example", "A"))), sub.id).servers[0].id)
    }

    @Test fun aDifferentServerUnderAnotherNameIsNotMatched() {
        val old = listOf(parse(link("a.example", "A")))
        // same address, another uuid / another path, or another address: another server
        for (l in listOf(link("a.example", "B", uuid = "other"), link("a.example", "B", path = "/y"), link("c.example", "B"))) {
            val m = SubRefresh.merge(old, listOf(LinkParser.parseLink(l)), sub.id)
            assertNotEquals(old[0].id, m.servers[0].id)
            assertEquals(1, m.added); assertEquals(1, m.dropped)
        }
    }

    /*
     * A panel that rotates: address, Host and SNI change on every fetch under one
     * account, and in some lists the name too. The shapes are the owner's two
     * panels, measured 2026-11-03. The account is one uuid for every server.
     */
    private fun slot(host: String, name: String, sni: String = "s-$host") = link(host, name, uuid = "one-account", sni = sni)
    private fun fresh(vararg links: String) = links.map { l: String -> LinkParser.parseLink(l) }

    @Test fun aRotatingPanelKeepsTheIdUnderOneName() {
        val old = listOf(parse(slot("a.example", "DE-main")), parse(slot("b.example", "NL-main")))
        val m = SubRefresh.merge(old, fresh(slot("c.example", "DE-main"), slot("d.example", "NL-main")), sub.id)
        assertEquals(old.map { it.id }, m.servers.map { it.id })
        assertEquals("c.example", m.servers[0].address)   // what the panel rotated is the panel's
        assertEquals(2, m.kept); assertEquals(0, m.added); assertEquals(0, m.dropped)
    }

    @Test fun anAddressRotatingToAnotherSlotDoesNotTakeThatSlotsId() {
        val de = "\uD83C\uDDE9\uD83C\uDDEA"; val nl = "\uD83C\uDDF3\uD83C\uDDF1"
        val old = listOf(parse(slot("a.example", "$de-1", "sni.example")), parse(slot("b.example", "$nl-1", "sni.example")))
        val m = SubRefresh.merge(old, fresh(slot("b.example", "$de-1", "sni.example"), slot("a.example", "$nl-1", "sni.example")), sub.id)
        assertEquals(old.map { it.id }, m.servers.map { it.id })
    }

    @Test fun aRotatingNameStaysInItsCountry() {
        val gb = "\uD83C\uDDEC\uD83C\uDDE7"; val tr = "\uD83C\uDDF9\uD83C\uDDF7"
        val old = listOf(parse(slot("a.example", "$gb-MCI 5")), parse(slot("b.example", "$gb-MCI - IPV6")), parse(slot("c.example", "$tr-MCI 7")), parse(slot("d.example", "$tr-MCI - IPV6")))
        val m = SubRefresh.merge(old, fresh(slot("e.example", "$gb-MCI 9"), slot("f.example", "$gb-MCI 2"), slot("g.example", "$tr-MCI - IPV6"), slot("h.example", "$tr-MCI 3")), sub.id)
        assertEquals(old.map { it.id }.toSet(), m.servers.map { it.id }.toSet())
        val flags = old.associate { o: ServerConfig -> o.id to ServerLabel.flagIn(o.name) }
        for (s in m.servers) assertEquals(s.name, flags[s.id], ServerLabel.flagIn(s.name))
    }

    @Test fun theSameFlagOnAnotherAccountIsAnotherServer() {
        val de = "\uD83C\uDDE9\uD83C\uDDEA"
        val old = listOf(parse(slot("a.example", "$de first")))
        assertNotEquals(old[0].id, SubRefresh.merge(old, fresh(link("b.example", "$de second", uuid = "other-account")), sub.id).servers[0].id)
    }

    @Test fun aNameLeftWithoutLettersGoesByNothing() {
        fun shape(name: String) = SubRefresh.nameShape(parse(slot("a.example", name)))
        assertEquals("", shape("1.1.1.1:443"))
        assertEquals("", shape("12"))
        assertEquals("", shape("a.example"))        // what a server without a remark is called
        assertEquals("", shape("a.example:443"))
        assertEquals(shape("DE | 11GB"), shape("DE | 9.5GB"))
        assertEquals(shape("سرور ۱"), shape("سرور ۲"))
    }

    @Test fun aHostnameIsNoName() {
        fun bare(h: String) = "vless://one-account@$h:443?security=tls&sni=$h"
        val old = listOf(parse(bare("node7.provider.example")))
        assertNotEquals(old[0].id, SubRefresh.merge(old, fresh(bare("node3.provider.example")), sub.id).servers[0].id)
    }

    @Test fun aNameTwoServersShareSaysNothing() {
        val old = listOf(parse(slot("a.example", "Server", "s1")), parse(slot("b.example", "Server", "s2")))
        val m = SubRefresh.merge(old, fresh(slot("b.example", "Server", "s3"), slot("a.example", "Server", "s4")), sub.id)
        assertEquals(listOf(old[1].id, old[0].id), m.servers.map { it.id })
    }

    @Test fun aPanelThatRenumbersIsDecidedByItsLinks() {
        val old = listOf(parse(slot("a.example", "DE-1", "s")), parse(slot("b.example", "DE-2", "s")), parse(slot("c.example", "DE-3", "s")))
        val m = SubRefresh.merge(old, fresh(slot("b.example", "DE-1", "s"), slot("c.example", "DE-2", "s")), sub.id)
        assertEquals(listOf(old[1].id, old[2].id), m.servers.map { it.id })   // a left; b and c are still b and c
        val lone = listOf(parse(slot("a.example", "DE-1", "s")))
        val both = SubRefresh.merge(lone, fresh(slot("b.example", "DE-1", "s"), slot("a.example", "DE-9", "s")), sub.id)
        assertEquals(lone[0].id, both.servers[1].id)
        assertNotEquals(lone[0].id, both.servers[0].id)
    }

    @Test fun twoFlagsThatDisagreeAreNeverOneServer() {
        val gb = "\uD83C\uDDEC\uD83C\uDDE7"; val tr = "\uD83C\uDDF9\uD83C\uDDF7"
        val old = listOf(parse(slot("a.example", "$gb-1", "s")), parse(slot("b.example", "$gb-2", "s")), parse(slot("c.example", "$tr-1", "s")))
        val m = SubRefresh.merge(old, fresh(slot("d.example", "$gb-1", "s"), slot("e.example", "$tr-1", "s"), slot("b.example", "$tr-2", "s")), sub.id)
        assertEquals(old[0].id, m.servers[0].id)
        assertEquals(old[2].id, m.servers[1].id)
        assertFalse(old.any { o: ServerConfig -> o.id == m.servers[2].id })
    }

    @Test fun aSimilarNameOnAnotherAccountIsAnotherServer() {
        val s1 = parse(slot("de.example", "Server 1", "s"))
        val s2 = edited(parse(slot("tr.example", "Server 2", "s"))) { it.address = "104.16.1.1" }
        val m = SubRefresh.merge(listOf(s1, s2), fresh(slot("de.example", "Server 1", "s"), link("us.example", "Server 3", uuid = "other-account", sni = "s")), sub.id)
        assertEquals(s1.id, m.servers[0].id)
        assertNotEquals(s2.id, m.servers[1].id)
        assertEquals("us.example", m.servers[1].address)
        assertTrue(m.servers[1].edited.isEmpty())
    }

    @Test fun aPanelThatStartsWritingFlagsIsRenaming() {
        val de = "\uD83C\uDDE9\uD83C\uDDEA"
        val old = listOf(parse(link("a.example", "DE")))
        assertEquals(old[0].id, SubRefresh.merge(old, fresh(link("a.example", "$de DE")), sub.id).servers[0].id)
    }

    @Test fun theUsersNameAndCleanIpSurviveARotation() {
        val mine = edited(parse(slot("a.example", "DE-main"))) { it.name = "Work"; it.address = "104.16.1.1" }
        val out = SubRefresh.merge(listOf(mine), fresh(slot("b.example", "DE-main")), sub.id).servers[0]
        assertEquals(mine.id, out.id)
        assertEquals("Work", out.name)
        assertEquals("104.16.1.1", out.address)
    }

    @Test fun aPinGoesWithWhereItWasLearnt() {
        val old = parse(slot("a.example", "DE-main", "s.example")).copy(certPin = "ab".repeat(32), certPinAt = "then", certPinCheckedAt = 42L)
        val same = SubRefresh.merge(listOf(old), fresh(slot("a.example", "DE-main*", "s.example")), sub.id).servers[0]
        assertEquals("ab".repeat(32), same.certPin); assertEquals(42L, same.certPinCheckedAt)
        for (l in listOf(slot("b.example", "DE-main", "s.example"), slot("a.example", "DE-main", "other.example"))) {
            val moved = SubRefresh.merge(listOf(old), fresh(l), sub.id).servers[0]
            assertEquals(old.id, moved.id)
            assertEquals("", moved.certPin); assertEquals("", moved.certPinAt); assertEquals(0L, moved.certPinCheckedAt)
        }
    }

    @Test fun aChainStaysWholeThroughSeveralRotations() {
        var list = listOf(parse(slot("a.example", "DE-main")), parse(slot("b.example", "NL-main")))
        val chain = ChainConfig("chain-1", "Chain", list.map { it.id })
        for (r in 1..3) {
            list = SubRefresh.merge(list, fresh(slot("a$r.example", "DE-main"), slot("b$r.example", "NL-main")), sub.id).servers
            assertEquals(chain.members, list.map { it.id })
        }
    }

    @Test fun duplicatesDoNotBothClaimOneOldServer() {
        val old = listOf(parse(link("a.example", "A")))
        val twice = listOf(LinkParser.parseLink(link("a.example", "A")), LinkParser.parseLink(link("a.example", "A")))
        val m = SubRefresh.merge(old, twice, sub.id)
        assertEquals(old[0].id, m.servers[0].id)
        assertNotEquals(old[0].id, m.servers[1].id)
        assertEquals(2, m.servers.map { it.id }.toSet().size)
        // two old copies and two fresh: each keeps one
        val oldTwice = listOf(parse(link("a.example", "A")), parse(link("a.example", "A")))
        assertEquals(oldTwice.map { it.id }, SubRefresh.merge(oldTwice, twice, sub.id).servers.map { it.id })
    }

    @Test fun whatTheUserSetOnAServerSurvivesARefresh() {
        // set through the sheet, which records it; the pin is learnt by the app and always kept
        val old = edited(parse(link("a.example", "A"))) { it.fragment = "tlshello,100-200,10-20"; it.noise = "random"; it.engine = "sing-box" }
            .copy(certPin = "ab".repeat(32), certPinAt = "then", certPinCheckedAt = 42L)
        val out = SubRefresh.merge(listOf(old), listOf(LinkParser.parseLink(link("a.example", "A"))), sub.id).servers[0]
        assertEquals(old.id, out.id); assertEquals("sing-box", out.engine)
        assertEquals("ab".repeat(32), out.certPin); assertEquals("then", out.certPinAt); assertEquals(42L, out.certPinCheckedAt)
        assertEquals("tlshello,100-200,10-20", out.outbound.getString("_fragment")); assertEquals("random", out.outbound.getString("_noise"))
        assertEquals(old.edited, out.edited)   // and the record goes on, for the next refresh
    }

    /*
     * `fragment=`, `noise=` and `engine=` come FROM THE LINK as well, and they
     * are what a panel retunes when the DPI changes. Only a value the user set
     * themselves — recorded when they saved it — may outlive a refresh.
     */
    private fun tuned(host: String, name: String, frag: String?, engine: String? = null) =
        "vless://u-$host@$host:443?type=tcp&security=tls&sni=$host" +
            (frag?.let { "&fragment=" + it.replace(",", "%2C") } ?: "") + (engine?.let { "&engine=$it" } ?: "") + "#$name"

    @Test fun aPanelThatRetunesTheFragmentIsFollowed() {
        val old = parse(tuned("a.example", "A", "tlshello,100-200,10-20"))
        val out = SubRefresh.merge(listOf(old), listOf(LinkParser.parseLink(tuned("a.example", "A", "tlshello,1-3,1-2"))), sub.id).servers[0]
        assertEquals(old.id, out.id)
        assertEquals("tlshello,1-3,1-2", out.outbound.getString("_fragment"))
        // a panel that drops it is followed too
        val gone = SubRefresh.merge(listOf(old), listOf(LinkParser.parseLink(tuned("a.example", "A", null))), sub.id).servers[0]
        assertEquals(old.id, gone.id)
        assertFalse(gone.outbound.has("_fragment"))
    }

    @Test fun aFragmentTheUserSetWinsOverThePanels() {
        val base = parse(tuned("a.example", "A", "tlshello,100-200,10-20"))
        val mine = edited(base) { it.fragment = "1-3,5-10,1-1" }
        val fresh = listOf(LinkParser.parseLink(tuned("a.example", "A", "tlshello,1-3,1-2")))
        assertEquals("1-3,5-10,1-1", SubRefresh.merge(listOf(mine), fresh, sub.id).servers[0].outbound.getString("_fragment"))
        // cleared by the user: it stays cleared
        val cleared = edited(base) { it.fragment = "" }
        assertFalse(SubRefresh.merge(listOf(cleared), fresh, sub.id).servers[0].outbound.has("_fragment"))
    }

    @Test fun theCoreFollowsTheSameRule() {
        val old = parse(tuned("a.example", "A", null, engine = "xray-pattn"))
        fun refreshTo(o: ServerConfig, engine: String?) = SubRefresh.merge(listOf(o), listOf(LinkParser.parseLink(tuned("a.example", "A", null, engine))), sub.id).servers[0]
        assertEquals("sing-box", refreshTo(old, "sing-box").engine)          // the panel changed it
        assertNull(refreshTo(old, null).engine)                              // the panel dropped it
        assertEquals("sing-box", refreshTo(edited(old) { it.engine = "sing-box" }, "xray-pattn").engine)   // the user chose it
        assertNull(refreshTo(edited(old) { it.engine = "xray" }, "xray-pattn").engine)  // the user chose the default
    }

    @Test fun withNoRecordOfAnEditThePanelsValuesWin() {
        // A server with no record of an edit — stored before edits were recorded,
        // with or without its link — takes the panel's fragment, noise and core:
        // what a refresh always did. Nothing is inferred from a link comparison.
        val old = parse(tuned("a.example", "A", "tlshello,100-200,10-20", engine = "sing-box")).copy(raw = "")
        val out = SubRefresh.merge(listOf(old), listOf(LinkParser.parseLink(tuned("a.example", "A", "tlshello,1-3,1-2"))), sub.id).servers[0]
        assertEquals(old.id, out.id)
        assertEquals("tlshello,1-3,1-2", out.outbound.getString("_fragment")); assertNull(out.engine)
        // set on the stored record by other means than the sheet (an older version's edit): not recorded, not kept
        val base = parse(link("a.example", "A"))
        val unrecorded = base.copy(outbound = org.json.JSONObject(base.outbound.toString()).put("_fragment", "1-3,5-10,1-1"), engine = "sing-box")
        val out2 = SubRefresh.merge(listOf(unrecorded), listOf(LinkParser.parseLink(link("a.example", "A"))), sub.id).servers[0]
        assertFalse(out2.outbound.has("_fragment")); assertNull(out2.engine)
    }

    /*
     * The old parser read a '+' in a query value as a space — and a noise spec's
     * base64 payload carries '+'. The stored spec differs from today's reading
     * of the very same link; that is the old parser's mistake, not an edit, and a
     * refresh replaces it with today's reading.
     */
    @Test fun anOldParsersNoiseIsNotAnEdit() {
        val raw = "vless://u-a@a.example:443?type=tcp&security=tls&sni=a.example&noise=base64:7nQB+AAAAQAA/Aa=:10-20#A"
        val legacy = parse(raw).let { it.copy(outbound = org.json.JSONObject(it.outbound.toString()).put("_noise", "base64:7nQB AAAAQAA/Aa=:10-20")) }
        val out = SubRefresh.merge(listOf(legacy), listOf(LinkParser.parseLink(raw)), sub.id).servers[0]
        assertEquals(legacy.id, out.id)
        assertEquals("base64:7nQB+AAAAQAA/Aa=:10-20", out.outbound.getString("_noise"))
    }

    @Test fun variantsOfOneServerKeepTheirOwnIds() {
        // One server offered with two SNIs (or two fingerprints), which a panel
        // reorders and renames: every link differs and the loose identity is the
        // same for both, so only the tighter one keeps each id with its variant.
        fun v(sni: String, fp: String, name: String) = "vless://u-a@a.example:443?type=tcp&security=tls&sni=$sni&fp=$fp#$name"
        val old = listOf(parse(v("x.example", "chrome", "A1")), parse(v("y.example", "chrome", "A2")), parse(v("x.example", "firefox", "A3")))
        val fresh = listOf(v("x.example", "firefox", "A3 · new"), v("y.example", "chrome", "A2 · new"), v("x.example", "chrome", "A1 · new")).map { LinkParser.parseLink(it) }
        assertEquals(listOf(old[2].id, old[1].id, old[0].id), SubRefresh.merge(old, fresh, sub.id).servers.map { it.id })
    }

    @Test fun theChainStillHasItsMembersAfterARefresh() {
        // the owner's corporate chain: [subscription xhttp server] → [WireGuard added by hand]
        val xhttp = parse(link("edge.example", "Edge"))
        val wg = LinkParser.parseLink("wireguard://PRIV@vpn.acme.example:51821?publickey=PUB&address=10.66.10.42&allowedips=192.168.0.0%2F16%2C10.0.0.0%2F8&dns=192.168.160.1%2Cacme-corp.example#Acme")
        val chain = ChainConfig("chain-1", "Acme Chain", listOf(xhttp.id, wg.id))
        val all = listOf(wg, xhttp)
        val applied = SubRefresh.applyFetch(all, sub, listOf(LinkParser.parseLink(link("edge.example", "Edge (renamed)"))), null, emptyList(), 1000L)
        val ids = applied.servers!!.map { it.id }.toSet()
        assertTrue(chain.members.all { it in ids })
        assertEquals(listOf(wg.id, xhttp.id), applied.servers!!.map { it.id })   // the place in the list is kept too
    }

    @Test fun aResponseWithNoServersChangesNothing() {
        val old = parse(link("a.example", "A"))
        val before = sub.copy(serverCount = 1, lastUpdated = 500L)
        val applied = SubRefresh.applyFetch(listOf(old), before, emptyList(), null, listOf("vless://… : bad port"), 9000L)
        assertNull(applied.servers)
        assertEquals(500L, applied.sub.lastUpdated)          // not "updated"
        assertEquals(9000L, applied.sub.lastTried)           // but tried
        assertEquals(1, applied.sub.serverCount)
        assertTrue(applied.sub.lastError.startsWith("no servers in the response"))
        // a good one clears the error and moves both clocks
        val good = SubRefresh.applyFetch(listOf(old), applied.sub, listOf(LinkParser.parseLink(link("a.example", "A"))),
            Subscriptions.Usage(1, 2, 10, 99), emptyList(), 12000L)
        assertEquals(12000L, good.sub.lastUpdated); assertEquals(12000L, good.sub.lastTried)
        assertEquals("", good.sub.lastError); assertEquals(10L, good.sub.total)
        assertEquals(listOf(old.id), good.servers!!.map { it.id })
    }

    @Test fun replaceKeepsTheSubscriptionsPlace() {
        val a = parse(link("a.example", "A")).copy(subId = null)
        val s1 = parse(link("s1.example", "S1")); val s2 = parse(link("s2.example", "S2"))
        val b = parse(link("b.example", "B")).copy(subId = "other")
        val n = parse(link("n.example", "N"))
        assertEquals(listOf(a.id, n.id, b.id), SubRefresh.replace(listOf(a, s1, s2, b), sub.id, listOf(n)).map { it.id })
        // a subscription with no servers yet goes at the end
        assertEquals(listOf(a.id, b.id, n.id), SubRefresh.replace(listOf(a, b), sub.id, listOf(n)).map { it.id })
    }

    @Test fun aFailedAttemptWaitsOutTheIntervalToo() {
        val hour = 3_600_000L
        val never = sub
        assertTrue(SubRefresh.due(never, 10 * hour, hour))
        // it failed a minute ago: not again yet, although it has never succeeded
        val failed = SubRefresh.failed(never, "HTTP 403", 10 * hour - 60_000L)
        assertFalse(SubRefresh.due(failed, 10 * hour, hour))
        assertTrue(SubRefresh.due(failed, 11 * hour, hour))
        assertEquals("HTTP 403", failed.lastError)
        // the record carries both through the store
        val back = Subscription.fromJson(failed.toJson())
        assertEquals(failed.lastTried, back.lastTried); assertEquals("HTTP 403", back.lastError)
        assertEquals("", Subscription.fromJson(sub.toJson()).lastError)
    }

    /* plan 04 C1: the merge in time to the list's length, with the same answers */

    @Test fun twoThousandUnchangedServersKeepTheirIds_C1() {
        val links = (1..2000).map { n: Int -> link("s$n.example", "Node $n", uuid = "u-$n") }
        val old = links.map { l: String -> parse(l) }
        val m = SubRefresh.merge(old, links.map { l: String -> LinkParser.parseLink(l) }, sub.id)
        assertEquals(old.map { s: ServerConfig -> s.id }, m.servers.map { s: ServerConfig -> s.id })
        assertEquals(2000, m.kept); assertEquals(0, m.added); assertEquals(0, m.dropped)
        assertTrue(m.servers.all { s: ServerConfig -> s.subId == sub.id })
    }

    @Test fun aRenumberedPanelAtScaleKeepsEachIdWithItsOwnServer_C1() {
        val hosts = (1..500).map { n: Int -> "h$n.example" }
        val old = hosts.mapIndexed { i: Int, h: String -> parse(link(h, "Node ${i + 1}")) }
        // server 5 leaves and the panel numbers the rest again: each is told by its link
        val left = hosts.filterIndexed { i: Int, _: String -> i != 4 }
        val fresh = left.mapIndexed { i: Int, h: String -> LinkParser.parseLink(link(h, "Node ${i + 1}")) }
        val m = SubRefresh.merge(old, fresh, sub.id)
        assertEquals(old.filterIndexed { i: Int, _: ServerConfig -> i != 4 }.map { s: ServerConfig -> s.id }, m.servers.map { s: ServerConfig -> s.id })
        assertEquals(499, m.kept); assertEquals(0, m.added); assertEquals(1, m.dropped)
    }

    @Test fun theFirstFreeOldServerWins_inTheirOrder_C1() {
        val a = link("a.example", "A"); val b = link("b.example", "B")
        val old = listOf(parse(a), parse(a), parse(b))
        // the same link twice keeps two servers; the panel's new order keeps each id with its own
        val m = SubRefresh.merge(old, listOf(LinkParser.parseLink(b), LinkParser.parseLink(a), LinkParser.parseLink(a)), sub.id)
        assertEquals(listOf(old[2].id, old[0].id, old[1].id), m.servers.map { s: ServerConfig -> s.id })
        // the two A's under a changed SNI: a name two share says nothing; the identity, in order
        val a2 = link("a.example", "A", sni = "www.example.com")
        val m2 = SubRefresh.merge(old, listOf(LinkParser.parseLink(a2), LinkParser.parseLink(a2), LinkParser.parseLink(b)), sub.id)
        assertEquals(listOf(old[0].id, old[1].id, old[2].id), m2.servers.map { s: ServerConfig -> s.id })
        // one A left: the first old one keeps its id, the second is dropped
        val m3 = SubRefresh.merge(old, listOf(LinkParser.parseLink(a2)), sub.id)
        assertEquals(listOf(old[0].id), m3.servers.map { s: ServerConfig -> s.id })
        assertEquals(2, m3.dropped)
    }

    /* plan 04 C12 (the owner's OQ-23): each subscription's own auto-update switch */

    @Test fun aSubscriptionWhoseSwitchIsOffIsNeverDue_theIntervalAndTheBackOffStand_C12() {
        val hour = 3_600_000L
        val off = sub.copy(autoUpdate = false)
        assertFalse(SubRefresh.due(off, 10 * hour, hour))
        assertFalse("never fetched, still not due", SubRefresh.due(off.copy(lastUpdated = 0, lastTried = 0), 100 * hour, hour))
        // on: as before — overdue is due, a failure a minute ago waits out the interval
        assertTrue(SubRefresh.due(sub, 10 * hour, hour))
        val failed = SubRefresh.failed(sub, "HTTP 403", 10 * hour - 60_000L)
        assertFalse(SubRefresh.due(failed, 10 * hour, hour))
        assertTrue(SubRefresh.due(failed, 11 * hour, hour))
        // the screen's interval: 60 minutes unless set (AppSettings.autoUpdateInterval)
        assertEquals(60, AppSettings().autoUpdateInterval)
        val ok = sub.copy(lastUpdated = 10 * hour)
        assertFalse(SubRefresh.due(ok, 10 * hour + 59 * 60_000L, AppSettings().autoUpdateInterval * 60_000L))
        assertTrue(SubRefresh.due(ok, 11 * hour, AppSettings().autoUpdateInterval * 60_000L))
    }

    @Test fun theSwitchIsKept_aMissingOneIsOn_C12() {
        // a new subscription is on (subscription.js add: autoUpdate: true)
        assertTrue(Subscription("s", "n", "https://panel.example/sub").autoUpdate)
        // a stored record without the field: on
        val o = sub.toJson().apply { remove("autoUpdate") }
        assertTrue(Subscription.fromJson(o).autoUpdate)
        // off survives the store and a refresh's new record
        val off = sub.copy(autoUpdate = false)
        assertFalse(Subscription.fromJson(off.toJson()).autoUpdate)
        assertFalse(SubRefresh.failed(off, "HTTP 500", 5L).autoUpdate)
        val applied = SubRefresh.applyFetch(emptyList(), off, listOf(parse(link("a.example", "A"))), null, emptyList(), 7L)
        assertFalse(applied.sub.autoUpdate)
        assertEquals(1, applied.sub.serverCount)
    }

    @Test fun setAutoUpdateChangesThatSubscriptionAlone_C12() {
        val other = Subscription("sub-2", "other", "https://other.example/sub")
        val subs = mutableListOf(sub, other)
        assertTrue(SubRefresh.setAutoUpdate(subs, "sub-2", false))
        assertEquals(listOf(true, false), subs.map { s: Subscription -> s.autoUpdate })
        assertFalse("no change", SubRefresh.setAutoUpdate(subs, "sub-2", false))
        assertFalse("no such subscription", SubRefresh.setAutoUpdate(subs, "sub-9", false))
        assertTrue(SubRefresh.setAutoUpdate(subs, "sub-2", true))
        assertEquals(listOf(sub, other), subs)
    }

    /*
     * Auto-update's rule, as the desktop now applies it too (plan 06 I9, the
     * owner's OQ-23): the cases both sides are held to.
     */
    @Test fun due_theSharedCasesTheDesktopIsHeldTo_I9() {
        val f = File("../../tests/fixtures/subscription/http-policy.json")
        if (!f.isFile) fail("missing shared fixture ../../tests/fixtures/subscription/http-policy.json (looked at ${f.absolutePath}) — the JVM tests run in android/app")
        val cases = JSONObject(f.readText(Charsets.UTF_8)).getJSONArray("due")
        assertTrue(cases.length() > 0)
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            // the record as the store reads it: a missing switch is read as missing
            val rec = Subscription.fromJson(c.getJSONObject("sub").put("id", "s").put("url", "https://panel.example/sub"))
            assertEquals(c.getString("why"), c.getBoolean("due"), SubRefresh.due(rec, c.getLong("now"), c.getLong("maxAgeMs")))
        }
    }

    @Test fun setUserAgentChangesThatSubscriptionAlone_andRefusesAnIdItDoesNotKnow_I1() {
        val other = Subscription("sub-2", "other", "https://other.example/sub")
        val subs = mutableListOf(sub, other)
        assertTrue(SubRefresh.setUserAgent(subs, "sub-2", "xrayclient"))
        assertEquals(listOf("v2rayng", "xrayclient"), subs.map { s: Subscription -> s.userAgent })
        assertFalse("no change", SubRefresh.setUserAgent(subs, "sub-2", "xrayclient"))
        assertFalse("not one of USER_AGENTS", SubRefresh.setUserAgent(subs, "sub-2", "curl/8"))
        assertFalse("no such subscription", SubRefresh.setUserAgent(subs, "sub-9", "v2rayng"))
        // a refresh's new record keeps it
        val applied = SubRefresh.applyFetch(emptyList(), subs[1], listOf(parse(link("a.example", "A")).copy(subId = "sub-2")), null, emptyList(), 7L)
        assertEquals("xrayclient", applied.sub.userAgent)
        assertEquals("xrayclient", SubRefresh.failed(subs[1], "HTTP 500", 5L).userAgent)
    }
}
