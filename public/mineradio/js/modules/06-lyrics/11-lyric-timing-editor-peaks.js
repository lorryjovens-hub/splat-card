// ============================================================
// 时轴编辑器的波形层：整曲解码一次 → 多级 min/max 峰值金字塔 → 缩放/平移只按档取数重绘。
// 只保留峰值，不保留解码后的 PCM（一首 5 分钟立体声约 106MB），退出编辑器即整体释放；
// 用户已明确推迟跨曲/落盘的音频缓存，所以这里就是单曲内存缓存 + 换曲即淘汰。
var LT_ED_PEAK_LEVEL0_SAMPLES = 64;
var LT_ED_PEAK_MERGE = 4;
var LT_ED_PEAK_MAX_LEVELS = 7;
var LT_ED_PEAK_FETCH_TIMEOUT_MS = 45000;
var ltEdPeakToken = 0;
var ltEdPeakCache = { key: '', peaks: null };

function ltEdPeakCacheKey(song) {
  if (!song) return '';
  var id = String(song.localFileId || song.localKey || song.id || '');
  if (!id) return '';
  var url = String(song.localUrl || '');
  var rev = /[?&]v=([^&]+)/.exec(url);
  return id + ':' + (rev ? decodeURIComponent(rev[1]) : (Math.round(Number(song.duration) || 0)));
}
// revision = mtime-size，换曲或文件被覆盖都会变，所以缓存不可能把旧波形配新文件。
function ltEdPeakCacheGet(key) {
  return key && ltEdPeakCache.key === key && ltEdPeakCache.peaks ? ltEdPeakCache.peaks : null;
}
function ltEdPeakCachePut(key, peaks) {
  ltEdPeakCache.key = String(key || '');
  ltEdPeakCache.peaks = peaks || null;
  return peaks;
}
function ltEdPeakCacheRelease() {
  ltEdPeakCache.key = '';
  ltEdPeakCache.peaks = null;
}
// AudioBuffer 没有显式释放接口：断掉引用即可回收，所以用完必须马上调这里。
function ltEdReleaseDecodedBuffer(peaks) {
  if (peaks && peaks.decodedBuffer) peaks.decodedBuffer = null;
  return true;
}
function ltEdPeaksCancel() {
  ltEdPeakToken += 1;
  return ltEdPeakToken;
}
function ltEdPeakStale(token) {
  return token !== ltEdPeakToken;
}

function ltEdBuildPeakLevels(buffer) {
  var sr = Math.max(8000, Number(buffer && buffer.sampleRate) || 44100);
  var length = Math.max(0, Math.floor(Number(buffer && buffer.length) || 0));
  if (!length) return null;
  var ch0 = buffer.getChannelData(0);
  var channels = Math.max(1, Number(buffer.numberOfChannels) || 1);
  var ch1 = channels > 1 ? buffer.getChannelData(1) : null;
  var levels = [];
  var bucket = LT_ED_PEAK_LEVEL0_SAMPLES;
  var count = Math.ceil(length / bucket);
  var min = new Float32Array(count);
  var max = new Float32Array(count);
  for (var b = 0; b < count; b += 1) {
    var from = b * bucket;
    var to = Math.min(length, from + bucket);
    var mn = 1;
    var mx = -1;
    for (var i = from; i < to; i += 1) {
      var v = ch1 ? (ch0[i] + ch1[i]) * 0.5 : ch0[i];
      if (v < mn) mn = v;
      if (v > mx) mx = v;
    }
    if (mn > mx) { mn = 0; mx = 0; }
    min[b] = mn;
    max[b] = mx;
  }
  levels.push({ bucket: bucket, min: min, max: max });
  for (var level = 1; level < LT_ED_PEAK_MAX_LEVELS; level += 1) {
    var prev = levels[level - 1];
    var step = LT_ED_PEAK_MERGE;
    var nextCount = Math.ceil(prev.min.length / step);
    if (nextCount < 2) break;
    var nMin = new Float32Array(nextCount);
    var nMax = new Float32Array(nextCount);
    for (var n = 0; n < nextCount; n += 1) {
      var lo = n * step;
      var hi = Math.min(prev.min.length, lo + step);
      var loMin = prev.min[lo];
      var hiMax = prev.max[lo];
      for (var k = lo + 1; k < hi; k += 1) {
        if (prev.min[k] < loMin) loMin = prev.min[k];
        if (prev.max[k] > hiMax) hiMax = prev.max[k];
      }
      nMin[n] = loMin;
      nMax[n] = hiMax;
    }
    levels.push({ bucket: prev.bucket * step, min: nMin, max: nMax });
  }
  return {
    sampleRate: sr,
    duration: length / sr,
    levels: levels,
    memoryBytes: ltEdPeakMemoryBytes(levels)
  };
}
function ltEdPeakMemoryBytes(levels) {
  return (Array.isArray(levels) ? levels : []).reduce(function (sum, level) {
    return sum + level.min.byteLength + level.max.byteLength;
  }, 0);
}
// 取档原则：像素越宽（缩得越小）就用越粗的档，保证每像素至少覆盖一个桶；
// 放大到 64 样本（约 1.4ms）以下时多个像素共用一桶，用 stretched 让上层标注分辨率到顶。
function ltEdPeakLevelForWindow(peaks, startSec, endSec, pixels) {
  var list = peaks && Array.isArray(peaks.levels) ? peaks.levels : [];
  if (!list.length) return null;
  var sr = Number(peaks.sampleRate) || 44100;
  var span = Math.max(0.001, (Number(endSec) || 0) - (Number(startSec) || 0));
  var px = Math.max(1, Math.floor(Number(pixels) || 1));
  var perPixelSamples = (span * sr) / px;
  var chosen = list[0];
  for (var i = 0; i < list.length; i += 1) {
    if (list[i].bucket <= perPixelSamples) chosen = list[i];
    else break;
  }
  return { level: chosen, index: list.indexOf(chosen), stretched: chosen.bucket > perPixelSamples, perPixelSamples: perPixelSamples };
}
// min/max 满足结合律，所以粗档聚合出来的包络与逐样本扫描同值：缩放不会改变波形形状。
function ltEdPeaksInWindow(peaks, startSec, endSec, pixels) {
  var choice = ltEdPeakLevelForWindow(peaks, startSec, endSec, pixels);
  if (!choice) return null;
  var sr = Number(peaks.sampleRate) || 44100;
  var bucket = choice.level.bucket;
  var bucketSec = bucket / sr;
  var total = choice.level.min.length;
  var px = Math.max(1, Math.floor(Number(pixels) || 1));
  var span = Math.max(0, (Number(endSec) || 0) - (Number(startSec) || 0));
  var perPx = span > 0 ? span / px : bucketSec;
  var min = new Float32Array(px);
  var max = new Float32Array(px);
  for (var p = 0; p < px; p += 1) {
    var t0 = (Number(startSec) || 0) + p * perPx;
    var t1 = t0 + perPx;
    var b0 = Math.max(0, Math.min(total - 1, Math.floor(t0 / bucketSec)));
    var b1 = Math.max(b0 + 1, Math.min(total, Math.ceil(t1 / bucketSec)));
    var mn = 1;
    var mx = -1;
    for (var b = b0; b < b1; b += 1) {
      if (choice.level.min[b] < mn) mn = choice.level.min[b];
      if (choice.level.max[b] > mx) mx = choice.level.max[b];
    }
    if (mn > mx) { mn = 0; mx = 0; }
    min[p] = mn;
    max[p] = mx;
  }
  return { min: min, max: max, level: choice.index, bucket: bucket, stretched: choice.stretched, pixels: px };
}
function ltEdPeakTimeAtX(peaks, x, width, startSec, endSec) {
  var span = (Number(endSec) || 0) - (Number(startSec) || 0);
  if (!(span > 0) || !(Number(width) > 0)) return 0;
  var ratio = Math.max(0, Math.min(1, (Number(x) || 0) / Number(width)));
  return startSec + ratio * span;
}

// 有依赖的部分（fetch/decode）单独包一层，Node 单测只跑上面这些纯函数，真机探针跑这一层。
async function ltEdLoadSongPeaks(song, options) {
  options = options || {};
  var url = String(options.url || (song && song.localUrl) || '');
  if (!url) return { ok: false, reason: 'no-url' };
  var key = ltEdPeakCacheKey(song);
  var cached = key ? ltEdPeakCacheGet(key) : null;
  if (cached && !cached.failed) return { ok: true, peaks: cached, cached: true };
  var token = Number(options.token);
  var started = Date.now();
  var onProgress = typeof options.onProgress === 'function' ? options.onProgress : function () {};
  try {
    onProgress({ stage: 'fetch', ratio: 0 });
    var resp = await fetch(url);
    if (ltEdPeakStale(token)) return { ok: false, reason: 'cancelled' };
    if (!resp.ok) return { ok: false, reason: 'fetch', status: resp.status };
    var bytes = await resp.arrayBuffer();
    if (ltEdPeakStale(token)) return { ok: false, reason: 'cancelled' };
    if (Date.now() - started > LT_ED_PEAK_FETCH_TIMEOUT_MS) return { ok: false, reason: 'timeout' };
    onProgress({ stage: 'decode', ratio: 0.35, bytes: bytes.byteLength });
    var Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return { ok: false, reason: 'no-decoder' };
    var ctx = new Ctor();
    var buffer = null;
    try {
      buffer = await new Promise(function (resolve, reject) {
        var done = false;
        try {
          ctx.decodeAudioData(bytes.slice(0), function (result) { if (!done) { done = true; resolve(result); } },
            function (err) { if (!done) { done = true; reject(err || new Error('DECODE_FAILED')); } });
        } catch (e) { if (!done) { done = true; reject(e); } }
      });
    } finally {
      if (ctx.close) { try { ctx.close(); } catch (e) {} }
    }
    if (ltEdPeakStale(token)) return { ok: false, reason: 'cancelled' };
    if (!buffer) return { ok: false, reason: 'decode' };
    onProgress({ stage: 'levels', ratio: 0.8, duration: buffer.duration });
    var peaks = ltEdBuildPeakLevels(buffer);
    // 节拍分析需要全速率样本，紧接着会用到：retainBuffer 时把这份解码结果交出去，
    // 由调用方用完立刻 ltEdReleaseDecodedBuffer，绝不跨曲保留。
    if (options.retainBuffer && buffer) peaks.decodedBuffer = buffer;
    buffer = null;
    if (!peaks) return { ok: false, reason: 'empty' };
    peaks.key = key;
    peaks.elapsedMs = Date.now() - started;
    if (key) ltEdPeakCachePut(key, peaks);
    onProgress({ stage: 'done', ratio: 1, elapsedMs: peaks.elapsedMs });
    return { ok: true, peaks: peaks, cached: false };
  } catch (e) {
    if (ltEdPeakStale(token)) return { ok: false, reason: 'cancelled' };
    return { ok: false, reason: e && e.message === 'DECODE_FAILED' ? 'decode' : 'fetch', error: String((e && e.message) || e) };
  }
}
// 曲库里的 duration 是毫秒，旧数据偶尔是秒，所以只在明显是毫秒时换算。
function ltEdPeakDurationSec(song) {
  var raw = Math.max(0, Number(song && song.duration) || 0);
  return raw > 1000 ? raw / 1000 : raw;
}
// 解码失败/文件消失/网盘没响应时，上层要能退到"无波形但标尺可用"，不能把编辑器卡死。
function ltEdPeakFallback(song) {
  return { key: ltEdPeakCacheKey(song), sampleRate: 0, duration: ltEdPeakDurationSec(song), levels: [], memoryBytes: 0, failed: true };
}
