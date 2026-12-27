package com.irnetfree.vpn.ui

import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import com.irnetfree.vpn.core.I18n
import com.irnetfree.vpn.core.t
import com.irnetfree.vpn.net.Diagnostics
import com.irnetfree.vpn.ui.city.CityAtlas
import com.irnetfree.vpn.ui.city.CityScene
import com.irnetfree.vpn.vpn.VpnState

private val outlines = mapOf(
    "home" to "M3 10L12 3L21 10V21H15V14H9V21H3Z",
    "servers" to "M3 4H21V10H3ZM3 14H21V20H3ZM6 7H7M10 7H11M6 17H7M10 17H11",
    "cloud" to "M7 18H6A5 5 0 0 1 5 8A7 7 0 0 1 19 10A4 4 0 0 1 18 18H17M12 12V21M8 17L12 21L16 17",
    "menu" to "M4 6H20M4 12H20M4 18H20",
    "shield" to "M12 2L22 5V11Q22 18 12 23Q2 18 2 11V5ZM7 11A5 5 0 1 0 17 11A5 5 0 1 0 7 11M7 11H17M12 6Q7 11 12 16Q17 11 12 6",
    "check" to "M12 2L22 5V11Q22 18 12 23Q2 18 2 11V5ZM7 11L11 15L17 9",
    "moon" to "M11 2A10 10 0 1 0 22 17A11 11 0 0 1 11 2Z",
    "sun" to "M7 12A5 5 0 1 0 17 12A5 5 0 1 0 7 12M12 1V3M12 21V23M1 12H3M21 12H23M4 4L6 6M18 18L20 20M4 20L6 18M18 6L20 4",
    "scan" to "M3 3H9V9H3ZM15 3H21V9H15ZM3 15H9V21H3ZM15 15H17V17H21M15 20V21M21 21H20",
    "add" to "M4 12H20M12 4V20",
    "power" to "M12 2V12M6 5.5A9 9 0 1 0 18 5.5",
    "cancel" to "M6 6L18 18M6 18L18 6",
    "next" to "M9 5L16 12L9 19",
    "fast" to "M14 2L3 14H11L10 22L21 9H13Z",
    "ping" to "M2 12H7L10 3L14 21L17 12H22",
    "again" to "M3 4V10H9M21 20V14H15M3 10A9 9 0 0 1 20 8M21 14A9 9 0 0 1 4 16",
    "down" to "M12 4V20M5 13L12 20L19 13",
    "up" to "M12 4V20M5 11L12 4L19 11",
    "bars" to "M4 20V17M9 20V14M14 20V10M19 20V6"
)

@Composable
internal fun CityIcon(name: String, tint: Color, sizeDp: Int = 20, modifier: Modifier = Modifier) {
    val path = remember(name) { PathParser().parsePathString(outlines.getValue(name)).toPath() }
    Canvas(modifier.size(sizeDp.dp)) {
        val scale = size.width/24f
        drawContext.canvas.save()
        drawContext.canvas.scale(scale,scale)
        drawPath(path,tint,style = Stroke(if (name=="bars") 3f else if (name=="power") 2f else 1.65f,
            cap = StrokeCap.Round, join = StrokeJoin.Round))
        drawContext.canvas.restore()
    }
}

@Composable
internal fun CityHeader(version: String, add: () -> Unit, scan: () -> Unit) {
    val ctx = LocalContext.current
    val dark = Appearance.dark
    val description = t(if (dark) "city.light" else "city.dark")
    val qr = t("btn.scanQr")
    val plus = t("home.addConfig")
    LtrBlock {
        Row(Modifier.fillMaxWidth().padding(start=21.dp,end=17.dp).heightIn(min=54.dp),
            verticalAlignment=Alignment.CenterVertically) {
            Column(Modifier.weight(1f).padding(vertical = 5.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    CityIcon("shield", PRIMARY, 25)
                    Spacer(Modifier.width(6.dp))
                    Text("IRNetFree", color = TXT, fontWeight = FontWeight.ExtraBold, fontSize = 20.sp,
                        lineHeight = 24.sp, letterSpacing = (-.65).sp,
                        fontFamily = remember { cityType(false).bodyMedium.fontFamily }, maxLines = 1)
                }
                // Keep the installed version visible in screenshots, including prerelease suffixes.
                if (version.isNotBlank()) {
                    Text("v" + version.removePrefix("v"), color = PRIMARY, fontFamily = MONO,
                        fontSize = 10.sp, lineHeight = 14.sp, fontWeight = FontWeight.Medium,
                        modifier = Modifier.padding(start = 25.dp)
                            .background(PRIMARY_TINT, RoundedCornerShape(5.dp))
                            .padding(horizontal = 6.dp, vertical = 1.dp))
                }
            }
            IconButton({ Appearance.set(ctx,!dark) },Modifier.semantics { contentDescription=description }) {
                CityIcon(if (dark) "sun" else "moon",TXT,22)
            }
            IconButton(scan,Modifier.semantics { contentDescription=qr }) { CityIcon("scan",TXT,21) }
            IconButton(add,Modifier.semantics { contentDescription=plus }) {
                Box(Modifier.size(37.dp).background(if (dark) CARD else PRIMARY_TINT,CircleShape),contentAlignment=Alignment.Center) {
                    CityIcon("add",PRIMARY,21)
                }
            }
        }
    }
}

private val skylineClip = androidx.compose.foundation.shape.GenericShape { size, _ ->
    val w = size.width
    val h = size.height
    moveTo(0f,0f)
    lineTo(w,0f)
    lineTo(w,h*.90f)
    quadraticBezierTo(w/2f,h*1.10f,0f,h*.90f)
    close()
}

@Composable
internal fun CityHero(exit: Diagnostics.IpInfo?, since: Long, status: String, connected: Boolean,
                      busy: Boolean, empty: Boolean, onPower: () -> Unit, onDetails: () -> Unit) {
    val night = Appearance.dark
    val city = remember(exit) { CityAtlas.resolve(exit?.countryCode.orEmpty(),exit?.city.orEmpty(),exit?.lat,exit?.lon) }
    val cityName = if (I18n.rtl && city.persian.isNotEmpty()) city.persian else city.name
    val ctx = LocalContext.current
    val prefs = remember { ctx.getSharedPreferences("appearance", 0) }
    var hidden by rememberSaveable { mutableStateOf(prefs.getBoolean("hideIp", false)) }
    val screen = LocalConfiguration.current
    val short = screen.screenHeightDp < 770
    val h = if (short) (screen.screenHeightDp*.30f).coerceIn(186f,230f).dp
    else (screen.screenHeightDp*.33f).coerceIn(238f,282f).dp
    val diameter = if (short) 98.dp else 111.dp
    val fg = if (night) TXT else Color(0xFF16395F)
    val symbol = if (night) PRIMARY else Color.White
    val action = t(when { busy -> "power.cancel"; connected -> "power.disconnect"; empty -> "btn.add"; else -> "power.connect" })
    Box(Modifier.fillMaxWidth().height(h + if (short) 37.dp else 42.dp)) {
        CityScene(city,night,connected || exit != null,Modifier.fillMaxWidth().height(h).clip(RoundedCornerShape(29.dp)).clip(skylineClip))
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp,vertical = if (short) 10.dp else 16.dp)) {
            Column(Modifier.weight(.46f).clickable(onClickLabel=t("city.details"),onClick=onDetails)) {
                Row(verticalAlignment=Alignment.CenterVertically) {
                    Box(Modifier.size(8.dp).background(if (connected) GOOD else MUTED,CircleShape))
                    Spacer(Modifier.width(7.dp))
                    Text(status,color=fg,fontSize=14.sp,lineHeight=22.sp,fontWeight=FontWeight.ExtraBold,maxLines=2,overflow=TextOverflow.Ellipsis)
                }
                LtrBlock { Uptime(if (connected) since else 0L,fg,15) }
            }
            Column(Modifier.weight(.54f).clickable(onClickLabel=t(if (hidden) "city.hidden" else "city.hide")) {
                hidden = !hidden
                prefs.edit().putBoolean("hideIp", hidden).apply()
            },
                horizontalAlignment=Alignment.End) {
                Row(verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.End) {
                    if (city.country.isNotEmpty()) {
                        Text(flag(city.country),fontSize=20.sp,lineHeight=22.sp)
                        Spacer(Modifier.width(5.dp))
                    }
                    Text(cityName.ifBlank { exit?.country?.take(48)?.takeUnless { it=="null" }?.ifBlank { null }
                        ?: t(if (exit != null || connected) "city.unknown" else "city.current") },
                        color=fg,fontSize=14.sp,lineHeight=22.sp,fontWeight=FontWeight.Bold,maxLines=1,overflow=TextOverflow.Ellipsis)
                }
                LtrBlock {
                    Text(if (hidden) "•••.•••.•••.•••" else exit?.ip?.take(46)?.ifBlank { "—" } ?: "—",
                        color=fg,fontFamily=MONO,fontSize=if ((exit?.ip?.length ?: 0)>16) 10.sp else 13.sp,
                        lineHeight=20.sp,maxLines=2,overflow=TextOverflow.Ellipsis)
                }
            }
        }
        val colors = if (night) listOf(Color(0xFF1D4B5A),Color(0xFF0A2638)) else listOf(Color(0xFF427AFC),Color(0xFF1348C4))
        Box(Modifier.align(Alignment.BottomCenter).size(diameter).clip(CircleShape).background(BG)
            .padding(6.dp).clip(CircleShape).background(Brush.linearGradient(colors))
            .border(2.dp,if (night) PRIMARY else Color.Transparent,CircleShape)
            .clickable(role=Role.Button, onClick=onPower).padding(5.dp)
            .border(1.dp,symbol.copy(alpha=.32f),CircleShape),contentAlignment=Alignment.Center) {
            if (busy) CircularProgressIndicator(Modifier.fillMaxSize(),color=symbol,strokeWidth=2.dp)
            Column(horizontalAlignment=Alignment.CenterHorizontally) {
                CityIcon(when { busy -> "cancel"; empty -> "add"; else -> "power" },symbol,if (short) 29 else 34)
                Spacer(Modifier.height(4.dp))
                Text(action,color=symbol,fontWeight=FontWeight.Bold,fontSize=if (short) 11.sp else 12.sp,
                    lineHeight=17.sp,maxLines=1,overflow=TextOverflow.Ellipsis)
            }
        }
    }
}

/** Keep the value and unit in separate type sizes, using the same 1024 units as totals. */
internal fun citySpeed(bytes: Long): Pair<String, String> {
    val units = listOf("B/s", "KB/s", "MB/s", "GB/s", "TB/s")
    var rate = bytes.coerceAtLeast(0L).toDouble()
    var index = 0
    while (rate >= 1024 && index < units.lastIndex) { rate /= 1024; index++ }
    val precision = when { index == 0 -> 0; rate >= 100 -> 1; else -> 2 }
    return String.format(java.util.Locale.ROOT, "%.${precision}f", rate) to units[index]
}

@Composable
internal fun CityRates(samples: List<Pair<Long,Long>>, onDetails: () -> Unit) {
    val traffic by VpnState.traffic.collectAsState()
    Row(Modifier.fillMaxWidth().clickable(onClickLabel=t("city.details"), onClick=onDetails).padding(vertical=16.dp),verticalAlignment=Alignment.CenterVertically) {
        for (down in listOf(true,false)) {
            if (!down) Box(Modifier.size(1.dp,74.dp).background(STROKE))
            val tint = if (down) PRIMARY else ALT
            val speed = if (down) traffic.rxSpeed else traffic.txSpeed
            val (number,unit) = citySpeed(speed)
            Column(Modifier.weight(1f).padding(horizontal=16.dp),horizontalAlignment=Alignment.CenterHorizontally) {
                Row(verticalAlignment=Alignment.CenterVertically) {
                    CityIcon(if (down) "down" else "up",tint,17)
                    Spacer(Modifier.width(7.dp))
                    Text(t(if (down) "metric.down" else "metric.up"),color=MUTED,fontSize=13.sp,lineHeight=20.sp)
                }
                LtrBlock {
                    Row(verticalAlignment=Alignment.Bottom) {
                        Text(number,color=TXT,fontSize=24.sp,lineHeight=35.sp,fontWeight=FontWeight.ExtraBold,maxLines=1,
                            fontFamily=remember { cityType(false).bodyMedium.fontFamily },modifier=Modifier.alignByBaseline())
                        Spacer(Modifier.width(5.dp))
                        Text(unit,color=MUTED,fontSize=11.sp,modifier=Modifier.alignByBaseline())
                    }
                }
                Canvas(Modifier.fillMaxWidth().padding(top=6.dp).height(32.dp)) {
                    val values = samples.map { if (down) it.first else it.second }
                    val peak = (values.maxOrNull() ?: 0L).coerceAtLeast(1L).toFloat()
                    val path = Path()
                    val floor = size.height-2.dp.toPx()
                    if (values.size<2) { path.moveTo(0f,floor); path.lineTo(size.width,floor) }
                    else values.forEachIndexed { index, value ->
                        val x = size.width*index/(values.size-1)
                        val y = floor*(1f-value/peak)
                        if (index==0) path.moveTo(x,y) else path.lineTo(x,y)
                    }
                    drawPath(path,tint,style=Stroke(1.6.dp.toPx(),cap=StrokeCap.Round,join=StrokeJoin.Round))
                    path.lineTo(size.width,size.height)
                    path.lineTo(0f,size.height)
                    path.close()
                    drawPath(path,Brush.verticalGradient(listOf(tint.copy(.28f),Color.Transparent)))
                }
            }
        }
    }
}

@Composable
internal fun CityActions(auto: Boolean, fastest: (() -> Unit)?, ping: () -> Unit, reconnect: (() -> Unit)?) {
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(19.dp)).background(CARD)
        .border(1.dp,STROKE,RoundedCornerShape(19.dp)),verticalAlignment=Alignment.CenterVertically) {
        listOf("fast" to fastest,"ping" to ping,"again" to reconnect).forEachIndexed { index,(icon,action) ->
            if (index>0) Box(Modifier.size(1.dp,21.dp).background(STROKE))
            Row(Modifier.weight(1f).heightIn(min=55.dp).clickable(enabled=action!=null,role=Role.Button) { action?.invoke() },
                horizontalArrangement=Arrangement.Center, verticalAlignment=Alignment.CenterVertically) {
                CityIcon(icon,if (action!=null) PRIMARY else MUTED,16)
                Spacer(Modifier.width(5.dp))
                Text(t(if (index==0 && auto) "power.cancel" else "city.$icon"),color=if (action!=null) TXT else MUTED,
                    fontWeight=FontWeight.SemiBold,fontSize=11.sp,lineHeight=16.sp,maxLines=2,overflow=TextOverflow.Ellipsis)
            }
        }
    }
}
