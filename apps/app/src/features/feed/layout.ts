/** The post's numbers: a 32 pt icon and the `title.card` headline on the phone, a 40 pt icon and `title.2` on the wide web, with the room between posts. */
export type PostLayout = {
  icon: number;
  /** Beside the icon. */
  gap: number;
  headline: "title.card" | "title.2";
  /** Between one post and the next: about 40 on a phone, 80 on the wide web. */
  between: number;
};

const PHONE: PostLayout = { icon: 32, gap: 12, headline: "title.card", between: 40 };
const WIDE: PostLayout = { icon: 40, gap: 16, headline: "title.2", between: 80 };

export const postLayout = (wide: boolean): PostLayout => (wide ? WIDE : PHONE);
