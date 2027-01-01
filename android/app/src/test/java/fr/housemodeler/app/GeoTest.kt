package fr.housemodeler.app

import org.junit.Assert.*
import org.junit.Test
import kotlin.math.sqrt

class GeoTest {
    private val rect = listOf(P2(0.0, 0.0), P2(4.0, 0.0), P2(4.0, 3.0), P2(0.0, 3.0))
    private val eye = doubleArrayOf(2.0, 1.5, 1.5)
    private fun aim(x: Double, y: Double, z: Double): DoubleArray { val d = doubleArrayOf(x - eye[0], y - eye[1], z - eye[2]); val n = sqrt(d.sumOf { it * it }); return DoubleArray(3) { d[it] / n } }

    @Test fun visee() {
        val c = Geo.rayToY(eye, aim(4.0, 0.0, 3.0), 0.0)!!
        assertEquals(4.0, c.x, 1e-9); assertEquals(3.0, c.z, 1e-9)
        assertEquals(2.6, Geo.rayHeightAt(eye, aim(4.0, 2.6, 3.0), P2(4.0, 3.0))!!, 1e-9)
        val a = Geo.rayToWall(eye, aim(1.0, 0.0, 0.0), rect)!!; val b = Geo.rayToWall(eye, aim(1.9, 2.0, 0.0), rect)!!
        assertEquals(0, a.wall); assertEquals(1.0, a.u, 1e-9)
        val o = Geo.opening(a, b, "door", rect, 2.5)!!
        assertEquals(0.9, o.width, 1e-9); assertEquals(2.0, o.height, 1e-9)
        assertNull(Geo.rayToY(eye, doubleArrayOf(0.0, 1.0, 0.0), 0.0))
    }
    /** Mêmes valeurs que test/ceiling.test.js. */
    @Test fun pentes() {
        fun hit(x: Double, y: Double, z: Double) = Geo.rayToWall(eye, aim(x, y, z), rect)!!
        val a = Geo.addSlope(rect, 1.02, emptyList(), hit(2.0, 1.0, 0.0), hit(4.0, 2.5, 1.5))!!
        assertEquals(2.5, a.first, 1e-9); assertEquals(1.0, a.second[0].low, 1e-9); assertEquals(1.5, a.second[0].run, 1e-9)
        val b = Geo.addSlope(rect, a.first, a.second, hit(2.0, 1.0, 3.0), hit(0.0, 2.5, 1.5))!!
        assertEquals(1.75, Geo.ceilingAt(rect, b.first, b.second, P2(2.0, 2.25)), 1e-9); assertEquals(1.0, Geo.ceilingAt(rect, b.first, b.second, P2(1.0, 0.0)), 1e-9)
        val c = Geo.addSlope(rect, 2.0, listOf(Slope(0, 1.0, 1.0)), hit(2.0, 1.0, 3.0), hit(0.0, 2.5, 1.5))!!
        assertEquals(1.0, (c.first - 1) / c.second[0].run, 1e-9)
        assertNull(Geo.addSlope(rect, 2.5, emptyList(), hit(2.0, 1.0, 0.0), hit(3.0, 2.0, 0.0)))
    }
    @Test fun reperage() {
        val t = Placement(1.2, -3.0, 2.1); val f = Geo.align(rect[0], rect[1], t.apply(rect[0]), t.apply(rect[1]))
        assertTrue(f.apply(rect[2]).dist(t.apply(rect[2])) < 1e-9)
        assertTrue(t.inverse().apply(t.apply(rect[2])).dist(rect[2]) < 1e-9)
        val (_, q) = Placement(rot = Math.PI / 2).pose(doubleArrayOf(0.0, 0.0, 0.0), doubleArrayOf(0.0, 0.0, 0.0, 1.0))
        assertEquals(sqrt(0.5), q[1], 1e-9); assertEquals(sqrt(0.5), q[3], 1e-9)
    }
    /** Dérive après une perte de position : les coins visés, corrigés, retrouvent leur place, comme le reste de la pièce. */
    @Test fun recalage() {
        val drift = Placement(0.35, -0.2, 0.12); val seen = rect.map(drift::apply)
        val c = Geo.correction(seen.subList(0, 2), rect.subList(0, 2))!!
        for (i in rect.indices) assertTrue(c.apply(seen[i]).dist(rect[i]) < 1e-9)
        val one = Geo.correction(listOf(P2(1.0, 1.0)), listOf(P2(1.3, 0.8)))!!; assertTrue(one.apply(P2(1.0, 1.0)).dist(P2(1.3, 0.8)) < 1e-9)
        assertNull(Geo.correction(listOf(seen[0], seen[2]), rect.subList(0, 2)))
    }
    @Test fun guidage() {
        assertEquals(1, Geo.stations(rect).size)
        val l = listOf(P2(0.0, 0.0), P2(8.0, 0.0), P2(8.0, 2.5), P2(2.5, 2.5), P2(2.5, 8.0), P2(0.0, 8.0))
        val s = Geo.stations(l); assertTrue(s.size >= 2); assertTrue(s.all { Geo.inside(it, l) })
        assertTrue(Geo.targets(38.0, 65.0, 10.0).size in 20..45)
        for (v in listOf(50.0, 65.0, 75.0)) assertTrue(Geo.targets(40.0, v, 0.0).all { Math.toDegrees(kotlin.math.asin(it[1])) - v / 2 < 26 }) // du mur reste visible sous le plafond
        assertFalse(Geo.isSimple(listOf(rect[0], rect[2], rect[1], rect[3])))
        assertTrue(Geo.signedArea(Geo.canonical(rect.reversed())) > 0)
    }
    @Test fun versions() {
        assertTrue(Updater.newer("v0.2.0", "0.1.0")); assertTrue(Updater.newer("v0.10.0", "0.9.3")); assertTrue(Updater.newer("v1.0", "0.9.9"))
        assertFalse(Updater.newer("v0.1.0", "0.1.0")); assertFalse(Updater.newer("v0.1", "0.1.0")); assertFalse(Updater.newer("v0.1.9", "0.2.0"))
    }
    @Test fun adresseServeur() {
        assertEquals("http://192.168.1.10:8080", Net.checkServer("http://192.168.1.10:8080/"))
        assertEquals("https://visite.exemple.fr", Net.checkServer(" https://visite.exemple.fr"))
        for (bad in listOf("http://exemple.fr", "http://192.168.1.10.exemple.fr", "https://a@b.fr", "ftp://10.0.0.1", "192.168.1.10", "http://11.0.0.1", "")) assertThrows(bad, IllegalArgumentException::class.java) { Net.checkServer(bad) }
    }
}
