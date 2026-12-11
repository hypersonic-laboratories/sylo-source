/**
 * The emoji a reaction can be, by group, for the full picker behind the reaction pill's + on a computer (./HoverActions.tsx). Each group has its
 * tab's glyph and its heading; the order is the usual one. Emoji up to Unicode's Emoji 13 only, which every system the app runs on draws; no
 * skin tones (a long press for them is a phone's way, and a reaction reads the same without one).
 *
 * Any emoji is a reaction your Sylo takes (client protocol: at most 16 code points, no control characters), so this is a list to choose from,
 * not a rule.
 */
import { t } from "@lingui/core/macro";

export type EmojiGroup = { tab: string; title: string; emoji: readonly string[] };

const list = (s: string): readonly string[] => s.split(" ").filter((e) => e.length > 0);

const FACES = list(
  "😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😙 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🤫 🤔 🤐 🤨 😐 😑 😶 😏 😒 🙄 😬 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🤧 🥵 🥶 🥴 😵 🤯 🤠 🥳 😎 🤓 🧐 😕 😟 🙁 😮 😯 😲 😳 🥺 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 💩 🤡 👻 👽 🤖 😺 😸 😹 😻 😼 😽 🙀 😿 😾",
);
const HANDS = list(
  "👋 🤚 🖐️ ✋ 🖖 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👈 👉 👆 👇 ☝️ 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💅 🤳 💪 🦾 👀 👁️ 👅 👄 🧠 👶 🧒 👦 👧 🧑 👱 👨 🧔 👩 🧓 👴 👵 🙋 🙇 🤦 🤷 💁 🙆 🙅 🙎 🙍 💃 🕺 🏃 🚶 🧍 🧎",
);
const HEARTS = list(
  "❤️ 🧡 💛 💚 💙 💜 🤎 🖤 🤍 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 ✅ ☑️ ✔️ ❌ ❎ ➕ ➖ ❓ ❗ ‼️ ⁉️ 💯 🔥 ✨ ⭐ 🌟 💫 💥 💢 💤 💬 💭 ♻️ ⚠️ 🚫 ⛔ 🔔 🎵 🎶 ➡️ ⬅️ ⬆️ ⬇️ 🔁 🆗 🆒 🆕 🆓 ☮️ ☯️ ♾️",
);
const NATURE = list(
  "🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🦇 🐺 🐗 🐴 🦄 🐝 🐛 🦋 🐌 🐞 🐜 🐢 🐍 🦎 🐙 🦑 🦀 🐡 🐠 🐟 🐬 🐳 🐋 🦈 🐊 🐅 🐆 🦓 🦍 🐘 🦛 🦏 🐪 🦒 🦘 🐄 🐎 🐖 🐑 🦙 🐐 🦌 🐕 🐩 🐈 🐓 🦃 🦚 🦜 🦢 🦩 🕊️ 🐇 🦝 🦨 🦡 🦦 🦥 🐿️ 🦔 🌵 🎄 🌲 🌳 🌴 🌱 🌿 ☘️ 🍀 🍁 🍂 🍃 🍄 🌷 🌹 🥀 🌺 🌸 🌼 🌻 🌞 🌝 🌚 🌙 🌎 🪐 ☀️ 🌤️ ⛅ 🌧️ ⛈️ ❄️ ☃️ ⛄ 🌈 🌊",
);
const FOOD = list(
  "🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍈 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🍆 🥑 🥦 🥬 🥒 🌶️ 🌽 🥕 🧄 🧅 🥔 🍠 🥐 🥯 🍞 🥖 🥨 🧀 🥚 🍳 🧈 🥞 🧇 🥓 🥩 🍗 🍖 🌭 🍔 🍟 🍕 🥪 🥙 🧆 🌮 🌯 🥗 🥘 🍝 🍜 🍲 🍛 🍣 🍱 🥟 🍤 🍙 🍚 🍘 🍥 🥠 🍢 🍡 🍧 🍨 🍦 🥧 🧁 🍰 🎂 🍮 🍭 🍬 🍫 🍿 🍩 🍪 🌰 🥜 🍯 🥛 ☕ 🍵 🧃 🥤 🍶 🍺 🍻 🥂 🍷 🥃 🍸 🍹 🧉 🍾 🧊",
);
const ACTIVITY = list(
  "⚽ 🏀 🏈 ⚾ 🥎 🎾 🏐 🏉 🥏 🎱 🏓 🏸 🏒 🏑 🥍 🏏 🥅 ⛳ 🏹 🎣 🥊 🥋 🎽 🛹 🛷 ⛸️ 🥌 🎿 🏂 🏋️ 🤸 🤺 🏄 🏊 🚴 🧘 🏆 🥇 🥈 🥉 🏅 🎖️ 🎗️ 🎫 🎟️ 🎪 🎭 🎨 🎬 🎤 🎧 🎼 🎹 🥁 🎷 🎺 🎸 🎻 🎲 ♟️ 🎯 🎳 🎮 🎰 🧩",
);
const TRAVEL = list(
  "🚗 🚕 🚙 🚌 🚎 🏎️ 🚓 🚑 🚒 🚐 🚚 🚛 🚜 🛴 🚲 🛵 🏍️ 🚨 🚡 🚠 🚃 🚄 🚅 🚂 🚆 🚇 🚉 ✈️ 🛫 🛬 🛩️ 💺 🛰️ 🚀 🛸 🚁 🛶 ⛵ 🚤 🛳️ ⛴️ 🚢 ⚓ ⛽ 🚧 🚦 🗺️ 🗿 🗽 🗼 🏰 🏯 🏟️ 🎡 🎢 🎠 ⛲ ⛱️ 🏖️ 🏝️ 🏜️ 🌋 ⛰️ 🏔️ 🗻 🏕️ ⛺ 🏠 🏡 🏘️ 🏗️ 🏭 🏢 🏬 🏥 🏦 🏨 🏪 🏫 💒 🏛️ ⛪ 🕌 🕍 ⛩️ 🌅 🌄 🌠 🎇 🎆 🌇 🌆 🏙️ 🌃 🌌 🌉 🌁",
);
const OBJECTS = list(
  "⌚ 📱 💻 ⌨️ 🖥️ 🖨️ 🖱️ 💾 💿 📷 📸 📹 🎥 📞 ☎️ 📺 📻 🎙️ ⏰ ⏳ 🔋 🔌 💡 🔦 🕯️ 💸 💵 💰 💳 💎 ⚖️ 🔧 🔨 🛠️ ⚙️ 🔩 🧲 🧰 🔮 📿 🔭 🔬 💊 🩹 🧬 🧪 🌡️ 🧹 🧺 🧻 🛁 🔑 🗝️ 🚪 🛋️ 🛏️ 🧸 🖼️ 🛍️ 🛒 🎁 🎈 🎏 🎀 🎊 🎉 🏮 ✉️ 📩 📨 📧 💌 📦 🏷️ 📬 📮 📜 📄 📊 📈 📉 🗒️ 🗓️ 📅 📋 📁 📂 🗂️ 📰 📓 📒 📕 📗 📘 📙 📚 📖 🔖 🔗 📎 📐 📏 📌 📍 ✂️ 🖊️ 🖌️ 🖍️ 📝 ✏️ 🔍 🔎 🔐 🔒 🔓",
);

/** The picker's groups, in order: each its tab's glyph, its heading and its emoji. */
export function emojiGroups(): readonly EmojiGroup[] {
  return [
    { tab: "😀", title: t`Smileys & People`, emoji: FACES },
    { tab: "👋", title: t`Hands & Body`, emoji: HANDS },
    { tab: "❤️", title: t`Hearts & Symbols`, emoji: HEARTS },
    { tab: "🐶", title: t`Animals & Nature`, emoji: NATURE },
    { tab: "🍕", title: t`Food & Drink`, emoji: FOOD },
    { tab: "⚽", title: t`Activities`, emoji: ACTIVITY },
    { tab: "🚀", title: t`Travel & Places`, emoji: TRAVEL },
    { tab: "✨", title: t`Objects`, emoji: OBJECTS },
  ];
}
