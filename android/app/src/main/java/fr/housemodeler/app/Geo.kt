package fr.housemodeler.app

import kotlin.math.*

/** Point au sol, en mètres. */
data class P2(val x: Double, val z: Double) { fun dist(o: P2) = hypot(x - o.x, z - o.z) }
/** Rotation autour de Y puis translation : même convention que shared/geometry.js. */
data class Placement(val x: Double = 0.0, val z: Double = 0.0, val rot: Double = 0.0) {
    fun apply(p: P2) = P2(p.x * cos(rot) + p.z * sin(rot) + x, -p.x * sin(rot) + p.z * cos(rot) + z)
    fun pose(p: DoubleArray, q: DoubleArray): Pair<DoubleArray, DoubleArray> {
        val m = apply(P2(p[0], p[2])); val s = sin(rot / 2); val c = cos(rot / 2)
        return doubleArrayOf(m.x, p[1], m.z) to doubleArrayOf(c * q[0] + s * q[2], c * q[1] + s * q[3], c * q[2] - s * q[0], c * q[3] - s * q[1])
    }
    fun inverse(): Placement { val r = Placement(rot = -rot).apply(P2(-x, -z)); return Placement(r.x, r.z, -rot) }
}
data class WallHit(val t: Double, val wall: Int, val u: Double, val v: Double)
data class Opening(val wall: Int, val kind: String, val offset: Double, val width: Double, val bottom: Double, val height: Double)

/** Pan de toit : plafond à [low] m au pied du mur [wall], montant jusqu'à la hauteur de la pièce à [run] m de ce mur. */
data class Slope(val wall: Int, val low: Double, val run: Double)

/** Portage des fonctions de shared/geometry.js nécessaires pendant la capture. Vérifié par GeoTest. */
object Geo {
    fun signedArea(p: List<P2>) = p.indices.sumOf { i -> val a = p[i]; val b = p[(i + 1) % p.size]; a.x * b.z - b.x * a.z } / 2
    fun canonical(p: List<P2>) = if (signedArea(p) >= 0) p else p.reversed()
    fun centroid(p: List<P2>): P2 {
        val s = signedArea(p); var x = 0.0; var z = 0.0
        p.indices.forEach { i -> val a = p[i]; val b = p[(i + 1) % p.size]; val c = a.x * b.z - b.x * a.z; x += (a.x + b.x) * c; z += (a.z + b.z) * c }
        return P2(x / (6 * s), z / (6 * s))
    }
    fun inside(q: P2, p: List<P2>): Boolean {
        var r = false; var j = p.size - 1
        for (i in p.indices) { val a = p[i]; val b = p[j]; if ((a.z > q.z) != (b.z > q.z) && q.x < (b.x - a.x) * (q.z - a.z) / (b.z - a.z) + a.x) r = !r; j = i }
        return r
    }
    fun distToWalls(q: P2, p: List<P2>) = p.indices.minOf { i ->
        val a = p[i]; val b = p[(i + 1) % p.size]; val dx = b.x - a.x; val dz = b.z - a.z
        val t = (((q.x - a.x) * dx + (q.z - a.z) * dz) / (dx * dx + dz * dz)).coerceIn(0.0, 1.0)
        hypot(q.x - a.x - t * dx, q.z - a.z - t * dz)
    }
    private fun orient(a: P2, b: P2, c: P2) = (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x)
    fun cross(a: P2, b: P2, c: P2, d: P2): Boolean {
        val e = 1e-9; val o1 = orient(a, b, c); val o2 = orient(a, b, d); val o3 = orient(c, d, a); val o4 = orient(c, d, b)
        return ((o1 > e && o2 < -e) || (o1 < -e && o2 > e)) && ((o3 > e && o4 < -e) || (o3 < -e && o4 > e))
    }
    fun isSimple(p: List<P2>) = p.indices.none { i -> (i + 1 until p.size).any { j -> cross(p[i], p[(i + 1) % p.size], p[j], p[(j + 1) % p.size]) } }

    private fun heading(a: P2, b: P2) = atan2(-(b.z - a.z), b.x - a.x)
    fun align(a: P2, b: P2, A: P2, B: P2): Placement {
        val r = heading(A, B) - heading(a, b); val m = Placement(rot = r).apply(P2((a.x + b.x) / 2, (a.z + b.z) / 2))
        return Placement((A.x + B.x) / 2 - m.x, (A.z + B.z) / 2 - m.z, r)
    }
    fun along(p: List<P2>, wall: Int, u: Double): P2 { val a = p[wall]; val b = p[(wall + 1) % p.size]; val l = a.dist(b); return P2(a.x + (b.x - a.x) * u / l, a.z + (b.z - a.z) * u / l) }
    fun wallDistance(p: List<P2>, wall: Int, q: P2): Double { val a = p[wall]; val b = p[(wall + 1) % p.size]; return ((q.x - a.x) * -(b.z - a.z) + (q.z - a.z) * (b.x - a.x)) / a.dist(b) }
    fun ceilingAt(p: List<P2>, height: Double, slopes: List<Slope>, q: P2) = slopes.filter { it.low < height - 0.01 }.fold(height) { h, s -> min(h, max(s.low, s.low + (height - s.low) * wallDistance(p, s.wall, q) / s.run)) }
    /** Même calcul que addSlope (shared/ceiling.js) : pied de la pente, puis son sommet vu sur un autre mur. */
    fun addSlope(p: List<P2>, height: Double, slopes: List<Slope>, foot: WallHit, top: WallHit): Pair<Double, List<Slope>>? {
        if (foot.wall == top.wall) return null
        val d = wallDistance(p, foot.wall, along(p, top.wall, top.u)); val low = max(0.0, foot.v)
        if (d < 0.15 || top.v - low < 0.15 || top.v > 15) return null
        val others = slopes.filter { it.wall != foot.wall }
        val h = if (abs(top.v - height) < 0.1 || (others.isNotEmpty() && top.v < height)) height else top.v
        return h to others.filter { it.low < min(h, height) - 0.01 }.map { it.copy(run = it.run * (h - it.low) / (height - it.low)) } + Slope(foot.wall, low, d * (h - low) / (top.v - low))
    }
    /**
     * Correction à appliquer aux positions après une dérive : [seen] sont les coins visés, [real] leur vraie place.
     * Deux coins donnent rotation et déplacement, un seul le déplacement. Null si les distances ne concordent pas.
     */
    fun correction(seen: List<P2>, real: List<P2>): Placement? {
        if (seen.size == 1) return Placement(real[0].x - seen[0].x, real[0].z - seen[0].z)
        val got = seen[0].dist(seen[1]); val want = real[0].dist(real[1])
        return if (abs(got - want) > max(0.15, want * 0.1)) null else align(seen[0], seen[1], real[0], real[1])
    }
    fun rayToY(o: DoubleArray, d: DoubleArray, y: Double): P2? { val t = (y - o[1]) / d[1]; return if (t.isFinite() && t > 0 && t < 40) P2(o[0] + d[0] * t, o[2] + d[2] * t) else null }
    fun rayHeightAt(o: DoubleArray, d: DoubleArray, c: P2): Double? {
        val h = d[0] * d[0] + d[2] * d[2]; if (h < 1e-6) return null
        val t = ((c.x - o[0]) * d[0] + (c.z - o[2]) * d[2]) / h
        return if (t > 0) o[1] + d[1] * t else null
    }
    fun rayToWall(o: DoubleArray, d: DoubleArray, p: List<P2>): WallHit? {
        var best: WallHit? = null
        p.forEachIndexed { i, a ->
            val b = p[(i + 1) % p.size]; val len = a.dist(b); val ux = (b.x - a.x) / len; val uz = (b.z - a.z) / len
            val den = d[0] * -uz + d[2] * ux
            if (abs(den) < 1e-6) return@forEachIndexed
            val t = ((a.x - o[0]) * -uz + (a.z - o[2]) * ux) / den
            if (t <= 0 || t >= (best?.t ?: Double.MAX_VALUE)) return@forEachIndexed
            val u = (o[0] + d[0] * t - a.x) * ux + (o[2] + d[2] * t - a.z) * uz
            if (u >= -0.05 && u <= len + 0.05) best = WallHit(t, i, u.coerceIn(0.0, len), o[1] + d[1] * t)
        }
        return best
    }
    fun opening(a: WallHit, b: WallHit, kind: String, floor: List<P2>, height: Double): Opening? {
        if (a.wall != b.wall) return null
        val len = floor[a.wall].dist(floor[(a.wall + 1) % floor.size]); val off = min(a.u, b.u); val w = min(len, max(a.u, b.u)) - off
        var bottom = max(0.0, min(a.v, b.v)); val top = min(height, max(a.v, b.v))
        if (kind != "window" || bottom < 0.12) bottom = 0.0
        return if (w < 0.2 || top - bottom < 0.2) null else Opening(a.wall, kind, off, w, bottom, top - bottom)
    }

    /**
     * Directions (vecteurs unitaires) à photographier pour couvrir la pièce. Angles en degrés.
     * Vers le haut, on garde toujours du mur dans l'image : face à un plafond uni, ARCore perd sa position.
     */
    fun targets(hfov: Double, vfov: Double, yaw0: Double): List<DoubleArray> {
        val rows = mutableListOf(0.0); var p = vfov * 0.65
        while (p <= 75) { if (p <= 50) rows += p; rows += -p; p += vfov * 0.65 }
        val out = mutableListOf<DoubleArray>()
        fun add(yaw: Double, pitch: Double) { val y = Math.toRadians(yaw + yaw0); val q = Math.toRadians(pitch); out += doubleArrayOf(-sin(y) * cos(q), sin(q), -cos(y) * cos(q)) }
        for (r in rows) { val n = max(4, ceil(360 * cos(Math.toRadians(r)) / (hfov * 0.7)).toInt()); repeat(n) { add(it * 360.0 / n, r) } }
        if (-rows.min() + vfov / 2 < 95) add(0.0, -89.0)
        return out
    }

    /** Endroits conseillés pour photographier : le moins possible, en voyant tous les murs à moins de 5 m. */
    fun stations(p: List<P2>, maxDist: Double = 5.0, maxStations: Int = 5): List<P2> {
        val samples = p.indices.flatMap { i ->
            val a = p[i]; val b = p[(i + 1) % p.size]; val len = a.dist(b); val n = max(2, (len / 0.4).roundToInt()); val nx = -(b.z - a.z) / len; val nz = (b.x - a.x) / len
            (0 until n).map { k -> val t = (k + 0.5) / n; P2(a.x + (b.x - a.x) * t + nx * 0.02, a.z + (b.z - a.z) * t + nz * 0.02) }
        }
        val x0 = p.minOf { it.x }; val x1 = p.maxOf { it.x }; val z0 = p.minOf { it.z }; val z1 = p.maxOf { it.z }; val step = max(0.3, sqrt(abs(signedArea(p))) / 14)
        val cands = mutableListOf<P2>()
        var x = x0 + step / 2
        while (x < x1) { var z = z0 + step / 2; while (z < z1) { if (inside(P2(x, z), p)) cands += P2(x, z); z += step }; x += step }
        val c = centroid(p); if (inside(c, p)) cands += c
        if (cands.isEmpty()) return listOf(c)
        val margin = cands.map { min(distToWalls(it, p), 1.2) + if (it === c) 0.01 else 0.0 }
        val sees = cands.map { q -> BooleanArray(samples.size) { s -> q.dist(samples[s]) <= maxDist && p.indices.none { i -> cross(q, samples[s], p[i], p[(i + 1) % p.size]) } } }
        val covered = BooleanArray(samples.size); val out = mutableListOf<P2>()
        while (out.size < maxStations) {
            val gain = sees.map { v -> v.indices.count { v[it] && !covered[it] } }
            val best = cands.indices.filter { gain[it] > 0 }.maxByOrNull { gain[it] + margin[it] * samples.size * 0.15 } ?: break
            if (out.isNotEmpty() && gain[best] < samples.size * 0.06) break
            sees[best].forEachIndexed { i, v -> if (v) covered[i] = true }
            out += cands[best]
        }
        return out.ifEmpty { listOf(c) }
    }
}
