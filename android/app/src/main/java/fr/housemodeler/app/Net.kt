package fr.housemodeler.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URL
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class HttpError(val status: Int, val body: JSONObject) : IOException(body.optString("error", "Erreur $status"))

/** Échanges avec le serveur. Le jeton de session est chiffré par le matériel et n'est jamais transmis au JavaScript. */
class Net(context: Context, private val store: Store) {
    private val prefs = context.getSharedPreferences("net", Context.MODE_PRIVATE)
    val server: String? get() = prefs.getString("server", null)
    val email: String? get() = prefs.getString("email", null)

    companion object {
        /** http n'est accepté que vers le réseau local ; ailleurs https est obligatoire. */
        fun checkServer(input: String): String {
            val u = runCatching { URI(input.trim().trimEnd('/')) }.getOrNull()
            require(u?.host != null && u.userInfo == null && u.query == null && u.rawPath.isNullOrEmpty()) { "Adresse invalide. Exemple : https://visite.exemple.fr" }
            require(u!!.scheme == "https" || (u.scheme == "http" && isLocal(u.host))) { "Cette adresse doit commencer par https://" }
            return u.toString()
        }
        fun isLocal(host: String): Boolean {
            if (host == "localhost") return true
            val p = host.split(".").map { it.toIntOrNull() ?: return false }
            if (p.size != 4 || p.any { it !in 0..255 }) return false
            return p[0] == 10 || p[0] == 127 || (p[0] == 192 && p[1] == 168) || (p[0] == 172 && p[1] in 16..31)
        }
    }

    fun setServer(url: String) {
        val next = if (url.isBlank()) null else checkServer(url)
        if (next != server) prefs.edit().clear().apply { if (next != null) putString("server", next) }.apply() // le jeton ne suit jamais vers un autre serveur
    }

    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getKey("session", null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder("session", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }
    private fun saveToken(token: String, email: String) {
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val sealed = c.iv + c.doFinal(token.toByteArray())
        prefs.edit().putString("token", Base64.encodeToString(sealed, Base64.NO_WRAP)).putString("email", email).apply()
    }
    private fun token(): String? = runCatching {
        val b = Base64.decode(prefs.getString("token", null) ?: return null, Base64.NO_WRAP)
        val c = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, b, 0, 12)) }
        String(c.doFinal(b, 12, b.size - 12))
    }.getOrNull()
    private fun forget() = prefs.edit().remove("token").remove("email").apply()

    private fun open(method: String, path: String): HttpURLConnection {
        val base = server ?: throw IOException("Aucun serveur configuré")
        require(path.startsWith("/api/")) { "Chemin refusé" }
        return (URL(base + path).openConnection() as HttpURLConnection).apply {
            requestMethod = method; connectTimeout = 10_000; readTimeout = 60_000; instanceFollowRedirects = false; useCaches = false
            setRequestProperty("X-Client", "app")
            token()?.let { setRequestProperty("Authorization", "Bearer $it") }
        }
    }
    private fun <T> run(c: HttpURLConnection, read: (HttpURLConnection) -> T): T {
        try {
            val code = try { c.responseCode } catch (e: IOException) { throw IOException("Serveur injoignable. Vérifiez l'adresse et le réseau.") }
            if (code !in 200..299) {
                val body = c.errorStream?.use { it.readBytes().decodeToString() }.orEmpty()
                if (code == 401 && !c.url.path.startsWith("/api/auth/")) forget()
                throw HttpError(code, runCatching { JSONObject(body) }.getOrDefault(JSONObject()).put("status", code))
            }
            return read(c)
        } finally { c.disconnect() }
    }

    /** Renvoie le JSON de la réponse, sous forme de texte. */
    fun request(method: String, path: String, body: String?): String {
        val c = open(method, path)
        if (body != null) {
            c.doOutput = true; c.setRequestProperty("Content-Type", "application/json")
            try { c.outputStream.use { it.write(body.toByteArray()) } } catch (e: IOException) { c.disconnect(); throw IOException("Serveur injoignable. Vérifiez l'adresse et le réseau.") }
        }
        val text = run(c) { it.inputStream.use { s -> s.readBytes().decodeToString() } }
        if (path == "/api/auth/login" || path == "/api/auth/register") {
            val j = JSONObject(text)
            saveToken(j.getString("token"), j.getString("email"))
            return JSONObject().put("email", j.getString("email")).toString()
        }
        if (path == "/api/auth/logout" || path == "/api/me/delete") forget()
        return text
    }
    fun upload(pid: String, fid: String, kind: String) {
        val f = store.file(pid, fid)
        val c = open("PUT", "/api/projects/${Store.check(pid)}/files/${Store.check(fid)}").apply {
            doOutput = true; setFixedLengthStreamingMode(f.length())
            setRequestProperty("Content-Type", if (kind == "jpeg") "image/jpeg" else "application/octet-stream")
        }
        f.inputStream().use { i -> c.outputStream.use { i.copyTo(it) } }
        run(c) { it.inputStream.close() }
    }
    fun download(pid: String, fid: String) {
        val target: File = store.file(pid, fid)
        run(open("GET", "/api/projects/${Store.check(pid)}/files/${Store.check(fid)}")) { c -> store.write(target) { out -> c.inputStream.use { it.copyTo(out) } } }
    }
}

/**
 * Mise à jour de l'application depuis les versions publiées sur GitHub. Rien n'est contacté sans action de l'utilisateur.
 * L'APK n'est proposé à Android que si son empreinte et sa signature sont celles attendues.
 */
class Updater(private val ctx: Context) {
    companion object {
        const val LATEST = "https://api.github.com/repos/SinAurele/HouseModeler/releases/latest"
        const val ACTION = "fr.housemodeler.app.UPDATE_STATUS"
        private fun parts(v: String) = v.trim().removePrefix("v").substringBefore('-').split(".").map { it.toIntOrNull() ?: 0 }
        fun newer(latest: String, current: String): Boolean {
            val a = parts(latest); val b = parts(current)
            for (i in 0 until maxOf(a.size, b.size)) { val d = a.getOrElse(i) { 0 } - b.getOrElse(i) { 0 }; if (d != 0) return d > 0 }
            return false
        }
    }
    private val current: String get() = ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName ?: "0"

    private fun <T> get(url: String, read: (java.io.InputStream) -> T): T {
        require(url.startsWith("https://")) { "Adresse refusée" }
        val c = (URL(url).openConnection() as HttpURLConnection).apply { connectTimeout = 10_000; readTimeout = 60_000; setRequestProperty("User-Agent", "HouseModeler") }
        try {
            val code = try { c.responseCode } catch (e: IOException) { throw IOException("GitHub est injoignable. Vérifiez la connexion.") }
            if (code != 200) throw IOException(if (code == 403 || code == 429) "GitHub limite les demandes : réessayez dans une heure." else "GitHub a répondu par une erreur ($code).")
            return c.inputStream.use(read)
        } finally { c.disconnect() }
    }
    private fun release(): Pair<String, JSONObject> {
        val r = JSONObject(get(LATEST) { it.readBytes().decodeToString() }); val l = r.getJSONArray("assets")
        val apk = (0 until l.length()).map { l.getJSONObject(it) }.firstOrNull { it.getString("name") == "HouseModeler.apk" } ?: throw IOException("Cette version ne contient pas d'application Android.")
        return r.getString("tag_name") to apk
    }
    fun check(): String { val (tag, apk) = release(); return JSONObject().put("current", current).put("latest", tag.removePrefix("v")).put("newer", newer(tag, current)).put("size", apk.optLong("size")).toString() }

    private fun signers(i: android.content.pm.PackageInfo?): Set<String>? =
        if (android.os.Build.VERSION.SDK_INT < 28) null else i?.signingInfo?.apkContentsSigners?.map { it.toCharsString() }?.toSet()

    /** Télécharge, vérifie, puis demande l'installation à Android, qui affiche sa propre confirmation. */
    fun install() {
        val (tag, apk) = release(); if (!newer(tag, current)) throw IOException("L'application est déjà à jour.")
        val f = File(ctx.cacheDir, "mise-a-jour.apk")
        try {
            val sha = java.security.MessageDigest.getInstance("SHA-256")
            get(apk.getString("browser_download_url")) { i -> java.security.DigestInputStream(i, sha).use { d -> f.outputStream().use { d.copyTo(it) } } }
            val want = apk.optString("digest").removePrefix("sha256:")
            if (sha.digest().joinToString("") { "%02x".format(it) } != want) throw IOException("Le fichier téléchargé est abîmé. Réessayez.")
            val pm = ctx.packageManager; val flag = if (android.os.Build.VERSION.SDK_INT >= 28) android.content.pm.PackageManager.GET_SIGNING_CERTIFICATES else 0
            val next = pm.getPackageArchiveInfo(f.path, flag)
            if (next?.packageName != ctx.packageName) throw IOException("Le fichier téléchargé n'est pas HouseModeler.")
            val a = signers(next); val b = signers(pm.getPackageInfo(ctx.packageName, flag))
            if (a != null && b != null && a != b) throw IOException("Cette version est signée avec une autre clé : Android ne peut pas l'installer par-dessus. Synchronisez ou exportez vos projets, désinstallez l'application, puis installez la nouvelle depuis GitHub.")
            val pi = pm.packageInstaller
            val id = pi.createSession(android.content.pm.PackageInstaller.SessionParams(android.content.pm.PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply { setAppPackageName(ctx.packageName) })
            pi.openSession(id).use { s ->
                s.openWrite("app", 0, f.length()).use { o -> f.inputStream().use { it.copyTo(o) }; s.fsync(o) }
                val mutable = if (android.os.Build.VERSION.SDK_INT >= 31) android.app.PendingIntent.FLAG_MUTABLE else 0
                s.commit(android.app.PendingIntent.getBroadcast(ctx, id, android.content.Intent(ACTION).setPackage(ctx.packageName), android.app.PendingIntent.FLAG_UPDATE_CURRENT or mutable).intentSender)
            }
        } finally { f.delete() }
    }
}
