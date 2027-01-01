package fr.housemodeler.app

import android.Manifest
import android.app.AlertDialog
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.ImageFormat
import android.graphics.Rect
import android.graphics.YuvImage
import android.graphics.drawable.GradientDrawable
import android.media.Image
import android.opengl.GLES20
import android.opengl.GLSurfaceView
import android.opengl.Matrix
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.text.InputType
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.ar.core.*
import com.google.ar.core.exceptions.CameraNotAvailableException
import com.google.ar.core.exceptions.NotYetAvailableException
import org.json.JSONArray
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.EnumSet
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import javax.microedition.khronos.egl.EGLConfig
import javax.microedition.khronos.opengles.GL10
import kotlin.math.*

/**
 * Relevé d'une pièce en réalité augmentée. ARCore combine caméra, gyroscope, accéléromètre et, s'il existe,
 * capteur de profondeur (ToF) pour suivre la position du téléphone à l'échelle réelle.
 * Tout l'état du relevé est modifié sur le fil OpenGL ; les boutons y déposent leurs actions.
 */
class ArCaptureActivity : ComponentActivity(), GLSurfaceView.Renderer {
    companion object { const val FALLBACK = 2; private const val TAG = "ArCapture"; private const val FREE_TIP = "Tournez autour des meubles et des recoins. Pour le plafond, gardez un mur ou une poutre dans l’image. Chaque nouvelle vue est photographiée toute seule." }
    private enum class Step { FLOOR, CORNERS, HEIGHT, OPENINGS, OPENING, ALIGN, PHOTOS, CHECK, REALIGN }
    private class View3(val json: JSONObject, val p: DoubleArray, val q: DoubleArray)
    private class UserError(m: String) : Exception(m)

    private lateinit var gl: GLSurfaceView; private lateinit var hud: OverlayView
    private lateinit var title: TextView; private lateinit var help: TextView; private lateinit var buttons: LinearLayout
    private lateinit var store: Store; private lateinit var pid: String
    private var known: List<P2>? = null; private var knownId: String? = null; private var replace = false
    private val io = Executors.newSingleThreadExecutor()
    private val background = CameraBackground()
    @Volatile private var session: Session? = null; private var installAsked = false; private var failed = false
    private var viewW = 0; private var viewH = 0; private var geometryChanged = true; private var depthOn = false

    // --- État du relevé (fil OpenGL) ---
    @Volatile var trackingSeen = false; private set
    @Volatile var stepName = "FLOOR"; private set
    val photoCount get() = photos.size
    fun finishRoom(name: String) = gl.queueEvent { finishNow(name) }
    private var finished = false
    /** Un second appui pendant l’enregistrement est sans effet. */
    private fun finishNow(name: String) { if (finished) return; finished = true; commit(name); close() }
    private var step = Step.FLOOR; private var origin: Anchor? = null; private var floorSince = 0L
    private var corners = mutableListOf<P2>(); private var height = 2.5; private var ceiling = false
    private var openings = mutableListOf<Opening>(); private var kind = "door"; private var first: WallHit? = null
    private var slopes = listOf<Slope>(); private var undo = mutableListOf<Triple<List<Opening>, List<Slope>, Double>>()
    // Perte de position : ARCore peut revenir décalé. `fix` ramène ses positions dans le repère des relevés déjà faits.
    private var fix: Pose = Pose.IDENTITY; private var lostSince = 0L; private var lostShown = false; private var lostWhy = ""; private var resume = Step.CORNERS; private var alignY = mutableListOf<Double>(); private var aimY = 0.0
    private var restarted = false; private var rescue = false
    private var free = false; private var draft = emptyList<DoubleArray>(); private var pin: DoubleArray? = null
    private var align = mutableListOf<P2>(); private var alignFrom = 0; private var toRoom: Placement? = null
    private var photos = mutableListOf<View3>(); private var depths = mutableListOf<View3>()
    private var stations = listOf<P2>(); private var station = 0; private var targets = mutableListOf<DoubleArray>(); private var targetCount = 0; private var targetsAt: DoubleArray? = null
    private var hold = 0f; private var shootNow = false; private var lastPose: Pose? = null; private var lastTime = 0L; private var turnSpeed = 9.0; private var moveSpeed = 9.0; private var lastDepth: Pose? = null
    private var eye = DoubleArray(3); private var dir = doubleArrayOf(0.0, 0.0, -1.0); private var aim: P2? = null; private var snapped = false; private var tip = ""
    private val captureId = Store.newId(); private val setId = Store.newId(); private val done = JSONArray()

    private val askCamera = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> if (!ok) fallback("L’accès à la caméra a été refusé. Autorisez-le dans les réglages Android.") }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        store = Store(this)
        val args = JSONObject(intent.getStringExtra("args") ?: "{}")
        pid = Store.check(args.getString("pid")); replace = args.optBoolean("replace")
        args.optJSONObject("room")?.let { r ->
            knownId = r.getString("id"); height = r.getDouble("height")
            r.optJSONArray("slopes")?.let { l -> slopes = (0 until l.length()).map { val o = l.getJSONObject(it); Slope(o.getInt("wall"), o.getDouble("low"), o.getDouble("run")) } }
            val f = r.getJSONArray("floor"); known = (0 until f.length()).map { P2(f.getJSONArray(it).getDouble(0), f.getJSONArray(it).getDouble(1)) }
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        buildUi()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) { override fun handleOnBackPressed() = quit() })
        gl.queueEvent { go(Step.FLOOR) }
    }

    // --- Interface ---
    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()
    private fun round(color: Int) = GradientDrawable().apply { setColor(color); cornerRadius = dp(12).toFloat() }
    private fun buildUi() {
        gl = GLSurfaceView(this).apply { preserveEGLContextOnPause = true; setEGLContextClientVersion(2); setEGLConfigChooser(8, 8, 8, 8, 16, 0); setRenderer(this@ArCaptureActivity); renderMode = GLSurfaceView.RENDERMODE_CONTINUOUSLY }
        hud = OverlayView(this)
        title = TextView(this).apply { setTextColor(Color.WHITE); textSize = 18f; setTypeface(typeface, android.graphics.Typeface.BOLD) }
        help = TextView(this).apply { setTextColor(Color.WHITE); textSize = 16f; accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE }
        val guide = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; background = round(0xE00B1A2B.toInt()); setPadding(dp(14), dp(10), dp(14), dp(10)); addView(title); addView(help) }
        buttons = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER }
        val ui = FrameLayout(this).apply {
            addView(guide, FrameLayout.LayoutParams(-1, -2, Gravity.TOP).apply { setMargins(dp(12), dp(12), dp(12), 0) })
            addView(buttons, FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM).apply { setMargins(dp(8), 0, dp(8), dp(12)) })
        }
        val root = FrameLayout(this).apply { addView(gl); addView(hud); addView(ui) }
        ViewCompat.setOnApplyWindowInsetsListener(ui) { v, i -> val b = i.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()); v.setPadding(b.left, b.top, b.right, b.bottom); i }
        setContentView(root)
    }
    private fun toast(t: String) = runOnUiThread { Toast.makeText(this, t, Toast.LENGTH_LONG).show() }
    private fun buzz(ms: Long) { (getSystemService(VIBRATOR_SERVICE) as? Vibrator)?.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE)) }
    /** Boutons par rangées de deux ; le premier texte précédé de « * » est mis en avant. */
    private fun show(t: String, h: String, vararg actions: Pair<String, () -> Unit>?) = runOnUiThread {
        title.text = t; help.text = h; buttons.removeAllViews()
        actions.filterNotNull().chunked(2).forEach { pair ->
            val row = LinearLayout(this).apply { gravity = Gravity.CENTER }
            for ((label, action) in pair) {
                val main = label.startsWith("*")
                row.addView(Button(this).apply {
                    text = label.removePrefix("*"); isAllCaps = false; textSize = 16f; background = round(if (main) 0xFFC2500B.toInt() else Color.WHITE); setTextColor(if (main) Color.WHITE else 0xFF16324F.toInt())
                    setPadding(dp(16), dp(10), dp(16), dp(10)); minHeight = dp(50)
                    setOnClickListener { gl.queueEvent { try { action() } catch (e: UserError) { toast(e.message!!) } } }
                }, LinearLayout.LayoutParams(-2, -2).apply { setMargins(dp(5), dp(5), dp(5), dp(5)) })
            }
            buttons.addView(row)
        }
    }
    private fun setTip(t: String) { if (t != tip) { tip = t; runOnUiThread { help.text = t } } }
    private fun quit() {
        AlertDialog.Builder(this).setTitle("Quitter la capture ?").setMessage(if (done.length() > 0) "Les pièces terminées sont conservées. Celle en cours sera perdue." else "Les éléments relevés seront perdus.")
            .setNegativeButton("Continuer la capture", null).setPositiveButton("Quitter") { _, _ -> finish() }.show()
    }
    private fun fallback(message: String) {
        if (failed) return
        failed = true
        setResult(FALLBACK, Intent().putExtra("message", message).putExtra("room", knownId ?: "")); finish()
    }

    // --- Session ARCore ---
    override fun onResume() {
        super.onResume()
        if (failed) return
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) { if (!installAsked) askCamera.launch(Manifest.permission.CAMERA); return }
        try {
            if (session == null) {
                if (ArCoreApk.getInstance().requestInstall(this, !installAsked) == ArCoreApk.InstallStatus.INSTALL_REQUESTED) { installAsked = true; return }
                session = Session(this).also(::configure)
            }
            session!!.resume(); gl.onResume()
        } catch (e: CameraNotAvailableException) { session = null; fallback("La caméra est utilisée par une autre application.") } catch (e: Exception) { Log.w(TAG, "AR indisponible", e); fallback("Réalité augmentée indisponible : passage au mode capteurs.") }
    }
    private fun configure(s: Session) {
        // Capteur de profondeur (ToF) s'il existe, puis la meilleure définition d'image jusqu'à 1920×1440.
        val filter = CameraConfigFilter(s).setFacingDirection(CameraConfig.FacingDirection.BACK).setDepthSensorUsage(EnumSet.of(CameraConfig.DepthSensorUsage.REQUIRE_AND_USE, CameraConfig.DepthSensorUsage.DO_NOT_USE))
        val small = JSONObject(intent.getStringExtra("args") ?: "{}").optBoolean("small") // tests sur émulateur lent
        s.getSupportedCameraConfigs(filter).maxByOrNull { c ->
            val area = c.imageSize.width * c.imageSize.height
            (if (c.depthSensorUsage == CameraConfig.DepthSensorUsage.REQUIRE_AND_USE) 1e8 else 0.0) + (if (area > 1920 * 1440) 0.0 else if (small) -area.toDouble() else area.toDouble()) - c.fpsRange.upper
        }?.let { s.cameraConfig = it }
        depthOn = s.isDepthModeSupported(Config.DepthMode.AUTOMATIC)
        s.configure(Config(s).apply {
            planeFindingMode = Config.PlaneFindingMode.HORIZONTAL_AND_VERTICAL; focusMode = Config.FocusMode.AUTO; updateMode = Config.UpdateMode.LATEST_CAMERA_IMAGE
            lightEstimationMode = Config.LightEstimationMode.DISABLED; depthMode = if (depthOn) Config.DepthMode.AUTOMATIC else Config.DepthMode.DISABLED
        })
    }
    override fun onPause() { super.onPause(); if (session != null) { gl.onPause(); session?.pause() } }
    override fun onDestroy() { io.shutdown(); session?.close(); session = null; super.onDestroy() }

    override fun onSurfaceCreated(g: GL10?, c: EGLConfig?) { background.create() }
    override fun onSurfaceChanged(g: GL10?, w: Int, h: Int) { GLES20.glViewport(0, 0, w, h); viewW = w; viewH = h; geometryChanged = true }
    override fun onDrawFrame(g: GL10?) {
        GLES20.glClear(GLES20.GL_COLOR_BUFFER_BIT or GLES20.GL_DEPTH_BUFFER_BIT)
        val s = session ?: return
        if (finished) return
        try {
            if (geometryChanged) { s.setDisplayGeometry(@Suppress("DEPRECATION") windowManager.defaultDisplay.rotation, viewW, viewH); geometryChanged = false }
            s.setCameraTextureName(background.texture)
            val f = s.update(); background.draw(f); process(s, f)
        } catch (e: CameraNotAvailableException) { Log.w(TAG, e) } catch (e: Exception) { Log.e(TAG, "Image ignorée", e) }
    }

    // --- Relevé ---
    private fun process(s: Session, f: Frame) {
        val cam = f.camera; val clock = System.currentTimeMillis()
        if (cam.trackingState != TrackingState.TRACKING || (origin != null && origin!!.trackingState != TrackingState.TRACKING)) {
            hold = 0f; lastPose = null; shootNow = false
            if (lostSince == 0L) { lostSince = clock; lostWhy = "" }
            val advice = when (cam.trackingFailureReason) {
                TrackingFailureReason.INSUFFICIENT_LIGHT -> { lostWhy = "manque de lumière"; "Il fait trop sombre : allumez la lumière." }
                TrackingFailureReason.EXCESSIVE_MOTION -> { lostWhy = "mouvement trop rapide"; "Bougez plus lentement." }
                TrackingFailureReason.INSUFFICIENT_FEATURES -> { lostWhy = "surface trop unie"; "Visez une zone avec du relief ou des motifs." }
                else -> "Déplacez doucement le téléphone de gauche à droite."
            }
            if (origin == null) return setTip(advice)
            // Les marquages sont masqués : figés à l'écran, ils donneraient l'impression d'un blocage.
            if (clock - lostSince > 300) {
                hud.scene = Scene(FloatArray(16))
                if (!lostShown) { lostShown = true; buzz(80); runOnUiThread { title.text = "Position perdue" } }
                if (clock - lostSince > 5000 && !rescue) {
                    rescue = true; tip = ""
                    show("Position perdue", "Baissez le téléphone et visez une zone déjà vue, avec des meubles. Si rien ne revient, repartez d’ici : la pièce et les photos sont gardées.", "Quitter" to { runOnUiThread { quit() } }, "*Repartir d’ici" to { runOnUiThread { restart() } })
                } else if (!rescue) setTip(advice)
            }
            // Repère abandonné par ARCore : un nouveau est posé au même endroit, à recaler.
            if (cam.trackingState == TrackingState.TRACKING && origin!!.trackingState == TrackingState.STOPPED) { val p = origin!!.pose; origin!!.detach(); origin = s.createAnchor(p); lostSince = min(lostSince, clock - 1000) }
            return
        }
        trackingSeen = true; rescue = false
        val pose = cam.pose; val now = f.timestamp
        val jump = lastPose?.let { distance(it, pose) > 0.35 && now - lastTime < 200_000_000L } ?: false; val stall = lastPose != null && now - lastTime > 1_500_000_000L
        if (lostSince != 0L || jump || stall) {
            val away = if (lostSince != 0L) clock - lostSince else 1000L; lostSince = 0L; lastPose = null; turnSpeed = 9.0; moveSpeed = 9.0
            if (away > 500) recovered() else if (lostShown) go(step)
            lostShown = false
        }
        lastPose?.let { l ->
            val dt = (now - lastTime) / 1e9; if (dt <= 0) return
            turnSpeed = turnSpeed * 0.7 + angle(l, pose) / dt * 0.3; moveSpeed = moveSpeed * 0.7 + distance(l, pose) / dt * 0.3
            step(s, f, dt.coerceAtMost(0.1).toFloat())
        }
        lastPose = pose; lastTime = now
    }
    private fun angle(a: Pose, b: Pose): Double { val p = a.rotationQuaternion; val q = b.rotationQuaternion; return 2 * acos(abs((0..3).sumOf { (p[it] * q[it]).toDouble() }).coerceAtMost(1.0)) }
    private fun distance(a: Pose, b: Pose) = sqrt((0..2).sumOf { (a.translation[it] - b.translation[it]).toDouble().pow(2) })
    private fun local(p: Pose): Pose = fix.compose(origin!!.pose.inverse()).compose(p)
    /** Coins connus de la pièce, dans le repère de la session. */
    private fun shape(): List<P2> = if (known == null) corners.toList() else toRoom?.let { t -> known!!.map(t.inverse()::apply) } ?: emptyList()
    private fun recovered() {
        align.clear(); alignY.clear()
        if (step == Step.FLOOR || step == Step.ALIGN || step == Step.REALIGN) return go(step)
        if (shape().isEmpty()) { if (done.length() > 0) toast("Position perdue un instant : vérifiez la place de cette pièce sur le plan à la fin."); return go(step) }
        if (step != Step.CHECK) resume = step
        buzz(80); go(Step.CHECK)
    }
    /** ARCore ne se retrouve pas : nouvelle session, puis recalage sur deux coins. Les relevés sont conservés. */
    private fun restart() {
        gl.onPause() // le fil OpenGL est arrêté : l'état du relevé peut être modifié ici
        try {
            session?.pause(); session?.close(); session = null
            if (step !in listOf(Step.CHECK, Step.REALIGN, Step.FLOOR)) resume = step
            origin = null; fix = Pose.IDENTITY; floorSince = 0L; lostSince = 0L; lostShown = false; rescue = false; lastPose = null; lastDepth = null; shootNow = false; hold = 0f; aim = null
            align.clear(); alignY.clear(); alignFrom = 0; turnSpeed = 9.0; moveSpeed = 9.0
            // Un seul coin ne donne pas l'orientation : le tour recommence. Dans une pièce déjà connue, le repérage suffit.
            restarted = shape().size > 1
            if (!restarted) { corners.clear(); toRoom = null }
            session = Session(this).also(::configure); geometryChanged = true; hud.scene = Scene(FloatArray(16))
            session!!.resume()
        } catch (e: Exception) { Log.w(TAG, "Redémarrage du suivi", e); return fallback("Le suivi n’a pas pu redémarrer.") }
        gl.onResume(); gl.queueEvent { go(Step.FLOOR) }
    }
    private fun startRealign() { if (step != Step.CHECK) resume = step; align.clear(); alignY.clear(); alignFrom = 0; go(Step.REALIGN) }
    /** Les deux coins à viser pour recaler (un seul si un seul est marqué). */
    private fun realignOn(): List<P2> { val k = shape(); if (k.size == 1) return k; val n = if (known != null || resume !in listOf(Step.CORNERS, Step.HEIGHT)) k.size else k.size - 1; val i = alignFrom % n; return listOf(k[i], k[(i + 1) % k.size]) }
    private fun d3(v: FloatArray) = DoubleArray(v.size) { v[it].toDouble() }

    private fun floorPlane(s: Session, camY: Float) = s.getAllTrackables(Plane::class.java).filter { it.trackingState == TrackingState.TRACKING && it.subsumedBy == null && it.type == Plane.Type.HORIZONTAL_UPWARD_FACING && it.extentX * it.extentZ > 0.4f && it.centerPose.ty() < camY - 0.7f }.minByOrNull { it.centerPose.ty() }

    private fun step(s: Session, f: Frame, dt: Float) {
        val cam = f.camera; val now = System.currentTimeMillis()
        if (step == Step.FLOOR || (step == Step.CORNERS && corners.isEmpty() && done.length() == 0)) {
            val plane = floorPlane(s, cam.pose.ty())
            if (plane != null && (origin == null || abs(origin!!.pose.ty() - plane.centerPose.ty()) > 0.01f)) {
                if (floorSince == 0L) floorSince = now
                if (step == Step.CORNERS || now - floorSince > 800) { origin?.detach(); fix = Pose.IDENTITY; origin = s.createAnchor(Pose.makeTranslation(plane.centerPose.tx(), plane.centerPose.ty(), plane.centerPose.tz())); if (!restarted) depths.clear(); if (step == Step.FLOOR) { buzz(40); go(if (restarted) Step.REALIGN else if (known != null) Step.ALIGN else Step.CORNERS) } }
            } else if (step == Step.FLOOR) setTip("Visez le sol et déplacez doucement le téléphone.")
        }
        if (origin == null) return
        val view = local(cam.displayOrientedPose); eye = d3(view.translation); dir = d3(view.rotateVector(floatArrayOf(0f, 0f, -1f)))
        val me = P2(eye[0], eye[2])
        aim = null; snapped = false; var label: String? = null
        if (step == Step.CORNERS || step == Step.ALIGN) {
            aim = Geo.rayToY(eye, dir, if (ceiling && step == Step.CORNERS) height else 0.0)?.takeIf { it.dist(me) < 12 }
            aim?.let { a -> wallCorner(s, a)?.let { aim = it; snapped = true } }
            aim?.let { a -> label = if (step == Step.CORNERS && corners.isNotEmpty()) "mur %.2f m".format(corners.last().dist(a)) else "à %.2f m".format(me.dist(a)) }
        } else if (step == Step.REALIGN) {
            // Le sol détecté sous le viseur corrige aussi un décalage en hauteur.
            val hit = f.hitTest(viewW / 2f, viewH / 2f).firstOrNull { h -> val p = h.trackable; p is Plane && p.type == Plane.Type.HORIZONTAL_UPWARD_FACING && p.isPoseInPolygon(h.hitPose) && abs(local(h.hitPose).ty()) < 0.5f }?.let { local(it.hitPose) }
            aimY = hit?.ty()?.toDouble() ?: 0.0
            aim = (if (hit != null) P2(hit.tx().toDouble(), hit.tz().toDouble()) else Geo.rayToY(eye, dir, 0.0))?.takeIf { it.dist(me) < 12 }
            label = aim?.let { a -> if (align.isEmpty()) "à %.2f m".format(me.dist(a)) else "mur %.2f m".format(align[0].dist(a)) }
        } else if (step == Step.HEIGHT) Geo.rayHeightAt(eye, dir, corners[0])?.takeIf { it > 0 }?.let { label = "hauteur %.2f m".format(it) }
        draft = emptyList(); pin = null
        if (step == Step.OPENING) label = preview()
        if (step == Step.PHOTOS) { if (free) freeShots(f, dt) else guide(f, me, dt) }
        if (shootNow && shoot(f)) shootNow = false
        if (depthOn && step != Step.FLOOR && step != Step.CHECK && step != Step.REALIGN && depths.size < 800 && turnSpeed < 1.2 && (lastDepth == null || angle(lastDepth!!, cam.pose) > 0.21 || distance(lastDepth!!, cam.pose) > 0.2)) keepDepth(f)

        val m = FloatArray(16); val v = FloatArray(16); val p = FloatArray(16); val pv = FloatArray(16); val mvp = FloatArray(16)
        origin!!.pose.compose(fix.inverse()).toMatrix(m, 0); cam.getViewMatrix(v, 0); cam.getProjectionMatrix(p, 0, 0.05f, 60f); Matrix.multiplyMM(pv, 0, p, 0, v, 0); Matrix.multiplyMM(mvp, 0, pv, 0, m, 0)
        val inSession = shape(); val shown = if (step == Step.CHECK || step == Step.REALIGN) resume else step
        val closed = shown !in listOf(Step.CORNERS, Step.HEIGHT); val at = targetsAt
        val pts = if (at != null && step == Step.PHOTOS && !free) visible().map { t -> DoubleArray(3) { eye[it] + t[it] * 2 } } else emptyList()
        hud.scene = if (step == Step.ALIGN) Scene(FloatArray(16), known!!, true, blink = known!![(alignFrom + align.size) % known!!.size], label = label, look = null)
        else if (step == Step.REALIGN) Scene(FloatArray(16), inSession, closed, blink = realignOn().let { it[min(align.size, it.lastIndex)] }, label = label)
        else Scene(mvp, inSession, closed, height, corners.size > 1 || closed, aim, if (ceiling) height else 0.0, snapped, label, pts, nearest()?.let { t -> DoubleArray(3) { eye[it] + t[it] * 2 } }, hold / 0.45f, if (step == Step.PHOTOS && !free) stations else emptyList(), if (targetsAt == null) station else -1, me, P2(dir[0], dir[2]), null, openings.toList(), slopes, draft, pin)
    }

    /** Si deux murs détectés se croisent près du point visé, leur intersection est plus précise, même cachée par un meuble. */
    private fun wallCorner(s: Session, a: P2): P2? {
        val walls = s.getAllTrackables(Plane::class.java).filter { it.trackingState == TrackingState.TRACKING && it.subsumedBy == null && it.type == Plane.Type.VERTICAL && it.extentX * it.extentZ > 0.5f }.map { val p = local(it.centerPose); val n = p.yAxis; doubleArrayOf(n[0].toDouble(), n[2].toDouble(), (n[0] * p.tx() + n[2] * p.tz()).toDouble()) }
        var best: P2? = null
        for (i in walls.indices) for (j in i + 1 until walls.size) {
            val (a1, b1, c1) = walls[i]; val (a2, b2, c2) = walls[j]; val det = a1 * b2 - a2 * b1
            if (abs(det) < 0.5) continue
            val p = P2((c1 * b2 - c2 * b1) / det, (a1 * c2 - a2 * c1) / det)
            if (p.dist(a) < 0.15 && p.dist(a) < (best?.dist(a) ?: 1.0)) best = p
        }
        return best
    }

    private fun go(next: Step) {
        step = next; stepName = next.name; hold = 0f; tip = ""
        when (next) {
            Step.FLOOR -> show("Repérage du sol", "Visez le sol et déplacez doucement le téléphone.", "Quitter" to { runOnUiThread { quit() } })
            Step.CORNERS -> { val n = corners.size
                show(if (n == 0) "Premier coin" else "Coin ${n + 1}", if (n >= 3) "Continuez le tour. Au dernier coin, touchez « Terminer le tour »." else if (ceiling) "Visez l’angle des murs au plafond, puis marquez." else "Visez l’angle des murs au ras du sol, puis marquez.",
                    (if (n > 0) "Annuler le coin" to { corners.removeAt(corners.lastIndex); go(Step.CORNERS) } else "Quitter" to { runOnUiThread { quit() } }), "*Marquer" to ::mark,
                    if (n > 0) (if (ceiling) "Viser au sol" else "Viser au plafond") to { ceiling = !ceiling; go(Step.CORNERS) } else null, if (n >= 3) "Terminer le tour" to ::closeLoop else null, if (n >= 2) "Recaler" to ::startRealign else null) }
            Step.HEIGHT -> show("Hauteur du plafond", "Levez le téléphone vers l’angle du plafond, juste au-dessus de ce coin.", "Garder %.2f m".format(height) to { go(Step.CORNERS) }, "*Marquer" to ::mark)
            Step.OPENINGS -> { val n = openings.size; val k = slopes.size
                show("Portes, fenêtres, toit", if (n + k == 0) "Facultatif : choisissez un élément à relever, ou passez aux photos." else "Relevé : $n ouverture${if (n > 1) "s" else ""}, $k pente${if (k > 1) "s" else ""}. Ajoutez-en ou passez aux photos.",
                    "Porte" to { open("door") }, "Fenêtre" to { open("window") }, "Passage" to { open("passage") }, "Toit en pente" to { open("slope") },
                    if (undo.isEmpty()) "Revoir les coins" to { go(Step.CORNERS) } else "Annuler le dernier" to { val u = undo.removeAt(undo.lastIndex); openings = u.first.toMutableList(); slopes = u.second; height = u.third; go(Step.OPENINGS) },
                    "Recaler" to ::startRealign, "*Passer aux photos" to ::startPhotos) }
            Step.OPENING -> { val slope = kind == "slope"
                show(if (slope) (if (first == null) "Pied de la pente" else "Haut de la pente") else if (first == null) "Premier angle" else "Angle opposé",
                    if (slope) (if (first == null) "Visez la ligne où le toit rejoint le mur bas." else "Sur un mur voisin, visez l’endroit où la pente s’arrête (plafond ou faîtage).") else if (first == null) "Visez un angle du bas de l’ouverture." else "Premier angle marqué en vert. Étirez le rectangle jusqu’à l’angle opposé, en haut.",
                    if (first == null) "Annuler" to { go(Step.OPENINGS) } else "Refaire le 1er point" to { first = null; go(Step.OPENING) }, "*Marquer" to ::mark) }
            Step.ALIGN -> show(if (align.isEmpty()) "Repérage dans la pièce" else "Second coin", "Visez au sol le coin clignotant sur le plan, puis marquez.", "Autre coin" to { alignFrom = (alignFrom + 1) % known!!.size; align.clear(); go(Step.ALIGN) }, "*Marquer" to ::mark)
            Step.CHECK -> show("Position retrouvée", (if (lostWhy.isEmpty()) "Le suivi s’est interrompu" else "Le suivi s’est interrompu ($lostWhy)") + ". Les lignes suivent-elles encore les murs ?",
                "Non, recaler" to ::startRealign, "*Oui, continuer" to { go(resume) })
            Step.REALIGN -> show(if (align.isEmpty()) "Recalage" else "Recalage : second coin", "Visez au sol le coin clignotant sur le plan, puis marquez.",
                if (restarted) "Quitter" to { runOnUiThread { quit() } } else "Annuler" to { align.clear(); alignY.clear(); go(resume) }, if (shape().size > 2) "Autre coin" to { alignFrom++; align.clear(); alignY.clear(); go(Step.REALIGN) } else null, "*Marquer" to ::mark)
            Step.PHOTOS -> show(if (free) "Photos libres" else "Photos guidées", if (free) FREE_TIP else if (targetsAt == null) "Allez vers le cercle bleu, ou commencez où vous êtes." else "Amenez le viseur sur les points orange, vous pouvez bouger.",
                if (known == null) "Retour" to { go(Step.OPENINGS) } else null, if (!free && targetsAt == null) "*Commencer ici" to ::beginHere else "Photo ici" to { shootNow = true },
                (if (free) "Photos guidées" else "Photos libres") to { free = !free; go(Step.PHOTOS) }, if (!free && stations.size > 1) "Endroit suivant" to { nextStation(); go(Step.PHOTOS) } else null, "Recaler" to ::startRealign, (if (!free && targetsAt == null) "Terminer" else "*Terminer") to ::end)
        }
    }
    private fun open(k: String) { kind = k; first = null; go(Step.OPENING) }
    private fun mark() {
        if (lostSince != 0L) throw UserError("Position perdue : attendez qu’elle revienne avant de marquer.")
        when (step) {
            Step.REALIGN -> {
                align += aim ?: throw UserError("Visez l’angle au sol"); alignY += aimY; val real = realignOn()
                if (align.size < real.size) { buzz(30); return go(Step.REALIGN) }
                val c = Geo.correction(align, real); val y = alignY.average(); val got = align[0].dist(align.last()); align.clear(); alignY.clear()
                if (c == null) { go(Step.REALIGN); throw UserError("Recalage incohérent : %.2f m au lieu de %.2f m. Vérifiez le coin clignotant, puis recommencez.".format(got, real[0].dist(real[1]))) }
                fix = Pose(floatArrayOf(c.x.toFloat(), -y.toFloat(), c.z.toFloat()), floatArrayOf(0f, sin(c.rot / 2).toFloat(), 0f, cos(c.rot / 2).toFloat())).compose(fix)
                lastDepth = null; restarted = false; buzz(60); toast("Recalé."); go(resume)
            }
            Step.HEIGHT -> {
                val y = Geo.rayHeightAt(eye, dir, corners[0]); if (y == null || y !in 1.6..8.0) throw UserError("Hauteur incohérente : visez l’angle du plafond au-dessus du coin marqué.")
                height = y; toast("Hauteur : %.2f m".format(y)); go(Step.CORNERS)
            }
            Step.OPENING -> {
                val w = Geo.rayToWall(eye, dir, corners) ?: throw UserError("Visez un mur"); val a = first; val before = Triple(openings.toList(), slopes, height)
                if (a == null) { first = w; buzz(30); go(Step.OPENING) }
                else if (kind == "slope") {
                    val s = Geo.addSlope(corners, height, slopes, a, w) ?: throw UserError("Visez le haut de la pente sur un autre mur que celui du pied")
                    undo += before; first = null; height = s.first; slopes = s.second; buzz(40); toast("Pente ajoutée, hauteur maximale %.2f m".format(height)); go(Step.OPENINGS)
                } else {
                    if (a.wall != w.wall) throw UserError("Restez sur le même mur que le premier angle")
                    val top = min(Geo.ceilingAt(corners, height, slopes, Geo.along(corners, a.wall, a.u)), Geo.ceilingAt(corners, height, slopes, Geo.along(corners, w.wall, w.u)))
                    val o = Geo.opening(a, w, kind, corners, top) ?: throw UserError("Ouverture trop petite : éloignez les deux angles")
                    undo += before; first = null; openings += o; buzz(40); go(Step.OPENINGS)
                }
            }
            Step.ALIGN -> {
                align += aim ?: throw UserError("Visez l’angle au sol")
                if (align.size == 2) {
                    val k = known!!; val a = k[alignFrom % k.size]; val b = k[(alignFrom + 1) % k.size]; val got = align[0].dist(align[1]); val want = a.dist(b); val t = Geo.align(align[0], align[1], a, b); align.clear()
                    if (abs(got - want) > max(0.15, want * 0.1)) { go(Step.ALIGN); throw UserError("Repérage incohérent : %.2f m au lieu de %.2f m. Recommencez.".format(got, want)) }
                    toRoom = t; buzz(40); startPhotos()
                } else go(Step.ALIGN)
            }
            Step.CORNERS -> {
                val p = aim ?: throw UserError("Visez plus bas, vers l’angle au sol")
                if (corners.isNotEmpty() && p.dist(corners.last()) < 0.08) throw UserError("Ce coin est déjà marqué")
                if (corners.size > 2 && p.dist(corners[0]) < 0.2) return closeLoop()
                corners += p; buzz(30); go(if (corners.size == 1 && !ceiling) Step.HEIGHT else Step.CORNERS)
            }
            else -> {}
        }
    }
    /** Tracé en direct de l'ouverture ou de la pente, du premier point marqué jusqu'au point visé. */
    private fun preview(): String? {
        val a = first; val w = Geo.rayToWall(eye, dir, corners); fun at(wall: Int, u: Double, y: Double) = Geo.along(corners, wall, u).let { doubleArrayOf(it.x, y, it.z) }
        if (a == null) return w?.let { "à %.2f m du sol".format(it.v) }
        pin = at(a.wall, a.u, a.v)
        if (kind == "slope") {
            if (w == null || w.wall == a.wall) return "visez un autre mur"
            val n = corners.size; draft = listOf(at(a.wall, 0.0, a.v), at(a.wall, corners[a.wall].dist(corners[(a.wall + 1) % n]), a.v))
            return "haut à %.2f m".format(w.v)
        }
        if (w == null || w.wall != a.wall) return "restez sur le même mur"
        draft = listOf(at(a.wall, a.u, a.v), at(a.wall, w.u, a.v), at(a.wall, w.u, w.v), at(a.wall, a.u, w.v), at(a.wall, a.u, a.v))
        return "%.2f × %.2f m".format(abs(w.u - a.u), abs(w.v - a.v))
    }
    private fun closeLoop() {
        if (!Geo.isSimple(corners)) throw UserError("Les murs se croisent : annulez le dernier coin et reprenez dans l’ordre.")
        corners = Geo.canonical(corners).toMutableList(); ceiling = false; openings = mutableListOf(); slopes = emptyList(); undo = mutableListOf()
        toast("Surface : %.1f m²".format(Geo.signedArea(corners))); go(Step.OPENINGS)
    }

    // --- Photos guidées ---
    private fun startPhotos() {
        val floor = if (known == null) corners else known!!.map(toRoom!!.inverse()::apply)
        stations = Geo.stations(floor).sortedBy { it.dist(P2(eye[0], eye[2])) }; station = 0; targetsAt = null; targets.clear(); free = false; go(Step.PHOTOS)
    }
    /** Photographie toute vue nouvelle dès que le téléphone est stable : autour des meubles, sous les poutres… */
    private fun freeShots(f: Frame, dt: Float) {
        val p = local(f.camera.pose); val seen = photos.any { v -> val q = Pose(FloatArray(3) { v.p[it].toFloat() }, FloatArray(4) { v.q[it].toFloat() }); distance(q, p) < 0.45 && angle(q, p) < 0.44 }
        val steady = turnSpeed < 0.3 && moveSpeed < 0.25; hold = if (!seen && steady && photos.size < 400) hold + dt * 0.75f else 0f
        setTip(if (seen) "Vue déjà prise : déplacez-vous ou visez ailleurs. ${photos.size} photos." else if (!steady) "Nouvelle vue : arrêtez-vous un instant. ${photos.size} photos." else FREE_TIP)
        if (hold > 0.45f && shoot(f)) hold = 0f
    }
    /** L'endroit conseillé est inaccessible : la série de photos commence là où se trouve le téléphone. */
    private fun beginHere() {
        if (lostSince != 0L || eye[1] < 0.3) throw UserError("Position perdue : attendez qu’elle revienne.")
        stations = stations.toMutableList().also { if (it.isEmpty()) it += P2(eye[0], eye[2]) else it[station] = P2(eye[0], eye[2]) }
    }
    private fun nextStation() { station = (station + 1) % stations.size; targets.clear(); targetsAt = null; targetCount = 0 }
    /** Les vues hautes viennent en dernier, quand la pièce est déjà bien connue d'ARCore. */
    private fun visible() = targets.filter { it[1] < 0.3 }.ifEmpty { targets }
    private fun nearest() = if (step == Step.PHOTOS && !free) visible().minByOrNull { angleTo(it) } else null
    private fun angleTo(t: DoubleArray) = acos((0..2).sumOf { t[it] * dir[it] }.coerceIn(-1.0, 1.0))
    private fun guide(f: Frame, me: P2, dt: Float) {
        if (targetsAt == null) {
            if (stations.isEmpty()) return
            val far = me.dist(stations[station]); setTip("Allez vers le cercle bleu au sol (%.1f m), endroit %d sur %d. Inaccessible ? Touchez « Commencer ici ».".format(far, station + 1, stations.size))
            if (far > 0.6) return
            // Téléphone vertical : la largeur de la photo correspond à la hauteur du capteur.
            val k = f.camera.imageIntrinsics; val (w, h) = k.imageDimensions; val (fx, fy) = k.focalLength
            targets = Geo.targets(Math.toDegrees(2 * atan(h / 2.0 / fy)), Math.toDegrees(2 * atan(w / 2.0 / fx)), Math.toDegrees(atan2(-dir[0], -dir[2]))).toMutableList()
            targetCount = targets.size; targetsAt = eye.copyOf(); buzz(40); go(Step.PHOTOS); return
        }
        val t = nearest() ?: return; val steady = turnSpeed < 0.25 && moveSpeed < 0.25; val on = angleTo(t) < Math.toRadians(6.0)
        setTip(if (on && !steady) "Ne bougez plus…" else if (t[1] > 0.3) "Vues hautes : montez lentement, en gardant le haut du mur dans l’image. ${targetCount - targets.size}/$targetCount photos." else "Amenez le viseur sur un point orange, vous pouvez bouger. ${targetCount - targets.size}/$targetCount photos.")
        hold = if (on && steady) hold + dt else 0f
        if (hold > 0.45f && shoot(f)) {
            hold = 0f; targets.remove(t)
            if (targets.isEmpty()) if (station < stations.size - 1) { toast("Bien ! Allez à l’endroit suivant."); nextStation(); go(Step.PHOTOS) } else { free = true; go(Step.PHOTOS); toast("Tour terminé. Tournez maintenant autour des meubles, ou touchez « Terminer ».") }
        }
    }

    private fun entry(id: String, w: Int, h: Int, k: CameraIntrinsics, sx: Double, sy: Double, pose: Pose): View3 {
        val l = local(pose); val (fx, fy) = k.focalLength; val (cx, cy) = k.principalPoint
        return View3(JSONObject().put("id", id).put("w", w).put("h", h).put("fx", fx * sx).put("fy", fy * sy).put("cx", cx * sx).put("cy", cy * sy), d3(l.translation), d3(l.rotationQuaternion))
    }
    /** Enregistre l'image courante avec sa position exacte. Renvoie faux si l'image n'est pas encore disponible. */
    private fun shoot(f: Frame): Boolean {
        val img = try { f.acquireCameraImage() } catch (e: NotYetAvailableException) { return false }
        img.use {
            val w = it.width; val h = it.height; val data = nv21(it); val id = Store.newId()
            photos += entry(id, w, h, f.camera.imageIntrinsics, 1.0, 1.0, f.camera.pose)
            io.execute { runCatching { store.write(store.file(pid, id)) { o -> YuvImage(data, ImageFormat.NV21, w, h, null).compressToJpeg(Rect(0, 0, w, h), 90, o) } }.onFailure { e -> Log.e(TAG, "Photo", e); toast("Espace de stockage insuffisant ?") } }
        }
        buzz(60); runOnUiThread { hud.alpha = 0.2f; hud.animate().alpha(1f).setDuration(200).start() }
        return true
    }
    private fun nv21(img: Image): ByteArray {
        val w = img.width; val h = img.height; val out = ByteArray(w * h * 3 / 2); val (y, u, v) = img.planes
        val yb = y.buffer.duplicate(); for (r in 0 until h) { yb.position(r * y.rowStride); yb.get(out, r * w, w) }
        // Lecture ligne par ligne : octet par octet, elle bloquerait l'affichage et le suivi à chaque photo.
        var o = w * h; val ub = u.buffer.duplicate(); val vb = v.buffer.duplicate(); val nu = (w / 2 - 1) * u.pixelStride + 1; val nv = (w / 2 - 1) * v.pixelStride + 1; val ur = ByteArray(nu); val vr = ByteArray(nv)
        for (r in 0 until h / 2) {
            ub.position(r * u.rowStride); ub.get(ur, 0, nu); vb.position(r * v.rowStride); vb.get(vr, 0, nv)
            for (c in 0 until w / 2) { out[o++] = vr[c * v.pixelStride]; out[o++] = ur[c * u.pixelStride] }
        }
        return out
    }
    private fun keepDepth(f: Frame) {
        val img = try { f.acquireDepthImage16Bits() } catch (e: NotYetAvailableException) { return }
        img.use {
            val step = max(1, ceil(it.width / 160.0).toInt()); val w = it.width / step; val h = it.height / step; val pl = it.planes[0]; val src = pl.buffer.order(ByteOrder.LITTLE_ENDIAN); val out = ByteBuffer.allocate(w * h * 2).order(ByteOrder.LITTLE_ENDIAN); var valid = 0
            for (r in 0 until h) for (c in 0 until w) { val v = src.getShort(r * step * pl.rowStride + c * step * pl.pixelStride); if (v.toInt() != 0) valid++; out.putShort(v) }
            if (valid < w * h / 4) return
            // La carte couvre le champ de la texture affichée, qui peut différer de celui de la photo.
            val k = f.camera.textureIntrinsics; val (tw, th) = k.imageDimensions; val id = Store.newId()
            depths += entry(id, w, h, k, w.toDouble() / tw, h.toDouble() / th, f.camera.pose); lastDepth = f.camera.pose
            io.execute { runCatching { store.write(store.file(pid, id)) { o -> o.write(out.array()) } } }
        }
    }

    // --- Fin de pièce ---
    private fun end() {
        if (finished) return
        if (photos.isEmpty()) throw UserError("Prenez au moins une photo, ou quittez")
        runOnUiThread {
            if (known != null) return@runOnUiThread finishRoom("")
            val name = EditText(this).apply { hint = "Salon, cuisine…"; inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES }
            val box = FrameLayout(this).apply { setPadding(dp(22), dp(8), dp(22), 0); addView(name) }
            AlertDialog.Builder(this).setTitle("Nom de la pièce").setView(box)
                .setPositiveButton("Terminer") { _, _ -> finishRoom(name.text.toString()) }
                .setNeutralButton("Pièce suivante") { _, _ -> val n = name.text.toString(); gl.queueEvent { if (!finished) { commit(n); nextRoom() } } }
                .setNegativeButton("Continuer", null).show()
        }
    }
    private fun views(l: List<View3>, t: Placement?) = JSONArray().apply { for (v in l) { val (p, q) = t?.pose(v.p, v.q) ?: (v.p to v.q); put(JSONObject(v.json.toString()).put("p", JSONArray(p)).put("q", JSONArray(q))) } }
    private fun commit(name: String) {
        val r = JSONObject().put("photos", views(photos, toRoom)).put("depths", views(depths, toRoom))
        if (known != null) { val t = toRoom!!; r.put("roomId", knownId).put("floor", JSONArray()).put("openings", JSONArray()).put("sessionToRoom", JSONObject().put("x", t.x).put("z", t.z).put("rot", t.rot)) }
        else r.put("name", name).put("height", height).put("floor", JSONArray(corners.map { JSONArray(listOf(it.x, it.z)) })).put("openings", JSONArray(openings.map { JSONObject().put("wall", it.wall).put("kind", it.kind).put("offset", it.offset).put("width", it.width).put("bottom", it.bottom).put("height", it.height) })).put("slopes", JSONArray(slopes.map { JSONObject().put("wall", it.wall).put("low", it.low).put("run", it.run) }))
        done.put(r)
        // Écrit dès chaque pièce : une fermeture inattendue ne perd pas les pièces terminées.
        val json = JSONObject(JSONObject().put("method", "arcore").put("setId", setId).put("at", System.currentTimeMillis()).put("replace", replace).put("rooms", done).toString())
        io.execute { runCatching { store.putCapture(pid, captureId, json) }.onFailure { Log.e(TAG, "Capture", it); toast("Enregistrement impossible") } }
    }
    /** La position de référence est conservée : la pièce suivante se place toute seule à côté de la première. */
    private fun nextRoom() {
        corners = mutableListOf(); openings = mutableListOf(); slopes = emptyList(); undo = mutableListOf(); free = false; photos = mutableListOf(); depths = mutableListOf(); targets = mutableListOf(); stations = emptyList(); targetsAt = null; lastDepth = null; ceiling = false
        toast("Passez dans la pièce suivante en gardant le téléphone levé."); go(Step.CORNERS)
    }
    private fun close() { io.shutdown(); io.awaitTermination(20, TimeUnit.SECONDS); runOnUiThread { setResult(RESULT_OK); finish() } }
}
