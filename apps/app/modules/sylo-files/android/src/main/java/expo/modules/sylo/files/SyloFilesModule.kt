package expo.modules.sylo.files

import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream

/**
 * A PDF drawn by the phone's own renderer (android.graphics.pdf.PdfRenderer): no library in the APK. `open` reads the page count and each page's
 * proportions at once; `renderPage` draws one page at the width asked for, on white, into a JPEG in the cache and answers its file:// address, so
 * a list of pages only ever holds the few on screen. PdfRenderer allows one open page at a time, so every call on a document takes its lock.
 */
class SyloFilesModule : Module() {
  private class Doc(val fd: ParcelFileDescriptor, val renderer: PdfRenderer, val dir: File, val lock: Any = Any())

  private val docs = HashMap<Int, Doc>()
  private var next = 1

  override fun definition() = ModuleDefinition {
    Name("SyloFiles")

    // path: file:// or a plain path of a PDF on disk. -> { handle, pages: [[width, height] in points] }
    AsyncFunction("open") { path: String ->
      val file = File(path.removePrefix("file://"))
      val fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
      val renderer = try {
        PdfRenderer(fd)
      } catch (e: Exception) {
        fd.close()
        throw CodedException("PDF_UNREADABLE", e.message ?: "This PDF can't be read.", e)
      }
      val handle: Int
      synchronized(docs) { handle = next++ }
      val cache = appContext.reactContext?.cacheDir ?: throw CodedException("PDF_NO_CACHE", "No cache folder.", null)
      val dir = File(cache, "sylopdf/$handle").apply { deleteRecursively(); mkdirs() }
      val doc = Doc(fd, renderer, dir)
      val sizes = ArrayList<List<Int>>()
      synchronized(doc.lock) {
        for (i in 0 until renderer.pageCount) {
          val page = renderer.openPage(i)
          sizes.add(listOf(page.width, page.height))
          page.close()
        }
      }
      synchronized(docs) { docs[handle] = doc }
      mapOf("handle" to handle, "pages" to sizes)
    }

    // -> file:// address of the page as a JPEG, width px wide
    AsyncFunction("renderPage") { handle: Int, index: Int, width: Int ->
      val doc = synchronized(docs) { docs[handle] } ?: throw CodedException("PDF_CLOSED", "This PDF was closed.", null)
      val out = File(doc.dir, "p$index-$width.jpg")
      if (!out.exists()) {
        synchronized(doc.lock) {
          val page = doc.renderer.openPage(index)
          try {
            val w = width.coerceIn(200, 2400)
            val h = (w.toLong() * page.height / page.width).toInt().coerceIn(1, 6000)
            val bmp = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            bmp.eraseColor(Color.WHITE)
            page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
            val tmp = File(doc.dir, "p$index-$width.tmp")
            FileOutputStream(tmp).use { bmp.compress(Bitmap.CompressFormat.JPEG, 88, it) }
            tmp.renameTo(out)
            bmp.recycle()
          } finally {
            page.close()
          }
        }
      }
      "file://" + out.absolutePath
    }

    Function("close") { handle: Int ->
      val doc = synchronized(docs) { docs.remove(handle) }
      if (doc != null) {
        synchronized(doc.lock) {
          try { doc.renderer.close() } catch (_: Exception) {}
          try { doc.fd.close() } catch (_: Exception) {}
        }
        doc.dir.deleteRecursively()
      }
    }

    OnDestroy {
      synchronized(docs) {
        docs.values.forEach {
          try { it.renderer.close() } catch (_: Exception) {}
          try { it.fd.close() } catch (_: Exception) {}
        }
        docs.clear()
      }
    }
  }
}
