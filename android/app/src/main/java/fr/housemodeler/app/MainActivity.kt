package fr.housemodeler.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageInstaller
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewClientCompat
import com.google.ar.core.ArCoreApk
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors

/**
 * Coque de l'application : l'interface (la même que le site) est embarquée dans l'APK et affichée hors ligne.
 * La page ne peut charger que les fichiers de l'APK et ceux des projets ; tout accès réseau passe par Net.
 */
class MainActivity : ComponentActivity() {
    private val host = WebViewAssetLoader.DEFAULT_DOMAIN
    lateinit var web: WebView
        private set
    private lateinit var store: Store
    private lateinit var net: Net
    private val worker = Executors.newFixedThreadPool(4)
    private var webCamera: PermissionRequest? = null
    private var export: ((Uri) -> Unit)? = null
    /** Réponse d'Android à une demande de mise à jour. Récepteur interne : aucune autre application ne peut l'appeler. */
    private val updates = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) {
            when (val status = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
                PackageInstaller.STATUS_PENDING_USER_ACTION -> @Suppress("DEPRECATION") i.getParcelableExtra<Intent>(Intent.EXTRA_INTENT)?.let { startActivity(it) }
                PackageInstaller.STATUS_SUCCESS, PackageInstaller.STATUS_FAILURE_ABORTED -> {}
                else -> toast("Mise à jour refusée par Android ($status). ${i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE).orEmpty()}")
            }
        }
    }

    private val askCamera = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> webCamera?.let { if (ok) it.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) else it.deny() }; webCamera = null }
    private val saveAs = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val job = export; export = null
        val uri = r.data?.data
        if (r.resultCode == Activity.RESULT_OK && uri != null && job != null) worker.execute { runCatching { job(uri) }.onFailure { toast("Export impossible : ${it.message}") }.onSuccess { toast("Fichier enregistré") } }
    }
    private val ar = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        if (r.resultCode == ArCaptureActivity.FALLBACK) js("window.onNativeArFailed", r.data?.getStringExtra("message") ?: "La réalité augmentée est indisponible", r.data?.getStringExtra("room") ?: "")
        else js("window.onNativeResume")
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        store = Store(this); net = Net(this, store)
        worker.execute { store.prune() }
        ContextCompat.registerReceiver(this, updates, IntentFilter(Updater.ACTION), ContextCompat.RECEIVER_NOT_EXPORTED)
        ArCoreApk.getInstance().checkAvailability(this) // lance la vérification en arrière-plan
        val csp = mapOf("Content-Security-Policy" to "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' blob:; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'", "X-Content-Type-Options" to "nosniff")
        val loader = WebViewAssetLoader.Builder().setDomain(host)
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .addPathHandler("/files/") { path ->
                val f = path.split("/").takeIf { it.size == 2 }?.let { runCatching { store.file(it[0], it[1]) }.getOrNull() }
                if (f != null && f.exists()) WebResourceResponse("application/octet-stream", null, f.inputStream()) else WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), "".byteInputStream())
            }.build()
        web = WebView(this).apply {
            setBackgroundColor(0xFFF4F6F8.toInt())
            settings.apply { javaScriptEnabled = true; domStorageEnabled = true; allowFileAccess = false; allowContentAccess = false; mediaPlaybackRequiresUserGesture = false; setGeolocationEnabled(false) }
            webViewClient = object : WebViewClientCompat() {
                override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest): WebResourceResponse {
                    val res = loader.shouldInterceptRequest(r.url) ?: WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", emptyMap(), "".byteInputStream())
                    res.responseHeaders = (res.responseHeaders ?: emptyMap()) + csp
                    return res
                }
                override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest) = r.url.host != host
            }
            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(r: PermissionRequest) {
                    if (r.origin.host != host || PermissionRequest.RESOURCE_VIDEO_CAPTURE !in r.resources) return r.deny()
                    if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) r.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE))
                    else { webCamera = r; askCamera.launch(Manifest.permission.CAMERA) }
                }
            }
            addJavascriptInterface(Bridge(), "HMNative")
        }
        val frame = FrameLayout(this).apply { setBackgroundColor(0xFF16324F.toInt()); addView(web) }
        ViewCompat.setOnApplyWindowInsetsListener(frame) { v, i ->
            val b = i.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime())
            v.setPadding(b.left, b.top, b.right, b.bottom); WindowInsetsCompat.CONSUMED
        }
        setContentView(frame)
        web.loadUrl("https://$host/assets/web/index.html" + (state?.getString("hash") ?: ""))
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() { web.evaluateJavascript("!!(window.onNativeBack && window.onNativeBack())") { if (it != "true") moveTaskToBack(true) } }
        })
    }
    override fun onSaveInstanceState(out: Bundle) { super.onSaveInstanceState(out); web.url?.substringAfter('#', "")?.let { if (it.isNotEmpty()) out.putString("hash", "#$it") } }
    override fun onDestroy() { unregisterReceiver(updates); worker.shutdown(); web.destroy(); super.onDestroy() }

    private fun js(fn: String, vararg args: String) = runOnUiThread { web.evaluateJavascript("$fn && $fn(${args.joinToString(",") { JSONObject.quote(it) }})", null) }
    private fun toast(t: String) = runOnUiThread { android.widget.Toast.makeText(this, t, android.widget.Toast.LENGTH_LONG).show() }
    private fun saveFile(name: String, mime: String, job: (Uri) -> Unit) = runOnUiThread {
        export = job
        saveAs.launch(Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(mime).putExtra(Intent.EXTRA_TITLE, name))
    }

    inner class Bridge {
        /** Appel asynchrone depuis la page ; la réponse revient par window.__native(id, succès, valeur). */
        @JavascriptInterface
        fun call(id: Int, method: String, args: String) {
            worker.execute {
                val (ok, value) = try { true to handle(method, JSONObject(args)) } catch (e: HttpError) { false to e.body.apply { if (!has("error")) put("error", e.message) }.toString() } catch (e: Exception) { false to JSONObject().put("error", e.message ?: "Erreur").toString() }
                // U+2028/2029 sont valides en JSON mais historiquement pas en JavaScript.
                val safe = value.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
                runOnUiThread { if (!isDestroyed) web.evaluateJavascript("window.__native($id,$ok,$safe)", null) }
            }
        }
        private fun handle(m: String, a: JSONObject): String {
            when (m) {
                "info" -> return info()
                "checkUpdate" -> return Updater(this@MainActivity).check()
                "installUpdate" -> Updater(this@MainActivity).install()
                "setServer" -> net.setServer(a.getString("url"))
                "request" -> return net.request(a.getString("method"), a.getString("path"), if (a.isNull("body")) null else a.getString("body"))
                "upload" -> net.upload(a.getString("pid"), a.getString("fid"), a.getString("kind"))
                "download" -> net.download(a.getString("pid"), a.getString("fid"))
                "list" -> return store.list().toString()
                "get" -> return store.get(a.getString("id"))
                "save" -> store.save(a.getString("id"), a.getString("doc"))
                "remove" -> store.remove(a.getString("id"))
                "putFile" -> store.putFile(a.getString("pid"), a.getString("fid"), Base64.decode(a.getString("data"), Base64.DEFAULT))
                "hasFiles" -> { val ids = a.getJSONArray("ids"); return JSONArray((0 until ids.length()).map { ids.getString(it) }.filter { store.file(a.getString("pid"), it).exists() }).toString() }
                "takeCaptures" -> return store.captures(a.getString("pid")).toString()
                "doneCapture" -> store.doneCapture(a.getString("pid"), a.getString("name"))
                "startAr" -> runOnUiThread { ar.launch(Intent(this@MainActivity, ArCaptureActivity::class.java).putExtra("args", a.toString())) }
                "exportFile" -> { val data = Base64.decode(a.getString("data"), Base64.DEFAULT); saveFile(a.getString("name"), a.getString("mime")) { u -> contentResolver.openOutputStream(u)!!.use { it.write(data) } } }
                "exportZip" -> { val pid = a.getString("pid"); saveFile(a.getString("name"), "application/zip") { u -> store.zip(pid, contentResolver.openOutputStream(u)!!) } }
                else -> throw IllegalArgumentException("Méthode inconnue")
            }
            return "{}"
        }
        private fun info(): String {
            var a = ArCoreApk.getInstance().checkAvailability(this@MainActivity)
            repeat(10) { if (a.isTransient) { Thread.sleep(200); a = ArCoreApk.getInstance().checkAvailability(this@MainActivity) } }
            return JSONObject().put("server", net.server ?: JSONObject.NULL).put("email", net.email ?: JSONObject.NULL).put("arcore", a.isSupported).toString()
        }
    }
}
