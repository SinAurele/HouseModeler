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
    companion object { const val FALLBACK = 2; private const val TAG = "ArCapture" }
    private enum class Step { FLOOR, CORNERS, HEIGHT, OPENINGS, OPENING, ALIGN, PHOTOS }
    private class View3(val json: JSONObject, val p: DoubleArray, val q: DoubleArray)
    private class UserError(m: String) : Exception(m)

    private lateinit var gl: GLSurfaceView; private lateinit var hud: OverlayView
    private lateinit var title: TextView; private lateinit var help: TextView; private lateinit var buttons: LinearLayout
    private lateinit var store: Store; private lateinit var pid: String
    private var known: List<P2>? = null; private var knownId: String? = null; private var replace = false
    private val io = Executors.newSingleThreadExecutor()
    private val background = CameraBackground()
    private var session: Session? = null; private var installAsked = false; private var failed = false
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
        val cam = f.camera
        if (cam.trackingState != TrackingState.TRACKING) {
            hold = 0f; lastPose = null
            setTip(when (cam.trackingFailureReason) {
                TrackingFailureReason.INSUFFICIENT_LIGHT -> "Il fait trop sombre : allumez la lumière."
                TrackingFailureReason.EXCESSIVE_MOTION -> "Bougez plus lentement."
                TrackingFailureReason.INSUFFICIENT_FEATURES -> "Visez une zone avec du relief ou des motifs."
                else -> "Déplacez doucement le téléphone de gauche à droite."
            })
            return
        }
        trackingSeen = true
        val pose = cam.pose; val now = f.timestamp
        lastPose?.let { l ->
            val dt = (now - lastTime) / 1e9; if (dt <= 0) return
            turnSpeed = turnSpeed * 0.7 + angle(l, pose) / dt * 0.3; moveSpeed = moveSpeed * 0.7 + distance(l, pose) / dt * 0.3
            step(s, f, dt.coerceAtMost(0.1).toFloat())
        }
        lastPose = pose; lastTime = now
    }
    private fun angle(a: Pose, b: Pose): Double { val p = a.rotationQuaternion; val q = b.rotationQuaternion; return 2 * acos(abs((0..3).sumOf { (p[it] * q[it]).toDouble() }).coerceAtMost(1.0)) }
    private fun distance(a: Pose, b: Pose) = sqrt((0..2).sumOf { (a.translation[it] - b.translation[it]).toDouble().pow(2) })
    private fun local(p: Pose): Pose = origin!!.pose.inverse().compose(p)
    private fun d3(v: FloatArray) = DoubleArray(v.size) { v[it].toDouble() }

    private fun floorPlane(s: Session, camY: Float) = s.getAllTrackables(Plane::class.java).filter { it.trackingState == TrackingState.TRACKING && it.subsumedBy == null && it.type == Plane.Type.HORIZONTAL_UPWARD_FACING && it.extentX * it.extentZ > 0.4f && it.centerPose.ty() < camY - 0.7f }.minByOrNull { it.centerPose.ty() }

    private fun step(s: Session, f: Frame, dt: Float) {
        val cam = f.camera; val now = System.currentTimeMillis()
        if (step == Step.FLOOR || (step == Step.CORNERS && corners.isEmpty() && done.length() == 0)) {
            val plane = floorPlane(s, cam.pose.ty())
            if (plane != null && (origin == null || abs(origin!!.pose.ty() - plane.centerPose.ty()) > 0.01f)) {
                if (floorSince == 0L) floorSince = now
                if (step == Step.CORNERS || now - floorSince > 800) { origin?.detach(); origin = s.createAnchor(Pose.makeTranslation(plane.centerPose.tx(), plane.centerPose.ty(), plane.centerPose.tz())); depths.clear(); if (step == Step.FLOOR) { buzz(40); go(if (known != null) Step.ALIGN else Step.CORNERS) } }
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
        } else if (step == Step.HEIGHT) Geo.rayHeightAt(eye, dir, corners[0])?.takeIf { it > 0 }?.let { label = "hauteur %.2f m".format(it) }
        if (step == Step.PHOTOS) guide(f, me, dt)
        if (shootNow && shoot(f)) shootNow = false
        if (depthOn && step != Step.FLOOR && depths.size < 400 && turnSpeed < 1.2 && (lastDepth == null || angle(lastDepth!!, cam.pose) > 0.21 || distance(lastDepth!!, cam.pose) > 0.2)) keepDepth(f)

        val m = FloatArray(16); val v = FloatArray(16); val p = FloatArray(16); val pv = FloatArray(16); val mvp = FloatArray(16)
        origin!!.pose.toMatrix(m, 0); cam.getViewMatrix(v, 0); cam.getProjectionMatrix(p, 0, 0.05f, 60f); Matrix.multiplyMM(pv, 0, p, 0, v, 0); Matrix.multiplyMM(mvp, 0, pv, 0, m, 0)
        val aligned = known == null || toRoom != null; val inSession = if (known == null) corners.toList() else if (aligned) known!!.map(toRoom!!.inverse()::apply) else emptyList()
        val closed = step !in listOf(Step.CORNERS, Step.HEIGHT); val at = targetsAt
        val pts = if (at != null && step == Step.PHOTOS) targets.map { t -> DoubleArray(3) { eye[it] + t[it] * 2 } } else emptyList()
        hud.scene = if (step == Step.ALIGN) Scene(FloatArray(16), known!!, true, blink = known!![(alignFrom + align.size) % known!!.size], label = label, look = null)
        else Scene(mvp, inSession, closed, height, corners.size > 1 || closed, aim, if (ceiling) height else 0.0, snapped, label, pts, nearest()?.let { t -> DoubleArray(3) { eye[it] + t[it] * 2 } }, hold / 0.45f, if (step == Step.PHOTOS) stations else emptyList(), if (targetsAt == null) station else -1, me, P2(dir[0], dir[2]), null, openings.toList())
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
                    if (n > 0) (if (ceiling) "Viser au sol" else "Viser au plafond") to { ceiling = !ceiling; go(Step.CORNERS) } else null, if (n >= 3) "Terminer le tour" to ::closeLoop else null) }
            Step.HEIGHT -> show("Hauteur du plafond", "Levez le téléphone vers l’angle du plafond, juste au-dessus de ce coin.", "Garder %.2f m".format(height) to { go(Step.CORNERS) }, "*Marquer" to ::mark)
            Step.OPENINGS -> show("Portes et fenêtres", "Facultatif : choisissez un type, puis visez deux angles opposés.", "Porte" to { open("door") }, "Fenêtre" to { open("window") }, "Passage" to { open("passage") }, (if (openings.isEmpty()) "*Passer" else "*Continuer") to ::startPhotos)
            Step.OPENING -> show(if (first == null) "Premier angle" else "Angle opposé", if (first == null) "Visez un angle du bas de l’ouverture." else "Visez l’angle opposé, en haut.", "Annuler" to { go(Step.OPENINGS) }, "*Marquer" to ::mark)
            Step.ALIGN -> show(if (align.isEmpty()) "Repérage dans la pièce" else "Second coin", "Visez au sol le coin clignotant sur le plan, puis marquez.", "Autre coin" to { alignFrom = (alignFrom + 1) % known!!.size; align.clear(); go(Step.ALIGN) }, "*Marquer" to ::mark)
            Step.PHOTOS -> show("Photos", "Amenez le viseur sur les points orange. La photo part toute seule.", "Photo ici" to { shootNow = true }, if (stations.size > 1) "Endroit suivant" to { nextStation() } else null, "*Terminer" to ::end)
        }
    }
    private fun open(k: String) { kind = k; first = null; go(Step.OPENING) }
    private fun mark() {
        when (step) {
            Step.HEIGHT -> {
                val y = Geo.rayHeightAt(eye, dir, corners[0]); if (y == null || y !in 1.6..8.0) throw UserError("Hauteur incohérente : visez l’angle du plafond au-dessus du coin marqué.")
                height = y; toast("Hauteur : %.2f m".format(y)); go(Step.CORNERS)
            }
            Step.OPENING -> {
                val w = Geo.rayToWall(eye, dir, corners) ?: throw UserError("Visez un mur"); val a = first
                if (a == null) { first = w; go(Step.OPENING) } else { first = null; val o = Geo.opening(a, w, kind, corners, height); if (o == null) { go(Step.OPENING); throw UserError("Les deux angles doivent être sur le même mur") }; openings += o; go(Step.OPENINGS) }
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
    private fun closeLoop() {
        if (!Geo.isSimple(corners)) throw UserError("Les murs se croisent : annulez le dernier coin et reprenez dans l’ordre.")
        corners = Geo.canonical(corners).toMutableList(); ceiling = false
        toast("Surface : %.1f m²".format(Geo.signedArea(corners))); go(Step.OPENINGS)
    }

    // --- Photos guidées ---
    private fun startPhotos() {
        val floor = if (known == null) corners else known!!.map(toRoom!!.inverse()::apply)
        stations = Geo.stations(floor).sortedBy { it.dist(P2(eye[0], eye[2])) }; station = 0; targetsAt = null; targets.clear(); go(Step.PHOTOS)
    }
    private fun nextStation() { station = (station + 1) % stations.size; targets.clear(); targetsAt = null; targetCount = 0 }
    private fun nearest() = if (step == Step.PHOTOS) targets.minByOrNull { angleTo(it) } else null
    private fun angleTo(t: DoubleArray) = acos((0..2).sumOf { t[it] * dir[it] }.coerceIn(-1.0, 1.0))
    private fun guide(f: Frame, me: P2, dt: Float) {
        if (targetsAt == null) {
            if (stations.isEmpty()) return
            val far = me.dist(stations[station]); setTip("Placez-vous sur le cercle bleu au sol (%.1f m). Endroit %d sur %d.".format(far, station + 1, stations.size))
            if (far > 0.45) return
            // Téléphone vertical : la largeur de la photo correspond à la hauteur du capteur.
            val k = f.camera.imageIntrinsics; val (w, h) = k.imageDimensions; val (fx, fy) = k.focalLength
            targets = Geo.targets(Math.toDegrees(2 * atan(h / 2.0 / fy)), Math.toDegrees(2 * atan(w / 2.0 / fx)), Math.toDegrees(atan2(-dir[0], -dir[2]))).toMutableList()
            targetCount = targets.size; targetsAt = eye.copyOf(); buzz(40); return
        }
        val t = nearest() ?: return; val steady = turnSpeed < 0.25 && moveSpeed < 0.25; val on = angleTo(t) < Math.toRadians(6.0)
        setTip(if (on && !steady) "Ne bougez plus…" else "Amenez le viseur sur un point orange. ${targetCount - targets.size}/$targetCount photos.")
        hold = if (on && steady) hold + dt else 0f
        if (hold > 0.45f && shoot(f)) {
            hold = 0f; targets.remove(t)
            if (targets.isEmpty()) if (station < stations.size - 1) { toast("Bien ! Allez à l’endroit suivant."); nextStation() } else { setTip("C’est complet. Touchez « Terminer »."); toast("Toutes les photos sont prises.") }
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
        var o = w * h; val ub = u.buffer; val vb = v.buffer
        for (r in 0 until h / 2) for (c in 0 until w / 2) { out[o++] = vb.get(r * v.rowStride + c * v.pixelStride); out[o++] = ub.get(r * u.rowStride + c * u.pixelStride) }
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
        else r.put("name", name).put("height", height).put("floor", JSONArray(corners.map { JSONArray(listOf(it.x, it.z)) })).put("openings", JSONArray(openings.map { JSONObject().put("wall", it.wall).put("kind", it.kind).put("offset", it.offset).put("width", it.width).put("bottom", it.bottom).put("height", it.height) }))
        done.put(r)
        // Écrit dès chaque pièce : une fermeture inattendue ne perd pas les pièces terminées.
        val json = JSONObject(JSONObject().put("method", "arcore").put("setId", setId).put("at", System.currentTimeMillis()).put("replace", replace).put("rooms", done).toString())
        io.execute { runCatching { store.putCapture(pid, captureId, json) }.onFailure { Log.e(TAG, "Capture", it); toast("Enregistrement impossible") } }
    }
    /** La position de référence est conservée : la pièce suivante se place toute seule à côté de la première. */
    private fun nextRoom() {
        corners = mutableListOf(); openings = mutableListOf(); photos = mutableListOf(); depths = mutableListOf(); targets = mutableListOf(); stations = emptyList(); targetsAt = null; lastDepth = null; ceiling = false
        toast("Passez dans la pièce suivante en gardant le téléphone levé."); go(Step.CORNERS)
    }
    private fun close() { io.shutdown(); io.awaitTermination(20, TimeUnit.SECONDS); runOnUiThread { setResult(RESULT_OK); finish() } }
}
