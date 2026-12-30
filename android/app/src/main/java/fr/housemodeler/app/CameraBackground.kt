package fr.housemodeler.app

import android.opengl.GLES11Ext
import android.opengl.GLES20.*
import com.google.ar.core.Coordinates2d
import com.google.ar.core.Frame
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer

/** Affiche l'image de la caméra fournie par ARCore. */
class CameraBackground {
    var texture = 0; private set
    private var program = 0
    private fun buffer(v: FloatArray): FloatBuffer = ByteBuffer.allocateDirect(v.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer().put(v).apply { rewind() }
    private val ndc = buffer(floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f))
    private val uv = buffer(FloatArray(8))

    fun create() {
        val t = IntArray(1); glGenTextures(1, t, 0); texture = t[0]
        glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, texture)
        for ((k, v) in listOf(GL_TEXTURE_WRAP_S to GL_CLAMP_TO_EDGE, GL_TEXTURE_WRAP_T to GL_CLAMP_TO_EDGE, GL_TEXTURE_MIN_FILTER to GL_LINEAR, GL_TEXTURE_MAG_FILTER to GL_LINEAR)) glTexParameteri(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, k, v)
        fun shader(type: Int, src: String) = glCreateShader(type).also { glShaderSource(it, src); glCompileShader(it) }
        program = glCreateProgram().also {
            glAttachShader(it, shader(GL_VERTEX_SHADER, "attribute vec4 p; attribute vec2 t; varying vec2 v; void main(){ gl_Position = p; v = t; }"))
            glAttachShader(it, shader(GL_FRAGMENT_SHADER, "#extension GL_OES_EGL_image_external : require\nprecision mediump float; varying vec2 v; uniform samplerExternalOES s; void main(){ gl_FragColor = texture2D(s, v); }"))
            glBindAttribLocation(it, 0, "p"); glBindAttribLocation(it, 1, "t"); glLinkProgram(it)
        }
    }
    fun draw(frame: Frame) {
        if (frame.hasDisplayGeometryChanged() || uv.get(0) == uv.get(6)) { ndc.rewind(); uv.rewind(); frame.transformCoordinates2d(Coordinates2d.OPENGL_NORMALIZED_DEVICE_COORDINATES, ndc, Coordinates2d.TEXTURE_NORMALIZED, uv) }
        if (frame.timestamp == 0L) return
        ndc.rewind(); uv.rewind()
        glDisable(GL_DEPTH_TEST); glUseProgram(program); glActiveTexture(GL_TEXTURE0); glBindTexture(GLES11Ext.GL_TEXTURE_EXTERNAL_OES, texture)
        glVertexAttribPointer(0, 2, GL_FLOAT, false, 0, ndc); glVertexAttribPointer(1, 2, GL_FLOAT, false, 0, uv)
        glEnableVertexAttribArray(0); glEnableVertexAttribArray(1); glDrawArrays(GL_TRIANGLE_STRIP, 0, 4)
    }
}
