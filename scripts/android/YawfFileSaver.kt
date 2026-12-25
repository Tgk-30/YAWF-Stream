package com.tgk30.debridstreamer

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.webkit.WebView
import androidx.annotation.RequiresApi
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Puts a backup or diagnostics file the page made into Downloads. The WebView
 * drops page downloads without a word. The page picks neither the folder nor
 * the kind of file, and the system renames a file whose name is taken.
 */
internal object YawfFileSaver {
  private const val BRIDGE_NAME = "__YAWF_SAVE_FILE__"
  private const val MAX_CHARACTERS = 16 * 1024 * 1024
  private val REQUEST_ID = Regex("^[A-Za-z0-9_-]{16,64}$")
  private val FILE_NAME = Regex("^[A-Za-z0-9][A-Za-z0-9._-]{0,113}[.](?:json|csv)$")
  private val worker = Executors.newSingleThreadExecutor()
  private val saving = AtomicBoolean(false)

  fun attach(context: Context, webView: WebView, isCurrent: (WebView) -> Boolean) {
    // Before Android 10 this needs a storage permission the app does not ask
    // for. Without the bridge the page offers the text to copy instead.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
    val app = context.applicationContext
    WebViewCompat.addWebMessageListener(webView, BRIDGE_NAME, setOf("*")) {
        view, message, _, isMainFrame, replyProxy ->
      if (isMainFrame && isCurrent(view) && message.type == WebMessageCompat.TYPE_STRING) {
        receive(app, message.data, replyProxy)
      }
    }
  }

  private fun receive(context: Context, raw: String?, replyProxy: JavaScriptReplyProxy) {
    if (raw == null || raw.length > MAX_CHARACTERS) return
    val message = try {
      JSONObject(raw)
    } catch (_: Exception) {
      return
    }
    val requestId = message.opt("requestId") as? String ?: return
    if (!REQUEST_ID.matches(requestId)) return
    val name = message.opt("name") as? String
    val text = message.opt("text") as? String
    if (
      Build.VERSION.SDK_INT < Build.VERSION_CODES.Q ||
      name == null || text == null || !FILE_NAME.matches(name) ||
      !saving.compareAndSet(false, true)
    ) {
      reply(replyProxy, requestId, false)
      return
    }
    worker.execute {
      val saved = try {
        save(context, name, text)
        true
      } catch (_: Exception) {
        false
      } finally {
        saving.set(false)
      }
      Handler(Looper.getMainLooper()).post { reply(replyProxy, requestId, saved) }
    }
  }

  @RequiresApi(Build.VERSION_CODES.Q)
  private fun save(context: Context, name: String, text: String) {
    val resolver = context.contentResolver
    val file: Uri = resolver.insert(
      MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY),
      ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, name)
        put(MediaStore.MediaColumns.MIME_TYPE, if (name.endsWith(".csv")) "text/csv" else "application/json")
        put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      },
    ) ?: throw IOException("Downloads is not available")
    try {
      val output = resolver.openOutputStream(file, "w") ?: throw IOException("Downloads is not writable")
      output.use { it.write(text.toByteArray(Charsets.UTF_8)) }
      val shown = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
      if (resolver.update(file, shown, null, null) != 1) throw IOException("The file could not be finished")
    } catch (error: Exception) {
      resolver.delete(file, null, null)
      throw error
    }
  }

  private fun reply(replyProxy: JavaScriptReplyProxy, requestId: String, saved: Boolean) {
    try {
      replyProxy.postMessage(JSONObject().put("requestId", requestId).put("saved", saved).toString())
    } catch (_: Exception) {
      // The page may be gone.
    }
  }
}
