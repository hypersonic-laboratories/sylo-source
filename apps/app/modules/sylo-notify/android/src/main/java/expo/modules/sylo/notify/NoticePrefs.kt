// The previews setting for this phone, kept on by the app when it opens. On, a sealed notice is opened here and the notification says the words; off,
// it is never opened and the notification says only the fixed words for its kind. Kept on the phone alone: the backend never learns it.
package expo.modules.sylo.notify

import android.content.Context

object NoticePrefs {
  private const val FILE = "sylo-notify"
  private const val PREVIEWS = "previews"
  private const val LOOK = "look"

  fun previews(context: Context): Boolean = context.getSharedPreferences(FILE, Context.MODE_PRIVATE).getBoolean(PREVIEWS, true)

  fun setPreviews(context: Context, on: Boolean) {
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().putBoolean(PREVIEWS, on).apply()
  }

  /** The id of the Sylo's look (a creature's), as the app last said; "" for a look with no portrait on the phone; null until the app has said. */
  fun look(context: Context): String? = context.getSharedPreferences(FILE, Context.MODE_PRIVATE).getString(LOOK, null)

  fun setLook(context: Context, look: String) {
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().putString(LOOK, look).apply()
  }

  /** The person signed out: the next account's notices show the default look until the app tells it theirs. */
  fun clearLook(context: Context) {
    context.getSharedPreferences(FILE, Context.MODE_PRIVATE).edit().remove(LOOK).apply()
  }
}
