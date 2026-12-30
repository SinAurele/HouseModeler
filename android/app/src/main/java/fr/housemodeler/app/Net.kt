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
