package com.irnetfree.vpn.vpn

import android.content.Intent
import com.irnetfree.vpn.core.GroupEvict
import com.irnetfree.vpn.core.LanShare
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_CONFIG
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_DNS
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_ENGINE
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_GROUPS
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_GROUP_RELOAD
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_IPV6
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_LABEL
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_LAN
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_METRICS
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_MUX
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_PERAPPS
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_PERAPP_MODE
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_SOCKS
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_SOCKS_PASS
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_SOCKS_USER
import com.irnetfree.vpn.vpn.XrayVpnService.Companion.EXTRA_WATCHED
import org.json.JSONObject

/**
 * Everything a tunnel start is built from (plan 04 R5, KI-091): what
 * ConnectPrepare.prepare made, handed to the service inside the process
 * (Handover) and kept by the session for a rebuild to replay (Launch.spec).
 * It used to be sixteen Intent extras, written by prepare() and read back by
 * startTunnel with defaults of its own; the defaults are here now, once
 * (LaunchSpecTest). prepare() fills in every field, so they are used only by
 * a start nothing was handed for (fromIntent).
 *
 * [config]: the core's config; null — none came with the start — fails as
 * "empty config". [socksUser] / [socksPass]: the session's credentials for
 * the tunnel's own inbounds (LocalAuth). [lan]: the LAN share the config
 * opens; null = none. [muxTested]: the fingerprints a drop of this session
 * marks for a mux recheck (Mux.Pick.onDrop). [metricsPort] / [groups]: a
 * config that runs a group — where its core's health check is read, and who
 * each member is (GroupEvict); 0 / empty: nothing watched. [groupReload]: this
 * start is the reload a group's set-aside asked for (watchGroups). [watched]:
 * the plan has one way out to judge (StallWatch.watches).
 */
internal data class LaunchSpec(
    val config: String?,
    val socksPort: Int = 30808,
    val dns: List<String> = listOf("1.1.1.1", "8.8.8.8"),
    val label: String = "IRNetFree",
    val ipv6: Boolean = false,
    val perAppMode: String = "off",
    val perApps: List<String> = emptyList(),
    val engine: String = "xray",
    val socksUser: String? = null,
    val socksPass: String? = null,
    val lan: LanShare? = null,
    val muxTested: List<String> = emptyList(),
    val metricsPort: Int = 0,
    val groups: List<GroupEvict.Group> = emptyList(),
    val groupReload: Boolean = false,
    val watched: Boolean = true
) {
    companion object {
        /**
         * A start nothing was handed for (the process died between connect()
         * and the start, or the start came from elsewhere): its own extras,
         * read as startTunnel read them before, each missing one the default above.
         */
        fun fromIntent(i: Intent): LaunchSpec {
            val d = LaunchSpec(config = null)
            return LaunchSpec(
                config = i.getStringExtra(EXTRA_CONFIG),
                socksPort = i.getIntExtra(EXTRA_SOCKS, d.socksPort),
                dns = i.getStringArrayListExtra(EXTRA_DNS) ?: d.dns,
                label = i.getStringExtra(EXTRA_LABEL) ?: d.label,
                ipv6 = i.getBooleanExtra(EXTRA_IPV6, d.ipv6),
                perAppMode = i.getStringExtra(EXTRA_PERAPP_MODE) ?: d.perAppMode,
                perApps = i.getStringArrayListExtra(EXTRA_PERAPPS) ?: d.perApps,
                engine = i.getStringExtra(EXTRA_ENGINE) ?: d.engine,
                socksUser = i.getStringExtra(EXTRA_SOCKS_USER),
                socksPass = i.getStringExtra(EXTRA_SOCKS_PASS),
                lan = i.getStringExtra(EXTRA_LAN)?.let { j -> runCatching { LanShare.fromJson(JSONObject(j)) }.getOrNull() },
                muxTested = i.getStringArrayListExtra(EXTRA_MUX)?.toList() ?: d.muxTested,
                metricsPort = i.getIntExtra(EXTRA_METRICS, d.metricsPort),
                groups = GroupEvict.mapFromJson(i.getStringExtra(EXTRA_GROUPS)),
                groupReload = i.getBooleanExtra(EXTRA_GROUP_RELOAD, d.groupReload),
                watched = i.getBooleanExtra(EXTRA_WATCHED, d.watched)
            )
        }
    }
}
