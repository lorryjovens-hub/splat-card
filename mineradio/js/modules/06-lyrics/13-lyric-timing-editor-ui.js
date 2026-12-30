// ============================================================
// 时轴编辑器界面层：全屏覆盖（不进 modal-mask 体系，点背景不关闭）、三分屏
// （上：波形 + 刻度 + 段标记 + playhead；下左：切片列表；下右：纯文本），
// 打点/切字/缩放/平移/A-B 循环，写回自定义歌词 v2 记录并复用现有导出链路。
var ltEdUi = null;
var LT_ED_UI_EDGE_GRAB_PX = 6;
var LT_ED_UI_RULER_BAND_PX = 22;
var LT_ED_UI_MIN_SPAN_SEC = 0.4;
// 默认不再是整曲铺满：267s 摊到 1886px 时每秒只有 ~7px，播放头每帧走不到 0.1px，
// 看上去就是“不动”。默认给以播放位置为中心的 20s 时窗，「全曲」按钮一键 fit-all。
var LT_ED_UI_DEFAULT_WINDOW_SEC = 20;
var LT_ED_PROMPT_LANG = '新增语言代码，例如 ja / ru / en';
var LT_ED_UI_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

function ltEdUiEl(id) { return document.getElementById(id); }
function ltEdUiSeconds(song) { return ltEdPeakDurationSec(song); }

// 文本永远以"整片纯文本"为准，切片只是时间；两边按下标配对，改文本不改时间。
function ltEdUiRebuildRows() {
  if (!ltEdUi) return [];
  ltEdUi.lines = ltEdSplitTextLines(ltEdUi.text);
  ltEdUi.rows = ltEdPairSegments(ltEdUi.segments, ltEdUi.lines);
  return ltEdUi.rows;
}
function ltEdUiSegmentText(segment) {
  if (!ltEdUi || !segment) return '';
  var index = ltEdFindSegmentIndex(ltEdUi.segments, segment.id);
  return index >= 0 && ltEdUi.lines[index] ? ltEdUi.lines[index] : '';
}
function ltEdUiWordsForSegment(segment) {
  if (!segment) return [];
  if (ltEdUi && ltEdUi.wordsById && ltEdUi.wordsById[segment.id]) return ltEdUi.wordsById[segment.id];
  if (segment.words && segment.words.length) return segment.words;
  return ltEdEvenWords(segment, ltEdUiSegmentText(segment));
}
function ltEdUiMarkDirty() {
  if (!ltEdUi) return;
  ltEdUi.dirty = ltEdStateSignature({ segments: ltEdUi.segments, text: ltEdUi.text, activeLang: ltEdUi.activeLang }) !== ltEdUi.baseSignature;
  var note = ltEdUiEl('lt-editor-dirty');
  if (note) note.textContent = ltEdUi.dirty ? '未保存' : '';
}
function ltEdUiStatus(text, tone) {
  var note = ltEdUiEl('lt-editor-note');
  if (note) {
    note.textContent = String(text || '');
    note.className = 'lt-editor-note' + (tone ? ' ' + tone : '');
  }
}
// 导出链路的提示写在旧弹窗里，编辑器打开时镜像一份到这里，避免"点了没反应"。
function ltEdMirrorLyricStatus(text, tone) {
  if (!ltEdUi) return;
  ltEdUiStatus(text, tone);
}

function ltEdUiLoadRecord(song) {
  var key = songCustomLyricKey(song);
  var entry = (key && customLyricMap[key]) ? customLyricMap[key] : null;
  if (!entry && window.desktopWindow && typeof window.desktopWindow.readLyricCache === 'function') {
    // 磁盘镜像是异步的；先按空记录开起来，回来后再填，避免点按钮没反馈。
    Promise.resolve(window.desktopWindow.readLyricCache(customLyricCacheKey(key))).then(function (result) {
      if (!result || result.hit !== true || !result.payload || !ltEdUi) return;
      var revived = normalizeCustomLyricRecord(result.payload);
      if (revived && !String(ltEdUi.text || '').trim()) ltEdUiAdoptRecord(revived);
    });
  }
  return entry;
}
function ltEdUiIsDigits(text) {
  var raw = String(text || '');
  if (!raw.length) return false;
  for (var i = 0; i < raw.length; i += 1) {
    if (raw.charAt(i) < '0' || raw.charAt(i) > '9') return false;
  }
  return true;
}
// 时间戳判定用扫描而不是正则：[mm:ss.xx] 与 [ms,dur] 两种形态都算，[ti:...] 这类标签不算。
function ltEdRowHasStamp(row) {
  var value = String(row || '').trim();
  if (value.charAt(0) !== '[') return false;
  var close = value.indexOf(']');
  if (close < 2) return false;
  var stamp = value.slice(1, close);
  var colon = stamp.indexOf(':');
  var comma = stamp.indexOf(',');
  return (colon > 0 && ltEdUiIsDigits(stamp.slice(0, colon))) || (comma > 0 && ltEdUiIsDigits(stamp.slice(0, comma)));
}
function ltEdRecordHasTiming(text) {
  var raw = String(text || '');
  var at = raw.indexOf('[');
  while (at >= 0) {
    var close = raw.indexOf(']', at);
    if (close > at + 1) {
      var stamp = raw.slice(at + 1, close);
      var colon = stamp.indexOf(':');
      var comma = stamp.indexOf(',');
      if (colon > 0 && ltEdUiIsDigits(stamp.slice(0, colon))) return true;
      if (comma > 0 && ltEdUiIsDigits(stamp.slice(0, comma))) return true;
    }
    at = raw.indexOf('[', at + 1);
  }
  return false;
}
function ltEdUiAdoptRecord(record) {
  record = record || { text: '', translations: {}, sourceLang: '', targetLang: '' };
  ltEdUi.record = record;
  ltEdUi.text = String(record.text || '');
  ltEdUi.activeLang = 'original';
  ltEdUi.translations = Object.assign({}, record.translations || {});
  ltEdUi.wordsById = {};
  // 纯文本歌词不能按 parseCustomLyricText 的"均匀铺开"收养：那会给每一行造一个用户从没打过的
  // 时段，一次存盘就把真文本换成假时轴。只有原文确实带时间戳才收养切片，否则切片为空等着打点。
  var lines = ltEdRecordHasTiming(ltEdUi.text) ? parseCustomLyricText(ltEdUi.text) : [];
  if (lines.length) {
    ltEdUi.segments = ltEdSegmentsFromParsedLines(lines);
    ltEdUi.lines = ltEdTextLinesFromParsedLines(lines);
    ltEdUi.text = ltEdUi.lines.join(String.fromCharCode(10));
    lines.forEach(function (line, i) {
      if (Array.isArray(line.words) && line.words.length && ltEdUi.segments[i]) {
        ltEdUi.wordsById[ltEdUi.segments[i].id] = line.words.map(function (w) {
          return { text: String(w.text || ''), t: Number(w.t) || 0, d: Number(w.d) || 0 };
        });
      }
    });
  } else {
    ltEdUi.segments = [];
    ltEdUi.lines = ltEdSplitTextLines(ltEdUi.text);
  }
  // 带时间戳的记录里未打点的行是纯文本行：收养时补到尾部，存盘再原样写回，避免打一半丢一半。
  if (ltEdUi.segments.length) {
    var plain = ltEdSplitTextLines(String(record.text || '')).filter(function (row) { return !ltEdRowHasStamp(row); });
    if (plain.length) {
      ltEdUi.lines = ltEdUi.lines.concat(plain);
      ltEdUi.text = ltEdUi.lines.join(String.fromCharCode(10));
    }
  }
  ltEdUiRebuildRows();
  ltEdUi.baseSignature = ltEdStateSignature({ segments: ltEdUi.segments, text: ltEdUi.text, activeLang: ltEdUi.activeLang });
  ltEdUiMarkDirty();
}

function ltEdUiCurrentText() {
  if (!ltEdUi) return '';
  if (ltEdUi.activeLang === 'original') return ltEdUi.text;
  return String(ltEdUi.translations[ltEdUi.activeLang] || '');
}
function ltEdUiCommitTextTab() {
  if (!ltEdUi) return;
  var box = ltEdUiEl('lt-editor-text');
  if (!box) return;
  var value = box.value;
  if (ltEdUi.activeLang === 'original') {
    if (value !== ltEdUi.text) {
      ltEdUi.text = value;
      ltEdUiRebuildRows();
      ltEdUiRenderSlices();
      ltEdUiMarkDirty();
    }
  } else if (value !== (ltEdUi.translations[ltEdUi.activeLang] || '')) {
    ltEdUi.translations[ltEdUi.activeLang] = value;
    ltEdUiMarkDirty();
  }
}

// 失败必须让用户看见：以前只写在隐藏的覆盖层里，表现就是"点了没反应"。
function ltEdUiExplain(reason) {
  if (reason === 'local-missing') return '本地文件现在读不到，重新扫描曲库后可继续';
  if (reason === 'platform-url') return '这首歌拿不到可播放的音频地址（可能是试用或版权限制）';
  if (reason === 'resolve-failed') return '音频地址解析失败，稍后重试或先播一次这首歌';
  if (reason === 'no-resolver') return '当前来源还不支持取音频，先播一次这首歌再打点';
  if (reason === 'no-song') return '先播放或选择一首歌';
  return '打开失败：' + (reason || '未知');
}
function ltEdUiFail(reason) {
  var text = ltEdUiExplain(reason);
  ltEdUiStatus(text, 'fail');
  if (typeof setCustomLyricStatus === 'function') setCustomLyricStatus(text, 'fail');
  if (typeof showToast === 'function') showToast(text);
}

async function openLyricTimingEditor() {
  var song = currentLyricSong();
  if (!song) {
    if (typeof showToast === 'function') showToast('先播放或选择一首歌');
    return;
  }
  if (ltEdUi) {
    ltEdUiShow();
    return;
  }
  if (typeof immersiveMode !== 'undefined' && immersiveMode && typeof setImmersiveMode === 'function') setImmersiveMode(false);
  // 平台歌要现取一次同源代理地址，可能上百毫秒到几秒，先给可见反馈再干活。
  if (typeof showToast === 'function') showToast('正在准备音频…');
  var enter = await ltEdEnterSession(song, { retainBuffer: true, onProgress: function (p) {
    if (!ltEdUi) return;
    if (p.stage === 'decode') ltEdUiStatus('正在解码波形…', '');
    else if (p.stage === 'levels') ltEdUiStatus('正在生成峰值…', '');
    else if (p.stage === 'done') ltEdUiStatus('波形就绪 · ' + (p.elapsedMs || 0) + 'ms', 'good');
  } });
  if (!enter.ok) {
    ltEdUiFail(enter.reason);
    return;
  }
  ltEdUi = {
    song: song,
    key: songCustomLyricKey(song),
    url: (enter.session && enter.session.url) || song.localUrl || '',
    beatKey: ltEdUiBeatKey(song) || songCustomLyricKey(song),
    showBeats: true,
    beatsBusy: false,
    undoStack: null,
    segments: [],
    pending: null,
    lines: [],
    rows: [],
    wordsById: {},
    text: '',
    translations: {},
    activeLang: 'original',
    selected: -1,
    view: { start: 0, end: 0 },
    duration: Math.max(ltEdPeakDurationSec(song), Number(enter.peaks && enter.peaks.peaks && enter.peaks.peaks.duration) || 0),
    peaks: (enter.peaks && enter.peaks.peaks) || null,
    peaksFailed: !!(enter.peaks && !enter.peaks.ok),
    dirty: false,
    baseSignature: '',
    drag: null,
    raf: 0,
    lastTime: 0,
    record: null
  };
  ltEdUiAdoptRecord(ltEdUiLoadRecord(song) || null);
  if (!ltEdUi.duration) ltEdUi.duration = 1;
  // 从主播放器被接管的位置接着放，视图围绕它取一个窄时窗，一点播放就能看到光标在跑。
  var resume = ltEdSessionHeldTime();
  if (resume > 0.5) { ltEdUi.resumeTime = resume; ltEdSessionSeek(resume); }
  ltEdUiFitWindow(resume || 0);
  ltEdUiBuild();
  ltEdUiAttach();
  ltEdUiRender();
  // 节拍线只是辅助层：分析失败也只是没有竖线，打点照旧可用。
  ltEdUiRequestBeats(false);
}

function ltEdUiBuild() {
  var root = ltEdUiEl('lyric-timing-editor');
  if (!root) return;
  ltEdUi.root = root;
  ltEdUi.canvas = ltEdUiEl('lt-editor-canvas');
  ltEdUi.ctx = ltEdUi.canvas && ltEdUi.canvas.getContext ? ltEdUi.canvas.getContext('2d') : null;
  ltEdUi.cursorCanvas = ltEdUiEl('lt-editor-cursor');
  ltEdUi.cursorCtx = ltEdUi.cursorCanvas && ltEdUi.cursorCanvas.getContext ? ltEdUi.cursorCanvas.getContext('2d') : null;
  var box = ltEdUiEl('lt-editor-text');
  if (box) box.value = ltEdUiCurrentText();
  var title = ltEdUiEl('lt-editor-song');
  if (title) title.textContent = ltEdUi.song.name || ltEdUi.song.title || '当前歌曲';
}
function ltEdUiShow() {
  if (!ltEdUi || !ltEdUi.root) return;
  ltEdUi.root.classList.add('show');
  ltEdUi.root.setAttribute('aria-hidden', 'false');
  document.body.classList.add('lyric-editor-active');
}
function ltEdUiHide() {
  if (!ltEdUi || !ltEdUi.root) return;
  ltEdUi.root.classList.remove('show');
  ltEdUi.root.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('lyric-editor-active');
}

function ltEdUiAttach() {
  var root = ltEdUi.root;
  if (!root) return;
  ltEdUiShow();
  if (!root.__ltEdBound) {
    root.__ltEdBound = true;
    var canvas = ltEdUiEl('lt-editor-canvas');
    canvas.addEventListener('pointerdown', ltEdUiPointerDown);
    canvas.addEventListener('pointermove', ltEdUiPointerMove);
    canvas.addEventListener('pointerup', ltEdUiPointerUp);
    canvas.addEventListener('pointercancel', ltEdUiPointerUp);
    canvas.addEventListener('wheel', ltEdUiWheel, { passive: false });
    var box = ltEdUiEl('lt-editor-text');
    box.addEventListener('input', ltEdUiCommitTextTab);
    box.addEventListener('blur', ltEdUiCommitTextTab);
    window.addEventListener('resize', ltEdUiRenderWaveOnly);
  }
  document.addEventListener('keydown', ltEdUiKeyDown, true);
  if (root.focus) { try { root.focus(); } catch (e) { } }
  ltEdUiStartTicker();
}

function ltEdUiStartTicker() {
  if (!ltEdUi || ltEdUi.raf) return;
  var step = function () {
    if (!ltEdUi) { ltEdUi = null; return; }
    ltEdUi.raf = requestAnimationFrame(step);
    ltEdUiTickFrame();
  };
  ltEdUi.raf = requestAnimationFrame(step);
}
function ltEdUiStopTicker() {
  if (ltEdUi && ltEdUi.raf) cancelAnimationFrame(ltEdUi.raf);
  if (ltEdUi) ltEdUi.raf = 0;
}
function ltEdUiTickFrame() {
  var time = ltEdSessionTime();
  ltEdSessionTickLoopWindow();
  var media = ltEdSessionMedia();
  if (media && media.duration > 1 && time > media.duration - 0.05) ltEdSessionSeek(0);
  var moved = Math.abs(time - ltEdUi.lastTime) > 0.004;
  ltEdUi.lastTime = time;
  var clock = ltEdUiEl('lt-editor-clock');
  if (clock) clock.textContent = ltEdClock(time);
  ltEdUiRenderCursor();
  ltEdUiRenderReadout();
  // 自动跟随：playhead 跑出视口时把窗口平移过来，用户手动拖拽时不抢视线。
  if (ltEdUiSessionPlaying() && moved && !ltEdUi.drag) {
    var span = ltEdUi.view.end - ltEdUi.view.start;
    if (span < ltEdUi.duration - 0.01 && (time > ltEdUi.view.end - span * 0.08 || time < ltEdUi.view.start)) {
      var start = Math.max(0, Math.min(ltEdUi.duration - span, time - span * 0.15));
      ltEdUi.view.start = start;
      ltEdUi.view.end = start + span;
      ltEdUiRenderWaveOnly();
    }
  }
}
function ltEdUiSessionPlaying() { return ltEdSessionIsPlaying(); }
function ltEdClock(seconds) { return ltEdClockMs ? ltEdClockMs(seconds) : String(Number(seconds) || 0); }
// h:mm:ss.mmm / m:ss.mmm：超过一小时才加小时位，读数宽度保持稳定。
function ltEdUiFormatClock(seconds) {
  var total = Math.max(0, Number(seconds) || 0);
  var ms = Math.round((total - Math.floor(total)) * 1000);
  var secs = Math.floor(total);
  if (ms >= 1000) { ms = 0; secs += 1; }
  var mins = Math.floor(secs / 60);
  secs = secs % 60;
  var hours = Math.floor(mins / 60);
  if (hours > 0) mins = mins % 60;
  var body = hours > 0
    ? hours + ':' + String(mins).padStart(2, '0') + ':' + String(secs).padStart(2, '0') + '.' + String(ms).padStart(3, '0')
    : mins + ':' + String(secs).padStart(2, '0') + '.' + String(ms).padStart(3, '0');
  return body;
}
// 常驻读数：当前位置 / 总时长 / 当前可见窗口的起止与跨度。缩放平移后必须能看到窗口变多宽。
function ltEdUiRenderReadout() {
  var el = ltEdUiEl('lt-editor-readout');
  if (!el || !ltEdUi) return;
  var time = ltEdSessionTime();
  var total = Number(ltEdUi.duration) || 0;
  var start = Number(ltEdUi.view.start) || 0;
  var end = Number(ltEdUi.view.end) || 0;
  var span = Math.max(0, end - start);
  var zoom = total > 0 ? total / Math.max(0.001, span) : 1;
  el.textContent = '光标 ' + ltEdUiFormatClock(time)
    + ' · 全曲 ' + ltEdUiFormatClock(total)
    + ' · 窗口 ' + ltEdUiFormatClock(start) + '–' + ltEdUiFormatClock(end)
    + '（' + (span < 60 ? span.toFixed(3) + 's' : ltEdUiFormatClock(span).trim()) + '，' + (zoom < 10 ? zoom.toFixed(1) : Math.round(zoom)) + '×）';
}

// ---------------------------------------------------------------- 键盘（捕获阶段，压掉全局快捷键）
function ltEdUiKeyDown(e) {
  if (!ltEdUi) return;
  var tag = String((e.target && e.target.tagName) || '').toLowerCase();
  var typing = tag === 'textarea' || tag === 'input' || tag === 'select';
  if (typing) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      ltEdUiRequestClose();
    }
    return;
  }
  // 编辑器开着就吃掉按键：空格、方向键和字母都属于外层播放器的快捷键，混进来会让用户
  // 以为在打点，实际却切了歌或转了镜头。捕获阶段 stopPropagation 先于所有冒泡监听。
  e.stopPropagation();
  if (e.key === 'Escape') {
    e.preventDefault();
    ltEdUiRequestClose();
    return;
  }
  var key = e.key;
  if (key === ' ' || e.code === 'Space') { e.preventDefault(); ltEdUiTogglePlay(); return; }
  if (key === '[') { e.preventDefault(); ltEdUiMarkStart(); return; }
  if (key === ']') { e.preventDefault(); ltEdUiMarkEnd(); return; }
  if (key === '\\' || key === 'w' || key === 'W') { e.preventDefault(); ltEdUiMarkWord(); return; }
  if (key === 'Delete' || key === 'Backspace') { e.preventDefault(); ltEdUiDeleteSelected(); return; }
  if (key === 'Enter') { e.preventDefault(); ltEdUiPlaySelected(); return; }
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    e.preventDefault();
    var stepMs = e.altKey ? 1000 : (e.shiftKey ? 100 : 10);
    var delta = (key === 'ArrowRight' ? 1 : -1) * stepMs / 1000;
    ltEdUiSeek(ltEdSessionTime() + delta);
    return;
  }
  if (key === '+' || key === '=') { e.preventDefault(); ltEdUiZoom(1 / 1.4, 0.5); return; }
  if (key === '-' || key === '_') { e.preventDefault(); ltEdUiZoom(1.4, 0.5); return; }
  if (key === '0') { e.preventDefault(); ltEdUiZoomAll(); return; }
}

function ltEdUiTogglePlay() {
  return Promise.resolve(ltEdSessionTogglePlay()).then(function (r) {
    if (!r || !r.ok) ltEdUiStatus('播放失败：' + ((r && r.reason) || '未知'), 'fail');
    var btn = ltEdUiEl('lt-editor-play');
    if (btn) btn.textContent = ltEdSessionIsPlaying() ? '停止 (空格)' : '播放 (空格)';
    return r;
  });
}
function ltEdUiSeek(time) {
  if (!ltEdUi) return false;
  var value = Math.max(0, Math.min(ltEdUi.duration || 0, Number(time) || 0));
  var ok = ltEdSessionSeek(value);
  ltEdUi.lastTime = value;
  var clock = ltEdUiEl('lt-editor-clock');
  if (clock) clock.textContent = ltEdClock(value);
  ltEdUiRenderWaveOnly();
  ltEdUiRenderCursor();
  return ok;
}

// ---------------------------------------------------------------- 打点
function ltEdUiMarkStart() {
  if (!ltEdUi) return;
  var time = ltEdSessionTime();
  ltEdUi.pending = ltEdBeginSegment(ltEdUi.pending, time);
  ltEdUiStatus('段首 ' + ltEdClock(time) + ' · 再按 ] 收尾', '');
  ltEdUiRenderWaveOnly();
}
function ltEdUiMarkEnd() {
  if (!ltEdUi) return;
  var time = ltEdSessionTime();
  if (!ltEdUi.pending) {
    // 允许先按 ]：把上一段的段尾直接往前推，比让用户重打一整段友好。
    var selected = ltEdUi.segments[ltEdUi.selected];
    if (selected) {
      var moved = ltEdMoveBoundary(ltEdUi.segments, selected.id, 'end', time);
      if (moved.ok) { ltEdUi.segments = moved.segments; ltEdUiAfterTimingChange(); return; }
    }
    ltEdUiStatus('先按 [ 定段首', 'fail');
    return;
  }
  var words = ltEdUi.pending.onsets && ltEdUi.pending.onsets.length
    ? ltEdMarkWord({ start: ltEdUi.pending.start, end: time }, ltEdUiSegmentTextById(ltEdUi.pending), ltEdUi.pending.onsets)
    : [];
  var result = ltEdCommitSegment(Object.assign({}, ltEdUi.pending, { words: words }), ltEdUi.segments, time);
  if (!result.ok) {
    ltEdUiStatus(result.reason === 'overlap' ? '这一段和已有的切片重叠了' : (result.reason === 'too-short' ? '这一段不足 0.2 秒，可能点错了' : '打点未生效'), 'fail');
    ltEdUiRenderWaveOnly();
    return;
  }
  ltEdUi.segments = result.segments;
  var index = result.index;
  if (words.length && result.segments[index]) ltEdUi.wordsById[result.segments[index].id] = words;
  ltEdUi.pending = null;
  ltEdUi.selected = index;
  ltEdUiStatus('已切第 ' + (index + 1) + ' 段 · ' + ltEdSpanLabel(result.segments[index].start, result.segments[index].end), 'good');
  ltEdUiAfterTimingChange();
}
function ltEdUiSegmentTextById(pending) {
  if (!ltEdUi) return '';
  var index = ltEdUi.segments.length;
  return ltEdUi.lines[index] || '';
}
function ltEdUiMarkWord() {
  if (!ltEdUi) return;
  var time = ltEdSessionTime();
  if (ltEdUi.pending) {
    ltEdUi.pending.onsets = (ltEdUi.pending.onsets || []).concat([time]);
    ltEdUiStatus('逐字点 ' + (ltEdUi.pending.onsets.length) + ' · ' + ltEdClock(time), '');
    ltEdUiRenderWaveOnly();
    return;
  }
  var segment = ltEdUi.segments[ltEdUi.selected];
  if (!segment) { ltEdUiStatus('先选中一段再切字', 'fail'); return; }
  var onsets = (segment.words || []).slice(1).map(function (w) { return w.t; });
  onsets = onsets.concat([time]).filter(function (v) { return v > segment.start && v < segment.end; }).sort(function (a, b) { return a - b; });
  var words = ltEdMarkWord(segment, ltEdUiSegmentText(segment), onsets);
  segment.words = words;
  ltEdUi.wordsById[segment.id] = words;
  ltEdUiStatus('该段切了 ' + words.length + ' 个字（逐字点在段内不重复）', 'good');
  ltEdUiAfterTimingChange();
}
function ltEdUiAfterTimingChange() {
  ltEdUiRebuildRows();
  ltEdUiRenderSlices();
  ltEdUiRenderWaveOnly();
  ltEdUiMarkDirty();
}

// ---------------------------------------------------------------- 视图缩放/平移
function ltEdUiZoom(factor, anchorRatio) {
  if (!ltEdUi) return;
  var span = ltEdUi.view.end - ltEdUi.view.start;
  var next = Math.max(LT_ED_UI_MIN_SPAN_SEC, Math.min(ltEdUi.duration || span, span * factor));
  var anchor = ltEdUi.view.start + span * (Number(anchorRatio) || 0.5);
  var ratio = span > 0 ? (anchor - ltEdUi.view.start) / span : 0.5;
  var start = Math.max(0, Math.min((ltEdUi.duration || next) - next, anchor - next * ratio));
  ltEdUi.view.start = start;
  ltEdUi.view.end = start + next;
  ltEdUiRenderWaveOnly();
}
// 以某时刻为中心的默认时窗；歌曲短于窗口时退化为整曲。
function ltEdUiFitWindow(center) {
  if (!ltEdUi) return;
  var total = Number(ltEdUi.duration) || 0;
  var span = Math.min(Math.max(LT_ED_UI_MIN_SPAN_SEC, total), LT_ED_UI_DEFAULT_WINDOW_SEC);
  var mid = Number(center) || 0;
  var start = Math.max(0, Math.min(Math.max(0, total - span), mid - span / 2));
  ltEdUi.view.start = start;
  ltEdUi.view.end = total > 0 ? start + span : 1;
}
function ltEdUiZoomAll() {
  if (!ltEdUi) return;
  ltEdUi.view.start = 0;
  ltEdUi.view.end = ltEdUi.duration || 1;
  ltEdUiRenderWaveOnly();
}
function ltEdUiWheel(e) {
  e.preventDefault();
  var rect = ltEdUi.canvas.getBoundingClientRect();
  var ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
  if (e.shiftKey) {
    var span = ltEdUi.view.end - ltEdUi.view.start;
    var shift = span * (e.deltaY > 0 ? 0.18 : -0.18);
    var start = Math.max(0, Math.min((ltEdUi.duration || span) - span, ltEdUi.view.start + shift));
    ltEdUi.view.start = start;
    ltEdUi.view.end = start + span;
    ltEdUiRenderWaveOnly();
    return;
  }
  ltEdUiZoom(e.deltaY > 0 ? 1.22 : 1 / 1.22, ratio);
}
function ltEdUiPointerDown(e) {
  if (!ltEdUi) return;
  var rect = ltEdUi.canvas.getBoundingClientRect();
  var x = e.clientX - rect.left;
  var y = e.clientY - rect.top;
  try { ltEdUi.canvas.setPointerCapture(e.pointerId); } catch (err) { }
  if (y <= LT_ED_UI_RULER_BAND_PX) {
    ltEdUi.drag = { kind: 'pan', x: x, start: ltEdUi.view.start, end: ltEdUi.view.end };
    return;
  }
  var edge = ltEdUiHitBoundary(x, rect.width);
  if (edge) {
    ltEdUi.drag = { kind: 'boundary', id: edge.id, edge: edge.edge };
    return;
  }
  ltEdUi.drag = { kind: 'seek' };
  ltEdUiSeek(ltEdUiTimeAtX(x, rect.width));
  var index = ltEdUiSliceIndexAt(x, rect.width);
  if (index >= 0) ltEdUiSelectSlice(index);
}
function ltEdUiPointerMove(e) {
  if (!ltEdUi || !ltEdUi.drag) return;
  var rect = ltEdUi.canvas.getBoundingClientRect();
  var x = e.clientX - rect.left;
  if (ltEdUi.drag.kind === 'seek') { ltEdUiSeek(ltEdUiTimeAtX(x, rect.width)); return; }
  if (ltEdUi.drag.kind === 'pan') {
    var span = ltEdUi.drag.end - ltEdUi.drag.start;
    var delta = -((x - ltEdUi.drag.x) / Math.max(1, rect.width)) * span;
    var start = Math.max(0, Math.min((ltEdUi.duration || span) - span, ltEdUi.drag.start + delta));
    ltEdUi.view.start = start;
    ltEdUi.view.end = start + span;
    ltEdUiRenderWaveOnly();
    return;
  }
  if (ltEdUi.drag.kind === 'boundary') {
    var moved = ltEdMoveBoundary(ltEdUi.segments, ltEdUi.drag.id, ltEdUi.drag.edge, ltEdUiTimeAtX(x, rect.width));
    if (moved.ok) {
      ltEdUi.segments = moved.segments;
      ltEdUiRebuildRows();
      ltEdUiRenderSlices();
      ltEdUiRenderWaveOnly();
      ltEdUiMarkDirty();
    }
  }
}
function ltEdUiPointerUp(e) {
  if (!ltEdUi) return;
  try { ltEdUi.canvas.releasePointerCapture(e.pointerId); } catch (err) { }
  ltEdUi.drag = null;
}
function ltEdUiTimeAtX(x, width) {
  return ltEdPeakTimeAtX(ltEdUi.peaks || { sampleRate: 44100 }, x, width, ltEdUi.view.start, ltEdUi.view.end);
}
function ltEdUiSliceIndexAt(x, width) {
  var time = ltEdUiTimeAtX(x, width);
  return ltEdActiveIndex(ltEdUi.segments, time);
}
function ltEdUiBoundaryX(segment, edge, width) {
  var span = ltEdUi.view.end - ltEdUi.view.start || 1;
  var value = edge === 'start' ? segment.start : segment.end;
  return ((value - ltEdUi.view.start) / span) * width;
}
function ltEdUiHitBoundary(x, width) {
  for (var i = 0; i < ltEdUi.segments.length; i += 1) {
    var segment = ltEdUi.segments[i];
    if (Math.abs(ltEdUiBoundaryX(segment, 'start', width) - x) <= LT_ED_UI_EDGE_GRAB_PX) return { id: segment.id, edge: 'start', index: i };
    if (Math.abs(ltEdUiBoundaryX(segment, 'end', width) - x) <= LT_ED_UI_EDGE_GRAB_PX) return { id: segment.id, edge: 'end', index: i };
  }
  return null;
}

// ---------------------------------------------------------------- 节拍线
// 复用现成的节拍分析（同一份 map 结构），只画线，绝不按拍自动切片改写配对。
var ltEdBeatState = { key: '', beats: [], gridStep: 0, source: '' };
var LT_ED_BEAT_MAX = 6000;

function ltEdUiBeatKey(song) {
  if (!song) return '';
  return String(song.localFileId || song.localKey || song.id || '');
}
function ltEdUiBeatTime(entry) {
  if (typeof entry === 'number') return entry;
  if (entry && isFinite(Number(entry.time))) return Number(entry.time);
  // 归一化之后的内部形态用 t。
  if (entry && isFinite(Number(entry.t))) return Number(entry.t);
  return NaN;
}
// 把 beat map 收成升序时间去重，强度高的拍留作加粗。
function ltEdUiNormalizeBeats(map) {
  var list = map && (map.beats && map.beats.length ? map.beats : map.cameraBeats);
  if (!Array.isArray(list)) return [];
  var seen = {};
  var out = [];
  list.forEach(function (entry) {
    var t = Math.round(ltEdUiBeatTime(entry) * 1000) / 1000;
    if (!isFinite(t) || t < 0) return;
    var bucket = Math.round(t * 100);
    if (seen[bucket]) return;
    seen[bucket] = true;
    out.push({ t: t, strong: !(entry && Number(entry.strength) < 0.5) });
  });
  out.sort(function (a, b) { return a.t - b.t; });
  return out.slice(0, LT_ED_BEAT_MAX);
}
function ltEdUiBeats() {
  return ltEdUi && ltEdBeatState.key === ltEdUi.beatKey ? ltEdBeatState.beats : [];
}
function ltEdUiBeatPixels(beats, start, end, width) {
  var list = Array.isArray(beats) ? beats : [];
  var span = (Number(end) || 0) - (Number(start) || 0);
  var px = Math.max(1, Number(width) || 1);
  if (!(span > 0)) return [];
  var out = [];
  for (var i = 0; i < list.length; i += 1) {
    var t = ltEdUiBeatTime(list[i]);
    if (!isFinite(t)) continue;
    if (t < start || t > end) continue;
    out.push({ x: ((t - start) / span) * px, strong: list[i].strong === true });
    if (out.length >= px) break;
  }
  return out;
}
async function ltEdUiLoadBeats(force) {
  if (!ltEdUi) return { ok: false, reason: 'no-session' };
  var key = ltEdUi.beatKey;
  if (!key) return { ok: false, reason: 'no-key' };
  if (!force && ltEdBeatState.key === key && ltEdBeatState.beats.length) {
    return { ok: true, cached: true, count: ltEdBeatState.beats.length, source: ltEdBeatState.source };
  }
  var url = ltEdUi.url || (ltEdSessionMedia() ? String(ltEdSessionMedia().currentSrc || ltEdSessionMedia().src) : '');
  if (!url) return { ok: false, reason: 'no-url' };
  var map = null;
  var localKey = ltEdUi.song && (ltEdUi.song.localKey || ltEdUi.song.localFileId);
  if (localKey && typeof getLocalBeatEntry === 'function') map = getLocalBeatEntry(localKey, 'mr');
  var fromCache = !!map;
  if (!map && typeof analyzeAudioBeats === 'function') {
    ltEdUi.beatsBusy = true;
    ltEdUiStatus('正在分析节拍…', '');
    var token = (typeof beatMapToken !== 'undefined') ? beatMapToken : 0;
    // 复用波形阶段已经解码好的整首样本：省掉第二次取数+解码（实测同一首 267s 约 8.4s）。
    var reuse = ltEdUi.peaks && ltEdUi.peaks.decodedBuffer ? ltEdUi.peaks.decodedBuffer : null;
    map = await analyzeAudioBeats(url, ltEdUi.duration, token, {
      song: ltEdUi.song,
      background: true,
      decodedBuffer: reuse || undefined
    });
    if (reuse) ltEdReleaseDecodedBuffer(ltEdUi.peaks);
    if (typeof hideBeatChip === 'function') { try { hideBeatChip(); } catch (e) { } }
    ltEdUi.beatsBusy = false;
  }
  var beats = ltEdUiNormalizeBeats(map);
  if (!beats.length) {
    ltEdBeatState = { key: key, beats: [], gridStep: 0, source: 'none' };
    ltEdUiStatus('这首歌没分析出节拍，刻度尺仍可用', 'fail');
    ltEdUiRenderWave();
    return { ok: false, reason: 'no-beats' };
  }
  ltEdBeatState = { key: key, beats: beats, gridStep: Number(map && map.gridStep) || 0, source: fromCache ? 'cache' : (map && map.tempoSource) || 'analyze' };
  ltEdUiStatus('节拍线 ' + beats.length + ' 条 · ' + (fromCache ? '用已缓存的分析' : '新分析') + (ltEdBeatState.gridStep ? ' · 步长 ' + Math.round(ltEdBeatState.gridStep * 1000) + 'ms' : ''), 'good');
  ltEdUiRenderWave();
  return { ok: true, count: beats.length, source: ltEdBeatState.source, cached: fromCache };
}
// 自动加载与手动开关可能同时到达：共享同一次在飞的请求，整曲分析只跑一遍。
function ltEdUiRequestBeats(force) {
  if (!ltEdUi) return Promise.resolve({ ok: false, reason: 'no-session' });
  var key = ltEdUi.beatKey;
  if (ltEdBeatState.pending && ltEdBeatState.pendingKey === key) return ltEdBeatState.pending;
  var run = Promise.resolve(ltEdUiLoadBeats(force)).then(function (result) {
    ltEdBeatState.pending = null;
    ltEdBeatState.pendingKey = '';
    return result;
  }, function (error) {
    ltEdBeatState.pending = null;
    ltEdBeatState.pendingKey = '';
    return { ok: false, reason: 'failed', error: String((error && error.message) || error) };
  });
  ltEdBeatState.pending = run;
  ltEdBeatState.pendingKey = key;
  return run;
}
function ltEdUiToggleBeats() {
  if (!ltEdUi) return { ok: false, reason: 'no-session' };
  ltEdUi.showBeats = !ltEdUi.showBeats;
  var btn = ltEdUiEl('lt-editor-beats');
  if (btn) btn.textContent = ltEdUi.showBeats ? '节拍线 开' : '节拍线 关';
  if (ltEdUi.showBeats && !ltEdBeatState.beats.length) return ltEdUiRequestBeats(false);
  ltEdUiRenderWave();
  return { ok: true, shown: ltEdUi.showBeats };
}
// 只作为起点，且一键撤销：按拍预切不会自己发生。
function ltEdUiPrefilterByBeats() {
  if (!ltEdUi) return { ok: false, reason: 'no-session' };
  var beats = ltEdUiBeats();
  if (beats.length < 2) { ltEdUiStatus('还没有节拍可用', 'fail'); return { ok: false, reason: 'no-beats' }; }
  ltEdUi.undoStack = ltEdUi.segments.slice();
  var step = (ltEdBeatState.gridStep || 0.5) * 2;
  var start = beats[0].t;
  var segments = [];
  for (var t = start; t + LT_ED_MIN_MANUAL_SPAN_SEC < ltEdUi.duration && segments.length < LT_ED_MAX_SEGMENTS; t += step) {
    segments.push({ id: ltEdMakeId(segments, t), start: Math.round(t * 1000) / 1000, end: Math.round(Math.min(ltEdUi.duration, t + step * 0.9) * 1000) / 1000, words: [] });
  }
  ltEdUi.segments = segments;
  ltEdUiAfterTimingChange();
  ltEdUiStatus('已按拍预切 ' + segments.length + ' 段，不满意可一键撤销', 'good');
  return { ok: true, count: segments.length };
}
function ltEdUiUndoPrefilter() {
  if (!ltEdUi || !Array.isArray(ltEdUi.undoStack)) { ltEdUiStatus('没有可撤销的预切', 'fail'); return { ok: false, reason: 'nothing' }; }
  ltEdUi.segments = ltEdUi.undoStack;
  ltEdUi.undoStack = null;
  ltEdUiAfterTimingChange();
  ltEdUiStatus('已撤销按拍预切', '');
  return { ok: true };
}

// ---------------------------------------------------------------- 渲染
function ltEdUiRender() {
  ltEdUiRenderTabs();
  ltEdUiRenderSlices();
  ltEdUiRenderWave();
  ltEdUiRenderCursor();
  ltEdUiRenderReadout();
}
function ltEdUiRenderWaveOnly() { ltEdUiRenderWave(); }
function ltEdUiRenderTabs() {
  var host = ltEdUiEl('lt-editor-tabs');
  if (!host || !ltEdUi) return;
  var keys = ['original'].concat(Object.keys(ltEdUi.translations || {}));
  host.innerHTML = '';
  keys.forEach(function (code) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'custom-lyric-tab' + (code === ltEdUi.activeLang ? ' active' : '');
    btn.textContent = code === 'original' ? '原文' : customLyricLanguageName(code);
    btn.addEventListener('click', function () {
      ltEdUiCommitTextTab();
      ltEdUi.activeLang = code;
      var box = ltEdUiEl('lt-editor-text');
      if (box) box.value = ltEdUiCurrentText();
      ltEdUiRenderTabs();
      ltEdUiMarkDirty();
    });
    host.appendChild(btn);
  });
  var add = document.createElement('button');
  add.type = 'button';
  add.className = 'custom-lyric-tab add';
  add.textContent = '+ 语言';
  add.addEventListener('click', function () {
    // Electron does not implement window.prompt: it always returns null, so use the in-app dialog.
    Promise.resolve(typeof appTextInput === 'function' ? appTextInput({ title: LT_ED_PROMPT_LANG, maxLength: 12 }) : null).then(function (input) {
      var code = cleanCustomLyricLangCode(input);
      if (!code || ltEdUi.translations[code]) return;
      ltEdUiCommitTextTab();
      ltEdUi.translations[code] = '';
      ltEdUi.activeLang = code;
      var box = ltEdUiEl('lt-editor-text');
      if (box) box.value = '';
      ltEdUiRenderTabs();
      ltEdUiMarkDirty();
    });
  });
  host.appendChild(add);
}
function ltEdUiRenderSlices() {
  var host = ltEdUiEl('lt-editor-slices');
  if (!host || !ltEdUi) return;
  var active = ltEdActiveIndex(ltEdUi.segments, ltEdSessionTime());
  host.innerHTML = '';
  ltEdUi.rows.forEach(function (row, index) {
    var line = document.createElement('div');
    line.className = 'lt-editor-slice' + (row.kind === 'untimed' ? ' untimed' : '') + (index === ltEdUi.selected ? ' selected' : '') + (index === active ? ' active' : '');
    var span = document.createElement('span');
    span.className = 'lt-editor-span';
    span.textContent = row.segment ? ltEdSpanLabel(row.segment.start, row.segment.end) : '— 未打点 —';
    var text = document.createElement('span');
    text.className = 'lt-editor-slice-text';
    text.textContent = row.text || '（空）';
    line.appendChild(span);
    line.appendChild(text);
    if (row.segment && row.segment.words && row.segment.words.length) {
      var badge = document.createElement('span');
      badge.className = 'lt-editor-badge';
      badge.textContent = '逐字' + row.segment.words.length;
      line.appendChild(badge);
    }
    var actions = document.createElement('span');
    actions.className = 'lt-editor-row-actions';
    if (row.kind === 'untimed') {
      actions.appendChild(ltEdUiRowButton('在此插入切片', function () {
        var inserted = ltEdInsertSegmentAtRow(ltEdUi.segments, index, Math.max(1, (ltEdUi.duration || 60) / Math.max(1, ltEdUi.lines.length)));
        if (!inserted.ok) { ltEdUiStatus('这里的间隙太窄，先把相邻切片挪开', 'fail'); return; }
        ltEdUi.selected = index;
        ltEdUiAfterTimingChange();
      }));
    } else {
      actions.appendChild(ltEdUiRowButton('定位', function () { ltEdUiSelectSlice(index); ltEdUiSeek(row.segment.start); }));
      actions.appendChild(ltEdUiRowButton('◀−', function () { ltEdUiNudgeEdge(row.segment, 'start', -0.02); }));
      actions.appendChild(ltEdUiRowButton('◀+', function () { ltEdUiNudgeEdge(row.segment, 'start', 0.02); }));
      actions.appendChild(ltEdUiRowButton('−▶', function () { ltEdUiNudgeEdge(row.segment, 'end', -0.02); }));
      actions.appendChild(ltEdUiRowButton('+▶', function () { ltEdUiNudgeEdge(row.segment, 'end', 0.02); }));
      actions.appendChild(ltEdUiRowButton('循环', function () { ltEdUiPlaySlice(row.segment); }));
      actions.appendChild(ltEdUiRowButton('删除', function () {
        var removed = ltEdDeleteSegment(ltEdUi.segments, row.segment.id);
        if (!removed) return;
        ltEdUi.segments = removed.segments;
        delete ltEdUi.wordsById[row.segment.id];
        ltEdUi.selected = Math.min(ltEdUi.segments.length - 1, index);
        ltEdUiAfterTimingChange();
      }));
    }
    line.appendChild(actions);
    line.addEventListener('click', function () { ltEdUiSelectSlice(index); });
    host.appendChild(line);
  });
  var foot = ltEdUiEl('lt-editor-count');
  if (foot) {
    var summary = ltEdPairingSummary(ltEdUi.rows);
    foot.textContent = '切片 ' + ltEdUi.segments.length + ' · 文本行 ' + ltEdUi.lines.length + ' · 已配 ' + summary.pairs
      + (summary.untimed ? ' · 待打点 ' + summary.untimed : '') + (summary.emptyText ? ' · 缺文本 ' + summary.emptyText : '');
  }
}
function ltEdUiRowButton(label, onClick) {
  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'lt-editor-mini';
  btn.textContent = label;
  btn.addEventListener('click', function (e) { e.stopPropagation(); onClick(); });
  return btn;
}
function ltEdUiSelectSlice(index) {
  if (!ltEdUi) return;
  ltEdUi.selected = Math.max(-1, Math.min(ltEdUi.rows.length - 1, Number(index) || 0));
  ltEdUiRenderSlices();
}
function ltEdUiNudgeEdge(segment, edge, delta) {
  var moved = ltEdNudge(ltEdUi.segments, segment.id, edge, delta);
  if (!moved.ok) { ltEdUiStatus(edge === 'start' ? '段首不能再动了（太短或压到上一段）' : '段尾不能再动了（太短或压到下一段）', 'fail'); return; }
  ltEdUi.segments = moved.segments;
  ltEdUiAfterTimingChange();
}
function ltEdUiPlaySlice(segment) {
  if (!ltEdUi || !segment) return;
  ltEdSessionApplyLoopWindow(segment.start, segment.end);
  ltEdUi.abLoop = true;
  ltEdUiSeek(segment.start);
  return Promise.resolve(ltEdSessionTogglePlay()).then(function (r) {
    if (r && r.ok && r.playing) {
    }
    var btn = ltEdUiEl('lt-editor-play');
    if (btn) btn.textContent = ltEdSessionIsPlaying() ? '停止 (空格)' : '播放 (空格)';
    return r;
  });
}
function ltEdUiToggleAbLoop() {
  if (!ltEdUi) return;
  var row = ltEdUi.rows[ltEdUi.selected];
  if (!row || !row.segment) { ltEdUiStatus('先选中一个切片再开 A-B 循环', 'fail'); return; }
  if (ltEdUi.abLoop) {
    ltEdSessionClearLoopWindow();
    ltEdUi.abLoop = false;
    ltEdUiStatus('已关闭段内循环', '');
    return;
  }
  ltEdSessionApplyLoopWindow(row.segment.start, row.segment.end);
  ltEdUi.abLoop = true;
  ltEdUiSeek(row.segment.start);
  ltEdUiStatus('段内循环中 · ' + ltEdSpanLabel(row.segment.start, row.segment.end), 'good');
}
function ltEdUiPlaySelected() {
  var row = ltEdUi.rows[ltEdUi.selected];
  if (!row || !row.segment) { ltEdUiTogglePlay(); return; }
  ltEdUiPlaySlice(row.segment);
}
function ltEdUiDeleteSelected() {
  var row = ltEdUi.rows[ltEdUi.selected];
  if (!row || !row.segment) { ltEdUiStatus('没有选中的切片', 'fail'); return; }
  var removed = ltEdDeleteSegment(ltEdUi.segments, row.segment.id);
  if (!removed) return;
  ltEdUi.segments = removed.segments;
  delete ltEdUi.wordsById[row.segment.id];
  ltEdUiAfterTimingChange();
  ltEdUiStatus('已删除一段', '');
}

function ltEdUiRulerStep(span, width) {
  var target = span / Math.max(2, width / 96);
  for (var i = 0; i < LT_ED_UI_STEPS.length; i += 1) if (LT_ED_UI_STEPS[i] >= target) return LT_ED_UI_STEPS[i];
  return LT_ED_UI_STEPS[LT_ED_UI_STEPS.length - 1];
}
function ltEdUiRenderWave() {
  var canvas = ltEdUi.canvas;
  var ctx = ltEdUi.ctx;
  if (!canvas || !ctx || !ltEdUi) return;
  var dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
  var cssWidth = Math.max(120, canvas.clientWidth || 0);
  var cssHeight = Math.max(120, canvas.clientHeight || 0);
  if (canvas.width !== Math.round(cssWidth * dpr) || canvas.height !== Math.round(cssHeight * dpr)) {
    canvas.width = Math.round(cssWidth * dpr);
    canvas.height = Math.round(cssHeight * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  ctx.fillStyle = '#0b0f16';
  ctx.fillRect(0, 0, cssWidth, cssHeight);

  var start = ltEdUi.view.start;
  var end = Math.max(start + 0.05, ltEdUi.view.end);
  var span = end - start;
  var toX = function (t) { return ((t - start) / span) * cssWidth; };
  var midY = Math.round(cssHeight * 0.55);
  var half = Math.round(cssHeight * 0.34);

  // 切片底色：一眼看出哪些行还没打点、哪一段正在播。
  ltEdUi.segments.forEach(function (segment, index) {
    var x0 = toX(segment.start);
    var x1 = toX(segment.end);
    if (x1 < 0 || x0 > cssWidth) return;
    var active = ltEdSessionTime() >= segment.start && ltEdSessionTime() < segment.end;
    ctx.fillStyle = active ? 'rgba(84,190,255,.20)' : (index === ltEdUi.selected ? 'rgba(255,214,102,.16)' : 'rgba(255,255,255,.06)');
    ctx.fillRect(x0, 26, Math.max(1, x1 - x0), cssHeight - 30);
    ctx.strokeStyle = 'rgba(255,255,255,.22)';
    ctx.beginPath();
    ctx.moveTo(Math.round(x0) + 0.5, 26);
    ctx.lineTo(Math.round(x0) + 0.5, cssHeight - 4);
    ctx.moveTo(Math.round(x1) + 0.5, 26);
    ctx.lineTo(Math.round(x1) + 0.5, cssHeight - 4);
    ctx.stroke();
  });

  // 节拍线先画，人声包络盖在上面，弱色不抢视线。
  if (ltEdUi.showBeats) {
    var marks = ltEdUiBeatPixels(ltEdUiBeats(), start, end, cssWidth);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(150, 190, 255, .22)';
    ctx.beginPath();
    marks.forEach(function (mark) {
      if (mark.strong) return;
      var bx = Math.round(mark.x) + 0.5;
      ctx.moveTo(bx, LT_ED_UI_RULER_BAND_PX);
      ctx.lineTo(bx, cssHeight - 4);
    });
    ctx.stroke();
    ctx.strokeStyle = 'rgba(178, 214, 255, .42)';
    ctx.beginPath();
    marks.forEach(function (mark) {
      if (!mark.strong) return;
      var sx = Math.round(mark.x) + 0.5;
      ctx.moveTo(sx, LT_ED_UI_RULER_BAND_PX - 6);
      ctx.lineTo(sx, cssHeight - 4);
    });
    ctx.stroke();
    var beatNote = ltEdUiEl('lt-editor-beat-note');
    if (beatNote) beatNote.textContent = marks.length ? ('拍点 ' + marks.length + ' 条' + (ltEdBeatState.source ? ' · ' + ltEdBeatState.source : '')) : '';
  } else {
    var hideNote = ltEdUiEl('lt-editor-beat-note');
    if (hideNote) hideNote.textContent = '';
  }

  var view = ltEdUi.peaks && ltEdUi.peaks.levels && ltEdUi.peaks.levels.length ? ltEdPeaksInWindow(ltEdUi.peaks, start, end, cssWidth) : null;
  if (view) {
    ctx.strokeStyle = '#63e2c4';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (var p = 0; p < cssWidth; p += 1) {
      var y0 = midY - Math.max(1, view.max[p] * half);
      var y1 = midY - Math.min(-1, view.min[p] * half);
      ctx.moveTo(p + 0.5, y0);
      ctx.lineTo(p + 0.5, y1);
    }
    ctx.stroke();
    var note = ltEdUiEl('lt-editor-wave-note');
    if (note) {
      note.textContent = '峰值档 ' + view.level + ' · 每像素 ' + (view.bucket / (ltEdUi.peaks.sampleRate || 44100) * 1000).toFixed(1) + 'ms'
        + (view.stretched ? ' · 已到分辨率下限' : '') + ' · 内存 ' + Math.round((ltEdUi.peaks.memoryBytes || 0) / 1024) + 'KB';
    }
  } else {
    ctx.strokeStyle = 'rgba(255,255,255,.12)';
    ctx.beginPath();
    ctx.moveTo(0, midY + 0.5);
    ctx.lineTo(cssWidth, midY + 0.5);
    ctx.stroke();
    var empty = ltEdUiEl('lt-editor-wave-note');
    if (empty) empty.textContent = ltEdUi.peaksFailed ? '波形读不到（文件慢或已移动）· 时间标尺与打点照常可用' : '波形尚未就绪 · 打点不受影响';
  }

  // 刻度尺
  ctx.fillStyle = '#0e131c';
  ctx.fillRect(0, 0, cssWidth, LT_ED_UI_RULER_BAND_PX);
  var step = ltEdUiRulerStep(span, cssWidth);
  ctx.strokeStyle = 'rgba(255,255,255,.28)';
  ctx.fillStyle = 'rgba(226,236,255,.78)';
  ctx.font = '10px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  for (var t = Math.ceil(start / step) * step; t <= end; t += step) {
    var gx = Math.round(toX(t)) + 0.5;
    ctx.beginPath();
    ctx.moveTo(gx, LT_ED_UI_RULER_BAND_PX - 7);
    ctx.lineTo(gx, LT_ED_UI_RULER_BAND_PX);
    ctx.stroke();
    ctx.fillText(ltEdClock(t).slice(0, 8), gx + 3, LT_ED_UI_RULER_BAND_PX - 10);
  }

  // playhead 不画在底层：底层只在视口/模型变化时重画，光标会被"焊"在旧列上。
  // 播放头与游标一律画在 #lt-editor-cursor 叠加层，每帧重绘。
}

// 叠加层：播放头 + 其旁的毫秒读数 + 选中切片的游标。每帧调用，代价是一根线一段文字。
function ltEdUiRenderCursor() {
  if (!ltEdUi) return;
  var canvas = ltEdUi.cursorCanvas;
  var ctx = ltEdUi.cursorCtx;
  if (!canvas || !ctx) return;
  var base = ltEdUi.canvas;
  if (!base) return;
  var dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
  var cssWidth = Math.max(120, base.clientWidth || 0);
  var cssHeight = Math.max(120, base.clientHeight || 0);
  var wantW = Math.round(cssWidth * dpr);
  var wantH = Math.round(cssHeight * dpr);
  if (canvas.width !== wantW || canvas.height !== wantH) {
    canvas.width = wantW;
    canvas.height = wantH;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssWidth, cssHeight);
  var start = ltEdUi.view.start;
  var span = Math.max(0.05, ltEdUi.view.end - start);
  var toX = function (t) { return ((t - start) / span) * cssWidth; };
  var time = ltEdSessionTime();

  // 选中切片的游标：不随播放移动，用户点谁就停在谁那里。
  var row = ltEdUi.rows ? ltEdUi.rows[ltEdUi.selected] : null;
  if (row && row.segment) {
    [row.segment.start, row.segment.end].forEach(function (value, edge) {
      var x = Math.round(toX(value)) + 0.5;
      if (x < -2 || x > cssWidth + 2) return;
      ctx.strokeStyle = 'rgba(255, 255, 255, .55)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(x, LT_ED_UI_RULER_BAND_PX);
      ctx.lineTo(x, cssHeight);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(255, 255, 255, .55)';
      ctx.beginPath();
      ctx.moveTo(x, LT_ED_UI_RULER_BAND_PX);
      ctx.lineTo(x - 4, LT_ED_UI_RULER_BAND_PX - 5);
      ctx.lineTo(x + 4, LT_ED_UI_RULER_BAND_PX - 5);
      ctx.closePath();
      ctx.fill();
      ctx.font = '10px system-ui, sans-serif';
      ctx.fillStyle = 'rgba(226, 236, 255, .8)';
      ctx.fillText(edge === 0 ? '[' : ']', x + 5, cssHeight - 6);
    });
  }

  var head = Math.round(toX(time)) + 0.5;
  if (head >= -1 && head <= cssWidth + 1) {
    ctx.strokeStyle = '#ffd166';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(head, 0);
    ctx.lineTo(head, cssHeight);
    ctx.stroke();
    ctx.lineWidth = 1;
    // 头上顶一个三角形 + 读数，光标位置一眼可读
    ctx.fillStyle = '#ffd166';
    ctx.beginPath();
    ctx.moveTo(head, LT_ED_UI_RULER_BAND_PX - 1);
    ctx.lineTo(head - 5, 2);
    ctx.lineTo(head + 5, 2);
    ctx.closePath();
    ctx.fill();
    var label = ltEdClock(time);
    ctx.font = '600 10.5px ui-monospace, Consolas, monospace';
    var w = ctx.measureText(label).width + 8;
    var boxX = Math.max(2, Math.min(cssWidth - w - 2, head + 7));
    ctx.fillStyle = 'rgba(8, 12, 20, .82)';
    ctx.fillRect(boxX, 3, w, 15);
    ctx.fillStyle = '#ffd166';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, boxX + 4, 11);
    ctx.textBaseline = 'alphabetic';
  }
  if (ltEdUi.pending) {
    var px = Math.round(toX(ltEdUi.pending.start)) + 0.5;
    ctx.strokeStyle = '#ff8b6b';
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(px, LT_ED_UI_RULER_BAND_PX);
    ctx.lineTo(px, cssHeight);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

// ---------------------------------------------------------------- 保存 / 导出（复用既有链路，不新建存储）
function ltEdUiBuildRecord() {
  if (!ltEdUi) return null;
  var text = ltEdRecordText(ltEdUi.segments, ltEdUi.lines, ltEdUi.wordsById);
  if (!text.trim()) text = String(ltEdUi.text || '').trim();
  var translations = {};
  Object.keys(ltEdUi.translations || {}).forEach(function (code) {
    var body = String(ltEdUi.translations[code] || '').trim();
    if (code && body) translations[code] = body;
  });
  return {
    v: 2,
    text: text,
    translations: translations,
    sourceLang: cleanCustomLyricLangCode(ltEdUi.record && ltEdUi.record.sourceLang),
    targetLang: (ltEdUi.record && translations[ltEdUi.record.targetLang]) ? ltEdUi.record.targetLang : '',
    updatedAt: Date.now()
  };
}
function ltEdUiSave() {
  if (!ltEdUi) return false;
  ltEdUiCommitTextTab();
  var record = ltEdUiBuildRecord();
  if (!record || !String(record.text || '').trim()) {
    ltEdUiStatus('原文歌词为空', 'fail');
    return false;
  }
  if (!ltEdUi.segments.length && !/[0-9]{2}:[0-9]{2}\./.test(record.text)) {
    ltEdUiStatus('还没有任何时轴，先打点或改用旧弹窗粘贴 LRC', 'fail');
    return false;
  }
  customLyricMap[ltEdUi.key] = record;
  customLyricPrefs[ltEdUi.key] = 'custom';
  var saved = saveCustomLyricMap();
  saveCustomLyricPrefs();
  mirrorCustomLyricToCache(ltEdUi.key, record);
  applyCustomLyricState(ltEdUi.song, true);
  ltEdUi.record = record;
  ltEdUi.baseSignature = ltEdStateSignature({ segments: ltEdUi.segments, text: ltEdUi.text, activeLang: ltEdUi.activeLang });
  ltEdUiMarkDirty();
  ltEdUiStatus(saved ? '已保存并切为自定义歌词 · ' + ltEdUi.segments.length + ' 段' : '已应用，但本地存储空间不足', saved ? 'good' : 'fail');
  if (typeof showToast === 'function') showToast('时轴歌词已保存');
  return true;
}
function ltEdUiExport() {
  if (!ltEdUi) return false;
  ltEdUiCommitTextTab();
  var select = ltEdUiEl('lt-editor-format');
  var kind = select ? select.value : 'lrc';
  var record = ltEdUiBuildRecord();
  var payload = buildCustomLyricExport(ltEdUi.song, record, kind);
  if (!payload || !payload.ok) {
    ltEdUiStatus((payload && payload.error) || '无法生成导出内容', 'fail');
    return false;
  }
  setCustomLyricPreviewPayload(payload);
  var box = ltEdUiEl('lt-editor-preview');
  if (box) { box.textContent = payload.text; box.style.display = 'block'; }
  ltEdUiStatus('已生成 ' + String(payload.kind).toUpperCase() + ' · ' + payload.fileName + ' · ' + payload.text.split('\n').length + ' 行', 'good');
  return true;
}
function ltEdUiCopy() {
  if (!ltEdUi) return false;
  if (!ltEdUiExport()) return false;
  return copyCustomLyricPreview();
}
function ltEdUiSaveFile() {
  if (!ltEdUi) return Promise.resolve(false);
  if (!ltEdUiExport()) return Promise.resolve(false);
  return saveCustomLyricPreview();
}

// ---------------------------------------------------------------- 关闭（只允许显式退出）
function ltEdUiRequestClose(force) {
  if (!ltEdUi) return true;
  if (force !== true && ltEdUi.dirty) {
    if (typeof window.confirm === 'function' && !window.confirm('还有未保存的时轴改动，确定退出吗？')) return false;
  }
  ltEdUiStopTicker();
  ltEdUiHide();
  var report = ltEdExitSession();
  if (ltEdUi.canvas) {
    var ctx = ltEdUi.ctx;
    if (ctx) ctx.clearRect(0, 0, ltEdUi.canvas.width, ltEdUi.canvas.height);
  }
  if (typeof hideCustomLyricPreview === 'function') hideCustomLyricPreview();
  document.removeEventListener('keydown', ltEdUiKeyDown, true);
  ltEdBeatState = { key: '', beats: [], gridStep: 0, source: '' };
  window.removeEventListener('resize', ltEdUiRenderWaveOnly);
  ltEdUi = null;
  if (typeof updateCustomLyricControls === 'function') updateCustomLyricControls();
  return report.ok !== false;
}
