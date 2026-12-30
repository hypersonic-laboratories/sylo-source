// Draws the notifications of a sealed notice, once the phone has opened it: your Sylo's messages as one conversation per chat that each new
// message is added to, and a line for a card or a task; and a chat's alert, a person's message in the one notification of their chat. Words only ever
// arrive here from the headless task, after the crypto core opened them.
package expo.modules.sylo.notify

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.Rect
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.util.Log
import java.util.concurrent.ConcurrentHashMap
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

class NoticeMessage : Record {
  @Field var seq: Int = 0
  @Field var text: String = ""
}

class NoticeSpec : Record {
  @Field var kind: String = "message"
  @Field var agent: String = "Your Sylo"
  @Field var thread: String? = null
  @Field var text: String? = null
  /** A card's ask id: the notification is its own (a second ask never replaces the first), and a tap opens the chat at that card. */
  @Field var ask: String? = null
  /** The key of the coding session a card is about, when the notice named one: a tap opens that session. */
  @Field var session: String? = null
  @Field var messages: List<NoticeMessage> = emptyList()
  @Field var at: Long = 0
  /** The push's notice id: what tells this phone the notice was drawn. */
  @Field var nid: String = ""
}

/** A chat's alert once the background task opened it (core/notifications/notice-task.ts `openChatAlert`): `name` is the one the person's own device keeps. */
class ChatAlertSpec : Record {
  @Field var chat: String = ""
  @Field var from: String = ""
  @Field var name: String = ""
  @Field var words: String = ""
  @Field var id: String = ""
  @Field var at: Long = 0
  @Field var nid: String = ""
  /** A group's name, from the phone's own alert keys (crypto objects rule 388), never from a push; empty for a direct chat. */
  @Field var group: String = ""
}

object NoticeNotifier {
  /** The channel expo-notifications made when the person was asked (src/core/notifications): the person's own settings for it hold here too. */
  private const val CHANNEL = "default"
  private const val SCHEME_META = "im.sylo.notify.SCHEME"
  private const val SEQ = "seq"
  /** The extra a chat's message keeps its id in, so the same message is never added to its chat's notification twice. */
  private const val MESSAGE_ID = "mid"
  private val ACCOUNT = Regex("[A-Za-z0-9_-]{43}")
  /** A group's chat name, `g.` and its 22-character id: the id names nobody, so a tap may carry it (`g`). */
  private val GROUP = Regex("g\\.([A-Za-z0-9_-]{22})")
  private const val TAG = "SyloNotify"
  private const val DEFAULT_LOOK = "hedgehog"
  /** The one conversation shortcut: every chat of the Sylo shares it, so the system lists one conversation, and sign-out removes one id. */
  private const val SHORTCUT_ID = "sylo:chat"
  private val LOOK = Regex("[a-z]{1,24}")
  // Soft, mid-tone colours a white letter reads on, for a monogram.
  private val MONOGRAM_COLORS = intArrayOf(0xFF4F7BD9.toInt(), 0xFF7A5BC7.toInt(), 0xFFC9568B.toInt(), 0xFFD9743F.toInt(), 0xFF3E9B7A.toInt(), 0xFF5B8DA6.toInt())

  // The notices a push asked to draw that no one has drawn yet, by their id and kind.
  private val waiting = ConcurrentHashMap<String, String>()

  fun expect(nid: String, kind: String) {
    waiting[nid] = kind
  }

  /** The notice `nid` was drawn, or its fixed words were. */
  fun settle(nid: String) {
    waiting.remove(nid)
  }

  /** Draws the fixed words for `nid` if nothing drew it by now. */
  fun sweep(context: Context, nid: String) {
    val kind = waiting.remove(nid) ?: return
    showGeneric(context, kind, nid)
  }

  fun show(context: Context, spec: NoticeSpec) {
    settle(spec.nid)
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
      return
    }
    ensureChannel(context)
    // The fixed words drawn for this notice while the phone was still opening it (a slow start) give way to the words themselves.
    NotificationManagerCompat.from(context).cancel(idOf("generic:${spec.kind}"))
    val group = spec.thread ?: "main"
    val newest = spec.messages.maxOfOrNull { it.seq }
    // A card with an ask id is a notification of its own: two asks, in one chat or two, never replace each other. One without (sealed before ids) is
    // keyed by its chat, as it was.
    val id = idOf(if (spec.kind == "card" && spec.ask != null) "card:${spec.ask}" else "${spec.kind}:$group")
    val face = avatar(context, spec.agent)
    val builder = base(context, id, spec.kind, spec.thread, newest, genericWords(context, spec.kind), face, spec.ask, spec.session)
    if (spec.kind == "message") {
      builder.setStyle(conversation(context, id, spec, face)).setShortcutId(SHORTCUT_ID)
    } else if (spec.kind == "card" && spec.ask != null && spec.text != null) {
      // What waits is the title, and the name of the Sylo says who needs the person.
      builder.setContentTitle(spec.text).setContentText(context.getString(R.string.sylo_alert_card_from, spec.agent))
    } else {
      val line = spec.text ?: genericWords(context, spec.kind)
      builder.setContentTitle(spec.agent).setContentText(line).setStyle(NotificationCompat.BigTextStyle().bigText(line))
    }
    notify(context, id, builder)
  }

  /**
   * A chat's alert: the sender's name over the words, added to the one notification of that chat (a message already in it is not added again), with the
   * sender's initials in a circle; on a locked screen that hides what a notification says, "New message" alone. A tap opens the app at
   * `<scheme>://notice?k=chat&p=<the sender's account>`, which opens their chat (src/core/notifications/notice-link.ts).
   */
  fun showChat(context: Context, spec: ChatAlertSpec) {
    settle(spec.nid)
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
      return
    }
    ensureChannel(context)
    // The fixed words drawn for this very alert while the phone was still opening it (a slow start) give way to the words themselves; another chat's stay.
    NotificationManagerCompat.from(context).cancel(genericChatId(spec.nid))
    val id = idOf("chat:${spec.chat}")
    // In a group: titled by the group's name, each message under its sender; a member's own word is marked "~", and their circle has the letter after it.
    val isGroup = spec.group.isNotEmpty()
    val face = monogram(spec.name.removePrefix("~").ifEmpty { spec.name })
    val sender = Person.Builder().setName(spec.name).setKey("chat:${spec.from}").setIcon(IconCompat.createWithBitmap(face)).build()
    val manager = context.getSystemService(NotificationManager::class.java)
    val shown = manager.activeNotifications.firstOrNull { it.id == id }
    val style =
      shown?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it.notification) }
        ?: NotificationCompat.MessagingStyle(Person.Builder().setName("You").build())
    if (isGroup) {
      style.setConversationTitle(spec.group)
      style.setGroupConversation(true)
    }
    if (style.messages.none { it.extras.getString(MESSAGE_ID) == spec.id }) {
      val added = NotificationCompat.MessagingStyle.Message(spec.words, spec.at, sender)
      added.extras.putString(MESSAGE_ID, spec.id)
      style.addMessage(added)
    }
    val words = genericWords(context, "chat")
    val public =
      NotificationCompat.Builder(context, CHANNEL).setSmallIcon(icon(context)).setContentTitle(appName(context)).setContentText(words).build()
    val builder =
      base(context, id, "chat", null, null, words, face, null, null)
        .setCategory(NotificationCompat.CATEGORY_MESSAGE)
        .setPublicVersion(public)
        .setStyle(style)
        // a group's tap opens the group, by its id: the sender's account would open their chat with the person, not the group
        .setContentIntent(if (isGroup) chatTap(context, id, null, spec.chat) else chatTap(context, id, spec.from))
    notify(context, id, builder)
  }

  /** `nid` is the push's: a chat's fixed words are a notification of their own for each alert, so one chat's opened alert never takes another's away. */
  fun showGeneric(context: Context, kind: String, nid: String? = null) {
    if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
      return
    }
    ensureChannel(context)
    val words = genericWords(context, kind)
    val id = if (kind == "chat") genericChatId(nid) else idOf("generic:$kind")
    // A chat's message is a person's, not the Sylo's: its fixed words go under the app's name, with no face of the Sylo's, and a tap opens the Chats page.
    if (kind == "chat") {
      val title = appName(context)
      val builder =
        base(context, id, kind, null, null, words, monogram(title), null, null)
          .setContentTitle(title)
          .setContentText(words)
          .setCategory(NotificationCompat.CATEGORY_MESSAGE)
          .setContentIntent(chatTap(context, id, null))
      notify(context, id, builder)
      return
    }
    val title = genericTitle(context)
    notify(context, id, base(context, id, kind, null, null, words, avatar(context, title), null, null).setContentTitle(title).setContentText(words))
  }

  fun clear(context: Context) {
    NotificationManagerCompat.from(context).cancelAll()
  }

  /**
   * The person signed out: the conversation shortcut (the Sylo's name and face) goes from the system's store, the copy the system caches for a
   * long-lived one (Android 11 and later) included. Never part of `clear`, which runs each time the app comes forward: removing it there would reset the
   * person's own settings for the conversation (Priority and the like) every time they open the app.
   */
  fun forget(context: Context) {
    NoticePrefs.clearLook(context)
    try {
      // a copy the person pinned to the home screen survives both removals below: it keeps the shortcut's id with nothing of the Sylo in it
      ShortcutManagerCompat.updateShortcuts(
        context,
        listOf(
          ShortcutInfoCompat.Builder(context, SHORTCUT_ID)
            .setShortLabel(genericTitle(context))
            .setIcon(IconCompat.createWithResource(context, context.applicationInfo.icon))
            .setIntent(tapIntentOf(context, "message", null, null, null, null))
            .build(),
        ),
      )
      ShortcutManagerCompat.removeAllDynamicShortcuts(context)
      ShortcutManagerCompat.removeLongLivedShortcuts(context, listOf(SHORTCUT_ID))
    } catch (error: Exception) {
      // a phone that won't take the call has nothing of ours it could hold
    }
  }

  // The fixed words for a kind, in the phone's language (res/values*/strings.xml, the words an FCM notification names too): a kind this build
  // doesn't know gets a message's.
  private fun genericWords(context: Context, kind: String): String =
    context.getString(
      when (kind) {
        "card" -> R.string.sylo_alert_card
        "task" -> R.string.sylo_alert_task
        "login" -> R.string.sylo_alert_login
        "device" -> R.string.sylo_alert_device
        "join" -> R.string.sylo_alert_join
        "review" -> R.string.sylo_alert_review
        "people" -> R.string.sylo_alert_people
        "ask" -> R.string.sylo_alert_ask
        "group" -> R.string.sylo_alert_group
        "chat" -> R.string.sylo_alert_chat
        else -> R.string.sylo_alert_message
      },
    )

  // The title of fixed words, "Your Sylo" in the phone's language.
  private fun genericTitle(context: Context): String = context.getString(R.string.sylo_alert_title)

  // The conversation shown for this chat now, with the new messages added after it; a message already in it (the same place in the chat) is not added again.
  private fun conversation(context: Context, id: Int, spec: NoticeSpec, face: Bitmap): NotificationCompat.MessagingStyle {
    val manager = context.getSystemService(NotificationManager::class.java)
    val shown = manager.activeNotifications.firstOrNull { it.id == id }
    val style =
      shown?.let { NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(it.notification) }
        ?: NotificationCompat.MessagingStyle(Person.Builder().setName("You").build())
    val sender = senderOf(context, spec.agent, face)
    val have = style.messages.map { it.extras.getInt(SEQ, -1) }.toSet()
    for (message in spec.messages) {
      if (message.seq in have) {
        continue
      }
      val added = NotificationCompat.MessagingStyle.Message(message.text, spec.at, sender)
      added.extras.putInt(SEQ, message.seq)
      style.addMessage(added)
    }
    return style
  }

  private fun base(context: Context, id: Int, kind: String, thread: String?, seq: Int?, publicWords: String, face: Bitmap, ask: String?, session: String?): NotificationCompat.Builder {
    val public =
      NotificationCompat.Builder(context, CHANNEL).setSmallIcon(icon(context)).setContentTitle(genericTitle(context)).setContentText(publicWords).build()
    return NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(icon(context))
      .setLargeIcon(face)
      .setCategory(if (kind == "message") NotificationCompat.CATEGORY_MESSAGE else NotificationCompat.CATEGORY_STATUS)
      .setPriority(NotificationCompat.PRIORITY_HIGH)
      .setDefaults(NotificationCompat.DEFAULT_ALL)
      .setAutoCancel(true)
      .setOnlyAlertOnce(false)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setPublicVersion(public)
      .setContentIntent(tapIntent(context, id, kind, thread, seq, ask, session))
  }

  private fun notify(context: Context, id: Int, builder: NotificationCompat.Builder) {
    NotificationManagerCompat.from(context).notify(id, builder.build())
  }

  // A tap opens the app at `<scheme>://notice?k=<kind>&t=<chat>&s=<place>`, or for a card `...&c=<ask>`, and for a coding session's `...&r=<session key>`,
  // which src/core/notifications/notice-link.ts turns into the chat at that message, or at that card, or into that session.
  private fun tapIntent(context: Context, id: Int, kind: String, thread: String?, seq: Int?, ask: String?, session: String?): PendingIntent =
    PendingIntent.getActivity(context, id, tapIntentOf(context, kind, thread, seq, ask, session), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

  private fun tapIntentOf(context: Context, kind: String, thread: String?, seq: Int?, ask: String?, session: String?): Intent {
    val uri =
      Uri.Builder().scheme(scheme(context)).authority("notice").appendQueryParameter("k", kind).apply {
        thread?.let { appendQueryParameter("t", it) }
        seq?.let { appendQueryParameter("s", it.toString()) }
        ask?.let { appendQueryParameter("c", it) }
        session?.let { appendQueryParameter("r", it) }
      }.build()
    return Intent(Intent.ACTION_VIEW, uri).setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
  }

  // A tap on a chat's alert: `<scheme>://notice?k=chat&p=<account>`, or without `p` for the fixed words, which open the Chats page.
  private fun chatTap(context: Context, id: Int, from: String?, group: String? = null): PendingIntent {
    val uri =
      Uri.Builder().scheme(scheme(context)).authority("notice").appendQueryParameter("k", "chat").apply {
        from?.takeIf { ACCOUNT.matches(it) }?.let { appendQueryParameter("p", it) }
        group?.let { GROUP.matchEntire(it) }?.let { appendQueryParameter("g", it.groupValues[1]) }
      }.build()
    val intent = Intent(Intent.ACTION_VIEW, uri).setPackage(context.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    return PendingIntent.getActivity(context, id, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  }

  // The app's own name, as the launcher shows it: the title of a chat's fixed words.
  private fun appName(context: Context): String = context.applicationInfo.loadLabel(context.packageManager).toString()

  private fun scheme(context: Context): String {
    val meta = context.packageManager.getApplicationInfo(context.packageName, android.content.pm.PackageManager.GET_META_DATA).metaData
    return meta?.getString(SCHEME_META) ?: "sylo"
  }

  // Your Sylo's face beside its words, as the conversation's sender and a card's or task's large icon: always a circle, as the system's own messaging
  // apps draw one. The look is the creature the person chose (NoticePrefs, kept by the app), a portrait shipped as sylo_avatar_<look>; a look with no
  // portrait here (a shape bot, a newer app's) and any name at all get a monogram, the name's first letter on a colour its name picks. A phone the app
  // has not told yet shows the hedgehog, the look a new Sylo starts with.
  private fun avatar(context: Context, name: String): Bitmap {
    val look = NoticePrefs.look(context) ?: DEFAULT_LOOK
    val portrait = if (LOOK.matches(look)) context.resources.getIdentifier("sylo_avatar_$look", "drawable", context.packageName) else 0
    val source = if (portrait == 0) null else BitmapFactory.decodeResource(context.resources, portrait)
    return if (source == null) monogram(name) else circle(source)
  }

  private fun circle(source: Bitmap): Bitmap {
    val side = minOf(source.width, source.height)
    val out = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(out)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    canvas.drawCircle(side / 2f, side / 2f, side / 2f, paint)
    paint.xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_IN)
    val from = Rect((source.width - side) / 2, (source.height - side) / 2, (source.width + side) / 2, (source.height + side) / 2)
    canvas.drawBitmap(source, from, Rect(0, 0, side, side), paint)
    return out
  }

  private fun monogram(name: String): Bitmap {
    val side = 192
    val out = Bitmap.createBitmap(side, side, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(out)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    paint.color = MONOGRAM_COLORS[(name.hashCode() and 0x7fffffff) % MONOGRAM_COLORS.size]
    canvas.drawCircle(side / 2f, side / 2f, side / 2f, paint)
    paint.color = 0xFFFFFFFF.toInt()
    paint.textAlign = Paint.Align.CENTER
    paint.typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
    val letter = Grapheme.letterOf(name)
    paint.textSize = side * 0.5f
    // a letter drawn wider than the circle's middle (an emoji or a flag) is made smaller to fit
    val wide = paint.measureText(letter)
    if (wide > side * 0.62f) {
      paint.textSize = paint.textSize * side * 0.62f / wide
    }
    canvas.drawText(letter, side / 2f, side / 2f - (paint.descent() + paint.ascent()) / 2f, paint)
    return out
  }

  // The sender, with the circle as the icon, and the Sylo one long-lived dynamic shortcut (one for all its chats, which keep their own notifications and
  // taps): the system shows a notification with both as a conversation (the person's circle at the left, the app's own mark as the small badge), which a
  // plain large icon never is. The shortcut is not kept out of the launcher's long-press menu: on Android 15 the system takes a shortcut with that
  // exclusion without a word and stores nothing, so the notification was not a conversation (measured on a device); the one menu entry is the cost.
  private fun senderOf(context: Context, name: String, face: Bitmap): Person {
    val icon = IconCompat.createWithBitmap(face)
    val person = Person.Builder().setName(name).setKey("sylo").setImportant(true).setIcon(icon).build()
    // A conversation is a notification with a shortcut from Android 11; before that the shortcut would only be a launcher entry with the Sylo's name.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
      return person
    }
    try {
      if (!ShortcutManagerCompat.pushDynamicShortcut(context, shortcutOf(context, name, icon, person))) {
        Log.w(TAG, "the conversation shortcut was not published")
      }
    } catch (error: Exception) {
      // a phone that won't take a shortcut still shows the circle, as a plain notification's large icon; only what went wrong is logged, never a name
      Log.w(TAG, "the conversation shortcut was not published: ${error.javaClass.simpleName}")
    }
    return person
  }

  private fun shortcutOf(context: Context, name: String, icon: IconCompat, person: Person): ShortcutInfoCompat =
    ShortcutInfoCompat.Builder(context, SHORTCUT_ID)
      .setShortLabel(name)
      .setLongLived(true)
      .setIcon(icon)
      .setPerson(person)
      .setIntent(tapIntentOf(context, "message", null, null, null, null))
      .build()

  private fun icon(context: Context): Int {
    val own = context.resources.getIdentifier("ic_stat_sylo", "drawable", context.packageName)
    return if (own != 0) own else context.applicationInfo.icon
  }

  private fun ensureChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
      return
    }
    val manager = context.getSystemService(NotificationManager::class.java)
    if (manager.getNotificationChannel(CHANNEL) == null) {
      manager.createNotificationChannel(NotificationChannel(CHANNEL, context.getString(R.string.sylo_alert_channel), NotificationManager.IMPORTANCE_HIGH))
    }
  }

  // A chat's fixed words, for the alert `nid`; one with no id (no task was started for it) shares the one id of such alerts.
  private fun genericChatId(nid: String?): Int = idOf(if (nid == null) "generic:chat" else "generic:chat:$nid")

  // The same chat and kind always get the same id, so a new message updates the notification on screen instead of adding another.
  private fun idOf(key: String): Int = key.hashCode() and 0x7fffffff
}
