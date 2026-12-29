// ============================================================
// 时轴编辑器数据层：切片(段) ↔ 纯文本行配对、`[`/`]` 打点、段内切字，以及与自定义歌词 v2 记录的互转。
// 刻意不碰 DOM / audio / localStorage，这样 tests/lyric-timing-editor-model.test.js 能在 Node 里直接跑真函数。
// 时间统一用秒（与歌词解析层一致），界面上的 ms 只在渲染时换算。
var LT_ED_MAX_SEGMENTS = 4000;
// 两条下限，各有归属：0.05 是结构下限（字级时长、往返解析都不允许出现倒挂/零长），
// 0.2 是手动切片下限——50ms 的一行渲染出来就是跳句，听感上等于点错，模型层直接拒绝。
var LT_ED_MIN_SPAN_SEC = 0.05;
var LT_ED_MIN_MANUAL_SPAN_SEC = 0.2;
// 中日韩泰文用单字作为逐字单位，拉丁与西里尔用整词。这里用 code point 区间而不是字面正则：
// 拼接作用域里的非 ASCII 字面量在个别编码环节会被重排，导致字符类报 "Range out of order"。
var LT_ED_CJK_RANGES = [[0x3040, 0x30ff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xf900, 0xfaff], [0xac00, 0xd7af], [0x0e00, 0x0e7f]];
function ltEdIsCjkChar(ch) {
  var code = String(ch || '').codePointAt(0) || 0;
  for (var i = 0; i < LT_ED_CJK_RANGES.length; i += 1) {
    if (code >= LT_ED_CJK_RANGES[i][0] && code <= LT_ED_CJK_RANGES[i][1]) return true;
  }
  return false;
}

function ltEdClampTime(value) {
  var num = Number(value);
  if (!isFinite(num) || num < 0) return 0;
  return Math.round(num * 1000) / 1000;
}
function ltEdSplitTextLines(text) {
  return String(text || '').split(/\r?\n+/).map(function (line) { return line.trim(); }).filter(function (line) { return line; });
}
function ltEdClockMs(seconds) {
  var total = Math.max(0, Number(seconds) || 0);
  var mins = Math.floor(total / 60);
  var secs = Math.floor(total % 60);
  var ms = Math.round((total - Math.floor(total)) * 1000);
  if (ms >= 1000) { ms = 0; secs += 1; }
  if (secs >= 60) { secs -= 60; mins += 1; }
  return String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0') + '.' + String(ms).padStart(3, '0');
}
function ltEdSpanLabel(start, end) {
  return ltEdClockMs(start) + ' – ' + ltEdClockMs(end);
}
// LRC 只有百分秒位，单独写出来而不是从 ms 时钟截断，避免以后改精度时悄悄截掉一位。
function ltEdLrcClock(seconds) {
  var total = Math.max(0, Number(seconds) || 0);
  var centis = Math.round((total - Math.floor(total)) * 100);
  var secs = Math.floor(total);
  if (centis >= 100) { centis = 0; secs += 1; }
  var minutes = Math.floor(secs / 60);
  secs = secs % 60;
  return String(minutes).padStart(2, '0') + ':' + String(secs).padStart(2, '0') + '.' + String(centis).padStart(2, '0');
}

// 第 k 个切片对应文本按换行切分后的第 k 个非空行；多出来的行排在尾部标成"未打点"，
// 多出来的切片留空文本可就地输入。叠词/副歌由用户多打切片，这里不做智能猜测。
function ltEdPairSegments(segments, textLines) {
  var segs = (Array.isArray(segments) ? segments : []).slice().sort(function (a, b) {
    return (Number(a && a.start) || 0) - (Number(b && b.start) || 0);
  });
  var lines = Array.isArray(textLines) ? textLines : ltEdSplitTextLines('');
  var rows = [];
  var count = Math.max(segs.length, lines.length);
  for (var i = 0; i < count; i += 1) {
    var segment = segs[i] || null;
    var text = typeof lines[i] === 'string' ? lines[i] : '';
    if (segment && text) rows.push({ kind: 'pair', index: i, segment: segment, text: text });
    else if (segment) rows.push({ kind: 'empty-text', index: i, segment: segment, text: '' });
    else rows.push({ kind: 'untimed', index: i, segment: null, text: text });
  }
  return rows;
}
function ltEdPairingSummary(rows) {
  var out = { pairs: 0, emptyText: 0, untimed: 0 };
  (Array.isArray(rows) ? rows : []).forEach(function (row) {
    if (row.kind === 'pair') out.pairs += 1;
    else if (row.kind === 'empty-text') out.emptyText += 1;
    else out.untimed += 1;
  });
  return out;
}

// 打点状态机：pending.start 是已按下 `[` 但还没 `]` 的段首。
// 乱序（段尾不晚于段首）必须拒绝，否则导出的时间戳会倒挂，播放器直接跳到下一句。
function ltEdBeginSegment(pending, cursor) {
  var start = ltEdClampTime(cursor);
  return { start: start, words: [] };
}
function ltEdCommitSegment(pending, segments, cursor) {
  if (!pending || !(Number(pending.start) >= 0)) return { ok: false, reason: 'no-start', segments: segments };
  var list = Array.isArray(segments) ? segments.slice() : [];
  if (list.length >= LT_ED_MAX_SEGMENTS) return { ok: false, reason: 'too-many', segments: list };
  var start = ltEdClampTime(pending.start);
  var end = ltEdClampTime(cursor);
  if (end - start < LT_ED_MIN_MANUAL_SPAN_SEC) return { ok: false, reason: 'too-short', segments: list };
  for (var i = 0; i < list.length; i += 1) {
    if (start < ltEdClampTime(list[i].end) && end > ltEdClampTime(list[i].start)) {
      return { ok: false, reason: 'overlap', segments: list };
    }
  }
  var words = Array.isArray(pending.words) ? pending.words.slice() : [];
  var segment = { id: ltEdMakeId(list, start), start: start, end: end, words: words };
  list.push(segment);
  list.sort(function (a, b) { return a.start - b.start; });
  return { ok: true, segments: list, index: ltEdFindSegmentIndex(list, segment.id) };
}
function ltEdMakeId(segments, start) {
  var base = 's' + Math.round(start * 1000).toString(36);
  var seen = {};
  (segments || []).forEach(function (item) { if (item && item.id) seen[item.id] = true; });
  var id = base;
  var n = 1;
  while (seen[id]) { id = base + '-' + (n += 1); }
  return id;
}
function ltEdFindSegmentIndex(segments, id) {
  var list = Array.isArray(segments) ? segments : [];
  for (var i = 0; i < list.length; i += 1) if (list[i] && list[i].id === id) return i;
  return -1;
}
function ltEdDeleteSegment(segments, id) {
  var index = ltEdFindSegmentIndex(segments, id);
  if (index < 0) return null;
  var list = segments.slice();
  var removed = list.splice(index, 1)[0];
  return { segments: list, removed: removed };
}
// 拖动边界后必须重新排序：把某段段首拖到前一段之后，等价于制造倒挂。
function ltEdMoveBoundary(segments, id, edge, time) {
  var list = (Array.isArray(segments) ? segments : []).map(function (item) { return Object.assign({}, item); });
  var index = ltEdFindSegmentIndex(list, id);
  if (index < 0) return { ok: false, reason: 'missing', segments: list };
  var value = ltEdClampTime(time);
  var segment = list[index];
  if (edge === 'start') {
    if (value > segment.end - LT_ED_MIN_MANUAL_SPAN_SEC) return { ok: false, reason: 'too-short', segments: list };
    if (index > 0 && value < list[index - 1].end) return { ok: false, reason: 'overlap', segments: list };
    segment.start = value;
  } else {
    if (value < segment.start + LT_ED_MIN_MANUAL_SPAN_SEC) return { ok: false, reason: 'too-short', segments: list };
    if (index + 1 < list.length && value > list[index + 1].start) return { ok: false, reason: 'overlap', segments: list };
    segment.end = value;
  }
  return { ok: true, segments: list };
}
// 未打点的行可以在**任意行号**上补一段，不只是尾部追加：严格下标配对下，漏一刀会让后面每一行都错配，
// 所以这里按间隙中点放新段，把后续行的配对整体推回正确位置。间隙容不下的（相邻两段贴死）明确拒绝，
// 让用户先挪边界而不是默默生成一个倒挂段。
function ltEdInsertSegmentAtRow(segments, rowIndex, durationHint) {
  var list = (Array.isArray(segments) ? segments : []).slice().sort(function (a, b) { return a.start - b.start; });
  var at = Math.max(0, Math.min(Number(rowIndex) || 0, list.length));
  var prev = at > 0 ? list[at - 1] : null;
  var next = list[at] || null;
  var hint = Number(durationHint) > 0 ? Number(durationHint) : 4;
  var gapStart = prev ? ltEdClampTime(prev.end) : 0;
  var gapEnd = next ? ltEdClampTime(next.start) : ltEdClampTime(gapStart + hint);
  var gap = gapEnd - gapStart;
  if (gap < LT_ED_MIN_MANUAL_SPAN_SEC) return { ok: false, reason: 'gap-too-small', segments: list };
  var span = Math.min(gap, hint);
  var center = (gapStart + gapEnd) / 2;
  var start = ltEdClampTime(center - span / 2);
  var end = ltEdClampTime(center + span / 2);
  var segment = { id: ltEdMakeId(list, start), start: start, end: end, words: [] };
  list.splice(at, 0, segment);
  return { ok: true, segments: list, inserted: segment };
}

// 段内切字的文本单位：中日韩泰按字，拉丁西里尔按词。
function ltEdSplitTokens(text) {
  var raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return [];
  var tokens = [];
  var buf = '';
  var chars = Array.from(raw);
  for (var i = 0; i < chars.length; i += 1) {
    var ch = chars[i];
    if (ch === ' ') { if (buf) { tokens.push(buf); buf = ''; } continue; }
    if (ltEdIsCjkChar(ch)) { if (buf) { tokens.push(buf); buf = ''; } tokens.push(ch); continue; }
    buf += ch;
  }
  if (buf) tokens.push(buf);
  return tokens;
}
function ltEdSegmentTokens(segment, text) {
  if (segment && Array.isArray(segment.words) && segment.words.length) {
    return segment.words.map(function (word) { return String(word.text || ''); });
  }
  return ltEdSplitTokens(text);
}
// 均分兜底：没手打逐字点也要能出合法 YRC，否则逐字导出整段是空的。
function ltEdEvenWords(segment, text) {
  var tokens = ltEdSplitTokens(text);
  if (!tokens.length || !segment) return [];
  var span = Math.max(LT_ED_MIN_SPAN_SEC, (Number(segment.end) || 0) - (Number(segment.start) || 0));
  var step = span / tokens.length;
  return tokens.map(function (token, i) {
    return { text: token, t: ltEdClampTime(segment.start + i * step), d: Math.round(step * 1000) / 1000 };
  });
}
// 用户在段内每唱一个字按一下：onsets 是该字的起点。字多点少时剩余字均分到尾，
// 点多字少时截断——两种情况都不能让时间戳倒挂。
function ltEdMarkWord(segment, text, onsets) {
  var tokens = ltEdSplitTokens(text);
  if (!tokens.length || !segment) return [];
  var segStart = ltEdClampTime(segment.start);
  var segEnd = Math.max(segStart + LT_ED_MIN_SPAN_SEC, ltEdClampTime(segment.end));
  var marks = (Array.isArray(onsets) ? onsets : []).map(ltEdClampTime)
    .filter(function (v) { return v > segStart && v < segEnd; })
    .sort(function (a, b) { return a - b; })
    .filter(function (v, i, arr) { return i === 0 || v - arr[i - 1] >= 0.001; });
  var used = marks.slice(0, Math.max(0, tokens.length - 1));
  var starts = tokens.map(function (token, i) { return i === 0 ? segStart : (used[i - 1] !== undefined ? used[i - 1] : null); });
  var firstAuto = used.length + 1;
  if (firstAuto < tokens.length) {
    var tailFrom = used.length ? used[used.length - 1] : segStart;
    var slots = tokens.length - firstAuto + 1;
    for (var i = firstAuto; i < tokens.length; i += 1) {
      starts[i] = tailFrom + (segEnd - tailFrom) * (i - firstAuto + 1) / slots;
    }
  }
  return tokens.map(function (token, i) {
    var start = starts[i];
    var end = i + 1 < tokens.length ? starts[i + 1] : segEnd;
    return { text: token, t: ltEdClampTime(start), d: Math.max(0.001, Math.round((end - start) * 1000) / 1000) };
  });
}

// 与 v2 记录互转：text 是 LRC 形态，逐字则写成 YRC 形态。禁止第三种存储。
// 段尾只有在"和下一段段首不一样"时才有信息量：LRC 不存时长，重新解析时会用下一段的起点补齐，
// 用户特意留出来的气口就被抹平了。出现这种偏差（或这段有逐字）时，整篇改用 YRC 行形态保时长。
var LT_ED_END_DRIFT_SEC = 0.15;
function ltEdEndDrifts(segments) {
  var list = (Array.isArray(segments) ? segments : []).slice().sort(function (a, b) { return a.start - b.start; });
  var drift = 0;
  for (var i = 0; i + 1 < list.length; i += 1) {
    var gap = Math.abs((Number(list[i + 1].start) || 0) - (Number(list[i].end) || 0));
    if (gap > drift) drift = gap;
  }
  return drift;
}
function ltEdRecordNeedsDurations(segments, wordsBySegment) {
  var list = (Array.isArray(segments) ? segments : []).slice().sort(function (a, b) { return a.start - b.start; });
  if (ltEdEndDrifts(list) > LT_ED_END_DRIFT_SEC) return true;
  return list.some(function (segment) {
    var words = wordsBySegment && wordsBySegment[segment.id] && wordsBySegment[segment.id].length
      ? wordsBySegment[segment.id] : segment.words;
    return Array.isArray(words) && words.length > 0;
  });
}
function ltEdRecordText(segments, textLines, wordsBySegment) {
  var list = (Array.isArray(segments) ? segments : []).slice().sort(function (a, b) { return a.start - b.start; });
  var lines = Array.isArray(textLines) ? textLines : [];
  var keepDurations = ltEdRecordNeedsDurations(list, wordsBySegment);
  var out = [];
  list.forEach(function (segment, i) {
    var text = typeof lines[i] === 'string' && lines[i].trim() ? lines[i].trim() : '';
    if (!text) return;
    var words = wordsBySegment && wordsBySegment[segment.id] && wordsBySegment[segment.id].length
      ? wordsBySegment[segment.id] : segment.words;
    var startMs = Math.round(segment.start * 1000);
    var durMs = Math.max(300, Math.round((segment.end - segment.start) * 1000));
    if (Array.isArray(words) && words.length) {
      var body = words.map(function (word) {
        return '(' + Math.round((Number(word.t) || 0) * 1000) + ',' + Math.max(60, Math.round((Number(word.d) || 0) * 1000)) + ',0)' + String(word.text || '');
      }).join('');
      out.push('[' + startMs + ',' + durMs + ']' + body);
      return;
    }
    if (keepDurations) {
      // 单个覆盖整行的字标记：时长精确，舞台上的表现与整行 LRC 一致。
      out.push('[' + startMs + ',' + durMs + '](' + startMs + ',' + durMs + ',0)' + text);
      return;
    }
    out.push('[' + ltEdLrcClock(segment.start) + ']' + text);
  });
  // 还没打点的行原样留在尾部：只打了一半就存盘，不能把用户剩下的歌词丢掉。
  for (var t = list.length; t < lines.length; t += 1) {
    if (typeof lines[t] === "string" && lines[t].trim()) out.push(lines[t].trim());
  }
  return out.join('\n');
}
function ltEdSegmentsFromParsedLines(lines) {
  var segments = [];
  (Array.isArray(lines) ? lines : []).forEach(function (line) {
    if (!line || !isFinite(Number(line.t))) return;
    var start = ltEdClampTime(line.t);
    var declared = Number(line.duration) || 0;
    var end = declared > LT_ED_MIN_SPAN_SEC ? ltEdClampTime(start + declared) : ltEdClampTime(start + 3.2);
    var segment = { id: ltEdMakeId(segments, start), start: start, end: Math.max(start + LT_ED_MIN_SPAN_SEC, end), words: [] };
    if (Array.isArray(line.words) && line.words.length) {
      segment.words = line.words.filter(function (word) { return word && String(word.text || '').trim(); }).map(function (word) {
        return { text: String(word.text || ''), t: ltEdClampTime(word.t), d: Math.max(LT_ED_MIN_SPAN_SEC, Math.round((Number(word.d) || 0) * 1000) / 1000) };
      });
      if (segment.words.length) segment.start = Math.min(segment.start, segment.words[0].t);
      if (segment.words.length) segment.end = Math.max(segment.end, segment.words[segment.words.length - 1].t + segment.words[segment.words.length - 1].d);
    }
    segments.push(segment);
  });
  return segments;
}
function ltEdTextLinesFromParsedLines(lines) {
  return (Array.isArray(lines) ? lines : []).map(function (line) { return String(line && line.text || '').trim(); }).filter(function (line) { return line; });
}
function ltEdStateSignature(state) {
  if (!state) return '';
  var segments = (state.segments || []).map(function (s) {
    return s.id + ':' + s.start + '-' + s.end + ':' + (s.words || []).length;
  }).join('|');
  return segments + '#' + String(state.text || '') + '#' + String(state.activeLang || '');
}
function ltEdMonotonic(segments) {
  var list = (Array.isArray(segments) ? segments : []).slice().sort(function (a, b) { return a.start - b.start; });
  for (var i = 0; i < list.length; i += 1) {
    var segment = list[i];
    if (!(segment.end > segment.start)) return false;
    if (i + 1 < list.length && segment.end > list[i + 1].start) return false;
    var words = Array.isArray(segment.words) ? segment.words : [];
    for (var w = 0; w < words.length; w += 1) {
      if (!(Number(words[w].t) >= segment.start) || !(Number(words[w].t) + Number(words[w].d) <= segment.end + 0.002)) return false;
      if (w + 1 < words.length && Number(words[w].t) + Number(words[w].d) > Number(words[w + 1].t) + 0.002) return false;
    }
  }
  return true;
}
// 编辑器高亮用：当前播放时刻落在哪个切片（含段内的第几个字）。
function ltEdActiveIndex(segments, time) {
  var list = Array.isArray(segments) ? segments : [];
  var cursor = Number(time) || 0;
  for (var i = 0; i < list.length; i += 1) {
    if (cursor >= list[i].start && cursor < list[i].end) return i;
  }
  return -1;
}
function ltEdActiveWordIndex(segment, time) {
  if (!segment || !Array.isArray(segment.words) || !segment.words.length) return -1;
  var cursor = Number(time) || 0;
  for (var i = 0; i < segment.words.length; i += 1) {
    var word = segment.words[i];
    if (cursor >= word.t && cursor < word.t + word.d) return i;
  }
  return -1;
}
function ltEdNudge(segments, id, edge, deltaSec) {
  var index = ltEdFindSegmentIndex(segments, id);
  if (index < 0) return { ok: false, reason: 'missing', segments: segments };
  var segment = segments[index];
  var current = edge === 'start' ? segment.start : segment.end;
  return ltEdMoveBoundary(segments, id, edge, current + (Number(deltaSec) || 0));
}
