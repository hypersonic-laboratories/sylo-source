// The native half of a build that updates itself (outside the stores): whether this app may install packages, the one Settings page that
// allows it, the SHA-256 of a downloaded APK (streamed, so a 90 MB file costs no JavaScript memory), the hand-off to the system package
// installer, and the download itself: Android's own DownloadManager (Downloads.kt), so a build keeps downloading when the app is switched away
// from or closed, resumes after the network drops, and is checked and announced by UpdateDownloadReceiver when it lands. A build is never installed from where it was downloaded (the app's external files, which an older Android lets other apps write): installVerified
// installs a private copy it has hashed as it made it, served by expo-file-system's FileProvider.
package expo.modules.sylo.updater

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

class SyloUpdaterModule : Module() {
  private val context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private fun open(intent: Intent) {
    val activity = appContext.currentActivity
    if (activity != null) activity.startActivity(intent) else context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
  }

  // Serves the file to the installer through expo-file-system's FileProvider, which covers the app's private cache folder and nothing shared.
  private fun openInstaller(file: File) {
    val uri = FileProvider.getUriForFile(context, context.packageName + ".FileSystemFileProvider", file)
    open(
      Intent(Intent.ACTION_VIEW)
        .setDataAndType(uri, "application/vnd.android.package-archive")
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION),
    )
  }

  private val downloads
    get() = Downloads(context.applicationContext)

  // A file:// address (or a plain path) as expo-file-system names it, as a file.
  private fun fileOf(address: String): File = File(Uri.parse(address).path ?: address)

  override fun definition() = ModuleDefinition {
    Name("SyloUpdater")

    // Whether "Install unknown apps" is allowed for this app.
    Function("canInstallPackages") {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.packageManager.canRequestPackageInstalls() else true
    }

    // The one Settings page that allows it, for this app.
    Function("openInstallSettings") {
      open(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + context.packageName)))
    }

    AsyncFunction("sha256") { address: String -> Transfers.sha256(fileOf(address)) }

    // Opens the system installer on a file in the cache folder expo-file-system serves (what a binary without background downloads downloads to).
    Function("installApk") { address: String -> openInstaller(fileOf(address)) }

    // Installs a downloaded build without trusting where it sits: the file is copied into the app's private cache while the bytes copied are
    // hashed, a copy that is not the manifest's digest is deleted, and the installer is given the private copy. On an older Android the app's
    // external files can be written by other apps, so a check of the file in place would leave a gap before the installer reads it. Runs off
    // the JavaScript thread: it moves about 90 MB.
    AsyncFunction("installVerified") { address: String, sha256: String ->
      val source = fileOf(address)
      check(source.parentFile?.canonicalFile == downloads.folder().canonicalFile) { "Not a file this module downloaded." }
      val copy = downloads.privateCopyOf(source.name)
      if (!Transfers.copyVerified(source, copy, sha256)) {
        source.delete()
        throw IllegalStateException("The download changed after it was checked. Try again.")
      }
      openInstaller(copy)
    }

    // Starts the build's download in the system's DownloadManager and returns at once. `meta` is kept whole (the manifest as JSON) so a later
    // launch, with nothing in memory, can pick the same transfer up. A transfer already running for this build is kept, not started again.
    Function("startDownload") { url: String, fileName: String, title: String, versionCode: Int, sha256: String, size: Double, meta: String ->
      val started = downloads.start(url, title, Pending(-1L, fileName, versionCode, sha256, size.toLong(), meta, false))
      pendingMap(started)
    }

    // The state of the transfer: queued, running, paused (waiting for the network; the system retries by itself), done, failed or gone.
    Function("downloadStatus") { id: Double ->
      val (state, written, total) = downloads.state(id.toLong())
      mapOf("state" to state, "written" to written.toDouble(), "total" to total.toDouble())
    }

    // The transfer an earlier run of the app started and nothing has cleaned up yet, or null.
    Function("currentDownload") { downloads.pending()?.let { pendingMap(it) } }

    // Stops the transfer and deletes what it had.
    Function("cancelDownload") {
      downloads.pending()?.let { downloads.discard(it) }
      Unit
    }

    // The app runs build `running`: transfers and files for it or anything older are spent.
    Function("cleanDownloads") { running: Int -> downloads.clean(running) }

    // The "downloaded" notification is the system's to keep; the app takes it down when the person has seen the card.
    Function("dismissNotice") { UpdateNotice.clear(context) }

    OnActivityEntersForeground { Presence.visible = true }
    OnActivityEntersBackground { Presence.visible = false }
    OnDestroy { Presence.visible = false }
  }

  private fun pendingMap(p: Pending): Map<String, Any?> =
    mapOf(
      "id" to p.id.toDouble(),
      "path" to downloads.fileOf(p.fileName).absolutePath,
      "versionCode" to p.versionCode,
      "meta" to p.meta,
      "verified" to p.verified,
    )
}
