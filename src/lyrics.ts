/** 本地「AI 歌词」：按风格 + 标题/提示词确定性生成，配合配乐节拍在歌词舞台逐行展示。 */
import type { MusicStyle } from './music';
import { hashString, mulberry32 } from './music';

export interface LyricLine {
  text: string;
  start: number;
  end: number;
}

const BPM: Record<MusicStyle, number> = { calm: 64, dream: 78, epic: 92, rain: 58 };

const TEMPLATES: Record<MusicStyle, string[]> = {
  calm: [
    '风把{img}吹成了诗',
    '{title} 停在光的边缘',
    '这一刻很轻 像雾',
    '我们把时间折进涟漪',
    '萤火经过 不问归期',
    '梦在远处 慢慢亮起',
    '{img} 落进安静的湖',
    '等一个不散的黄昏',
  ],
  dream: [
    '夜色为{img}镀上了银',
    '{title} 在梦的边缘旋转',
    '星星落进我的口袋',
    '云在海上写下你的名字',
    '流星替我们许了愿',
    '把月光折成一只纸船',
    '我们在银河里散步',
    '醒来之前 再唱一遍',
  ],
  epic: [
    '群山为{img}让开了路',
    '{title} 点燃了整片天空',
    '鼓声碾过沉睡的荒原',
    '火焰写下我们的名字',
    '风暴之中 我们向前',
    '星辰在背后列阵',
    '这一刻 世界开始回响',
    '{img} 的名字被刻进永恒',
  ],
  rain: [
    '雨落在{img}的窗前',
    '{title} 被雾气轻轻藏起',
    '街灯晕开你的侧脸',
    '伞下有一整个夏天',
    '雨滴把心事敲成节奏',
    '远处的车灯慢慢漂过',
    '水洼里倒映着旧时光',
    '等雨停 也等你',
  ],
};

function keyWord(title: string, prompt: string): string {
  const src = (prompt || title || '').replace(/[，,。.！!？?、\s]/g, ' ');
  const parts = src.split(' ').filter((w) => w.length >= 2);
  return parts.length ? parts[0].slice(0, 6) : '这张照片';
}

/** 确定性歌词 + 时间轴（循环总时长 = 所有行之和） */
export function generateLyrics(title: string, prompt: string, style: MusicStyle): LyricLine[] {
  const rng = mulberry32(hashString(`${title}|${prompt}|${style}|lyric`));
  const pool = [...TEMPLATES[style]];
  // 确定性洗牌，但保留第一行以标题开场
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  const first = pool[0];
  const rest = pool.slice(1);
  rest.sort(() => 0); // noop keep order
  const lines = [first, ...rest];
  const img = keyWord(title, prompt);
  const beat = 60 / BPM[style];
  const lineDur = beat * 8;
  let t = 0;
  return lines.map((tpl) => {
    const text = tpl.replaceAll('{title}', title || 'SplatCard').replaceAll('{img}', img);
    const line: LyricLine = { text, start: t, end: t + lineDur };
    t += lineDur;
    return line;
  });
}

export function lyricTotal(lines: LyricLine[]): number {
  return lines.length ? lines[lines.length - 1].end : 0;
}
