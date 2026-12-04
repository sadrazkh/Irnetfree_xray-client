package com.irnetfree.vpn.ui

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.VpnService
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalContext
import com.irnetfree.vpn.core.*
import com.irnetfree.vpn.vpn.VpnState
import kotlinx.coroutines.launch

/* The consent asked before the first connect (plan 05, the MainActivity.kt split, step 13). */

/** Android 13+, POST_NOTIFICATIONS not granted, and not asked for before. */
private fun needsNotificationAsk(ctx: Context, store: Store): Boolean =
    Build.VERSION.SDK_INT >= 33 && !store.notifAsked &&
        ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED

/**
 * Android's permissions before anything connects, asked by the screen that is
 * about to connect (Home's ring and ⚡, a group's ⚡ on Servers). The returned
 * function takes the word for what follows — "connect", "fastest", a group's
 * key — and [proceed] gets it back once Android has said yes. The word is
 * saveable, because both system dialogs are other activities and the screen
 * can be recreated behind them.
 *
 * Android 13+ shows no notification without POST_NOTIFICATIONS — and the VPN's
 * status notification is where its Disconnect button lives. Asked once, before
 * the first connect; granted or refused, the connect goes on to the VPN consent.
 */
@Composable internal fun rememberConsent(store: Store, proceed: (String) -> Unit): (String) -> Unit {
    val ctx = LocalContext.current
    var afterConsent by rememberSaveable { mutableStateOf("connect") }
    val vpnPrepare = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        if (res.resultCode == android.app.Activity.RESULT_OK) proceed(afterConsent)
        else AppWork.snack(t("consent.denied"))
    }
    fun vpnConsentThenProceed() {
        // The consent dialog is a system activity (com.android.vpndialogs) that a
        // debloated or custom ROM can lack or have disabled: launch() then throws
        // ActivityNotFoundException, which ended the app on the first Connect.
        val prep: Intent? = try { VpnService.prepare(ctx) } catch (e: Exception) {
            AppWork.snack(tf("consent.noDialog", "why" to (e.message ?: e.javaClass.simpleName))); return
        }
        if (prep == null) { proceed(afterConsent); return }
        try {
            vpnPrepare.launch(prep)
        } catch (e: Exception) {
            VpnState.addLog("⚠ Android's VPN permission dialog could not be opened: ${e.javaClass.simpleName}${e.message?.let { m: String -> " — $m" } ?: ""}")
            AppWork.snack(tf("consent.noDialog", "why" to e.javaClass.simpleName))
        }
    }
    val notifAsk = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { _ -> vpnConsentThenProceed() }
    return { then: String ->
        afterConsent = then
        if (needsNotificationAsk(ctx, store)) { store.notifAsked = true; notifAsk.launch(Manifest.permission.POST_NOTIFICATIONS) }
        else vpnConsentThenProceed()
    }
}
