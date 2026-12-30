package fr.housemodeler.app

import android.Manifest
import android.content.Intent
import android.graphics.Bitmap
import android.util.Base64
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.google.ar.core.ArCoreApk
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.math.abs

@RunWith(AndroidJUnit4::class)
class AppTest {
    private val inst = InstrumentationRegistry.getInstrumentation()
    @Before fun permission() { inst.uiAutomation.grantRuntimePermission(inst.targetContext.packageName, Manifest.permission.CAMERA) }

    private fun shot(name: String) { inst.uiAutomation.takeScreenshot()?.let { b -> val o = ByteArrayOutputStream(); b.compress(Bitmap.CompressFormat.PNG, 90, o); java.io.File(inst.targetContext.getExternalFilesDir(null), "$name.png").writeBytes(o.toByteArray()) } }
    private fun eval(s: ActivityScenario<MainActivity>, js: String): String {
        var out = ""; val l = CountDownLatch(1); s.onActivity { it.web.evaluateJavascript(js) { r -> out = r; l.countDown() } }; l.await(20, TimeUnit.SECONDS); return out
    }
    private fun waitFor(s: ActivityScenario<MainActivity>, js: String, seconds: Int) { val end = System.currentTimeMillis() + seconds * 1000L; while (eval(s, js) != "true") { if (System.currentTimeMillis() > end) { shot("echec"); fail("Délai dépassé : $js — page : " + eval(s, "document.body.innerText.slice(0,400)")) }; Thread.sleep(400) } }
    private fun tap(text: String) = "(()=>{const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim().startsWith('$text'));if(b)b.click();return !!b})()"

    /** Parcours complet hors ligne : démo créée dans le téléphone, plan, puis maquette 3D. */
    @Test fun demoHorsLigne() {
        ActivityScenario.launch(MainActivity::class.java).use { s ->
            waitFor(s, "document.body.innerText.includes('Mes projets')", 60); shot("1-accueil")
            waitFor(s, tap("Créer un projet de démonstration"), 10)
            waitFor(s, "!!document.querySelector('.plan')", 200); shot("2-plan")
            assertEquals("true", eval(s, "document.querySelector('.plan').textContent.includes('Salon')"))
            waitFor(s, tap("Visiter en 3D"), 10)
            waitFor(s, "!!document.querySelector('.full[data-ready]')", 240); Thread.sleep(1500); shot("3-maquette")
            assertEquals("\"0,0,0\"", eval(s, "window.__viewer.groups.map(g=>g.userData.missing).join()"))
        }
    }
    @Test fun stockageEtCapture() {
        val c = inst.targetContext; val st = Store(c); val pid = Store.newId(); val fid = Store.newId()
        st.save(pid, JSONObject().put("name", "x").put("updatedAt", 1).put("rooms", org.json.JSONArray()).toString())
        st.putFile(pid, fid, Base64.decode("AAEC", Base64.DEFAULT)); assertEquals(3, st.file(pid, fid).length())
        st.putCapture(pid, fid, JSONObject().put("a", 1)); assertEquals(1, st.captures(pid).length()); st.doneCapture(pid, fid); assertEquals(0, st.captures(pid).length())
        assertThrows(IllegalArgumentException::class.java) { st.file(pid, "../../x") }
        val used = Store.newId(); st.putFile(pid, used, ByteArray(1)); st.putCapture(pid, Store.newId(), JSONObject().put("id", used))
        st.prune(System.currentTimeMillis() + 2 * 86_400_000L); assertFalse(st.file(pid, fid).exists()); assertTrue(st.file(pid, used).exists())
        st.remove(pid); assertThrows(IllegalArgumentException::class.java) { st.get(pid) }
    }
    // --- Réalité augmentée ---
    private var last = DoubleArray(5)
    /** Déplace le téléphone virtuel (mètres, degrés) ; exécuté par android/drive.py. */
    private fun drive(x: Double, y: Double, z: Double, yaw: Double, pitch: Double) {
        val g = doubleArrayOf(x, y, z, yaw, pitch); val t = maxOf(0.5, (0..2).maxOf { abs(g[it] - last[it]) } / 0.25, maxOf(abs(yaw - last[3]), abs(pitch - last[4])) / 25); last = g
        android.util.Log.i("DRIVE", "GO $x $y $z $yaw $pitch $t"); Thread.sleep((t * 1000).toLong() + 1500)
    }
    private fun press(s: ActivityScenario<ArCaptureActivity>, label: String) {
        var found = false
        s.onActivity { a -> fun walk(v: View) { if (v is Button && v.text.toString().startsWith(label)) { found = true; v.performClick() } else if (v is ViewGroup) (0 until v.childCount).forEach { walk(v.getChildAt(it)) } }; walk(a.window.decorView) }
        if (!found) { shot("ar-echec"); fail("Bouton absent : $label") }
        Thread.sleep(900)
    }
    private fun step(s: ActivityScenario<ArCaptureActivity>): String { var r = ""; s.onActivity { r = it.stepName }; return r }

    /**
     * Relevé complet avec le vrai ARCore. La caméra de l'émulateur filme une pièce virtuelle et le téléphone est déplacé de
     * distances connues : à orientation constante, les coins marqués doivent être espacés d'autant (1,5 m puis 1 m).
     */
    @Test fun realiteAugmentee() {
        val c = ApplicationProvider.getApplicationContext<android.content.Context>()
        var a = ArCoreApk.getInstance().checkAvailability(c); repeat(25) { if (a.isTransient) { Thread.sleep(200); a = ArCoreApk.getInstance().checkAvailability(c) } }
        assumeTrue("ARCore absent : $a", a == ArCoreApk.Availability.SUPPORTED_INSTALLED)
        val pid = Store.newId(); val st = Store(c)
        ActivityScenario.launch<ArCaptureActivity>(Intent(c, ArCaptureActivity::class.java).putExtra("args", JSONObject().put("pid", pid).put("small", true).toString())).use { s ->
            Thread.sleep(3000)
            var tracking = false
            for (k in 0 until 8) { if (tracking) break; drive(0.3, 0.05, 0.0, 6.0, -12.0); drive(-0.3, -0.05, 0.1, -6.0, -20.0); s.onActivity { tracking = it.trackingSeen } }
            shot("ar-0-suivi"); assertTrue("Suivi AR jamais actif", tracking)
            for (k in 0 until 8) { if (step(s) != "FLOOR" && k > 1) break; drive(0.4, 0.0, 0.0, 0.0, -35.0); drive(-0.4, 0.0, 0.2, 0.0, -50.0) }
            shot("ar-1-sol"); assertEquals("Sol non détecté", "CORNERS", step(s))
            val p = -65.0
            drive(-0.75, 0.0, 0.5, 0.0, p); press(s, "Marquer"); assertEquals("HEIGHT", step(s)); press(s, "Garder")
            drive(0.75, 0.0, 0.5, 0.0, p); press(s, "Marquer"); shot("ar-2-coins")
            drive(0.75, 0.0, -0.5, 0.0, p); press(s, "Marquer")
            drive(-0.75, 0.0, -0.5, 0.0, p); press(s, "Marquer"); press(s, "Terminer le tour")
            assertEquals("OPENINGS", step(s)); press(s, "Passer aux photos"); assertEquals("PHOTOS", step(s))
            drive(0.0, 0.0, -0.5, 0.0, p); drive(0.0, 0.0, -0.5, 0.0, 0.0); shot("ar-3-photos") // la première photo part seule
            for (yaw in listOf(27.0, 54.0, 81.0, 108.0, 81.0, 40.0, 0.0, -27.0, -54.0, -81.0)) drive(0.0, 0.0, -0.5, yaw, 0.0)
            var auto = 0; s.onActivity { auto = it.photoCount }; println("AR : photos automatiques = $auto")
            for ((yaw, pitch) in listOf(-60.0 to -40.0, -20.0 to -40.0, 20.0 to -40.0, 60.0 to -40.0, 0.0 to 35.0)) { drive(0.0, 0.0, -0.5, yaw, pitch); press(s, "Photo ici") }
            press(s, "Terminer"); shot("ar-4-nom")
            s.onActivity { it.finishRoom("Pièce virtuelle") }
            val end = System.currentTimeMillis() + 30_000; while (st.captures(pid).length() == 0 && System.currentTimeMillis() < end) Thread.sleep(300)
            val caps = st.captures(pid); assertEquals(1, caps.length())
            java.io.File(c.filesDir, "projects/$pid").copyRecursively(java.io.File(c.getExternalFilesDir(null), "capture"), true)
            val r = caps.getJSONObject(0).getJSONObject("capture").getJSONArray("rooms").getJSONObject(0); val f = r.getJSONArray("floor")
            val q = (0 until 4).map { P2(f.getJSONArray(it).getDouble(0), f.getJSONArray(it).getDouble(1)) }; val d = (0 until 4).map { q[it].dist(q[(it + 1) % 4]) }
            val photos = r.getJSONArray("photos"); println("AR : côtés=${d.map { "%.3f".format(it) }} photos=${photos.length()} profondeurs=${r.getJSONArray("depths").length()} caméra à ${"%.2f".format(photos.getJSONObject(0).getJSONArray("p").getDouble(1))} m du sol")
            for (i in 0 until photos.length()) assertTrue(st.file(pid, photos.getJSONObject(i).getString("id")).length() > 10_000)
            assertTrue("Déclenchement automatique : $auto", auto >= 3)
            val long = (0 until 4).filter { d[it] > 1.25 }.map { d[it] }; val short = d - long.toSet()
            assertEquals(2, long.size); long.forEach { assertEquals(1.5, it, 0.12) }; short.forEach { assertEquals(1.0, it, 0.1) }
        }
    }
}
