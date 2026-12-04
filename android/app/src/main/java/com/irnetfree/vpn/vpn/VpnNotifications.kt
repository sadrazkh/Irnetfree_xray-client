package com.irnetfree.vpn.vpn

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import com.irnetfree.vpn.core.t
import com.irnetfree.vpn.ui.MainActivity
import com.irnetfree.vpn.vpn.VpnNotifications.CHANNEL
import com.irnetfree.vpn.vpn.VpnNotifications.NOTIF_ERR_ID
import com.irnetfree.vpn.vpn.VpnNotifications.NOTIF_ID
import com.irnetfree.vpn.vpn.VpnNotifications.ensureChannel
import com.irnetfree.vpn.vpn.XrayVpnService.Shown

/*
 * The service's notifications (plan 04, the XrayVpnService.kt split, step 3):
 * the ongoing one a session posts, and the error one that stays in the shade.
 * The service's own calls are unchanged: the instance's functions are
 * extensions of it here, the companion's are this object's, imported by name.
 */

/* ----------------------------- notification ----------------------------- */
/**
 * [action]: a button on it that sends ACTION_DISCONNECT (a crash loop's wait
 * offers "Stop", a connect in progress "Cancel", a live tunnel "Disconnect").
 */
internal fun XrayVpnService.goForeground(label: String, action: String? = null, connected: Boolean = false) {
    shown = Shown(label, connected, action)
    runCatching { startForeground(NOTIF_ID, buildNotification(label, connected, action)) }
        .onFailure { VpnState.addLog("startForeground failed: ${it.message}") }
}

internal fun XrayVpnService.cancelErrorNotification() {
    runCatching { (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).cancel(NOTIF_ERR_ID) }
}

internal fun XrayVpnService.buildNotification(text: String, connected: Boolean, action: String? = if (connected) "Disconnect" else null): Notification {
    ensureChannel(this)
    val open = openApp
    val disconnect = disconnectIntent
    val b = Notification.Builder(this, CHANNEL)
        .setContentTitle("IRNetFree" + if (connected) " • " + t("state.connected") else "")
        .setContentText(text)
        .setSmallIcon(com.irnetfree.vpn.R.drawable.ic_stat_vpn)
        .setOngoing(true)
        .setContentIntent(open)
    if (action != null) {
        val icon = android.graphics.drawable.Icon.createWithResource(this, com.irnetfree.vpn.R.drawable.ic_stat_vpn)
        // the action is kept by its English name (shown.action); the button says it in the app's language
        val word = when (action) { "Disconnect" -> t("notif.disconnect"); "Cancel" -> t("notif.cancel"); "Stop" -> t("notif.stop"); else -> action }
        b.addAction(Notification.Action.Builder(icon, word, disconnect).build())
    }
    return b.build()
}
internal fun XrayVpnService.updateNotification(text: String, connected: Boolean) {
    val action = if (connected) "Disconnect" else null
    shown = Shown(text, connected, action)
    (getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager).notify(NOTIF_ID, buildNotification(text, connected, action))
}

internal object VpnNotifications {
    const val CHANNEL = "vpn"
    const val NOTIF_ID = 1
    const val NOTIF_ERR_ID = 2

    /** The channel's name as last made (the app's language then); null: not made in this process yet. */
    @Volatile private var channelNamed: String? = null

    /**
     * The notification channel, made once per process and again only when
     * the app's language changed its name (plan 04 R18): every post used
     * to make it anew. Making an existing channel again only renames it.
     */
    fun ensureChannel(ctx: Context) {
        val name = t("notif.channel")
        if (name == channelNamed) return
        runCatching {
            (ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager)
                .createNotificationChannel(NotificationChannel(CHANNEL, name, NotificationManager.IMPORTANCE_LOW))
            channelNamed = name
        }
    }

    /** A failure nobody may be watching the app for (always-on at boot, a core that died, a restart that stays off): it stays in the shade. */
    fun notifyError(ctx: Context, msg: String) {
        runCatching {
            val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            ensureChannel(ctx)
            val open = PendingIntent.getActivity(ctx, 0, Intent(ctx, MainActivity::class.java),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            nm.notify(NOTIF_ERR_ID, Notification.Builder(ctx, CHANNEL)
                .setContentTitle("IRNetFree • " + t("state.notConnected"))
                .setContentText(msg)
                .setStyle(Notification.BigTextStyle().bigText(msg))
                .setSmallIcon(com.irnetfree.vpn.R.drawable.ic_stat_vpn)
                .setContentIntent(open)
                .setAutoCancel(true)
                .build())
        }
    }
}
