package com.irnetfree.vpn.ui.city

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ColorMatrix
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.core.graphics.PathParser
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Render one bounded bitmap on a worker. No redraw of the city on timer/traffic ticks. */
private class ScenePainter(city: City, night: Boolean, private val canvas: Canvas) : CityArt(city, night) {
    private val colors = mutableMapOf<String, Int>()
    private val gradients = mutableMapOf<String, List<String>>()
    private val brush = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        strokeJoin = Paint.Join.ROUND
        strokeCap = Paint.Cap.ROUND
    }

    override fun begin(x: Int, height: Int) {
        canvas.save()
        canvas.translate(x.toFloat(), 212f - height)
        canvas.scale(height / 100f, height / 100f)
    }
    override fun end() { canvas.restore() }

    override fun gradient(name: String, colors: List<String>) { gradients[name] = colors }

    private fun paint(color: String, y: Float, h: Float, opacity: Number = 1): Paint {
        brush.style = Paint.Style.FILL
        val stops = gradients[color]
        brush.shader = stops?.let {
            LinearGradient(0f, y, 0f, y+h, it.map(Color::parseColor).toIntArray(), null, Shader.TileMode.CLAMP)
        }
        if (stops == null) brush.color = colors.getOrPut(color) { Color.parseColor(color) }
        brush.alpha = (255 * opacity.toFloat()).toInt().coerceIn(0,255)
        return brush
    }

    override fun rect(x: Number, y: Number, w: Number, h: Number, color: String, radius: Number, opacity: Number) {
        canvas.drawRoundRect(x.toFloat(), y.toFloat(), x.toFloat()+w.toFloat(), y.toFloat()+h.toFloat(),
            radius.toFloat(), radius.toFloat(), paint(color,y.toFloat(),h.toFloat(),opacity))
    }

    override fun circle(x: Number, y: Number, r: Number, color: String, opacity: Number) {
        canvas.drawCircle(x.toFloat(),y.toFloat(),r.toFloat(),paint(color,y.toFloat()-r.toFloat(),r.toFloat()*2,opacity))
    }

    override fun path(data: String, color: String, stroke: String, width: Number) {
        val shape = PathParser.createPathFromPathData(data)
        if (color.isNotEmpty()) canvas.drawPath(shape,paint(color,0f,1f))
        if (stroke.isNotEmpty()) canvas.drawPath(shape,paint(stroke,0f,1f).apply {
            style = Paint.Style.STROKE
            strokeWidth = width.toFloat()
        })
    }
}

@Composable
internal fun CityScene(city: City, night: Boolean, colored: Boolean, modifier: Modifier) {
    key(city, night) {
        val image by produceState<Bitmap?>(null) {
            value = withContext(Dispatchers.Default) {
                try {
                    Bitmap.createBitmap(780,580,Bitmap.Config.ARGB_8888).also { bitmap ->
                        ScenePainter(city,night,Canvas(bitmap).apply { scale(2f,2f) }).draw()
                    }
                } catch (_: RuntimeException) { null }
            }
        }
        val bitmap = image
        if (bitmap == null) Box(modifier.background(androidx.compose.ui.graphics.Color(if (night) 0xFF162E51 else 0xFFCAE6FF)))
        else Image(bitmap.asImageBitmap(), null, modifier, alignment = Alignment.BottomCenter,
            contentScale = ContentScale.FillBounds, alpha = if (colored) 1f else .62f,
            colorFilter = if (colored) null else ColorFilter.colorMatrix(ColorMatrix().apply { setToSaturation(.18f) }))
    }
}
