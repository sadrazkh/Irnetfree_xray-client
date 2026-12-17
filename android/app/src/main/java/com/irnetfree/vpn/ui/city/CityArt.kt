package com.irnetfree.vpn.ui.city

import kotlin.math.*

/** 390 × 290 design coordinates. The renderer is independent of Android so every
 * scene (including names a provider has never returned before) can be tested. */
internal abstract class CityArt(private val city: City, private val night: Boolean) {
    protected abstract fun gradient(name: String, colors: List<String>)
    protected abstract fun rect(x: Number, y: Number, w: Number, h: Number, color: String, radius: Number = 0, opacity: Number = 1)
    protected abstract fun circle(x: Number, y: Number, r: Number, color: String, opacity: Number = 1)
    protected abstract fun path(data: String, color: String, stroke: String = "", width: Number = 1)
    private fun line(data: String, color: String, width: Number = 1) = path(data, "", color, width)
    private fun tone(day: String, evening: String) = if (night) evening else day
    private val i = city.seed
    private val motif = city.motif
    private val ink = tone("#244d92", "#10234c")
    private val dark = tone("#163b74", "#081935")
    private val side = tone("#5288cc", "#254880")
    private val faint = tone("#84afd9", "#465992")
    private val wall = tone("#4c7bc3", "#182e5d")
    private val edge = tone("#b0d1fa", "#5773ab")
    private val warm = tone("#ed8255", "#b55759")
    private val lamp = tone("#fff3c9", "#ffd88d")
    private val win = tone("#baddff", "#5c82b6")
    private val roof = tone("#465b96", "#374d82")
    private val walls = listOf(wall, side, ink, warm, roof, tone("#88aee0", "#293766"))
    private val sky = if (night) "0b1936 19477c 92669a" else listOf(
        "cde9ff a2d8ff ffe2b7", "ffe2d6 ffc6b4 ffe2ae", "dbe6ff b3caf9 ffe0c5", "ffe2c8 fcb99c ffe1b5",
        "fbe0eb e5b7df ffdac6", "fbe7cb efc69f ffdea0", "ceeaff 9ed8ea ffe3b5"
    )[i % 7]
    private val sun = listOf(94,285,286,88,103,112,294,272,265,90,115,300,108,276,95,84)
        .getOrNull(i) ?: (if (i % 2 == 0) 78 else 264) + i % 45

    // The original illustration's deterministic window, cloud and reflection placement.
    private fun noise(x: Number) = ((sin(8.7 * x.toDouble() + 1.9 * i) * 916.19) % 1 + 1) % 1

    fun draw() {
        gradient("sky", sky.split(' ').map { "#$it" })
        gradient("water", if (night) listOf("#17365c","#0a2141","#10263e") else listOf("#538bcf","#79c7e9","#bde3fc"))
        gradient("sun", if (night) listOf("#ffedbc","#ffc974") else listOf("#fff5b2","#ffab52"))
        rect(0,0,390,220,"sky")
        val y = if (night) 116 else 139
        circle(sun,y,if (night) 36 else 55,"#fff5cc",.15)
        circle(sun,y,if (night) 25 else 44,"#fff2d6",.22)
        circle(sun,y,if (night) 17 else 36,"sun")
        if (night) {
            circle(sun+7,y-6,14,"#1b3764")
            repeat(52) {
                val x = noise(it)*390
                val sy = noise(it+7)*157
                if (hypot(x-sun,sy-y)>25) circle(x,sy,.4+noise(it+4)*.7,"#fcf9eb",.72)
            }
        } else {
            repeat(7) {
                val x = noise(it+10)*440-50
                val cy = 86+noise(it+12)*74
                rect(x,cy,56,3,"#ffffff",2,.52)
                rect(x+16,cy-4,25,5,"#ffffff",3,.5)
            }
            repeat(4) { line("M${(if (sun<160) 260 else 70)+it*15} ${99+it%3*10}q4 -2 7 3q2 -6 7 -6",ink,1.3) }
        }
        if (i==4) mountain(132,111,118)
        if (i==15 || motif in listOf("ridge","forest","coast","horizon")) {
            mountain(88,130,124)
            mountain(166,if (i==15) 99 else 94+i%34,137)
            mountain(335,122,128)
        }
        repeat(32) {
            val x = it*13
            val top = 158+(noise(it)*31).toInt()
            rect(x,top,14,215-top,faint,1,.62)
            rect(x+4,top-4,6,6,faint,0,.62)
        }
        val tall = if (i<16) i in listOf(5,6,8,9,11) else motif in listOf("glass","metro","twist","flames","palms")
        val old = if (i<16) i in listOf(0,14,12,1) else motif in listOf("canal","spire","clock","fort","mill","twin","basilica","manor","arches")
        repeat(17) {
            val x = it*24-8
            val h = (noise(it+4)*(if (tall) 55 else 26)).roundToInt()
            if (!old) building(x,180-h,23,(it+2)%6)
            else if (abs(x-172)>34) house(x,173-h,23,(it+i)%6)
        }
        landmark()
        repeat(20) {
            val x = noise(it+34)*400
            if (x !in 90.0..295.0) {
                val ty = 180+noise(it+10)*19
                rect(x-1,ty,2,212-ty,ink)
                circle(x,ty,10,tone("#288a90","#0c4055"))
                circle(x-5,ty+5,7,tone("#196999","#133753"))
            }
        }
        river()
    }

    private fun mountain(x: Int, y: Int, z: Int) {
        path("M${x-z} 202L$x $y L${x+z} 202Z",faint)
        path("M${x-z*.34} ${y+(202-y)*.34}L$x $y L${x+z*.37} ${y+(202-y)*.37}l-20 -6 -11 4 -14 -7 -12 8 -6 -5Z",tone("#f7fcff","#b3bde5"))
    }

    private fun building(x: Int,y: Int,w: Int,k: Int) {
        val c = walls[k%6]
        rect(x,y,w,212-y,c)
        rect(x+w*.73,y,w*.27,212-y,dark,0,.2)
        rect(x+2,y-3,w*.55,3,c)
        for (f in y+5 until 207 step 9) for (l in x+3 until x+w-3 step 6) {
            rect(l,f,3,5,if (noise(l+f)>.7) lamp else win,.35,if (noise(l-f)>.4) .88 else .38)
        }
    }

    private fun house(x: Int,y: Int,w: Int,k: Int) {
        building(x,y,w,k)
        val c = walls[k%6]
        if (k%2==0) path("M$x ${y+1}l${w*.5} -17 ${w*.5} 17Z",c)
        else repeat(4) { rect(x+it*w*.1,y-4-it*4,w-it*w*.2,5,c) }
        rect(x+w*.4,y-7,w*.16,5,lamp)
        rect(x+w*.35,201,w*.25,11,dark)
        rect(x-1,y,w+2,1.6,edge)
    }

    private fun tower(x: Int,y: Int,w: Int,h: Int=212-y,c: String=wall) {
        rect(x-w*.5,y,w,h,c)
        rect(x+w*.1,y,w*.4,h,ink)
        path("M${x-w*.65} $y l${w*.65} -25 ${w*.65} 25Z",dark)
        rect(x-1,y-31,1.6,9,ink)
        repeat(3) { rect(x-w*.4+it*w*.27,y+4,w*.15,9,lamp,1) }
    }

    private fun dome(x: Int,y: Int,w: Int,c: String) {
        val a = x-w*.5
        val b = x+w*.5
        rect(a,y,w,212-y,c)
        path("M$a $y Q$a ${y-w*.36} $x ${y-w*.47}Q$b ${y-w*.36} $b $y Z",side)
        rect(x-.7,y-w*.47-9,1.4,11,ink)
        circle(x,y-w*.47-9,1.7,lamp)
        repeat(5) { rect(x-w*.43+it*w*.18,y+4,w*.1,12,lamp,2) }
    }

    private fun river() {
        rect(0,211,390,79,"water")
        rect(0,209,390,4,dark)
        repeat(86) {
            val x = noise(it+11)*390
            rect(x,214+noise(it+8)*74,noise(it)*25+4,if (it%3==0) 2 else 1,
                if (abs(sun-x)<45 || it%9==1) lamp else edge,1,.25+noise(it)*.4)
        }
        if (i in listOf(0,1,7,9,14) || motif in listOf("arches","canal","garden","basilica") || (motif=="horizon" && i%3==0)) {
            path("M-4 202Q195 172 394 202V234H342C334 192 268 191 251 227H230C219 185 157 185 143 227H122C107 190 44 198 30 233H-4Z",dark)
            line("M-4 196Q195 166 394 196",ink,2)
            for (x in 0 until 390 step 9) {
                val y = 196-15*(1-((x-195)/195.0).pow(2))
                rect(x,y,1.5,8,ink)
                if (x%36==0) circle(x,y-2,2,lamp)
            }
        }
        val x = if (sun>200) 44 else 281
        path("M$x 247h67l-10 8h-48Z",dark)
        rect(x+9,237,42,10,if (i==2) warm else edge,2)
        rect(x+14,239,13,5,ink)
        rect(x+31,239,12,5,ink)
        rect(x+8,245,48,2,lamp)
    }

    private fun landmark() {
        when (i) {
            0,14 -> {
                tower(187,140,26)
                tower(187,114,15,27,side)
                rect(170,139,34,4,ink)
                circle(187,158,8,ink)
                circle(187,158,6.6,lamp)
                line("M187 153v5l4 2",ink,1.3)
                house(137,168,28,3)
                house(204,158,29,1)
                if (i==14) {
                    rect(142,131,75,79,warm)
                    tower(158,112,19)
                    rect(165,143,45,6,ink)
                    repeat(5) { rect(167+it*9,155,4,35,lamp) }
                }
            }
            1 -> {
                path("M123 212Q169 163 174 88H181Q185 162 231 212H211C198 170 157 170 144 212Z",dark)
                path("M164 166Q173 141 177.5 115Q182 141 192 166Z","#"+sky.take(6))
                for (y in listOf(134,164)) {
                    val w = if (y==164) 52 else 30
                    rect(177.5-w/2,y,w,5,ink)
                    rect(177.5-w/2,y,w,1.2,lamp)
                }
                rect(176,73,3,19,dark)
                rect(173,88,9,5,ink)
                repeat(7) {
                    val y = 110+it*11
                    val x = (y-108)*(y-108)*.0038
                    line("M${173-x} $y l-5 7m${19+x*2} -7l4 7",lamp)
                }
                dome(305,177,38,wall)
                dome(278,189,27,side)
            }
            2 -> {
                tower(133,118,29,95,tone("#c89560",wall))
                rect(121,107,24,15,ink)
                tower(133,105,14,10)
                rect(116,124,34,5,dark)
                circle(133,144,12,ink)
                circle(133,144,10,lamp)
                line("M133 136V144l-5 4",dark,2)
                repeat(5) { rect(121+5*it,164,2,46,ink) }
                rect(35,178,85,34,ink)
                for (x in 39 until 114 step 8) rect(x,180,4,22,lamp,2)
                repeat(18) {
                    val x = 253+46*cos(it*.349)
                    val y = 159+46*sin(it*.349)
                    line("M253 159L$x $y",side,.75)
                    circle(x,y,2.4,ink)
                }
                line("M253 113a46 46 0 1 1-1 0M236 210l17-51 17 51",ink,2)
            }
            5,9 -> {
                for ((x,y,w) in listOf(Triple(26,125,34),Triple(100,143,30),Triple(252,118,35),Triple(298,143,24),Triple(336,128,26))) building(x,y,w,2)
                repeat(7) {
                    val w = 46-6*it
                    val x = 192-w/2
                    val y = 188-it*18
                    rect(x,y,w,212-y,side)
                    rect(x,y,w*.49,212-y,ink)
                    for (h in y+4 until y+18 step 4) rect(x,h,w,1.4,edge)
                }
                rect(191,63,2,50,ink)
                if (i==5) {
                    path("M64 205Q106 158 70 111Q132 146 117 205Z",wall,edge,3)
                    line("M72 105L86 203M83 146H115M86 168H119M87 184H119",edge,2)
                } else {
                    building(125,110,40,4)
                    building(219,134,25,1)
                    rect(131,89,2,24,ink)
                    tower(310,157,12,57)
                }
            }
            6 -> {
                building(84,127,33,1)
                repeat(4) { building(79+it*5,130-it*12,43-it*10,2) }
                rect(99,67,2,30,ink)
                building(180,126,27,0)
                building(223,143,23,1)
                rect(233,95,3,49,ink)
                path("M276 208l7-59-14-26 5-2 14 17 9-4 8 11 7 11-7 6-4-4 7 50Z",tone("#168f91","#5caea8"))
                circle(293,129,6,"#248380")
                line("M283 128l21-4m-19-4 7 4 5-8M273 125l-4-11","#258481",3)
                circle(269,112,3.8,lamp)
                rect(272,201,41,12,dark)
            }
            7,8,15 -> {
                val x = if (i==15) 244 else 154
                path("M${x-12} 214l9-99h6l9 99Z",ink)
                rect(x-1.6,70,3.2,65,ink)
                rect(x-1,86,2,12,warm)
                if (i==7) {
                    circle(x,126,16,side)
                    rect(x-16,123,32,5,lamp)
                    rect(208,168,98,7,ink)
                    rect(201,162,112,6,wall)
                    repeat(6) { rect(212+it*17,174,7,39,side) }
                    rect(238,152,34,9,ink)
                } else {
                    path("M${x-24} 114h48l-8 13h-32Z",wall)
                    rect(x-20,119,40,3,lamp)
                    rect(x-9,128,18,4,side)
                    rect(x-9,94,18,8,side,4)
                }
                if (i==15) path("M70 213Q101 179 98 144Q125 134 153 144Q152 182 181 213H153Q142 170 125 168Q106 181 98 213Z",tone("#f8e6bf","#96a5cf"))
            }
            11 -> {
                for (x in listOf(126,185,244)) {
                    building(x,125,33,1)
                    rect(x+2,125,7,88,ink)
                    rect(x+29,125,4,88,edge)
                }
                path("M99 118Q148 102 294 109L272 125H119Z",ink)
                rect(141,105,114,6,side)
                repeat(9) { circle(145+it*13,106,5,tone("#288586","#259889")) }
            }
            else -> skyline()
        }
    }

    private fun skyline() {
        val x = 164+i%62
        val top = 96+i%44
        when (motif) {
            "mosque" -> {
                for (p in listOf(140,167,240,272)) {
                    val y = if (p%2==1) 109 else 118
                    tower(p,y,6)
                    rect(p-6,y+14,12,3,ink)
                    rect(p-6,y+34,12,3,ink)
                }
                dome(204,156,68,ink)
                dome(173,178,42,wall)
                dome(234,178,42,wall)
                dome(204,189,45,side)
                tower(65,154,20,59)
            }
            "pagoda" -> {
                repeat(5) {
                    val y = 178-it*20
                    val w = 94-it*10
                    rect(245-w*.34,y,w*.68,23,warm)
                    for (l in -1..1) rect(240+l*11,y+4,7,9,lamp)
                    path("M${245-w/2} $y q12 2 ${w/2} -14q${w/2-12} 16 ${w/2} 14l-5 5h-${w-10}Z",dark)
                }
                rect(244,68,2,22,ink)
                repeat(4) { circle(245,73+it*4,2.5,warm) }
            }
            "sails" -> {
                for ((p,y,w) in listOf(Triple(128,123,75),Triple(191,94,75),Triple(253,136,54),Triple(174,155,79),Triple(226,163,53))) {
                    path("M${p-w*.4} 208Q${p-w*.4} ${y+44} ${p-w*.8} $y Q${p+w*.48} $y ${p+w*.55} 208Z",tone("#fff9e8","#859ee1"),side,1)
                    path("M${p-w*.4} 208Q$p ${y+22} ${p+w*.55} 208Z",side)
                }
                rect(63,205,256,7,ink)
            }
            "dome","basilica","onion" -> {
                dome(180,141,52,wall)
                dome(138,172,26,side)
                dome(222,172,26,side)
                rect(122,177,116,34,edge)
                path("M115 177L180 148 246 177Z",ink)
                repeat(8) { rect(128+it*14,177,8,34,tone("#f3f5ff",win)) }
                if (motif=="basilica") for (p in listOf(120,240)) tower(p,136,22)
                if (motif=="onion") for (p in 110..270 step 40) {
                    val y = 116+abs(p-190)/2
                    dome(p,y,34,warm)
                    path("M${p-17} $y q0 -15 17 -31q17 16 17 31Z",if (p%3==0) lamp else warm)
                }
            }
            "suspension","cable" -> {
                if (motif=="suspension") {
                    for (p in listOf(81,249)) {
                        rect(p,98,8,118,warm)
                        rect(p+22,98,8,118,warm)
                        repeat(5) { rect(p,106+19*it,30,6,warm) }
                    }
                    line("M-3 160Q40 154 86 103Q170 221 253 103Q318 175 393 161",warm,3)
                    for (p in 100 until 250 step 9) line("M$p ${103+58*(1-((p-169)/84.0).pow(2))}V184",warm,1.4)
                } else {
                    for (p in 42..350 step 14) line("M$p 184L$x ${top-10}",edge,1.6)
                    path("M${x-25} 211L$x ${top-15}l10 0 -12 130Z",ink)
                }
                rect(0,182,390,9,warm)
                rect(0,191,390,3,ink)
            }
            "fort","manor","clock","canal","spire","spires","twin" -> {
                house(x-49,166,43,3)
                house(x+4,160,40,1)
                when (motif) {
                    "fort","manor" -> {
                        rect(x-60,155,120,56,side)
                        for (p in x-60..x+60 step 12) rect(p,148,6,9,side)
                        tower(x-60,138,26)
                        tower(x+60,130,26)
                        tower(x,top,29,116,if (motif=="fort") ink else warm)
                    }
                    "twin","spires" -> {
                        for (p in listOf(x-24,x+24)) tower(p,top,24)
                        if (motif=="spires") for (p in listOf(x-46,x,x+46)) tower(p,top+18,15)
                    }
                    else -> {
                        tower(x,top+10,33)
                        circle(x,top+36,11,ink)
                        circle(x,top+36,9,lamp)
                        line("M$x ${top+29}v7l5 3",ink,2)
                    }
                }
            }
            "mill" -> {
                path("M140 212L166 128H202L224 212Z",warm)
                tower(184,123,34,20)
                line("M133 81L235 183M235 81L133 183",ink,5)
                line("M134 82l28 28M234 82l-28 28M134 182l28-28M234 182l-28-28",edge,9)
                circle(184,132,7,lamp)
            }
            "port" -> {
                path("M$x 114l14 94h-28Z",edge)
                for (y in 138..205 step 24) rect(x-10,y,20,10,warm)
                rect(x-14,126,28,5,ink)
                rect(x-10,111,20,15,lamp)
                path("M${x-16} 111l16-18 16 18Z",warm)
                line("M${x+48} 206v-69l53 20h-74m63 1v25",ink,4)
            }
            "metro","glass","towers","steps","twist","flames","keyhole" -> {
                for (j in -1..1) {
                    val p = x+j*42
                    val y = top+abs(j)*23
                    when (motif) {
                        "flames" -> path("M${p-21} 212Q${p-32} 141 ${p+19} $y q-15 33 0 61v51Z",side,edge,2)
                        "twist","steps" -> repeat(10) {
                            val shift = if (motif=="twist") sin(it*.52)*9 else it%3*3.0
                            rect(p-18+shift,y+it*10,33,9,if (it%3==0) side else ink)
                        }
                        "keyhole" -> if (j==0) {
                            path("M${p-27} 212V92Q$p 170 ${p+27} 92V212Z",side)
                            rect(p-28,88,56,6,ink)
                        } else building(p-16,y,33,1)
                        "towers" -> if (j!=0) {
                            repeat(8) { rect(p-19+it*2,192-it*12,38-it*4,11,side) }
                            rect(p-1,79,2,33,ink)
                            rect(x-40,160,80,7,edge)
                        }
                        else -> {
                            building(p-18,y,34,if (j==0) 2 else 1)
                            rect(p-9,y-14,17,14,ink)
                            rect(p-1,y-29,2,20,ink)
                            if (motif=="glass") rect(p+5,y,6,212-y,edge,0,.54)
                        }
                    }
                }
            }
            "needle","orb","atom","obelisk" -> {
                path("M${x-14} 212L${x-3} $top h6L${x+14} 212Z",ink)
                rect(x-1,top-25,2,52,ink)
                when (motif) {
                    "atom" -> {
                        line("M$x 91L${x-49} 163h98ZM${x-49} 163v42l98-42v42Z",ink,4)
                        for (p in listOf(x-49,x+49)) for (y in listOf(163,205)) circle(p,y,15,side)
                        circle(x,91,16,side)
                    }
                    "orb" -> circle(x,top,22,side)
                    "needle" -> {
                        path("M${x-28} $top h56l-12 15h-32Z",side)
                        rect(x-24,top+4,48,3,lamp)
                        rect(x-11,top-9,22,10,ink)
                    }
                    else -> path("M${x-9} 212V109l9-21 9 21V212Z",edge)
                }
            }
            "palms","coast","desert","garden","forest","ridge" -> {
                for (p in listOf(110,146,238,270)) {
                    val y = 119+(noise(p)*47).toInt()
                    rect(p-2,y,4,212-y,ink)
                    if (motif in listOf("forest","ridge")) {
                        for (h in 0..42 step 14) path("M$p ${y+h-20}l-20 36h40Z",if (h%4==0) ink else side)
                    } else {
                        for (w in listOf(-32,-22,22,32)) path("M$p $y q${w/2} -23 $w ${abs(w)-21}q${-w/2} -12 ${-w} ${21-abs(w)}",tone("#167e83","#145060"))
                    }
                }
                if (motif=="garden") dome(x,161,53,warm)
                if (motif=="desert") path("M0 211Q112 121 195 191Q300 157 390 206V211Z",warm)
            }
            "arches","gate","arena","temple" -> {
                rect(x-70,148,140,62,side)
                for (p in x-60..x+60 step 24) rect(p-7,161,14,58,ink,7)
                rect(x-76,144,152,8,edge)
                if (motif=="temple") path("M${x-80} 144l80-38 80 38Z",wall)
                if (motif=="gate") for (p in listOf(x-60,x+60)) dome(p,139,32,warm)
                if (motif=="arena") for (p in x-60..x+60 step 24) rect(p-7,125,14,19,warm,6)
            }
            "fountain" -> {
                for (w in -66..66 step 11) line("M$x 209q${w/3} ${-230+abs(w)*2} $w 0",tone("#ffffff","#83d8ff"),2)
                rect(x-72,201,144,11,side)
            }
            else -> {
                // A city beyond the atlas gets its own balloon festival, never another city's landmark.
                repeat(2+i%3) {
                    val p = (if (sun>200) 66 else 160)+it*45+(noise(it)*12).toInt()
                    val y = 87+(noise(it+13)*55).toInt()
                    val r = 9+(noise(it+23)*10).toInt()
                    val c = listOf(warm,side,roof,ink)[(i+it)%4]
                    circle(p,y,r,c)
                    path("M${p-r} $y q$r -8 ${2*r} 0l-${r-4} ${r+5}h-8Z",c)
                    path("M$p ${y-r}q${-r} $r 0 ${2*r+4}q$r -$r 0 -${2*r+4}",lamp)
                    rect(p-4,y+r+7,8,5,ink,1)
                }
            }
        }
    }
}
