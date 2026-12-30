package fr.housemodeler.app

import android.Manifest
import android.content.Intent
import android.graphics.Bitmap
import android.util.Base64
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
            assertEquals("\"0,0\"", eval(s, "window.__viewer.groups.map(g=>g.userData.missing).join()"))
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
    /** Nécessite ARCore : dans l'émulateur, la caméra filme une scène virtuelle parcourue automatiquement. */
    @Test fun realiteAugmentee() {
        val c = ApplicationProvider.getApplicationContext<android.content.Context>()
        var a = ArCoreApk.getInstance().checkAvailability(c); repeat(25) { if (a.isTransient) { Thread.sleep(200); a = ArCoreApk.getInstance().checkAvailability(c) } }
        assumeTrue("ARCore absent : $a", a == ArCoreApk.Availability.SUPPORTED_INSTALLED)
        val i = Intent(c, ArCaptureActivity::class.java).putExtra("args", JSONObject().put("pid", Store.newId()).toString())
        ActivityScenario.launch<ArCaptureActivity>(i).use { s ->
            val track = InstrumentationRegistry.getArguments().getString("suivi") == "1"
            var seen = false; var step = "FLOOR"; var images = 0; val end = System.currentTimeMillis() + if (track) 100_000 else 25_000
            while (System.currentTimeMillis() < end && step == "FLOOR") { Thread.sleep(1000); assertNotEquals("L’écran AR s’est fermé", androidx.lifecycle.Lifecycle.State.DESTROYED, s.state); s.onActivity { seen = it.trackingSeen; step = it.stepName; images = it.images } }
            shot("4-ar-$step"); println("AR : images=$images suivi=$seen étape=$step")
            assertTrue("Aucune image de la caméra AR", images > 10)
            if (track) { assertTrue("Suivi AR jamais actif ($images images)", seen); assertEquals("CORNERS", step) }
        }
    }
}
