// Run scripts/generate-city-atlas.js to refresh the desktop illustrations.
import com.irnetfree.vpn.ui.city.*
import java.io.File

private class Svg(city: City, night: Boolean) : CityArt(city, night) {
    val svg = StringBuilder("""<svg xmlns="http://www.w3.org/2000/svg" width="780" height="580" viewBox="0 0 390 290">""")
    private fun color(v: String) = when {
        v.isEmpty() -> "none"
        v.startsWith("#") -> v
        else -> "url(#$v)"
    }
    override fun begin(x: Int, height: Int) {
        svg.append("""<g transform="translate($x ${212-height}) scale(${height/100.0})">""")
    }
    override fun end() { svg.append("</g>") }
    override fun gradient(name: String, colors: List<String>) {
        svg.append("""<linearGradient id="$name" x2="0" y2="1">""")
        colors.forEachIndexed { i, c ->
            svg.append("""<stop offset="${i.toDouble()/(colors.size-1)}" stop-color="$c"/>""")
        }
        svg.append("</linearGradient>")
    }
    override fun rect(x:Number, y:Number, w:Number, h:Number, color:String, radius:Number, opacity:Number) {
        svg.append("""<rect x="$x" y="$y" width="$w" height="$h" rx="$radius" opacity="$opacity" fill="${color(color)}"/>""")
    }
    override fun circle(x:Number, y:Number, r:Number, color:String, opacity:Number) {
        svg.append("""<circle cx="$x" cy="$y" r="$r" opacity="$opacity" fill="${color(color)}"/>""")
    }
    override fun path(data:String, color:String, stroke:String, width:Number) {
        svg.append("""<path d="$data" fill="${color(color)}" stroke="${color(stroke)}" stroke-width="$width" stroke-linejoin="round" stroke-linecap="round"/>""")
    }
}

fun main(args: Array<String>) {
    val dir = File(args.single())
    val fallback = (0..7).map { CityAtlas.resolve("XX", "Horizon $it") }
    for ((id, city) in (CityAtlas.entries + fallback).withIndex()) {
        for (night in listOf(false, true)) {
            val painter = Svg(city, night)
            painter.draw()
            File(dir, "$id-$night.svg").writeText(painter.svg.append("</svg>").toString())
        }
    }
}
