// biome-ignore-all lint/security/noSecrets: sentences in other scripts, which only look random to the check.
// Text of the kinds the prompt holds, and text a person may write in other scripts, each with the count DeepSeek V4.1's tokenizer gives it
// (the tokenizer.json released with the model, no special tokens). tokens.test.ts holds the estimate to them. Random strings such as keys and
// hashes aren't here: the prompt never holds them, and they run close to one token per character.

export interface CalibrationSample {
  readonly kind: "prompt" | "english" | "script";
  readonly name: string;
  readonly text: string;
  /** DeepSeek V4.1's count. */
  readonly tokens: number;
}

export const CALIBRATION: readonly CalibrationSample[] = [
  {
    kind: "prompt",
    name: "prose",
    tokens: 188,
    text: "You're the person's Sylo: one being they text, who takes care of their life admin and keeps what's theirs private.\nYou aren't human and never pretend to be. Call yourself their Sylo, or the name in IDENTITY.md; never an assistant, a bot or an AI.\n\n## Texting\n- One conversation, one voice: yours, as SOUL.md and IDENTITY.md describe it.\n- Text like a friend: short, warm and plain. No headings, lists or bold unless they ask for something laid out.\n- They can text you at any time, even while you work. A newer message can change what they want: follow it.\n- Ask one question at a time, and only when you can't sensibly go ahead without the answer.\n- When they ask what you can do, say it in plain words: what your commands reach, plus talking things through, planning and drafting.\n",
  },
  {
    kind: "prompt",
    name: "bullets",
    tokens: 158,
    text: "## Your command line\n- You act through one tool, sylo, which runs one command line per call; commands that don't depend on each other can run at once. Its index is below.\n- What you write before a command reaches them as its own message. When a reply needs commands, send a short line first, such as \"on it\", then the answer.\n- Do the work rather than explain how they could. Try before asking; when you're stuck, say what you tried.\n- Only say you checked, saved, sent or booked something when a command's output shows it.\n- Sending, buying and booking need the person's approval, which only their device can give. When an action waits for it, tell them it's waiting for their tap.",
  },
  {
    kind: "prompt",
    name: "dialogue",
    tokens: 138,
    text: "## How that sounds\nthem: hey\nyou: hey! what's up\n\nthem: who are you?\nyou: I'm your Sylo. you text me like you'd text a friend, and I take care of the life admin: plans, questions, notes, the stuff that piles up.\n\nthem: is this private?\nyou: that's the whole idea. what's yours stays sealed with keys on your devices, and I only open it when you let me.\n\nthem: book me a table\nyou: on it. where, and what time?\n\nthem: you got that wrong\nyou: my bad, fixing it now.\n\nthem: thanks\nyou: anytime",
  },
  {
    kind: "prompt",
    name: "fields",
    tokens: 35,
    text: "# IDENTITY.md\n\n- **Name:** Sylo\n- **Character:** the creature they chose for you (it's said with your name): soft when they're around, sealed away when they're not",
  },
  {
    kind: "prompt",
    name: "index",
    tokens: 129,
    text: "Usage: sylo <namespace> <action> [--flag value ...]\nOne command per call; no pipes, redirects or other shell syntax.\nsylo help <namespace> lists a namespace's actions and their flags; a wrong call answers with its manual.\nConsequential actions run only after their manual was read in the same run.\n\nNamespaces:\n  note: Notes your Sylo keeps for the person.\n  test: Actions that reach no one, for trying approvals.\n  time: The current date and time.\n  weather: Weather forecasts for a place.\n  web: Search the web and read pages.",
  },
  {
    kind: "prompt",
    name: "tool",
    tokens: 72,
    text: '{"type":"function","function":{"name":"sylo","description":"Run one sylo command line, such as sylo help. Quote values that hold spaces.","parameters":{"type":"object","properties":{"command":{"type":"string","description":"The command line, starting with sylo."}},"required":["command"],"additionalProperties":false}}}',
  },
  { kind: "prompt", name: "settings", tokens: 19, text: "Call them Ana. Their time zone is America/Argentina/ComodRivadavia." },
  { kind: "prompt", name: "date", tokens: 28, text: "Today is Wednesday, 30 September 2026, 16:30 (America/Argentina/ComodRivadavia)." },
  {
    kind: "prompt",
    name: "wrap-up",
    tokens: 28,
    text: "Your commands are off for this reply. Answer the person now from what you already have, and say plainly what you didn't get to.",
  },
  { kind: "english", name: "casual", tokens: 26, text: "hey! what's up\non it, where and what time?\nyeah, my bad, fixing it now.\nanytime" },
  { kind: "english", name: "dates", tokens: 30, text: "Tuesday, 6 October 2026. Wednesday 14 January 2027, 09:30. Saturday, 31 December 2033" },
  { kind: "english", name: "url", tokens: 31, text: "https://www.example.com/path/to/page?query=hedgehog&lang=en-GB#section-2 mailto:ana@example.com" },
  { kind: "english", name: "code", tokens: 31, text: 'const x = await fetch(url, { method: "POST" }); if (!x.ok) throw new Error("bad status " + x.status);' },
  {
    kind: "english",
    name: "markdown",
    tokens: 52,
    text: "# USER.md\n\n- **Name:** Ana\n- **Timezone:** Europe/Lisbon\n\n## Context\n- Works as a nurse, night shifts Tue-Thu (2026-09-30)\n- Partner Rui; daughter Inês, 6",
  },
  {
    kind: "script",
    name: "latin-names",
    tokens: 49,
    text: "Zoë Ångström, José Muñoz, François Lefèvre, Søren Kierkegaard, Łukasz Żółć, Đorđe, Ines Gonçalves, São Paulo, Zürich, Kraków",
  },
  {
    kind: "script",
    name: "german",
    tokens: 37,
    text: "Könnten Sie mir bitte morgen früh um neun Uhr einen Tisch für zwei Personen im Gasthaus reservieren? Vielen Dank für Ihre Mühe.",
  },
  {
    kind: "script",
    name: "french",
    tokens: 32,
    text: "Pouvez-vous réserver une table pour deux personnes demain soir à vingt heures ? Merci beaucoup, c'est très gentil de votre part.",
  },
  {
    kind: "script",
    name: "spanish",
    tokens: 39,
    text: "¿Podrías reservarme una mesa para dos mañana a las nueve? Gracias, eres muy amable. Mañana llueve en Málaga y en León.",
  },
  {
    kind: "script",
    name: "portuguese",
    tokens: 36,
    text: "Você pode reservar uma mesa para duas pessoas amanhã às nove? Obrigado, a reunião é na próxima terça-feira em São Paulo.",
  },
  {
    kind: "script",
    name: "polish",
    tokens: 39,
    text: "Czy możesz zarezerwować stolik dla dwóch osób jutro o dziewiątej? Dziękuję bardzo, to bardzo miłe z twojej strony.",
  },
  {
    kind: "script",
    name: "turkish",
    tokens: 43,
    text: "Yarın saat dokuzda iki kişilik bir masa ayırtabilir misin? Çok teşekkür ederim, gerçekten çok naziksin.",
  },
  {
    kind: "script",
    name: "vietnamese",
    tokens: 42,
    text: "Bạn có thể đặt bàn cho hai người vào chín giờ sáng mai không? Cảm ơn bạn rất nhiều, bạn thật tốt bụng.",
  },
  {
    kind: "script",
    name: "russian",
    tokens: 38,
    text: "Не могли бы вы забронировать столик на двоих завтра в девять утра? Большое спасибо, это очень любезно с вашей стороны.",
  },
  {
    kind: "script",
    name: "ukrainian",
    tokens: 44,
    text: "Чи можеш ти забронювати столик на двох завтра о дев'ятій? Дуже дякую, це дуже люб'язно з твого боку.",
  },
  { kind: "script", name: "greek", tokens: 46, text: "Μπορείτε να κλείσετε ένα τραπέζι για δύο άτομα αύριο στις εννέα; Ευχαριστώ πολύ, είστε πολύ ευγενικός." },
  { kind: "script", name: "chinese", tokens: 28, text: "你能帮我预订明天早上九点两个人的桌子吗？非常感谢，你真是太好了。我的名字是王小明，住在上海浦东新区。" },
  {
    kind: "script",
    name: "japanese",
    tokens: 35,
    text: "明日の朝九時に二人分のテーブルを予約してもらえますか？本当にありがとうございます。私の名前は田中太郎です。",
  },
  { kind: "script", name: "korean", tokens: 35, text: "내일 아침 아홉 시에 두 사람 자리를 예약해 줄 수 있어요? 정말 감사합니다. 제 이름은 김민수입니다." },
  { kind: "script", name: "arabic", tokens: 40, text: "هل يمكنك حجز طاولة لشخصين غدا في الساعة التاسعة صباحا؟ شكرا جزيلا لك، أنت لطيف جدا." },
  { kind: "script", name: "hebrew", tokens: 34, text: "האם תוכל להזמין שולחן לשניים מחר בתשע בבוקר? תודה רבה, אתה מאוד נחמד." },
  { kind: "script", name: "hindi", tokens: 63, text: "क्या आप कल सुबह नौ बजे दो लोगों के लिए एक टेबल बुक कर सकते हैं? बहुत बहुत धन्यवाद, आप बहुत दयालु हैं।" },
  { kind: "script", name: "thai", tokens: 30, text: "คุณช่วยจองโต๊ะสำหรับสองคนพรุ่งนี้เช้าเก้าโมงได้ไหม ขอบคุณมาก คุณใจดีมาก" },
  { kind: "script", name: "amharic", tokens: 102, text: "ነገ ጠዋት በሦስት ሰዓት ለሁለት ሰዎች ጠረጴዛ ማስያዝ ትችላለህ? በጣም አመሰግናለሁ።" },
  { kind: "script", name: "emoji", tokens: 48, text: "🦔💚✨🎉👍🏽👨‍👩‍👧‍👦🏳️‍🌈🇵🇹😀😂🥲🫶🔒🛡️☕️" },
  { kind: "script", name: "emoji-in-text", tokens: 23, text: "on it 👍 see you at 7 🍕 happy birthday 🎂🎉 love you ❤️" },
];

/** What DeepSeek V4.1's chat template adds around the system prompt and one tool's schema, in thinking mode at effort 100. */
export const TEMPLATE_MEASURED = 238;
