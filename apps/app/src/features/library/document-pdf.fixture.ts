/** A summary report of a podcast, as your Sylo writes one: a `sylo-page` head, numbered sections, a table, a list, a quote, code and sources. */
export const PODCAST_PAGE = `:::sylo-page
template: explain
kicker: Podcast summary
title: What the guests said about sleep
accent: about sleep
lede: Three guests, ninety minutes, and one idea that came back every time: *sleep is the cheapest thing you can fix*.
credits: The Long Game, episode 214. Summary written from the transcript.
tone: ocean
stat: 90 min | Length
stat: 3 | Guests
stat: 12 | Claims checked
source: The Long Game, episode 214 | https://example.com/podcast/214
source: Sleep and memory, a review | https://www.example.org/papers/sleep-memory
ask: What did the sleep researcher recommend?
ask: Which claims were weakest?
:::

## The short version

Everyone agreed on **three things**: a fixed wake time, a cooler room and no screens in the last hour. The *disagreement* was about naps.

- Fixed wake time, seven days a week
- Room at 18 to 19 degrees
  - Blackout curtains help
  - A fan counts as cooling
- No screens in the last hour

## Who said what

| Guest | Role | Main claim | Evidence |
| --- | :---: | --- | ---: |
| Dr. Amara Okafor | Sleep researcher | A fixed wake time matters more than bedtime | 14 studies |
| Lucas Brandt | Coach | Naps over 30 minutes hurt night sleep | 2 studies |
| Ines Duarte | Nurse | Night shifts need a light plan, not willpower | 5 studies |

> The cheapest thing you can fix is the thing you do every day.

## Try it tonight

1. Pick a wake time and keep it for a week.
2. Set the room to 18 degrees.
3. Put the phone in another room.

\`\`\`
wake: 06:30
lights out: 22:45
\`\`\`

---

Read the full transcript in the sources below.
`;

/** A plain document: no page head, a title, a table that is wider than its words, and a list. */
export const PLAIN_REPORT = `# Quarterly notes

Short intro with a [link](https://example.com/notes) and \`inline code\`.

## Numbers

| Region | Q1 | Q2 | Q3 | Q4 |
| --- | ---: | ---: | ---: | ---: |
| North | 10 | 12 | 14 | 15 |
| South | 8 | 9 | 7 | 11 |
| East and the long coast | 21 | 22 | 25 | 30 |

## Next

- [x] Send the report
- [ ] Book the review
`;

/** A plain document with a table of nine columns: every one a short word or number, a few with a longer note, as a log of episodes is. */
export const WIDE_TABLE_DOC = `# Appendix

All the data in this document is made up, for layout only.

### Table 1: Episode log

| Episode | Date | Guest | Length | Views | Topic one | Topic two | Topic three | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 01 | 2024-03-01 | A. Rao | 1h 55m | 1.2M | Compute | Safety | Open source | Pilot episode |
| 02 | 2024-03-08 | B. Lin | 1h 12m | 840K | Chips | Supply chain | Pricing | Audio fixed after launch |
| 03 | 2024-03-15 | C. Mensah | 2h 04m | 2.1M | Agents | Evaluation | Hiring | Long intro, cut in the clip |
| 04 | 2024-03-22 | D. Okafor | 58m | 410K | Search | Ads | Trust | Ended early, mics failed |
| 05 | 2024-03-29 | E. Petrov | 1h 40m | 1.6M | Robotics | Labour | Regulation | Recorded with a live audience |
| 06 | 2024-04-05 | F. Nakamura | 1h 21m | 970K | Data | Licensing | Copyright | Second appearance |
| 07 | 2024-04-12 | G. Silva | 2h 15m | 3.0M | Scaling | Energy | Costs | Most shared of the year |

### The words under it

The table above is wider than a sheet of paper is tall, so it is set small, or on a page of its own.
`;

/** Chinese, Japanese and Korean, alone and among English words, in a heading, a list, a table, a quote and a page's own head. */
export const CJK_PAGE = `:::sylo-page
template: explain
kicker: 睡眠指南
title: Sleep 睡眠と休息のガイド
accent: 睡眠と休息のガイド
lede: 三位嘉宾,九十分钟,一个反复出现的想法:*睡眠是最便宜的健康投资*。
credits: 来源: The Long Game 第214期。
tone: ocean
stat: 90分 | 時間
stat: 3명 | 게스트
source: 睡眠と記憶 | https://example.com/sleep
ask: 수면에 대해 더 알려 주세요
:::

## 简短的结论

大家都同意三件事:固定的起床时间、更凉爽的房间,以及睡前一小时不看屏幕。关于午睡的看法则不一致,Dr. Okafor 认为不要超过 30 分钟。

- 毎日同じ時間に起きる
- 部屋を18度から19度に保つ
- 잠자기 전 한 시간은 화면을 보지 않기

## 谁说了什么

| 嘉宾 | 角色 | 主要观点 |
| --- | --- | --- |
| Okafor 博士 | 睡眠研究员 | 固定的起床时间比就寝时间更重要 |
| 山田さん | コーチ | 30分以上の昼寝は夜の睡眠を妨げる |
| 김민수 | 간호사 | 교대 근무에는 의지가 아니라 빛의 계획이 필요하다 |

> 你每天做的事,才是你最便宜能改进的事。

## 今晚试试

1. 选一个起床时间,坚持一周。
2. 把房间调到 18 度。
3. 手机放到另一个房间。
`;
