package com.irnetfree.vpn.net

import com.irnetfree.vpn.vpn.ConnState
import com.irnetfree.vpn.vpn.VpnState
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CityExitTest {
    @Test fun eitherProviderCanSupplyTheCity() {
        val first = Diagnostics.parseExit(JSONObject("""{"success":true,"ip":"203.0.113.1","city":"Amsterdam","country_code":"nl","country":"Netherlands"}"""), false)!!
        assertEquals("NL",first.countryCode)
        assertEquals("Amsterdam", first.city)
        val second = Diagnostics.parseExit(JSONObject("""{"ip":"2001:db8::1","country_name":"France","country_code":"FR","city":"Paris"}"""), true)!!
        assertEquals("France",second.country)
        assertEquals("Paris",second.city)
        assertNull(first.lat)
        // both providers name the place alike; anything but a number on the map is no place
        for (fallback in listOf(false, true)) {
            val at = Diagnostics.parseExit(JSONObject("""{"ip":"203.0.113.1","latitude":51.43,"longitude":-0.17}"""), fallback)!!
            assertEquals(51.43, at.lat!!, 0.0)
            assertEquals(-0.17, at.lon!!, 0.0)
            val none = Diagnostics.parseExit(JSONObject("""{"ip":"203.0.113.1","latitude":"51.43","longitude":999}"""), fallback)!!
            assertNull(none.lat)
            assertNull(none.lon)
        }
    }

    @Test fun incompleteAndInvalidResponsesCannotSupplyBogusAddresses() {
        val noCity = JSONObject("""{"ip":"203.0.113.2","city":null,"country_code":"?"}""")
        val info = Diagnostics.parseExit(noCity, false)!!
        assertEquals("", info.countryCode)
        assertEquals("", info.city)
        for (ip in listOf("localhost","1.2.3.400","203.0.113.2/24","abcd::gg","null","")) {
            assertNull(Diagnostics.parseExit(JSONObject().put("ip",ip), false))
        }
        assertNull(Diagnostics.parseExit(noCity.put("error",true),true))
        // the ISP of ipwho.is sits in "connection": cleaned like every other field
        val isp = { v: Any? -> Diagnostics.parseExit(JSONObject().put("ip","203.0.113.3").put("connection", JSONObject().put("isp", v ?: JSONObject.NULL)), false)!!.isp }
        assertEquals("", isp(null))
        assertEquals("", isp("null"))
        assertEquals("Example ISP", isp(" Example ISP‎ "))
        assertEquals("", Diagnostics.parseExit(JSONObject().put("ip","203.0.113.3").put("connection", 5), false)!!.isp)
        assertFalse(Diagnostics.ipInfo(0).ok)
    }

    @Test fun manualDirectCheckNeedsAVisibleIdleScreenAndTheSameSession() {
        val visible = VpnState.uiVisible.value
        val held = VpnState.held.value
        try {
            VpnState.set(ConnState.DISCONNECTED)
            VpnState.setUiVisible(true)
            VpnState.setHeld(false)
            val session = VpnState.exit.value.session
            assertTrue(VpnState.canCheckDirect(session))
            VpnState.setUiVisible(false)
            assertFalse(VpnState.canCheckDirect(session))
            val cancelled = Diagnostics.ipInfo { VpnState.canCheckDirect(session) }
            assertFalse(cancelled.ok)
            assertEquals("session changed", cancelled.error)
            VpnState.setUiVisible(true)
            VpnState.setHeld(true)
            assertFalse(VpnState.canCheckDirect(session))
            VpnState.setHeld(false)
            for (state in listOf(ConnState.CONNECTING, ConnState.CONNECTED, ConnState.ERROR)) {
                VpnState.set(state)
                assertFalse(VpnState.canCheckDirect(VpnState.exit.value.session))
            }
            VpnState.set(ConnState.DISCONNECTED)
            assertFalse(VpnState.canCheckDirect(session))
            assertTrue(VpnState.canCheckDirect(VpnState.exit.value.session))
            assertNull(VpnState.exit.value.info)
        } finally {
            VpnState.set(ConnState.DISCONNECTED)
            VpnState.setUiVisible(visible)
            VpnState.setHeld(held)
        }
    }

    @Test fun sameLabelRebuildAndDisconnectDiscardLateResults() {
        val first = Diagnostics.IpInfo(true,"203.0.113.1",city="Amsterdam")
        val second = Diagnostics.IpInfo(true,"203.0.113.2",city="Paris")
        try {
            VpnState.set(ConnState.CONNECTING, "same")
            VpnState.set(ConnState.CONNECTED, "same")
            val old = VpnState.exit.value.session
            VpnState.setExit(old,first)
            assertEquals(first,VpnState.exit.value.info)
            VpnState.set(ConnState.CONNECTING, "same")
            VpnState.set(ConnState.CONNECTED, "same")
            val current = VpnState.exit.value.session
            assertNull(VpnState.exit.value.info)
            VpnState.setExit(current,second)
            VpnState.setExit(old,first)
            assertEquals(second,VpnState.exit.value.info)
            VpnState.setExit(current,Diagnostics.IpInfo(false))
            assertNull(VpnState.exit.value.info)
            VpnState.set(ConnState.DISCONNECTED,"")
            VpnState.setExit(current,second)
            assertNull(VpnState.exit.value.info)
        } finally {
            VpnState.set(ConnState.DISCONNECTED,"")
        }
    }
}
