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
    protected abstract fun begin(x: Int, height: Int)
    protected abstract fun end()
    private val recipe = city.motif.split(' ')
    private val ground = recipe.first()
    private val terrain = recipe.getOrElse(1) { "ridge" }
    private val stone = tone("#ffe2b9","#987d94")
    private val marble = tone("#fdf6e9","#849ddd")
    private val gold = tone("#f4ad4c","#fda854")
    private val teal = tone("#148788","#166073")
    private val leaf = tone("#409581","#174759")
    private val brick = tone("#bf5747","#793955")
    private val glass = tone("#74b7e0","#355d98")
    private val violet = tone("#655891","#453972")
    private val pine = tone("#1e636a","#0d3347")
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
    private val sky = if (night) listOf("081833 214b80 92669a","0e183b 393873 e47d74",
        "07172e 144d69 5da993","111535 323977 a67cb9","0b1936 19477c 496db3")[i%5]
        else when (terrain) {
            "desert","redrock","warm" -> "fae0ca ffc496 ffeab5"
            "nordic","alps","ridge" -> "ddecff 97cbfa ffe1c8"
            "tropic","coast","crater" -> "cbf6ff 80d8ea ffe7ac"
            else -> listOf("cde9ff a2d8ff ffe2b7","ffe2d6 ffc6b4 ffe2ae","dbe6ff b3caf9 ffe0c5",
                "ffe2c8 fcb99c ffe1b5","fbe0eb e5b7df ffdac6","ceeaff 9ed8ea ffe3b5")[i%6]
        }
    private val sun = if ((recipe.getOrNull(2)?.split(':')?.getOrNull(1)?.toIntOrNull() ?: 190) < 190)
        279+i%52 else 49+i%60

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
        backdrop()
        if (ground == "horizon") balloons()
        else for (part in recipe.drop(2)) {
            val (name, x, h) = part.split(':')
            begin(x.toInt(),h.toInt())
            landmark(name)
            end()
        }
        foreground()
    }

    private fun backdrop() {
        when (terrain) {
            "fuji","volcano","ararat" -> {
                val peak = if (terrain=="fuji") 121 else 226
                mountain(peak,98,155)
                if (terrain=="ararat") mountain(316,128,99)
                rect(peak-9,98,18,7,marble)
            }
            "table" -> path("M0 188L35 121L92 97L249 94L284 136L311 119L388 179V210H0Z",faint)
            "sugarloaf" -> path("M0 213Q25 159 99 129Q127 105 190 174Q261 174 282 109Q298 69 313 115L390 198V212Z",faint)
            "crater" -> path("M0 175L114 164L220 110L251 127L278 116L390 178V211H0Z",faint)
            "hollywood" -> {
                path("M0 143L82 111L176 133L270 115L390 156V213H0Z",leaf)
                val sign = listOf("M0 0v9M6 0v9M0 4h6","M0 0h6v9H0Z","M0 0v9h6","M0 0v9h6","M0 0l3 4 3-4M3 4v5","M0 0l1 9 2-5 2 5 1-9","M0 0h6v9H0Z","M0 0h6v9H0Z","M0 0v9q6 0 6-4Q6 0 0 0")
                sign.forEachIndexed { n,d -> line(d.replace("M0 0","M${43+n*9} 132").replace("M6 0","M${49+n*9} 132").replace("M0 4","M${43+n*9} 136").replace("M3 4","M${46+n*9} 136").replace("H0Z","h-6Z").replace("Q6 0 0 0","q0-5-6-5"),marble,1.7) }
            }
            "alps","ridge","hills","redrock","green","coast","desert" -> {
                for (j in 0..5) {
                    val x = j*82
                    val y = 100+(noise(63+j)*48).toInt()
                    if (terrain=="alps") mountain(x,y,106)
                    else if (terrain=="redrock") path("M${x-80} 210l55 -76 48 -4 44 80Z",warm)
                    else if (terrain=="ridge") path("M${x-108} 204L$x $y l33 27 18 -6 75 87Z",faint)
                    else path("M${x-180} 215Q$x ${y-26} ${x+166} 211Z",when (terrain) {
                        "green" -> leaf; "desert" -> stone; else -> faint
                    })
                }
            }
        }
        val high = terrain in listOf("glass","metro")
        val old = terrain in listOf("gables","old","brick","warm")
        repeat(29) {
            val x = it*14
            val top = (if (high) 149 else 162)+(noise(it)*35).toInt()
            rect(x,top,15,215-top,faint,1,.63)
            rect(x+4,top-4,6,6,faint,0,.62)
        }
        var x = -6
        var n = 0
        while (x < 390) {
            val w = (if (old) 17 else 23)+(noise(21+n)*17).toInt()
            val y = (if (high) 146 else if (old) 165 else 177)+(noise(31+n)*29).toInt()
            if (high && (x < 42 || x > 322)) building(x,y-24,w,(n+i)%6)
            else if (old) house(x,y,w,(i+n)%6)
            else building(x,y,w,(n+i)%6)
            x += w+1
            n++
        }
        if (high) rect(0,114,390,98,faint,0,.18)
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

    private fun balloons() {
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

    private fun foreground() {
        when (ground) {
            "sea","harbor","sailbay","river","lagoon","canal","lake","pond","moat","marina","arch","bay","beach","promenade","mirror" -> water()
            "garden","forest","park","meadow","field","marsh","valley","mall","horizon" -> {
                rect(0,211,390,80,pine)
                path("M0 223Q111 202 245 226L390 252V290H0Z",leaf)
                path("M0 276Q156 234 390 215V290H0Z",teal)
                if (ground=="field") for (j in 0..5) line("M${j*66} 259l60-36",gold,8)
                if (ground=="mall") path("M155 214H242L328 290H54Z",glass)
                if (ground=="valley") path("M0 211Q108 254 390 211V230Q132 289 0 225Z",side)
                if (ground=="garden") for (x in 0..380 step 8) circle(x,245+noise(x)*14,3,if (x%3==1) gold else warm)
                if (ground=="horizon") path("M0 259Q172 181 390 257V295H0Z",pine)
                trees(ground in listOf("forest","valley"))
            }
            else -> street()
        }
    }

    private fun trees(evergreen: Boolean = false) {
        for (x in listOf(8,31,52,335,361,384)) {
            val y = 180+(noise(x)*31).toInt()
            rect(x-2,y,4,234-y,dark)
            if (evergreen) repeat(3) { path("M$x ${y-19+it*11}l-14 31h28Z",if (it==1) teal else pine) }
            else {
                circle(x,y+8,16,pine)
                circle(x-6,y,12,leaf)
                circle(x+5,y+1,10,teal)
            }
        }
    }

    private fun water() {
        rect(0,211,390,79,"water")
        rect(0,209,390,4,dark)
        val still = ground in listOf("mirror","pond","moat")
        repeat(92) {
            val x = noise(it+11)*390
            rect(x,214+noise(it+8)*74,noise(it)*25+4,if (it%3==0) 2 else 1,
                if (abs(sun-x)<45 || it%9==1) lamp else edge,1,.25+noise(it)*.4)
        }
        if (ground=="arch") {
            path("M-4 202Q195 172 394 202V234H342C334 192 268 191 251 227H230C219 185 157 185 143 227H122C107 190 44 198 30 233H-4Z",dark)
            line("M-4 196Q195 166 394 196",ink,2)
            for (x in 0 until 390 step 9) {
                val y = 196-15*(1-((x-195)/195.0).pow(2))
                rect(x,y,1.5,8,ink)
                if (x%36==0) circle(x,y-2,2,lamp)
            }
        }
        if (ground=="canal") {
            path("M0 212H108L38 280H0ZM390 212H292L352 280H390Z",ink)
            line("M0 204L109 208L43 272M390 205L292 208L347 271",stone,3)
            trees()
        }
        if (ground in listOf("beach","promenade","bay")) {
            path("M0 228Q79 249 209 240Q297 231 390 248V290H0Z",if (ground=="beach") stone else dark)
            line("M0 226Q79 247 209 238Q297 229 390 246",marble,2)
            if (ground=="promenade") trees()
        } else if (still) {
            repeat(25) { rect(it*16,215,11,9+noise(it)*29,wall,2,.4) }
            trees()
        } else if (ground in listOf("sea","sailbay","harbor","marina","lake","lagoon")) {
            val x = if (sun>200) 73 else 310
            path("M${x-26} 243h55l-10 7h-37Z",dark)
            if (ground=="lagoon") {
                line("M${x-29} 230q4 28 58 12l5 -14",dark,3)
                line("M${x-17} 228l23 24",dark,2)
                rect(x-18,217,6,25,ink,3)
                circle(x-15,214,4,stone)
                line("M${x-21} 211h12",dark,2)
            }
            else {
                path("M$x 199v41h-24Z",marble)
                path("M${x+3} 215v25h17Z",warm)
                line("M$x 196v49",ink,1.3)
            }
        }
    }

    private fun street() {
        if (ground=="desert") {
            rect(0,211,390,80,brick)
            path("M0 242Q120 183 270 240L390 214V290H0Z",warm)
            path("M0 275Q243 195 390 239V290H0Z",stone)
            return
        }
        val road = ground in listOf("road","tram","rail","neon","boulevard")
        val snow = ground=="snow"
        rect(0,211,390,80,if (snow) marble else if (road) ink else side)
        for (x in -14..14) line("M${195+x*12} 210L${195+x*42} 290",if (road) wall else faint,1)
        for (y in listOf(214,224,242,267)) rect(0,y,390,1,if (road) roof else edge,0,.53)
        if (ground=="mosaic") {
            path("M0 220Q42 262 132 229T279 228T390 220V290H0Z",marble)
            for (x in 0..390 step 9) {
                val y = 240+sin(x/31.0)*9
                rect(x,y,8,8,listOf(teal,gold,warm,side)[x%4],2)
                rect(x+4,y+10,7,8,listOf(warm,side,gold,teal)[x%4],2)
            }
        }
        if (ground=="rail" || ground=="tram") {
            val x = if (sun>200) 245 else 42
            line("M0 249H390M0 255H390",edge,2)
            rect(x,213,101,34,if (ground=="tram") gold else marble,5)
            rect(x+2,231,97,9,brick)
            repeat(8) { rect(x+4+it*12,217,9,12,dark,2) }
            rect(x+5,245,89,4,dark,1)
            line("M${x+43} 213l10 -9 -8 -7h17",ink,2)
        } else if (road) {
            for (x in 0..385 step 28) rect(x,239,15,2,stone)
            for (x in listOf(61,272)) {
                rect(x,226,47,12,if (x<100) gold else warm,5)
                rect(x+9,219,27,9,edge,4)
                for (p in listOf(10,36)) circle(x+p,238,4,dark)
                rect(x+40,230,6,3,lamp)
            }
        }
        if (ground=="fountain") {
            for (x in 0..8) line("M83 247q${x*4-16} -70 ${x*13-52} 0",win,2)
            rect(29,244,110,10,wall,4)
        }
        if (ground=="rain") repeat(65) {
            val x = noise(it+74)*390
            val y = 103+noise(it+11)*162
            line("M$x $y l-3 9",edge,1)
        }
        if (ground!="rail") trees(snow || ground=="shrine")
        for (x in listOf(21,367)) {
            rect(x-1,183,3,61,dark)
            circle(x,181,10,lamp,.2)
            circle(x,181,5,lamp)
        }
    }

    // Each landmark has its own local coordinate space, 100 units from tip to ground.
    private fun block(x: Int, y: Int, w: Int, c: String = wall, windows: Boolean = true) {
        rect(x,y,w,101-y,c)
        rect(x+w*.68,y,w*.32,101-y,dark,0,.27)
        if (windows) for (f in y+5..94 step 8) for (p in x+3..x+w-5 step 6) {
            rect(p,f,3,4,if (noise(p+f)>.65) lamp else win,0,.83)
        }
    }
    private fun columns(x: Int,y: Int,w: Int,n: Int,c: String = marble) {
        rect(x,y,w,100-y,ink)
        repeat(n+1) { rect(x-2+it*w/n,y,4,100-y,c) }
        rect(x-6,y-5,w+12,6,c)
        rect(x-7,96,w+14,5,c)
    }
    private fun arches(x: Int,y: Int,n: Int,w: Int,h: Int,c: String = ink) {
        repeat(n) { rect(x+it*w,y,w*.71,h,c,w*.35) }
    }
    private fun face(x: Int,y: Int,r: Int) {
        circle(x,y,r+2,ink)
        circle(x,y,r,lamp)
        line("M$x ${y-r+2}V$y l${r*.62} 2",dark,1.5)
    }
    private fun peak(x: Int,y: Int,w: Int,h: Int,c: String = dark) {
        path("M${x-w/2} ${y+h}L$x $y l${w*.5} $h Z",c)
        path("M$x $y v$h h${w*.5}Z",dark)
        circle(x,y,1.5,gold)
    }
    private fun bulb(x: Int,y: Int,r: Int,c: String) {
        block(x-r+3,y,r*2-6,stone,false)
        path("M${x-r} $y Q${x-r} ${y-r} $x ${y-2*r}Q${x+r} ${y-r} ${x+r} $y Z",c,ink,1)
        rect(x-r,y,2*r,3,gold)
        line("M$x ${y-r*2}v-6",gold,2)
        arches(x-r+4,y+6,3,(r*2-6)/3,12)
    }
    private fun pointed(x:Int, y:Int, w:Int, h:Int, c:String) {
        path("M${x-w} ${y+h}V${y+w}Q${x-w} ${y+w/2} $x $y Q${x+w} ${y+w/2} ${x+w} ${y+w}V${y+h}Z",c)
    }

    private fun landmark(n: String) {
        when (n) {
            "duomo" -> {
                // Five entrance bays, rows of pinnacles, pointed windows and the Madonnina.
                path("M-72 100V55L-39 48V39L-20 35L0 20L20 35L39 39V48L72 55V100Z",marble,roof,1.4)
                for (p in -6..6) {
                    val x=p*11
                    val y=if (p==0) 5 else 14+abs(p)*5-(if (p%2==0) 7 else 0)
                    peak(x,y,7,19,stone)
                    rect(x-2,y+18,4,62-y,stone)
                    if (p%2==0) {
                        rect(x-3,y+21,6,79-y,marble)
                        rect(x-1,y+23,2,75-y,roof,0,.43)
                        peak(x,54,7,13,stone)
                    } else {
                        pointed(x,51+abs(p),4,17,side)
                        line("M$x ${54+abs(p)}v11",marble,1)
                    }
                }
                line("M-70 74H70M-70 77H70",roof,1)
                for (x in -44..44 step 22) {
                    pointed(x,if (x==0) 67 else 73,7,33,stone)
                    rect(x-5,if (x==0) 79 else 84,10,22,ink,2)
                    rect(x,84,1,16,gold)
                }
                circle(0,50,8,roof); circle(0,50,5,win)
                line("M-6 50H6M0 44V56",marble,1.4)
                circle(0,3,2,gold)
            }
            "familia" -> {
                // Gaudí's tapered bell towers, perforated shafts and branching portals.
                for ((x,y) in listOf(0 to 4,-19 to 17,19 to 17,-34 to 25,34 to 25,-10 to 13,10 to 13)) {
                    path("M${x-8} 92Q${x-6} ${y+13} $x $y Q${x+6} ${y+13} ${x+8} 92Z",if (x<0) warm else stone,brick,1)
                    for (f in y+17..72 step 7) rect(x-1.5,f,3,5,ink,1)
                    circle(x,y+1,3,if (x%3==0) gold else teal)
                    line("M$x ${y-4}v7m-3 -4h6",gold,1.5)
                }
                path("M-47 100L-39 66L-24 74L0 42L26 75L38 63L46 100Z",warm)
                for (p in -1..1) {
                    val x=p*24
                    val y=if(p==0) 55 else 69
                    pointed(x,y,12,50,stone)
                    pointed(x,y+9,9,41,brick)
                    pointed(x,y+16,6,34,ink)
                }
                line("M0 42V27M-6 34H6",marble,3)
            }
            "london" -> {
                rect(-68,72,130,28,stone)
                arches(-65,77,18,7,22)
                for (x in -66..54 step 12) peak(x,62,5,12)
                block(-13,29,26,stone,false)
                for (x in -10..10 step 5) rect(x,58,2,41,brick)
                peak(0,1,17,21,teal)
                rect(-9,19,18,10,ink)
                arches(-7,20,4,4,8,lamp)
                path("M-16 32L-9 26H9L16 32Z",teal)
                rect(-15,32,30,24,gold)
                face(0,44,9)
                line("M-14 34H14M-14 55H14",ink,1.5)
                for(x in listOf(-13,13)) peak(x,22,4,11)
            }
            "wheel" -> {
                for (j in 0..31) {
                    val x=45*cos(j*PI/16);val y=47+45*sin(j*PI/16)
                    line("M0 47L$x $y",wall,.6)
                    if (j%2==0) circle(x,y,3,ink)
                }
                line("M0 2a45 45 0 1 1-1 0M-14 100L0 47L15 100",ink,2.7)
                circle(0,47,4,stone)
            }
            "liberty" -> {
                val copper=tone("#289793","#37858b")
                path("M-21 101V92H-17V79H17V92H21V101Z",stone)
                rect(-19,79,38,4,ink)
                arches(-14,86,5,6,11)
                path("M-15 79L-9 52L-11 39L-18 29L-21 13L-16 11L-10 26L-2 30L8 28L14 41L20 39L18 51L11 54L16 79Z",copper,ink,1)
                path("M-14 79L5 43L-4 77L2 75L8 55L11 79Z",pine)
                path("M-10 35L4 44L-9 55L-3 44Z",leaf)
                rect(-6,19,12,14,copper,5)
                for(j in 0..6) line("M0 22L${14*cos(PI*j/6)} ${22-14*sin(PI*j/6)}",copper,2)
                path("M-8 21Q0 16 8 21L7 24Q0 20-7 24Z",pine)
                path("M10 37L19 31L24 45L14 49Z",teal,edge,1)
                rect(-25,10,12,4,ink)
                path("M-23 10Q-26 6-19 0L-18 6L-15 3Q-12 9-17 10Z",gold)
                circle(-19,7,9,gold,.2)
            }
            "eiffel" -> {
                path("M-44 100Q-9 59-3 13H3Q9 59 44 100H29Q0 62-29 100Z",ink)
                path("M-12 63L0 32L12 63Z",faint)
                line("M0 2V18M-10 34H10M-24 65H24M-40 99H-27M40 99H27",dark,3)
                for (y in 30..82 step 7) {
                    val x=(y-13)*(y-13)*.005
                    line("M${-x-5} $y l6 5M${x+5} $y l-6 5",gold,1.2)
                }
                line("M-24 64H24M-10 33H10",lamp,1.5)
            }
            "azadi" -> {
                path("M-57 100Q-30 76-27 7Q0-2 27 7Q30 76 57 100H27Q19 62 0 52Q-19 62-27 100Z",marble,ink,1.4)
                line("M-46 100Q-19 58-19 9M46 100Q19 58 19 9M-27 22Q0 14 27 22M-29 36Q0 27 29 36M-32 53Q0 37 32 53",faint,1)
                path("M-15 40Q-12 26 0 19Q12 26 15 40Q0 33-15 40Z",teal)
                line("M-30 100Q-20 58 0 49Q20 58 30 100",teal,2)
            }
            "calgary" -> {
                // The red observation pod sits on a concrete shaft, without a long mast.
                path("M-9 101L-4 30H4L9 101Z",stone)
                rect(-2,32,4,69,side)
                path("M-22 14H22L12 33H-12Z",brick)
                rect(-22,13,44,6,warm)
                rect(-20,19,40,5,ink)
                rect(-17,24,34,2,lamp)
                rect(-13,8,26,6,marble)
                line("M0 0V10",ink,2)
            }
            "peaceTube" -> {
                // Red lattice of the pedestrian Peace Bridge over the Bow.
                rect(-156,39,312,52,ink,21)
                for(x in -145..115 step 26) {
                    line("M$x 43l25 42M$x 85l25 -42",warm,5)
                }
                rect(-147,39,294,6,brick)
                rect(-155,84,310,8,warm)
                rect(-164,92,328,7,stone)
            }
            "atakule" -> {
                rect(-5,31,10,70,marble)
                rect(-2,33,3,67,wall)
                circle(0,26,16,stone)
                path("M-16 24Q0 -4 16 24Z",teal)
                rect(-20,24,40,6,ink,3)
                rect(-19,30,38,3,marble)
                line("M0 0v11",ink,2)
                rect(-35,88,70,14,side)
                arches(-32,91,11,6,11,lamp)
            }
            "sails" -> {
                // Canada Place has five tensioned fabric peaks above a long, low pier.
                rect(-113,82,226,19,side)
                for (p in -2..2) {
                    val x=p*41
                    path("M${x-26} 83Q${x+1} 54 ${x+13} 4Q${x+11} 47 ${x+27} 83Z",marble,wall,1)
                    line("M${x+13} 3L${x+6} 83",glass,1.8)
                }
                arches(-105,87,23,9,10,lamp)
            }
            "galata" -> {
                block(-17,41,34,stone)
                rect(-22,39,44,7,stone)
                rect(-20,29,40,11,ink)
                arches(-16,30,6,6,8,lamp)
                peak(0,2,46,28,teal)
                line("M0 0v6",gold,2)
                line("M-18 61H18M-18 81H18",marble,1)
            }
            "sultan" -> {
                // Six minarets and cascading half-domes of Sultan Ahmed Mosque.
                for (x in listOf(-81,-66,-50,50,66,81)) {
                    val y = if (abs(x)==81) 16 else if (abs(x)==66) 2 else 10
                    rect(x-2,y+13,4,87-y,marble)
                    peak(x,y,6,15,teal)
                    for (p in 0..2) rect(x-4,y+20+p*10,8,2,gold)
                }
                for ((x,y,r) in listOf(Triple(0,46,27),Triple(-25,63,18),Triple(25,63,18),
                    Triple(-46,79,14),Triple(46,79,14),Triple(0,75,19))) {
                    circle(x,y,r,teal)
                    rect(x-r,y,2*r,100-y,marble)
                    rect(x-r-2,y,2*r+4,3,stone)
                    arches(x-r+3,y+4,5,(2*r-2)/5,9)
                    rect(x-1,y-r-5,2,6,gold)
                }
                rect(-61,87,122,14,stone)
                arches(-57,89,13,9,14)
                pointed(0,81,9,21,ink)
            }
            "torii" -> {
                for (x in listOf(-28,28)) {
                    path("M${x-5} 100l${-x/5} -79h10l${x/5} 79Z",warm)
                    rect(x-6,89,12,11,ink)
                }
                rect(-40,40,80,6,brick)
                rect(-4,22,8,19,brick)
                path("M-49 10Q0 21 49 10L42 23Q0 30-42 23Z",warm)
                line("M-51 9Q0 19 51 9",dark,6)
            }
            "commerz" -> {
                // Commerzbank's offset mast, paired shoulders and sky gardens.
                line("M-12 0V37",ink,2)
                line("M-12 6V11",gold,2)
                path("M-24 100V30L-17 20H-7V30H14L21 36V100Z",ink,stone,1.5)
                rect(-19,24,8,76,stone)
                rect(10,32,7,68,stone)
                for(y in 36..98 step 4) rect(-10,y,20,1.3,edge)
                for(y in listOf(41,66,90)) rect(-11,y,21,7,gold)
            }
            "waikiki" -> {
                // Coral facade and roofline of the Royal Hawaiian.
                for(x in listOf(-50,50,0)) {
                    val y=if(x==0) 12 else 36
                    block(x-22,y,44,warm)
                    peak(x,y-10,52,12,brick)
                    rect(x-23,y,46,3,stone)
                }
                rect(-72,74,144,27,warm)
                arches(-68,78,12,12,25,brick)
                for(x in listOf(-50,50,0)) arches(x-16,50,4,9,13)
            }
            "scott" -> {
                // Open Gothic arches of the Scott Monument on Princes Street.
                for(x in listOf(-22,22)) {
                    peak(x,32,11,34,dark)
                    rect(x-5,66,10,35,dark)
                }
                peak(0,1,53,72,ink)
                pointed(0,57,19,18,marble)
                for(y in 21..53 step 8) rect(-y/3,y,y*2/3,2,side)
                rect(-3,79,6,17,marble,3)
                rect(-8,94,16,6,stone)
            }
            "westfalen" -> {
                rect(-82,53,164,48,ink)
                for (x in -72..72 step 48) {
                    line("M${x-18} 58L$x 10L${x+18} 58",edge,2)
                    line("M$x 9v50",gold,5)
                }
                for(y in 64..98 step 9) rect(-80,y,160,3,edge)
                rect(-85,51,170,7,gold)
                rect(-20,65,40,35,dark)
                circle(0,82,12,gold)
            }
            "pool" -> {
                // La Piscine's fan-shaped sunburst glazing.
                block(-54,45,108,brick,false)
                circle(0,68,42,ink)
                for (j in 0..12) line("M0 68L${39*cos(j*PI/12)} ${68-39*sin(j*PI/12)}",gold,2)
                circle(0,68,13,gold)
                rect(-55,68,110,33,stone)
                arches(-48,72,9,11,29)
                for (x in listOf(-51,51)) block(x-7,18,14,brick)
            }
            "dam" -> {
                // Canal houses with a stepped Dutch gable beside the Westerkerk.
                for (j in -2..2) {
                    val x=j*27
                    val y=when(j) { -2 -> 33; -1 -> 47; 0 -> 30; 1 -> 44; else -> 39 }
                    val col=listOf(brick,teal,ink,warm,violet)[j+2]
                    block(x-13,y,26,col,false)
                    for(k in 1..4) rect(x-14+3*k,y-4*k,28-6*k,5,col)
                    rect(x-13,y,26,2,marble)
                    for(f in y+5..92 step 13) for(p in -1..1) rect(x+p*8-2,f,4,8,if(f%2==0) lamp else win)
                    rect(x-4,86,8,14,dark)
                }
            }
            "wester" -> {
                block(-12,47,24,stone)
                block(-9,32,18,ink)
                block(-7,19,14,stone)
                for(y in listOf(21,34,48)) rect(-13,y,26,3,teal)
                circle(0,14,8,wall)
                for(x in listOf(-6,0,6)) line("M$x 16L0 6",gold,1.4)
                rect(-9,17,18,3,gold)
                line("M0 1v6M-3 3h6",gold,1.8)
                face(0,61,8)
                arches(-7,74,3,6,21)
            }
            "opera" -> {
                for ((x,y) in listOf(-76 to 40,-39 to 10,3 to 24,34 to 51,-42 to 58,2 to 66)) {
                    path("M$x $y Q${x+61} ${y+3} ${x+72} 94H${x+23}Q${x+24} ${y+36} $x $y",marble,wall,1)
                    path("M${x+23} 94Q${x+35} ${y+21} ${x+72} 94Z",wall)
                }
                rect(-77,94,177,7,ink)
            }
            "sands" -> {
                for(x in listOf(-50,0,50)) {
                    path("M${x-15} 100l8 -77h24l4 77Z",wall)
                    rect(x-5,24,12,76,glass)
                    for(y in 31..99 step 5) rect(x-7,y,22,1,win)
                }
                path("M-88 15Q-48 4 88 8L69 24H-71Z",ink)
                for(x in -53..61 step 10) circle(x,7,5,teal)
            }
            "christ","angel" -> {
                path("M-74 101L-46 86L-14 72H16L36 81L68 101Z",pine)
                rect(-11,61,22,17,ink)
                if(n=="angel") {
                    rect(-5,22,10,53,stone)
                    path("M-2 16L-17 1L-14 19L0 25L16 15L15 0L3 13Z",gold)
                } else {
                    path("M-11 62L-6 26L-37 18V12L-9 14L0 10L10 14L37 12V18L6 26L11 62Z",marble,roof,1)
                    path("M-5 61L0 27L6 61Z",edge)
                    circle(0,7,6,marble)
                }
            }
            "colosseum","arena" -> {
                path("M-74 100V31Q-36 2 9 7V26H26V43H51L72 53V100Z",stone,brick,1)
                for(y in listOf(52,77)) {
                    arches(-69,y,12,12,20)
                    rect(-74,y-4,147,3,warm)
                }
                arches(-64,28,6,12,15)
                line("M-68 27Q-28 14 9 16",brick,3)
            }
            "atom" -> {
                line("M0 6L-43 31V75L0 94L43 75V31ZM-43 31L43 75M43 31L-43 75M0 6V100M-43 75L-31 100M43 75L31 100",ink,3)
                for ((x,y) in listOf(0 to 9,0 to 52,0 to 90,-43 to 31,-43 to 75,43 to 31,43 to 75)) {
                    circle(x,y,10,side);circle(x-3,y-4,4,marble)
                }
            }
            "kingdom" -> {
                path("M-20 100L-16 2H16L20 100Z",wall)
                path("M-12 6H12Q0 72-12 6Z",faint,edge,1.5)
                for (y in 48..99 step 4) rect(-15,y,29,1,glass)
            }
            "petronas" -> {
                for (p in listOf(-23,23)) {
                    for(y in 0..8) {
                        val r=7+y
                        rect(p-r,18+y*10,2*r,10,side)
                        repeat(3){rect(p-r-1,19+y*10+it*3,2*r+2,1,marble)}
                    }
                    peak(p,3,9,17,glass)
                }
                line("M-22 58H22M-9 66L0 57L9 66",ink,4)
            }
            "taipei","gopuram","wat" -> {
                val c=if(n=="taipei") teal else warm
                rect(-8,11,16,89,ink)
                line("M0 1V21",gold,2)
                repeat(8) {
                    val y=16+it*11
                    val r=if(n=="taipei") 15 else 5+it*3
                    path("M${-r} $y h${2*r}l-4 11h-${2*r-8}Z",c)
                    rect(-r-2,y,2*r+4,1.6,stone)
                    for(p in -r+4 until r-2 step 5) rect(p,y+4,2,4,lamp)
                }
                if(n=="wat") for(x in listOf(-38,38)) peak(x,39,23,61,marble)
            }
            "pagoda","osaka" -> {
                repeat(5) {
                    val w=18+it*6;val y=22+it*16
                    rect(-w+7,y,2*w-14,16,if(n=="osaka") marble else warm)
                    arches(-w+10,y+4,4,(w-8)/2,9,if(n=="osaka") ink else lamp)
                    path("M${-w} $y q8 3 $w -13q${w-8} 16 $w 13l-5 5h-${w*2-10}Z",if(n=="osaka") teal else dark)
                }
                line("M0 1V14",gold,2)
            }
            "organ" -> {
                for(p in -10..10) {
                    val h=93/(1+.37*abs(p))
                    rect(p*4,100-h,3.8,h,marble)
                    rect(p*4+2,100-h,1.8,h,side)
                }
                pointed(2,70,9,34,ink)
                face(2,34,5)
                line("M2 1v9M-2 4h8",ink,2)
            }
            "elephant" -> {
                path("M-51 100V57Q-54 23-18 25H23L39 41V68H26V100H13V72H-28V100Z",brick,ink,2)
                circle(35,39,24,warm)
                path("M47 44Q47 88 84 61Q54 105 34 50Z",gold,ink,2)
                circle(44,33,4,ink)
                rect(-30,12,47,13,stone)
                path("M-38 11L-3 0L23 11Z",teal)
            }
            else -> modern(n)
        }
    }

    private fun modern(n: String) {
        when(n) {
            "tv","cn","sky","milad","space","ball","namsan","hillbrow","needle" -> {
                val r = when(n) { "tv" -> 11; "space" -> 21; "milad","sky" -> 17; "ball" -> 20; else -> 13 }
                val y = when(n) { "cn","namsan" -> 32; "tv" -> 41; "milad" -> 28; else -> 22 }
                path("M-8 101L-2 $y H2L8 101Z",ink)
                line("M0 2V47",ink,2)
                rect(-1,7,2,6,warm)
                when(n) {
                    "ball","tv" -> {
                        circle(0,y,r,side)
                        for(p in -2..2) line("M${p*3} ${y-r+2}Q${p*8} $y ${p*3} ${y+r-2}",edge,1)
                        if (n=="ball") for(p in -2..2) rect(-16,y+p*6,32,1,win)
                    }
                    "needle" -> peak(0,9,20,91,side)
                    "milad" -> {
                        path("M-16 23H16L9 41H-9Z",side)
                        rect(-11,17,22,7,ink)
                        line("M-11 34H11M-10 37H10M-9 40H9",edge,1.2)
                    }
                    "space" -> {
                        path("M-23 22Q0 7 23 22L13 29H-13Z",side)
                        line("M-14 26Q1 76-19 100M14 26Q-1 76 19 100",ink,3)
                    }
                    else -> {
                        path("M${-r} $y h${2*r}l-6 11h-${2*r-12}Z",wall)
                        rect(-6,y-6,12,6,side,2)
                        if(n=="hillbrow" || n=="sky") rect(-8,y+15,16,7,edge)
                        if(n=="cn") {
                            rect(-4,14,8,5,wall)
                            line("M0 44L-6 100M-12 36H12",marble,2)
                            line("M-9 42H9",warm,2)
                        }
                        if(n=="namsan") rect(-4,43,8,54,marble)
                    }
                }
                if(n!="needle") rect(-r,y,2*r,2,lamp)
                circle(0,2,1.7,gold)
            }
            "tokyo","pylon","mine" -> {
                val c=if(n=="tokyo") warm else ink
                line("M-25 101L0 3L25 101M-25 101L15 61L-10 40L6 22M25 101L-15 61L10 40L-6 22",c,3)
                for(y in listOf(28,58)) rect(-y/3,y,y*2/3,6,if(n=="tokyo") marble else side)
                if(n=="pylon") line("M-37 52H37M-26 31H26",ink,3)
                if(n=="mine") {
                    rect(-32,25,64,21,brick)
                    for(x in listOf(-15,15)) { circle(x,31,12,ink);circle(x,31,8,side) }
                }
            }
            "empire","libertyPlace","palaceTower","steps","sears","pencil","burj","monument" -> {
                val spire = n!="monument" && n!="steps"
                val c=when(n) { "empire","palaceTower","monument" -> stone; "sears" -> dark; else -> side }
                val count=when(n) { "burj" -> 10; "sears" -> 4; "steps" -> 6; else -> 5 }
                repeat(count) {
                    val w = when(n) {
                        "burj" -> 42-it*4
                        "sears" -> 62-it*12
                        "monument" -> 92-it*13
                        else -> 54-it*10
                    }
                    val y=82-it*(if(spire) 64 else 77)/(count-1)
                    val x= -w/2 + if(n=="steps") it*4 else if(n=="sears") it*3 else 0
                    rect(x,y,w,101-y,c)
                    rect(x+w*.58,y,w*.42,101-y,ink,0,.36)
                    if(n=="empire" || n=="palaceTower") {
                        for(p in x+2 until x+w-1 step 4) rect(p,y+2,1.8,94-y,ink)
                    } else for(j in y+3 until 99 step 5) rect(x+1,j,w-2,1,edge)
                }
                if(n=="sears") line("M1 1V23M17 1V23",dark,2)
                else if(spire) {
                    peak(0,6,13,21,if(n=="pencil") gold else ink)
                    rect(-1,1,2,18,ink)
                    if(n=="palaceTower") face(0,39,6)
                }
            }
            "bank","glass","blocks","cash","eureka","landmark","hancock","bankChina","crown","office" -> {
                val w = when(n) { "blocks" -> 35; "office" -> 49; "landmark" -> 26; else -> 21 }
                if(n=="blocks") {block(-68,49,33);block(33,31,24,ink)}
                block(-w,16,2*w,if(n=="eureka" || n=="hancock") ink else side,false)
                val cap=when(n) {
                    "cash" -> "M-21 18Q0 -14 21 18Z"
                    "hancock" -> "M-19 22V16H19V22ZM-13 16V1M13 16V1"
                    "bankChina","glass" -> "M-21 17L21 0V17Z"
                    "landmark" -> "M-26 17L-31 5H31L26 17Z"
                    "crown" -> "M-21 16V4L-9 12L0 1L9 12L21 4V16Z"
                    "eureka" -> "M-21 3H17V16H-21Z"
                    else -> "M${-w+6} 16V6H${w-6}V16Z"
                }
                path(cap,if (n in listOf("eureka","crown")) gold else dark,ink,1.5)
                for(y in 19..98 step 5) rect(-w+1,y,2*w-2,1.4,glass)
                if(n in listOf("bankChina","hancock","bank")) {
                    line("M-21 17L21 60L-21 99M21 17L-21 60L21 99",marble,1.6)
                }
                if(n=="office") for(x in -45..45 step 11) rect(x,17,2,83,edge)
            }
            "leaning","trade","flames","sail","spinnaker","lotte","bitexco","twist","bow","cylinder","bullet","lipstick","deco","ren" -> {
                when(n) {
                    "leaning" -> for (d in listOf(-1,1)) {
                        val x=53*d
                        path("M$x 100l${-27*d} -94h${-24*d}l${27*d} 94Z",ink,marble,2)
                        line("M$x 100l${-51*d} -94M${x-24*d} 100l${-3*d} -94",gold,2)
                    }
                    "trade" -> {
                        for(d in listOf(-1,1)) path("M${8*d} 3V101H${48*d}Q${50*d} 41 ${8*d} 3Z",side,marble,2)
                        for(y in 39..83 step 22) {
                            line("M-14 $y h28",ink,3)
                            line("M0 $y l-9 -5 9 5 9 -5 -9 5v10",marble,2)
                        }
                    }
                    "flames" -> for (j in -1..1) {
                        val x=j*35
                        path("M${x-16} 100Q${x-26} 48 ${x+23} ${6+abs(j)*22}Q${x+9} 55 ${x+16} 100Z",side,edge,2)
                        for(y in 62..97 step 5) rect(x-10,y,20,1,win)
                    }
                    "sail","spinnaker" -> {
                        path("M-29 101Q-6 55-26 4Q36 31 21 101Z",if(n=="sail") marble else glass,ink,2)
                        line("M-26 2L-9 100M-19 26Q16 59 6 98M-17 41H13M-15 61H19M-13 81H20",side,3)
                        if(n=="sail") rect(-38,37,38,4,ink)
                    }
                    "lotte","bitexco" -> {
                        path("M-18 100Q-18 41-6 5L9 0L19 100Z",side,edge,2)
                        line("M0 5V100",marble)
                        if(n=="bitexco") rect(-8,28,45,6,ink,3)
                    }
                    "twist" -> repeat(10) {
                        val x=sin(it*.56)*10
                        rect(x-19,it*10+2,38,9,if(it%3==0) side else wall)
                        rect(x-16,it*10+4,23,2,win)
                    }
                    else -> {
                        if(n=="ren") for(x in listOf(-45,17)) block(x,26,28,ink)
                        val w=if (n=="bow") 37 else if(n=="deco") 43 else 20
                        val c=if (n=="lipstick" || n=="deco") warm else side
                        rect(-w,5,w*2,118,c,if (n=="deco") 6 else w)
                        for(y in 22..99 step 6) rect(-w+2,y,2*w-4,if(n=="lipstick") 3 else 1.5,if(n=="deco") teal else edge)
                        if(n=="deco") { rect(-12,0,24,88,stone);rect(-5,6,10,82,teal) }
                        else rect(-w+9,12,6,89,marble,2,.4)
                    }
                }
            }
            "stadium","disc","silo","sphere","pyramid","eye","ribs","diamond","cube","ufo","wave","oslo","elbe","titanic","chip" -> {
                when(n) {
                    "sphere" -> {
                        circle(0,52,48,gold)
                        repeat(8) {line("M-32 ${25+it*7}q32 15 64 0",warm,2)}
                    }
                    "pyramid" -> {peak(0,4,154,96,side);line("M0 0V6",lamp,4)}
                    "silo" -> for(x in -3..3) { block(x*17,22,15,stone,false);rect(x*17,21,14,3,ink) }
                    "eye","ribs","oslo" -> {
                        path("M-94 98L-39 74L44 25L80 96Z",marble,ink,1.5)
                        path("M-64 97Q-7 8 51 96Z",glass,marble,4)
                        if(n=="eye") {circle(0,74,22,ink);circle(0,74,10,win)}
                        else if(n=="ribs") for(x in 0..9) line("M${x*11-60} 98l${51-x*4} -71",marble,4)
                        else path("M-81 100L27 49L79 100Z",marble)
                    }
                    "cube" -> for(x in -1..1) {
                        block(x*57-8,56,16,stone,false)
                        path("M${x*57} 14l29 28 -29 28 -29 -28Z",gold,ink,2)
                        rect(x*57-6,36,12,12,ink)
                    }
                    "diamond","titanic","elbe","wave" -> {
                        block(-61,55,122,stone)
                        val d=when(n) {
                            "diamond" -> "M-71 23L4 7L74 18L47 52H-47Z"
                            "titanic" -> "M-62 73L-81 9L-31 35L0 8L34 37L76 6L60 73Z"
                            "elbe" -> "M-62 62V8Q-38 63-7 26Q19 53 62 2V62Z"
                            else -> "M-65 70V44Q-30 -9 0 29Q36 72 65 4V70Z"
                        }
                        path(d,glass,marble,2)
                        for (x in -48..48 step 19) line("M$x 29l10 20 10 -20",edge,1.5)
                    }
                    "chip" -> {
                        block(-48,26,96,side,false)
                        for(x in -40..40 step 10) rect(x,17,5,15,ink)
                        path("M-25 40H25V89H-25Z",teal,edge,4)
                    }
                    else -> {
                        block(-34,50,68,ink)
                        path("M-90 34Q0 -12 90 34L63 67H-63Z",if(n=="ufo") teal else marble,wall,2)
                        for(x in -60..60 step 9) line("M$x 37l${-x/7} 29",side,2)
                        if(n=="ufo") path("M-38 25Q0 -22 38 25Z",teal)
                    }
                }
            }
            else -> crossings(n)
        }
    }

    private fun crossings(n: String) {
        when(n) {
            "arch","golden","clifton","erasmus","harp","paulista","whiteBridge","cable","arc","viaduct","truss","steel","stone","peace","gatewayArch" -> {
                val c=when(n) { "golden" -> warm; "clifton","steel","arc" -> ink; else -> marble }
                when(n) {
                    "golden","clifton" -> {
                        for (x in listOf(-71,71)) {
                            for (d in listOf(-8,8)) rect(x+d,6,5,95,c)
                            repeat(4) { rect(x-6,10+it*18,14,5,c) }
                            if(n=="clifton") rect(x-10,0,24,14,stone)
                        }
                        line("M-180 75Q-127 66-70 11Q0 120 72 11Q121 69 185 75",c,3)
                        for(x in -65..65 step 9) line("M$x ${65-x*x*.0105}V82",c,1.5)
                    }
                    "erasmus","harp","cable","paulista" -> {
                        if (n=="harp") {
                            for (j in 0..11) {
                                val t=j/12.0
                                val x=-69*(1-t)*(1-t)+106*t*(1-t)+55*t*t
                                val y=86*(1-t)*(1-t)+166*t*(1-t)+3*t*t
                                line("M$x $y L${j*13-52} 85",ink,1.4)
                            }
                            line("M55 3L116 85",ink,1.6)
                        } else for(x in -115..115 step 11) line("M$x 86L-15 10",edge,1.3)
                        val d=when(n) {
                            "harp" -> "M-73 88Q40 78 52 3L59 1Q57 71-39 89Z"
                            "paulista" -> "M-39 100L-14 1L-6 3L35 100H26L-12 25L-30 100Z"
                            else -> "M-54 99L-24 42L-17 4L-9 5L-11 45L-35 99Z"
                        }
                        path(d,c,ink,1.5)
                    }
                    "truss" -> {
                        for(p in -125..110 step 28) line("M$p 86l14-45 14 45",ink,4)
                        rect(-127,38,256,6,side)
                        rect(-75,86,9,14,ink);rect(63,86,9,14,ink)
                    }
                    "stone","viaduct" -> {
                        for(x in -165..146 step 52) path("M$x 100V48h52v52h-6q-20 -69 -40 0Z",stone)
                        rect(-181,44,355,7,wall)
                    }
                    "gatewayArch" -> {
                        path("M-61 100Q0-96 61 100H48Q0-77-48 100Z",marble,side,1.5)
                        return
                    }
                    else -> {
                        val y=if(n=="peace") 29 else 5
                        path("M-99 95Q0 ${2*y-81} 99 95H86Q0 ${2*y-64} -86 95Z",c,side,1)
                        for(x in -84..84 step 9) line("M$x ${y+6+x*x*.009}V87",c,1.6)
                        if(n=="whiteBridge") line("M-102 89Q-52 -60 0 89Q52 -60 102 89",marble,5)
                        if(n=="steel") rect(-118,11,236,6,ink)
                    }
                }
                if (n=="gatewayArch") return
                rect(-176,82,352,6,c)
                rect(-176,88,352,3,dark)
            }
            "turbine","mill" -> {
                if(n=="mill") {
                    path("M-27 100L-13 33H13L27 100Z",brick)
                    peak(0,17,36,23)
                    rect(-27,66,54,5,marble)
                    rect(-5,80,10,20,ink)
                } else rect(-2,40,4,60,marble)
                for(j in 0 until if(n=="mill") 4 else 3) {
                    val a=j*2*PI/(if(n=="mill") 4 else 3)+.67
                    line("M0 43l${42*cos(a)} ${42*sin(a)}",ink,2)
                    line("M${13*cos(a)} ${43+13*sin(a)}l${26*cos(a)} ${26*sin(a)}",marble,if(n=="mill") 6 else 3)
                }
                circle(0,43,4,gold)
            }
            "palms","cypress","cactus" -> for(x in listOf(-19,17)) {
                val y=if(x<0) 16 else 34
                rect(x-3,y,6,101-y,pine)
                if(n=="cypress") rect(x-12,y,24,80,teal,12)
                else if(n=="cactus") line("M${x-12} ${y+23}v17h24v-25",teal,6)
                else for(w in listOf(-29,-19,19,29)) path("M$x $y q${w/2} -21 $w ${abs(w)-17}q${-w/2} -12 ${-w} ${17-abs(w)}",teal)
            }
            "ship","mast","wreck" -> {
                path("M-85 70H78L49 101H-51Z",if(n=="wreck") brick else ink)
                if(n=="wreck") {
                    rect(-41,52,48,20,warm)
                    line("M-27 55l-4 -34M49 70L40 2M-54 61L41 9",ink,3)
                } else for (x in listOf(-33,11,48)) {
                    val y=if(x==11) 3 else 20
                    line("M$x $y V74",dark,2)
                    path("M$x $y v${67-y}h-32Z",marble)
                }
            }
            "crane" -> {
                rect(-7,19,13,81,gold)
                line("M-57 25H84M-42 22L0 5L68 22M64 23V65",gold,4)
                rect(-16,17,24,17,warm)
                rect(57,65,22,17,ink)
            }
            "dam","hydro" -> {
                path("M-105 34H105L76 101H-76Z",stone)
                for(x in -70..70 step 28) path("M$x 48h16l-5 52h-19Z",glass,ink,3)
                rect(-100,20,200,18,wall)
                if(n=="hydro") arches(-86,23,18,10,9,lamp)
            }
            "fountain","jet" -> {
                val w=if(n=="jet") 12 else 57
                for(x in -w..w step 4) line("M0 100Q${x/4} ${-90+abs(x)*2} $x 100",marble,2)
                if(n=="fountain") rect(-57,88,114,11,edge)
            }
            "obelisk","monas","rocket","lighthouse","chimney","minaret","fluted","izmir" -> {
                val c=if(n=="chimney" || n=="fluted") warm else marble
                path("M-12 101L-6 13L0 3L6 13L12 101Z",c,ink,1)
                path("M0 3L6 13L12 101H0Z",side)
                if(n=="rocket") {
                    path("M-8 61L-21 99H-8ZM8 61L21 99H8Z",warm);circle(0,27,4,ink)
                }
                if(n=="monas") {rect(-24,84,48,7,stone);circle(0,6,6,gold)}
                if(n=="lighthouse" || n=="chimney") repeat(4) { rect(-10,18+20*it,20,8,brick) }
                if(n=="lighthouse") {rect(-12,17,24,15,lamp);peak(0,2,31,16)}
                if(n=="minaret" || n=="fluted") for(y in listOf(29,46)) rect(-12,y,24,4,gold)
                if(n=="izmir") {face(0,35,11);arches(-26,79,4,15,20,stone)}
            }
            else -> heritage(n)
        }
    }

    private fun heritage(n: String) {
        when(n) {
            "dome","helsinki","capitol","vidhan","town","nevsky","frauenDome","lavra","basil","onion","mosque","mosques","shrine","qom","white","isfahan","basilica" -> {
                val east=n in listOf("mosque","mosques","shrine","qom","white","isfahan")
                val onion=n in listOf("lavra","basil","onion")
                val c=when(n) {
                    "isfahan","qom","nevsky" -> teal
                    "basil","onion" -> brick
                    "shrine","lavra","vidhan" -> gold
                    "frauenDome","town" -> stone
                    else -> marble
                }
                val w=when(n) {"white" -> 81; "capitol","vidhan" -> 75; "basil" -> 51; else -> 60}
                block(-w,70,w*2,if(east) stone else marble)
                if (east) {
                    for(x in listOf(-w,w,-w+19,w-19)) {
                        val y=if(abs(x)==w) 10 else 21
                        rect(x-3,y+17,6,82-y,if(n=="isfahan") teal else marble)
                        peak(x,y,8,19,if(n=="shrine") gold else ink)
                        for(j in 1..3) rect(x-6,y+16+j*9,12,2,gold)
                    }
                }
                if(onion || east || n in listOf("helsinki","basilica","nevsky","town")) {
                    for(x in listOf(-32,32)) {
                        bulb(x,52,if(onion) 16 else 12,if(onion) teal else c)
                        if(onion) line("M${x-13} 46l14 -22M${x-4} 50l12 -19",marble,3)
                    }
                }
                if(n=="basil") {
                    peak(0,3,42,57,brick)
                    for(x in listOf(-50,0,50)) bulb(x,76,13,if(x<0) gold else warm)
                } else {
                    val r=when(n) { "mosque","white","mosques" -> 28; "capitol","town" -> 20; else -> 23 }
                    if (east || onion) bulb(0,62,r,c)
                    else {
                        circle(0,45,r,c,1)
                        rect(-r,45,2*r,55,stone)
                        rect(-r-4,43,2*r+8,5,marble)
                        arches(-r+4,52,5,(2*r-3)/5,11)
                        rect(-4,12,8,14,wall)
                        peak(0,3,13,11,c)
                    }
                    if(east) {
                        arches(-w+6,78,12,(w*2-7)/12,26)
                        rect(-17,57,34,44,if(n=="isfahan") teal else warm)
                        pointed(0,61,14,43,marble)
                        pointed(0,65,11,39,ink)
                    } else {
                        columns(-32,77,64,7)
                        path("M-42 73L0 56L42 73Z",marble,wall,2)
                    }
                }
            }
            "clock","domtower","belfry","steeple","tower","stockholm","martini","kremlin","spire","graz","giralda","campanile","mole","bell","wedding","halltower","tank","spiral" -> {
                val wide=n in listOf("graz","tank","wedding","stockholm","halltower","giralda")
                val w=if(wide) 23 else 12
                val color=when(n) { "stockholm","campanile","kremlin","wedding" -> brick; "giralda","graz","mole" -> stone;else -> side }
                val y=when(n) { "spire","mole","steeple","spiral" -> 48; "wedding","halltower" -> 14;else -> 31 }
                if(n=="stockholm" || n=="halltower") block(-w,68,115,color)
                block(-w,y,w*2,color)
                if(n=="wedding") repeat(5) { rect(-24+10*it,4+abs(2-it)*4,9,25,warm,4) }
                else if(n=="tank") {
                    rect(-33,10,66,38,brick,8)
                    path("M-42 15L0 1L42 15Z",teal)
                } else if(n=="mole") {
                    path("M-39 81Q-13 60-7 33H7Q13 60 39 81Z",wall)
                    columns(-33,82,66,7,stone)
                    peak(0,1,12,38,ink)
                } else {
                    val stepped=n in listOf("domtower","martini","bell","giralda","belfry")
                    if(stepped) {block(-w+4,16,2*w-8,color);rect(-w-2,34,2*w+4,3,edge)}
                    peak(0,3,if(stepped) w+6 else w*2+11,if(stepped) 16 else y-2,teal)
                    rect(-w-3,y,2*w+6,4,ink)
                    if(n=="spiral") repeat(6) { line("M${-3-it*2} ${13+it*6}l${6+it*4} -5",gold,2) }
                    if(n=="graz") face(0,57,18)
                    else if(n in listOf("clock","kremlin","halltower","belfry","martini","domtower")) face(0,y+16,9)
                    else if(n=="campanile") {rect(-13,29,26,18,marble);arches(-10,32,4,6,12)}
                }
            }
            "prague","limburg","twin","twins","frauen","minarets","krakow","cathedral","church","chapel","hillchurch","stephen","temple","kings","parliament","magyar","station","rasht","liver" -> {
                val c=if(n in listOf("limburg","frauen","station","krakow")) brick else stone
                val w=if(n in listOf("magyar","parliament","station","kings","rasht")) 77 else 44
                block(-w,57,w*2,c,false)
                arches(-w+5,67,10,(2*w-4)/10,26)
                path("M${-w-5} 57L${-w+14} 40H${w-16}L${w+6} 57Z",if(n=="magyar" || n=="rasht") warm else teal)
                val single=n in listOf("cathedral","hillchurch","stephen","church","chapel","parliament","rasht","station")
                if(n=="magyar") bulb(0,54,22,brick)
                if(n=="kings" || n=="magyar" || n=="limburg" || n=="temple") for (x in -w..w step 15) peak(x,23,10,38,wall)
                for(x in if(single) listOf(if(n=="cathedral" || n=="stephen") -28 else 0) else listOf(-w+10,w-10)) {
                    val y=if(x>0 && n=="krakow") 47 else if(n=="liver" || n=="rasht") 25 else 37
                    block(x-11,y,22,c,false)
                    if(n=="frauen" || n=="minarets" || n=="station") bulb(x,32,13,teal)
                    else peak(x,if(y>40) 20 else 2,27,y,if(n=="prague") dark else teal)
                    arches(x-8,y+4,3,6,20)
                    if(n in listOf("liver","rasht","church","parliament","station")) face(x,y+12,9)
                }
                if(!single && n!="magyar") pointed(0,55,12,48,ink)
                if(n=="prague") for(x in listOf(-46,-23,23,46)) peak(x,14,8,34,dark)
                if(n=="hillchurch") path("M-98 100Q-18 35 87 100Z",leaf)
            }
            "fort","castle","cliff","belem","citadel","hillfort","gediminas","chateau","drum" -> {
                val hill=n in listOf("cliff","hillfort","castle","gediminas")
                val c=if(n=="belem") marble else if(n=="citadel" || n=="gediminas") brick else stone
                val w=if(n=="belem" || n=="drum") 36 else 64
                block(-w,55,2*w,c)
                for(x in -w..w step 11) rect(x,48,6,9,c)
                val positions=when(n) { "chateau" -> listOf(-57,-26,0,26,57); "drum","gediminas" -> listOf(0); else -> listOf(0,-w,w) }
                for(x in positions) {
                    val y=if(x==0) 18 else 38
                    val r=if(x==0) 22 else 11
                    block(x-r,y,r*2,c)
                    if(n=="chateau" || n=="castle") peak(x,y-17,r*2+5,21,teal)
                    else for(p in x-r until x+r step 8) rect(p,y-6,5,7,c)
                }
                pointed(0,65,10,39,ink)
                if(hill) path("M-119 101L-69 80L-10 64L45 70L113 101Z",pine)
                if(n=="citadel") {rect(-29,22,58,67,brick);pointed(0,41,17,62,ink)}
            }
            "gate","gateway","india","mausoleum","parthenon","charminar","hafez","mission","badgir","bath","cascade" -> {
                when(n) {
                    "gate","mausoleum","parthenon" -> {
                        columns(-73,42,146,if(n=="gate") 6 else 9,stone)
                        rect(-86,29,172,12,marble)
                        if(n=="parthenon") {
                            path("M-93 29L0 5L93 29Z",stone,ink,2)
                            path("M-117 101L-76 86L86 85L129 101Z",warm)
                        }
                        if(n=="gate") {
                            rect(-25,23,50,6,ink)
                            for(x in listOf(-18,-7,7,18)) {
                                rect(x-3,12,6,12,teal,2)
                                circle(x+2,11,4,teal)
                            }
                            line("M0 0V24M-6 4H6",teal,3)
                            rect(-91,40,182,4,stone)
                        }
                        if(n=="mausoleum") {
                            for (p in 0..3) rect(-76-p*4,88+p*3,152+p*8,3,if(p%2==0) stone else warm)
                            for (x in -76..76 step 9) rect(x,31,5,4,gold)
                        }
                    }
                    "charminar","gateway","india","mission" -> {
                        val w=if(n=="india") 48 else 65
                        block(-w,31,2*w,stone,false)
                        rect(-w-4,24,w*2+8,8,warm)
                        pointed(0,40,25,64,ink)
                        if(n!="india") for(x in listOf(-w+8,w-8)) {
                            block(x-9,18,18,stone)
                            if(n=="charminar") bulb(x,23,9,marble) else peak(x,2,24,21,brick)
                            rect(x-13,35,26,5,brick)
                            arches(x-8,52,2,9,22)
                        }
                        if(n=="mission") line("M0 4V24M-7 11H7",ink,3)
                    }
                    "hafez" -> {
                        columns(-40,42,80,5,stone)
                        path("M-60 39Q-30 30 0 4Q30 30 60 39Z",teal)
                        rect(-57,37,114,4,gold)
                        rect(-24,87,48,10,marble)
                    }
                    "badgir" -> {
                        for(x in listOf(-29,6)) {
                            val y=if(x<0) 4 else 24
                            block(x,y,29,stone,false)
                            for(p in 0..3) rect(x+3+p*6,y+5,3,33,brick)
                            rect(x-3,y,35,4,warm)
                        }
                        block(-74,77,153,stone,false)
                        arches(-55,81,7,17,24,brick)
                    }
                    "cascade" -> for(j in 0..6) {
                        rect(-37-j*5,14+j*13,74+j*10,12,stone)
                        arches(-23,16+j*13,4,13,9)
                    }
                    else -> {
                        block(-90,42,180,stone)
                        arches(-83,54,10,17,50,brick)
                        bulb(0,43,17,teal)
                    }
                }
            }
            "house","half","palace","farm","hall","hotel","warehouses","estate","fan","campus","people","archhall" -> {
                val w=when(n) { "house","half" -> 24; "campus","fan","people" -> 105; else -> 73 }
                val c=when(n) { "hotel","fan" -> stone; "warehouses","house","hall" -> brick; else -> marble }
                block(-w,43,w*2,c)
                path("M${-w-6} 43L${-w+16} 18H${w-16}L${w+6} 43Z",if(n=="farm" || n=="half") brick else roof)
                if(w==24) {
                    peak(0,5,54,42,brick)
                    if(n=="half") line("M-24 43L24 100M24 43L-24 100M0 39V98",ink,3)
                } else if(n=="warehouses") {
                    for(x in -55..55 step 36) peak(x,6,37,38,warm)
                } else if(n=="archhall") {
                    pointed(0,34,24,67,ink)
                } else if(n=="hotel") bulb(0,47,19,warm)
                else if(n=="people") {block(-59,10,118,stone);columns(-64,67,128,13)}
                else if(n=="fan") {columns(-37,52,74,8);peak(0,1,68,48,teal)}
                else if(n=="farm") {rect(-21,52,42,48,brick);rect(-12,60,24,40,ink)}
                else if(n=="campus") {rect(-64,34,128,42,glass);for(x in -62..62 step 18)rect(x,34,3,42,side)}
                else {columns(-34,62,68,6,c);peak(0,15,88,42,teal)}
            }
            else -> error("Unknown landmark $n")
        }
    }
}
