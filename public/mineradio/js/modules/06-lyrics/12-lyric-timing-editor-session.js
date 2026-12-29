// ============================================================
// 时轴编辑器的会话层：进入时把主播放器"接管"过来（暂停并记住位置）、把舞台减载、
// 用编辑器自己的 audio 循环本曲；退出时逐项还原。
// 刻意不 dispose 着色器、不重建 renderer：状态陈旧会让画面冻黑（见 00-state/08-desktop-render-power.js
// 里那条 notePresentedFrame 注释），而减载是可逆的。
var lyricEditorSession = null;

function lyricEditorHoldsPlayback() { return !!lyricEditorSession; }
// 11-main-loop.js 用它把舞台降到"预热渲染"档：全屏编辑器盖住了一切，逐帧动画纯属白烧。
function lyricEditorCoversStage() { return !!lyricEditorSession; }
function ltEdSessionMedia() { return lyricEditorSession ? lyricEditorSession.media : null; }
function ltEdSessionSong() { return lyricEditorSession ? lyricEditorSession.song : null; }
// 主播放器被接管前的位置：编辑器要从这里接着放，视图也以它为中心。
function ltEdSessionHeldTime() { return lyricEditorSession ? (Number(lyricEditorSession.heldTime) || 0) : 0; }

// 直接引用同名标识符而不是 window[name]：本模块与舞台层拼在同一个全局作用域里，
// typeof 守卫让 Node 单测可以只注入它需要的假对象。
function ltEdSessionLayers() {
  return {
    particles: (typeof particles !== 'undefined') ? particles : null,
    bloomParticles: (typeof bloomParticles !== 'undefined') ? bloomParticles : null,
    floatGroup: (typeof floatGroup !== 'undefined') ? floatGroup : null,
    backCoverGroup: (typeof backCoverGroup !== 'undefined') ? backCoverGroup : null
  };
}
function ltEdSnapshotLayerVisibility(layers) {
  var state = {};
  Object.keys(layers).forEach(function (name) {
    var node = layers[name];
    state[name] = !!(node && node.visible !== false);
  });
  return state;
}
function ltEdApplyLayerVisibility(layers, wanted) {
  Object.keys(layers).forEach(function (name) {
    var node = layers[name];
    if (!node) return;
    if (wanted[name]) node.visible = true;
    else node.visible = false;
  });
}

// 主 audio 的 onended 里挂着连播/AutoMix/单曲重播的判定，所以这里只"接管这一个元素的处理函数"，
// 不改 nextTrack / playQueueAt 的对外语义；元素若被音频图恢复流程换掉，退出时就不回填旧 handler。
function ltEdHoldMainPlayback(session) {
  var media = session.heldAudio;
  if (!media) return;
  session.heldOnEnded = media.onended;
  session.heldWasPlaying = !media.paused;
  session.heldTime = isFinite(Number(media.currentTime)) ? Number(media.currentTime) : 0;
  try { media.pause(); } catch (e) { }
  try { media.onended = function () { }; } catch (e) { }
  if (typeof clearCuefieldAutoMixTimer === 'function') { try { clearCuefieldAutoMixTimer(); } catch (e) { } }
}
function ltEdReleaseMainPlayback(session) {
  var media = session.heldAudio;
  if (!media || (typeof audio !== 'undefined' && media !== audio)) return false;
  try { media.onended = session.heldOnEnded || null; } catch (e) { }
  try {
    if (isFinite(Number(session.heldTime)) && Math.abs((Number(media.currentTime) || 0) - session.heldTime) > 0.25) {
      media.currentTime = session.heldTime;
    }
  } catch (e) { }
  if (session.heldWasPlaying) { try { media.play(); } catch (e) { } }
  return true;
}

// 音源解析：本地文件优先，其次复用正在播的主元素地址，最后走平台同源代理
// （fetchBeatPrefetchAudioUrl 已经是 /api/audio?url=... 的同源形态，解码和播放都吃这个）。
// 编辑器只能对"正在听的这首歌"打点，把它限制在本地文件里等于没做。
async function ltEdResolveSongSource(song) {
  if (!song) return { ok: false, reason: 'no-song' };
  if (song.localMissing) return { ok: false, reason: 'local-missing' };
  var local = String(song.localUrl || '').trim();
  if (local) return { ok: true, url: local };
  var main = (typeof audio !== 'undefined' && audio) ? String(audio.currentSrc || audio.src || '').trim() : '';
  // 主元素可能还挂着上一首歌的地址：只有确认它装的就是这首才敢复用，否则必须重新解析。
  var holdsThisSong = !!(main && typeof queueItemKey === 'function' && audio.__mineradioQueueItemKey
    && audio.__mineradioQueueItemKey === queueItemKey(song));
  if (main && holdsThisSong && !/^blob:/i.test(main)) return { ok: true, url: main };
  if (typeof fetchBeatPrefetchAudioUrl !== 'function') return { ok: false, reason: 'no-resolver' };
  try {
    var proxied = await fetchBeatPrefetchAudioUrl(song);
    if (proxied) return { ok: true, url: proxied };
    return { ok: false, reason: 'platform-url' };
  } catch (e) {
    return { ok: false, reason: 'resolve-failed' };
  }
}

async function ltEdEnterSession(song, options) {
  options = options || {};
  if (lyricEditorSession) {
    return { ok: true, reused: true, key: lyricEditorSession.key };
  }
  if (!song) return { ok: false, reason: 'no-song' };
  var source = options.url
    ? { ok: true, url: String(options.url) }
    : await ltEdResolveSongSource(song);
  if (!source.ok || !source.url) return { ok: false, reason: source.reason || 'unplayable' };
  var session = {
    key: String(options.key || songCustomLyricKey(song) || song.localFileId || ''),
    song: song,
    url: source.url,
    heldAudio: (typeof audio !== 'undefined' && audio) ? audio : null,
    heldOnEnded: null,
    heldWasPlaying: false,
    heldTime: 0,
    heldIndex: (typeof currentIdx !== 'undefined' ? currentIdx : -1),
    layers: ltEdSessionLayers(),
    layerVisibility: null,
    media: null,
    startedAt: Date.now()
  };
  session.layerVisibility = ltEdSnapshotLayerVisibility(session.layers);
  ltEdHoldMainPlayback(session);
  ltEdApplyLayerVisibility(session.layers, {});
  var media = new Audio();
  media.preload = 'auto';
  media.loop = true;
  try { media.volume = session.heldAudio && isFinite(Number(session.heldAudio.volume)) ? Number(session.heldAudio.volume) : 0.8; } catch (e) { }
  media.src = session.url;
  session.media = media;
  lyricEditorSession = session;
  // 先让会话生效，再加载波形：取数失败也只是没有包络，不影响打点。
  var peaks = { ok: false, reason: 'not-requested' };
  if (options.loadPeaks !== false) {
    peaks = await ltEdLoadSongPeaks(song, Object.assign({ url: session.url, token: ltEdPeaksCancel() }, options));
  }
  return { ok: true, session: session, peaks: peaks };
}

function ltEdExitSession() {
  var session = lyricEditorSession;
  if (!session) return { ok: false, reason: 'no-session' };
  lyricEditorSession = null;
  var mediaReleased = false;
  if (session.media) {
    try {
      session.media.pause();
      session.media.onended = null;
      session.media.src = '';
      session.media.load();
    } catch (e) { }
    mediaReleased = true;
  }
  ltEdPeakCacheRelease();
  ltEdApplyLayerVisibility(session.layers, session.layerVisibility || {});
  var playbackRestored = ltEdReleaseMainPlayback(session);
  var queueIntact = (typeof currentIdx !== 'undefined' ? currentIdx : -1) === session.heldIndex;
  return {
    ok: true,
    mediaReleased: mediaReleased,
    playbackRestored: playbackRestored,
    queueIntact: queueIntact,
    heldIndex: session.heldIndex,
    heldWasPlaying: session.heldWasPlaying,
    heldTime: session.heldTime,
    layersRestored: Object.keys(session.layerVisibility || {}).filter(function (name) { return session.layerVisibility[name]; }),
    ms: Date.now() - session.startedAt
  };
}

// 会话自带的播放控制：只动编辑器自己的元素，绝不碰 playQueue / currentIdx。
function ltEdSessionTime() {
  var media = ltEdSessionMedia();
  return media && isFinite(Number(media.currentTime)) ? Number(media.currentTime) : 0;
}
function ltEdSessionDuration() {
  var media = ltEdSessionMedia();
  var real = media && isFinite(Number(media.duration)) ? Number(media.duration) : 0;
  if (real > 1) return real;
  var song = ltEdSessionSong();
  return ltEdPeakDurationSec(song) || 0;
}
function ltEdSessionIsPlaying() {
  var media = ltEdSessionMedia();
  return !!(media && !media.paused && !media.ended);
}
function ltEdSessionSeek(time) {
  var media = ltEdSessionMedia();
  if (!media) return false;
  var value = Math.max(0, Number(time) || 0);
  try { media.currentTime = value; return true; } catch (e) { return false; }
}
function ltEdSessionTogglePlay() {
  var media = ltEdSessionMedia();
  if (!media) return { ok: false, reason: 'no-media' };
  if (!media.paused) { media.pause(); return { ok: true, playing: false }; }
  return media.play().then(function () { return { ok: true, playing: true }; }, function (e) {
    return { ok: false, reason: String((e && e.name) || 'PLAY_BLOCKED') };
  });
}
// 段内循环：反复听同一个气口时用，退出编辑会话即失效。
function ltEdSessionApplyLoopWindow(start, end) {
  var media = ltEdSessionMedia();
  if (!media) return false;
  var from = Number(start);
  var to = Number(end);
  if (!(isFinite(from) && isFinite(to) && to > from)) return false;
  media.__lyricEditorLoopFrom = from;
  media.__lyricEditorLoopTo = to;
  if (typeof media.currentTime === 'number' && (media.currentTime < from || media.currentTime >= to)) {
    try { media.currentTime = from; } catch (e) { }
  }
  return true;
}
function ltEdSessionClearLoopWindow() {
  var media = ltEdSessionMedia();
  if (!media) return;
  media.__lyricEditorLoopFrom = 0;
  media.__lyricEditorLoopTo = 0;
}
function ltEdSessionTickLoopWindow() {
  var media = ltEdSessionMedia();
  if (!media) return false;
  var from = Number(media.__lyricEditorLoopFrom) || 0;
  var to = Number(media.__lyricEditorLoopTo) || 0;
  if (!(to > from)) return false;
  var now = Number(media.currentTime) || 0;
  if (now >= to || now < from - 0.25) {
    try { media.currentTime = from; } catch (e) { }
    return true;
  }
  return false;
}
