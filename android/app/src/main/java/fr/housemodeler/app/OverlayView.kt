package fr.housemodeler.app

import android.content.Context
import android.graphics.*
import android.opengl.Matrix
import android.view.View
import kotlin.math.*

/** Instantané immuable de ce qu'il faut dessiner par-dessus la caméra. */
class Scene(
    val mvp: FloatArray, val floor: List<P2> = emptyList(), val closed: Boolean = false, val height: Double = 0.0, val showHeight: Boolean = false,
    val aim: P2? = null, val aimY: Double = 0.0, val snapped: Boolean = false, val label: String? = null, val targets: List<DoubleArray> = emptyList(), val nearest: DoubleArray? = null,
    val hold: Float = 0f, val stations: List<P2> = emptyList(), val station: Int = -1, val me: P2? = null, val look: P2? = null, val blink: P2? = null, val openings: List<Opening> = emptyList(),
    val slopes: List<Slope> = emptyList(), val draft: List<DoubleArray> = emptyList(), val mark: DoubleArray? = null,
)

class OverlayView(c: Context) : View(c) {
    @Volatile var scene: Scene? = null; set(v) { field = v; postInvalidateOnAnimation() }
    private val d = resources.displayMetrics.density
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val hot = 0xFFFF8A3D.toInt(); private val blue = 0xFF5DB7FF.toInt(); private val soft = 0xAAFFFFFF.toInt(); private val green = 0xFF35C27A.toInt(); private val dark = 0xD00B1A2B.toInt()

    private fun clip(m: FloatArray, x: Double, y: Double, z: Double) = FloatArray(4).also { Matrix.multiplyMV(it, 0, m, 0, floatArrayOf(x.toFloat(), y.toFloat(), z.toFloat(), 1f), 0) }
    private fun screen(c: FloatArray) = PointF((c[0] / c[3] + 1) / 2 * width, (1 - c[1] / c[3]) / 2 * height)
    private fun point(m: FloatArray, x: Double, y: Double, z: Double) = clip(m, x, y, z).takeIf { it[3] > 0.05f }?.let(::screen)
    private fun line(g: Canvas, m: FloatArray, a: DoubleArray, b: DoubleArray, color: Int, w: Float = 3f) {
        var p = clip(m, a[0], a[1], a[2]); var q = clip(m, b[0], b[1], b[2]); val near = 0.05f
        if (p[3] < near && q[3] < near) return
        fun cut(u: FloatArray, v: FloatArray): FloatArray { val t = (near - u[3]) / (v[3] - u[3]); return FloatArray(4) { u[it] + (v[it] - u[it]) * t } }
        if (p[3] < near) p = cut(p, q) else if (q[3] < near) q = cut(q, p)
        val s = screen(p); val e = screen(q)
        paint.style = Paint.Style.STROKE; paint.color = color; paint.strokeWidth = w * d; g.drawLine(s.x, s.y, e.x, e.y, paint)
    }
    private fun dot(g: Canvas, x: Float, y: Float, r: Float, color: Int, ring: Boolean = false) {
        paint.style = Paint.Style.FILL; paint.color = color; g.drawCircle(x, y, r * d, paint)
        if (ring) { paint.style = Paint.Style.STROKE; paint.color = Color.WHITE; paint.strokeWidth = 2.5f * d; g.drawCircle(x, y, r * d, paint) }
    }

    override fun onDraw(g: Canvas) {
        val s = scene ?: return; val m = s.mvp; val n = s.floor.size
        fun at(p: P2, y: Double) = doubleArrayOf(p.x, y, p.z)
        fun top(p: P2) = if (s.slopes.isEmpty()) s.height else Geo.ceilingAt(s.floor, s.height, s.slopes, p)
        for (i in 0 until n) {
            if (i + 1 < n || s.closed) { val b = s.floor[(i + 1) % n]; line(g, m, at(s.floor[i], 0.0), at(b, 0.0), hot, 4f); if (s.showHeight) {
                val k = if (s.slopes.isEmpty()) 1 else 12; fun q(t: Int) = P2(s.floor[i].x + (b.x - s.floor[i].x) * t / k, s.floor[i].z + (b.z - s.floor[i].z) * t / k)
                for (t in 0 until k) line(g, m, at(q(t), top(q(t))), at(q(t + 1), top(q(t + 1))), soft)
            } }
            if (s.showHeight) line(g, m, at(s.floor[i], 0.0), at(s.floor[i], top(s.floor[i])), soft)
            point(m, s.floor[i].x, 0.0, s.floor[i].z)?.let { dot(g, it.x, it.y, 7f, hot, true) }
        }
        for (o in s.openings) {
            val a = s.floor[o.wall]; val b = s.floor[(o.wall + 1) % n]; val l = a.dist(b); fun p(u: Double) = P2(a.x + (b.x - a.x) * u / l, a.z + (b.z - a.z) * u / l)
            val q = listOf(at(p(o.offset), o.bottom), at(p(o.offset + o.width), o.bottom), at(p(o.offset + o.width), o.bottom + o.height), at(p(o.offset), o.bottom + o.height))
            q.indices.forEach { line(g, m, q[it], q[(it + 1) % 4], blue, 4f) }
        }
        for (i in 0 until s.draft.size - 1) line(g, m, s.draft[i], s.draft[i + 1], green, 5f)
        s.mark?.let { p -> point(m, p[0], p[1], p[2])?.let { dot(g, it.x, it.y, 9f, green, true) } }
        if (s.aim != null) {
            if (n > 0 && !s.closed) line(g, m, at(s.floor.last(), s.aimY), at(s.aim, s.aimY), Color.WHITE)
            if (s.snapped) point(m, s.aim.x, s.aimY, s.aim.z)?.let { dot(g, it.x, it.y, 10f, green, true) }
        }
        s.stations.forEachIndexed { i, p ->
            if (i == s.station) { val r = 0.3; for (k in 0 until 24) { val a = k * PI / 12; val b = (k + 1) * PI / 12; line(g, m, doubleArrayOf(p.x + r * cos(a), 0.0, p.z + r * sin(a)), doubleArrayOf(p.x + r * cos(b), 0.0, p.z + r * sin(b)), blue, 5f) } }
        }
        for (t in s.targets) point(m, t[0], t[1], t[2])?.let { dot(g, it.x, it.y, 12f, hot, true) }
        val cx = width / 2f; val cy = height / 2f
        s.nearest?.let { t ->
            val c = clip(m, t[0], t[1], t[2]); val p = if (c[3] > 0.05f) screen(c) else null
            if (p == null || p.x < 0 || p.y < 0 || p.x > width || p.y > height) {
                val a = Math.toDegrees(atan2(-c[1] * height.toDouble(), c[0] * width.toDouble())).toFloat() // flèche vers le point hors champ
                g.save(); g.translate(cx, cy); g.rotate(a); g.translate(80 * d, 0f); paint.style = Paint.Style.FILL; paint.color = hot
                g.drawPath(Path().apply { moveTo(26 * d, 0f); lineTo(-12 * d, 18 * d); lineTo(-12 * d, -18 * d); close() }, paint); g.restore()
            }
        }
        paint.style = Paint.Style.STROKE; paint.color = Color.WHITE; paint.strokeWidth = 2.5f * d
        g.drawCircle(cx, cy, 22 * d, paint); g.drawLine(cx - 8 * d, cy, cx + 8 * d, cy, paint); g.drawLine(cx, cy - 8 * d, cx, cy + 8 * d, paint)
        if (s.hold > 0) { paint.color = hot; paint.strokeWidth = 6 * d; g.drawArc(cx - 29 * d, cy - 29 * d, cx + 29 * d, cy + 29 * d, -90f, 360 * min(1f, s.hold), false, paint) }
        s.label?.let {
            paint.style = Paint.Style.FILL; paint.textSize = 18 * d; paint.typeface = Typeface.DEFAULT_BOLD; paint.textAlign = Paint.Align.CENTER
            val w = paint.measureText(it) / 2 + 10 * d; paint.color = dark; g.drawRoundRect(cx - w, cy + 36 * d, cx + w, cy + 66 * d, 8 * d, 8 * d, paint); paint.color = Color.WHITE; g.drawText(it, cx, cy + 57 * d, paint)
        }
        map(g, s)
    }
    private fun map(g: Canvas, s: Scene) {
        val all = s.floor + listOfNotNull(s.aim, s.me); if (s.floor.isEmpty() || all.size < 2) return
        val size = 110 * d; val x0 = width - size - 12 * d; val y0 = height * 0.60f; val a = all.minOf { it.x }; val b = all.minOf { it.z }
        val k = (size - 24 * d) / max(1.0, max(all.maxOf { it.x } - a, all.maxOf { it.z } - b)); fun q(p: P2) = PointF((x0 + 12 * d + (p.x - a) * k).toFloat(), (y0 + 12 * d + (p.z - b) * k).toFloat())
        paint.style = Paint.Style.FILL; paint.color = dark; g.drawRoundRect(x0, y0, x0 + size, y0 + size, 12 * d, 12 * d, paint)
        val path = Path(); s.floor.forEachIndexed { i, p -> val c = q(p); if (i == 0) path.moveTo(c.x, c.y) else path.lineTo(c.x, c.y) }; if (s.closed) path.close()
        paint.style = Paint.Style.STROKE; paint.color = Color.WHITE; paint.strokeWidth = 2 * d; g.drawPath(path, paint)
        s.stations.forEach { val c = q(it); dot(g, c.x, c.y, 4f, blue) }
        s.blink?.let { if (System.currentTimeMillis() / 350 % 2 == 0L) { val c = q(it); dot(g, c.x, c.y, 7f, hot) } }
        s.me?.let { val c = q(it); dot(g, c.x, c.y, 4f, hot); s.look?.let { l -> paint.style = Paint.Style.STROKE; paint.strokeWidth = 2 * d; paint.color = hot; g.drawLine(c.x, c.y, (c.x + l.x * 16 * d).toFloat(), (c.y + l.z * 16 * d).toFloat(), paint) } }
    }
}
