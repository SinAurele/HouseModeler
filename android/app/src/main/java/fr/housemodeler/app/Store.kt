package fr.housemodeler.app

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.OutputStream
import java.security.SecureRandom
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

/** Projets enregistrés dans l'espace privé de l'application. */
class Store(context: Context) {
    private val root = File(context.filesDir, "projects")

    companion object {
        private val ID = Regex("^[a-z0-9]{8,40}$")
        private val random = SecureRandom()
        fun newId(): String = ByteArray(12).also(random::nextBytes).joinToString("") { "%02x".format(it) }
        fun check(id: String): String { require(ID.matches(id)) { "Identifiant invalide" }; return id }
    }

    private fun dir(pid: String) = File(root, check(pid))
    fun file(pid: String, fid: String) = File(File(dir(pid), "files"), check(fid))

    /** Écriture atomique : une coupure ne laisse jamais un fichier à moitié écrit. */
    fun write(target: File, body: (OutputStream) -> Unit) {
        target.parentFile!!.mkdirs()
        val tmp = File(target.parentFile, target.name + ".tmp")
        tmp.outputStream().use { body(it); it.fd.sync() }
        check(tmp.renameTo(target)) { "Enregistrement impossible" }
    }

    fun list(): JSONArray {
        val out = JSONArray()
        root.listFiles().orEmpty().forEach { d ->
            val f = File(d, "doc.json")
            if (f.exists()) runCatching {
                val doc = JSONObject(f.readText())
                out.put(JSONObject().put("id", d.name).put("name", doc.getString("name")).put("rooms", doc.getJSONArray("rooms").length()).put("updatedAt", doc.getLong("updatedAt")))
            }
        }
        return out
    }

    fun get(pid: String): String = File(dir(pid), "doc.json").let { require(it.exists()) { "Projet introuvable" }; it.readText() }
    fun save(pid: String, doc: String) { JSONObject(doc); write(File(dir(pid), "doc.json")) { it.write(doc.toByteArray()) } }
    fun remove(pid: String) { dir(pid).deleteRecursively() }
    fun putFile(pid: String, fid: String, data: ByteArray) = write(file(pid, fid)) { it.write(data) }

    private fun pending(pid: String) = File(dir(pid), "pending")
    fun putCapture(pid: String, name: String, json: JSONObject) = write(File(pending(pid), "${check(name)}.json")) { it.write(json.toString().toByteArray()) }
    fun captures(pid: String): JSONArray {
        val out = JSONArray()
        pending(pid).listFiles { f -> f.name.endsWith(".json") }.orEmpty().sortedBy { it.lastModified() }.forEach { out.put(JSONObject().put("name", it.name.removeSuffix(".json")).put("capture", JSONObject(it.readText()))) }
        return out
    }
    fun doneCapture(pid: String, name: String) { File(pending(pid), "${check(name)}.json").delete() }

    /** Supprime les images de captures abandonnées, inutilisées depuis plus d'un jour. */
    fun prune(now: Long = System.currentTimeMillis()) {
        for (d in root.listFiles().orEmpty()) runCatching {
            val used = File(d, "doc.json").readText() + pending(d.name).listFiles().orEmpty().joinToString { it.readText() }
            File(d, "files").listFiles().orEmpty().filter { it.lastModified() < now - 86_400_000 && it.name !in used }.forEach { it.delete() }
        }
    }

    fun zip(pid: String, out: OutputStream) = ZipOutputStream(out).use { z ->
        z.setLevel(1)
        val doc = JSONObject(get(pid))
        fun add(name: String, f: File) { if (f.exists()) { z.putNextEntry(ZipEntry(name)); f.inputStream().use { it.copyTo(z) }; z.closeEntry() } }
        add("projet.json", File(dir(pid), "doc.json"))
        val rooms = doc.getJSONArray("rooms")
        for (i in 0 until rooms.length()) {
            val r = rooms.getJSONObject(i)
            for ((key, folder, ext) in listOf(Triple("photos", "photos", "jpg"), Triple("depths", "profondeur", "u16"))) {
                val a = r.getJSONArray(key)
                for (k in 0 until a.length()) { val id = a.getJSONObject(k).getString("id"); add("$folder/$id.$ext", file(pid, id)) }
            }
        }
    }
}
