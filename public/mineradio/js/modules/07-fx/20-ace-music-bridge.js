'use strict';

// ACE Music bridge (设置 → 系统 → ACE Music). The ACE HTTP service has no CORS headers, so all
// network calls go through the same-origin /api/ace/* proxy in server.js. This module only keeps
// the connection target and chosen lyric version; lyrics, caption and session ids are never saved.

var aceMusicPanelState = {
  connected: false,
  ready: false,
  identity: null,
  info: null,
  busy: false,
  lastId: '',
  lastStatus: '',
  lyricsDirty: false,
  captionDirty: false,
  captionSongKey: '',
  songKey: '',
  lyricFetchAttemptKey: '',
  uploadedId: '',
  uploadedSeconds: 0,
  uploadedSource: '',
  uploadedSongKey: '',
  coverReady: false,
  coverBusy: false,
  appliedHost: '',
  appliedPort: 0,
  activeOperation: '',
  operationStartedAt: 0,
  operationProgressText: '空闲',
  currentXhr: null,
  operationToken: 0,
  statusRefreshing: false,
  statusError: '',
  sessions: [],
  submittedIds: [],
  sessionCursors: {},
  sampleDefaults: null,
  uploadCache: {},
  restoringUpload: false,
  events: [],
  metadata: null
};

var ACE_MUSIC_VERSION_LABELS = {
  original: '原文歌词',
  translation: '译文歌词',
  custom: '自定义歌词'
};

var ACE_MUSIC_UPLOAD_TIMEOUT_MS = 600000;
var ACE_MUSIC_SCORE_TIMEOUT_MS = 720000;

function aceMusicSafeString(value, max) {
  return String(value == null ? '' : value).replace(/[\r\n]+/g, ' ').trim().slice(0, max);
}

function aceMusicSafeNumber(value) {
  var raw = value == null ? '' : String(value).trim();
  if (!raw) return '';
  return /^-?\d*(?:\.\d+)?$/.test(raw) ? raw : '';
}

var ACE_MUSIC_SAMPLING_STAGES = ['plan', 'abc', 'music'];
var ACE_MUSIC_SAMPLING_FIELDS = ['temperature', 'top_k', 'top_p', 'penalty', 'window'];

function aceMusicReadPrefs() {
  var fallback = {
    host: '127.0.0.1', port: 23765, version: 'original',
    durationAuto: true, duration: 0, seed: '', batch: 1, concurrency: 1,
    bpmAuto: true, bpm: '', timesignature: '', keyscale: '', workspace: 'default',
    sampler: '', steps: '', cfg: '', redo: '', scoreBatch: '', streaming: '', sampling: {}
  };
  try {
    var raw = JSON.parse(window.localStorage.getItem(ACE_MUSIC_STORE_KEY) || '{}') || {};
    var host = String(raw.host || '').trim() || fallback.host;
    var port = Number(raw.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) port = fallback.port;
    var version = ACE_MUSIC_VERSION_LABELS[raw.version] ? raw.version : fallback.version;
    var duration = Number(raw.duration);
    if (!isFinite(duration) || duration < 0.08 || duration > 600) duration = fallback.duration;
    var seed = raw.seed == null ? '' : String(raw.seed).trim();
    if (seed !== '' && !/^-?\d+$/.test(seed)) seed = '';
    var batch = Number(raw.batch);
    if (!Number.isInteger(batch) || batch < 1 || batch > 8) batch = fallback.batch;
    var concurrency = Number(raw.concurrency);
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) concurrency = fallback.concurrency;
    var sampling = {};
    ACE_MUSIC_SAMPLING_STAGES.forEach(function (stage) {
      sampling[stage] = {};
      var source = raw.sampling && raw.sampling[stage];
      ACE_MUSIC_SAMPLING_FIELDS.forEach(function (field) {
        sampling[stage][field] = source ? aceMusicSafeNumber(source[field]) : '';
      });
    });
    return {
      host: host, port: port, version: version,
      durationAuto: raw.durationAuto !== false,
      duration: duration, seed: seed, batch: batch, concurrency: concurrency,
      bpmAuto: raw.bpmAuto !== false,
      bpm: aceMusicSafeNumber(raw.bpm),
      timesignature: aceMusicSafeNumber(raw.timesignature),
      keyscale: aceMusicSafeString(raw.keyscale, 32),
      workspace: aceMusicSafeString(raw.workspace, 60) || 'default',
      sampler: aceMusicSafeString(raw.sampler, 24),
      steps: aceMusicSafeNumber(raw.steps),
      cfg: aceMusicSafeNumber(raw.cfg),
      redo: aceMusicSafeNumber(raw.redo),
      scoreBatch: aceMusicSafeNumber(raw.scoreBatch),
      streaming: raw.streaming === true || raw.streaming === 'true' ? 'true' : (raw.streaming === false || raw.streaming === 'false' ? 'false' : ''),
      sampling: sampling
    };
  } catch (_) {
    return fallback;
  }
}

function aceMusicGetValue(id) {
  var input = document.getElementById(id);
  return input ? input.value : '';
}

function aceMusicGetChecked(id) {
  var input = document.getElementById(id);
  return !!input && !!input.checked;
}

function aceMusicSavePrefs() {
  var host = document.getElementById('ace-music-host');
  var port = document.getElementById('ace-music-port');
  var version = document.getElementById('ace-music-version');
  if (!host || !port || !version) return;
  var sampling = {};
  ACE_MUSIC_SAMPLING_STAGES.forEach(function (stage) {
    sampling[stage] = {};
    ACE_MUSIC_SAMPLING_FIELDS.forEach(function (field) {
      sampling[stage][field] = aceMusicSafeNumber(aceMusicGetValue('ace-music-sampling-' + stage + '-' + field));
    });
  });
  var next = {
    host: String(host.value || '').trim(),
    port: Number(port.value),
    version: ACE_MUSIC_VERSION_LABELS[version.value] ? version.value : 'original',
    durationAuto: aceMusicGetChecked('ace-music-durationAuto'),
    duration: aceMusicGetValue('ace-music-duration') !== '' ? Number(aceMusicGetValue('ace-music-duration')) : 0,
    seed: aceMusicSafeNumber(aceMusicGetValue('ace-music-seed')),
    batch: Number(aceMusicGetValue('ace-music-batch')) || 1,
    concurrency: Number(aceMusicGetValue('ace-music-concurrency')) || 1,
    bpmAuto: aceMusicGetChecked('ace-music-bpmAuto'),
    bpm: aceMusicSafeNumber(aceMusicGetValue('ace-music-bpm')),
    timesignature: aceMusicSafeNumber(aceMusicGetValue('ace-music-timesignature')),
    keyscale: aceMusicSafeString(aceMusicGetValue('ace-music-keyscale'), 32),
    workspace: aceMusicSafeString(aceMusicGetValue('ace-music-workspace'), 60) || 'default',
    sampler: aceMusicSafeString(aceMusicGetValue('ace-music-sampler'), 24),
    steps: aceMusicSafeNumber(aceMusicGetValue('ace-music-steps')),
    cfg: aceMusicSafeNumber(aceMusicGetValue('ace-music-cfg')),
    redo: aceMusicSafeNumber(aceMusicGetValue('ace-music-redo')),
    scoreBatch: aceMusicSafeNumber(aceMusicGetValue('ace-music-score-batch')),
    streaming: aceMusicGetValue('ace-music-streaming') || '',
    sampling: sampling
  };
  try { window.localStorage.setItem(ACE_MUSIC_STORE_KEY, JSON.stringify(next)); } catch (_) {}
}

function aceMusicSongLabel(song) {
  song = song || {};
  var name = String(song.name || song.title || '').trim();
  var artist = String(song.artist || '').trim();
  if (name && artist) return name + ' - ' + artist;
  return name || artist || 'Mineradio';
}

function aceMusicSongKey(song) {
  song = song || {};
  if (typeof beatMapSongKey === 'function') {
    try {
      var stableKey = String(beatMapSongKey(song) || '');
      if (stableKey) return stableKey;
    } catch (_) {}
  }
  var id = song.id || song.mid || song.songmid || song.hash || '';
  var provider = song.provider || song.source || '';
  if (id) return (provider || 'unknown') + ':' + id;
  return [provider, id, song.name || song.title || '', song.artist || '', Math.round(aceMusicCurrentDurationSeconds())].join('|');
}

function aceMusicDisplaySongKey(song) {
  song = song || {};
  return [song.provider || song.source || '', song.name || song.title || '', song.artist || ''].join('|');
}

function aceMusicHasUsableLyrics(lines) {
  if (!Array.isArray(lines)) return false;
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i] || {};
    var text = String(line.text || '').trim();
    if (!line.fallback && text && !(typeof isNoLyricText === 'function' && isNoLyricText(text))) return true;
  }
  return false;
}

function aceMusicRequestLyrics(song, key) {
  if (!song || !key || aceMusicPanelState.lyricFetchAttemptKey === key) return;
  if (song.type === 'podcast' || song.type === 'local' || song.source === 'local' || song.localUrl) return;
  if (typeof fetchLyric !== 'function') return;
  if (typeof lyricsTimingSource !== 'undefined' && lyricsTimingSource === 'pending') return;
  aceMusicPanelState.lyricFetchAttemptKey = key;
  var summary = document.getElementById('ace-music-preview-summary');
  if (summary) summary.textContent = '正在获取当前歌曲歌词…';
  var token = (typeof trackSwitchToken !== 'undefined') ? trackSwitchToken : 0;
  try {
    Promise.resolve(fetchLyric(song, token)).then(function () {
      aceMusicRefreshPanel();
    }, function () {
      aceMusicRefreshPanel();
    });
  } catch (_) {
    aceMusicRefreshPanel();
  }
}

function aceMusicFormatBytes(bytes) {
  var value = Math.max(0, Number(bytes) || 0);
  if (value >= 1024 * 1024) return (value / (1024 * 1024)).toFixed(1) + ' MB';
  if (value >= 1024) return (value / 1024).toFixed(0) + ' KB';
  return Math.round(value) + ' B';
}

function aceMusicSetOperationProgress(text) {
  aceMusicPanelState.operationProgressText = String(text || '空闲');
  var node = document.getElementById('ace-music-operation-progress');
  if (node) node.textContent = aceMusicPanelState.operationProgressText;
}

function aceMusicUpdateOperationProgress() {
  if (!aceMusicPanelState.activeOperation) return;
  var elapsed = Math.max(0, Math.round((Date.now() - aceMusicPanelState.operationStartedAt) / 100) / 10);
  var base = aceMusicPanelState.operationProgressText.replace(/\s*\(\d+(?:\.\d+)?\s*s\)$/, '');
  aceMusicSetOperationProgress(base + '（' + elapsed.toFixed(1) + ' s）');
}

function aceMusicBeginOperation(name, label) {
  aceMusicPanelState.operationToken++;
  aceMusicPanelState.activeOperation = name;
  aceMusicPanelState.operationStartedAt = Date.now();
  if (name === 'submit') aceMusicPanelState.busy = true;
  else aceMusicPanelState.coverBusy = true;
  aceMusicSetOperationProgress(label || '正在处理…');
  aceMusicUpdateButtonStates();
  return aceMusicPanelState.operationToken;
}

function aceMusicEndOperation(token) {
  if (token && token !== aceMusicPanelState.operationToken) return;
  aceMusicPanelState.activeOperation = '';
  aceMusicPanelState.operationStartedAt = 0;
  aceMusicPanelState.busy = false;
  aceMusicPanelState.coverBusy = false;
  aceMusicPanelState.currentXhr = null;
  aceMusicSetOperationProgress('空闲');
  aceMusicUpdateButtonStates();
}

function aceMusicCancelOperation() {
  if (!aceMusicPanelState.activeOperation) return;
  var xhr = aceMusicPanelState.currentXhr;
  aceMusicPanelState.operationToken++;
  if (xhr) {
    try { xhr.abort(); } catch (_) {}
  }
  aceMusicEndOperation();
  aceMusicSetCoverStatus('当前操作已取消。', '');
  aceMusicSetStatus('当前操作已取消。', '');
  aceMusicLog('当前操作已取消', 'fail');
}

function aceMusicXhrRequest(options) {
  return new Promise(function (resolve, reject) {
    if (typeof XMLHttpRequest === 'undefined') {
      reject(new Error('当前环境不支持请求进度显示。'));
      return;
    }
    var xhr = new XMLHttpRequest();
    aceMusicPanelState.currentXhr = xhr;
    xhr.open(options.method || 'GET', options.url, true);
    xhr.timeout = Math.max(1000, Number(options.timeoutMs) || 60000);
    xhr.responseType = options.responseType || 'text';
    Object.keys(options.headers || {}).forEach(function (key) {
      xhr.setRequestHeader(key, String(options.headers[key]));
    });
    if (xhr.upload && options.onUploadProgress) {
      xhr.upload.onprogress = function (event) { options.onUploadProgress(event.loaded, event.total || 0); };
    }
    if (options.onDownloadProgress) {
      xhr.onprogress = function (event) { options.onDownloadProgress(event.loaded, event.total || 0); };
    }
    xhr.onload = function () {
      aceMusicPanelState.currentXhr = null;
      var data = null;
      if (xhr.responseType === 'arraybuffer') data = xhr.response;
      else if (xhr.responseText) {
        try { data = JSON.parse(xhr.responseText); } catch (_) { data = null; }
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve({ ok: true, status: xhr.status, data: data, response: xhr.response, contentType: xhr.getResponseHeader('Content-Type') || '' });
      } else {
        reject(new Error(String((data && (data.message || data.code)) || ('HTTP ' + xhr.status))));
      }
    };
    xhr.ontimeout = function () { aceMusicPanelState.currentXhr = null; reject(new Error('请求超时')); };
    xhr.onabort = function () { aceMusicPanelState.currentXhr = null; reject(new Error('操作已取消')); };
    xhr.onerror = function () { aceMusicPanelState.currentXhr = null; reject(new Error('网络请求失败')); };
    xhr.send(options.body == null ? undefined : options.body);
  });
}

async function aceMusicGetAudioBytes() {
  var src = (typeof audio !== 'undefined' && audio && (audio.currentSrc || audio.src)) || '';
  if (!src) return { ok: false, message: '当前歌曲没有可读取的音频地址，请先播放或载入歌曲。' };
  var isBlob = src.indexOf('blob:') === 0;
  try {
    var parsed = new URL(src, location.href);
    if (!isBlob && parsed.origin !== location.origin) {
      return { ok: false, message: '当前音频不是 Mineradio 同源地址，无法直接上传。' };
    }
  } catch (_) {
    return { ok: false, message: '当前音频地址无效。' };
  }
  try {
    var result = await aceMusicXhrRequest({
      method: 'GET', url: src, responseType: 'arraybuffer', timeoutMs: 125000,
      onDownloadProgress: function (loaded, total) {
        aceMusicSetOperationProgress('读取音频 ' + aceMusicFormatBytes(loaded) + (total ? (' / ' + aceMusicFormatBytes(total)) : ''));
      }
    });
    var buffer = result.response;
    if (!buffer || !buffer.byteLength) return { ok: false, message: '当前音频为空。' };
    if (buffer.byteLength > 300 * 1024 * 1024) return { ok: false, message: '音频超过 300 MB。' };
    var song = typeof currentLyricSong === 'function' ? currentLyricSong() : null;
    var extension = aceMusicAudioExtension(src, result.contentType);
    return {
      ok: true,
      buffer: buffer,
      byteLength: buffer.byteLength,
      filename: aceMusicAudioFilename(song, extension),
      contentType: result.contentType || ('audio/' + extension)
    };
  } catch (err) {
    return { ok: false, message: String((err && err.message) || '读取当前音频失败。') };
  }
}

function aceMusicUpdateButtonStates() {
  var busy = !!(aceMusicPanelState.busy || aceMusicPanelState.coverBusy || aceMusicPanelState.activeOperation || aceMusicPanelState.restoringUpload);
  var hasAudio = !!(typeof audio !== 'undefined' && audio && (audio.currentSrc || audio.src));
  var lyricsArea = document.getElementById('ace-music-preview');
  var scoreArea = document.getElementById('ace-music-score');
  var lyricsText = lyricsArea ? String(lyricsArea.value || '').trim() : '';
  var scoreText = scoreArea ? String(scoreArea.value || '').trim() : '';
  var setDisabled = function (id, disabled) {
    var node = document.getElementById(id);
    if (node) node.disabled = !!disabled;
  };
  setDisabled('ace-music-test', busy);
  setDisabled('ace-music-refresh', busy);
  setDisabled('ace-music-submit', busy || !aceMusicPanelState.ready || !lyricsText);
  setDisabled('ace-music-cover-check', busy);
  setDisabled('ace-music-upload', busy || !hasAudio);
  setDisabled('ace-music-score-fetch', busy || !aceMusicPanelState.uploadedId);
  setDisabled('ace-music-cover-submit', busy || !aceMusicPanelState.ready || !scoreText);
  setDisabled('ace-music-cancel', !aceMusicPanelState.activeOperation);
  setDisabled('ace-music-refresh-queue', busy && !aceMusicPanelState.activeOperation);
  setDisabled('ace-music-analyze-bpm', busy || typeof analyzeAudioBeats !== 'function');
  var uploadButton = document.getElementById('ace-music-upload');
  if (uploadButton) uploadButton.textContent = aceMusicPanelState.uploadedId ? '重新上传当前歌曲' : '上传当前歌曲';
}

function aceMusicFormatQueueRow(row) {
  return [
    aceMusicShortSessionId(row.id),
    row.title || '未命名',
    row.status || 'unknown',
    ((Number(row.seconds) || 0) > 0 ? (Number(row.seconds) + 's') : '—')
  ].join(' · ');
}

function aceMusicShortSessionId(id) {
  var value = String(id || '');
  return value.length > 8 ? value.slice(0, 8) + '…' : value;
}

function aceMusicRenderTaskList() {
  var list = document.getElementById('ace-music-task-list');
  if (!list) return;
  list.textContent = '';
  var header = document.createElement('div');
  header.className = 'ace-music-task-row header';
  ['任务', '标题', '状态', '时长'].forEach(function (text) {
    var span = document.createElement('span');
    span.textContent = text;
    header.appendChild(span);
  });
  list.appendChild(header);
  if (!aceMusicPanelState.sessions.length) {
    var empty = document.createElement('div');
    empty.className = 'ace-music-task-row';
    empty.textContent = aceMusicPanelState.statusError || '暂无任务记录';
    list.appendChild(empty);
    return;
  }
  aceMusicPanelState.sessions.slice(0, 8).forEach(function (row) {
    var item = document.createElement('div');
    item.className = 'ace-music-task-row';
    if (aceMusicPanelState.submittedIds.indexOf(row.id) >= 0) item.classList.add('pending');
    var statusText = String(row.status || 'unknown');
    if (row.stage && statusText === 'running') statusText += ' · ' + row.stage;
    var durationText = (Number(row.seconds) || 0) ? (Number(row.seconds) + 's') : '—';
    if (row.bpm) durationText += ' · ' + row.bpm + ' BPM';
    [aceMusicShortSessionId(row.id), row.title || '未命名', statusText, durationText].forEach(function (text) {
      var span = document.createElement('span');
      span.textContent = String(text);
      item.appendChild(span);
    });
    list.appendChild(item);
  });
}

function aceMusicRenderStatus(data) {
  var summary = document.getElementById('ace-music-queue-summary');
  var hardware = document.getElementById('ace-music-hardware-info');
  if (data) {
    var service = (data.identity && data.identity.version) ? ('v' + data.identity.version) : '未知版本';
    var running = Number(data.runningCount) || 0;
    var queued = Number(data.queuedCount) || 0;
    if (summary) summary.textContent = (data.ready ? '就绪' : '未就绪') + ' · ' + service + ' · 运行 ' + running + ' · 排队 ' + queued;
    if (hardware) {
      var info = data.info || {};
      var models = data.models || {};
      var cover = data.cover || {};
      var hw = data.hardware || {};
      var parts = [
        'Flash ' + (models.flash ? '可用' : '未装'),
        '模型 ' + (models.step15 && models.step15.length ? 'Step1.5' : (models.yue2 ? 'YuE2' : 'Flash')),
        'LM ' + (info.lm_backend || '—'),
        'DiT ' + (info.audio_backend || '—'),
        '设备 ' + (info.audio_device || '—'),
        'SheetSage2 ' + (cover.ready ? '就绪' : '未就绪')
      ];
      if (hw.gpu) parts.push(hw.gpu + (hw.gpuAvailableBytes ? (' · ' + aceMusicFormatBytes(hw.gpuAvailableBytes) + ' 空闲') : ''));
      hardware.textContent = parts.join(' · ');
    }
    aceMusicPanelState.sessions = Array.isArray(data.sessions) ? data.sessions : [];
    aceMusicPanelState.statusError = '';
  } else {
    if (summary) summary.textContent = '未连接，队列未知';
    if (hardware) hardware.textContent = '等待读取 ACE 服务、模型与硬件状态。';
    aceMusicPanelState.sessions = [];
  }
  aceMusicRenderTaskList();
}

async function aceMusicRefreshQueue(force) {
  if (aceMusicPanelState.statusRefreshing) return null;
  if (!force && !document.getElementById('ace-music-panel')?.offsetParent) return null;
  var target = aceMusicReadTarget();
  if (!target.ok) {
    aceMusicPanelState.statusError = target.message;
    aceMusicRenderStatus(null);
    return null;
  }
  aceMusicPanelState.statusRefreshing = true;
  try {
    var data = await apiJson(aceMusicProxyUrl('status', target), { method: 'GET', timeoutMs: 12000 });
    if (!data || !data.ok) {
      aceMusicPanelState.statusError = (data && (data.message || data.code)) || '无法读取 ACE 队列。';
      aceMusicRenderStatus(null);
      return null;
    }
    aceMusicPanelState.identity = data.identity || aceMusicPanelState.identity;
    aceMusicPanelState.info = data.info || aceMusicPanelState.info;
    aceMusicPanelState.connected = true;
    aceMusicPanelState.ready = !!data.ready;
    aceMusicPanelState.appliedHost = target.host;
    aceMusicPanelState.appliedPort = target.port;
    aceMusicRenderStatus(data);
    aceMusicUpdateButtonStates();
    return data;
  } catch (_) {
    aceMusicPanelState.statusError = '读取 ACE 队列失败，请检查服务状态。';
    aceMusicRenderStatus(null);
    return null;
  } finally {
    aceMusicPanelState.statusRefreshing = false;
  }
}

async function aceMusicRefreshSampleDefaults() {
  var target = aceMusicReadTarget();
  if (!target.ok) return;
  try {
    var data = await apiJson(aceMusicProxyUrl('sample-defaults', target), { method: 'GET', timeoutMs: 12000 });
    if (!data || !data.ok) return;
    aceMusicPanelState.sampleDefaults = data;
    ['sampler', 'steps', 'cfg', 'redo', 'scoreBatch'].forEach(function (key) {
      var id = key === 'scoreBatch' ? 'ace-music-score-batch' : ('ace-music-' + key);
      var input = document.getElementById(id);
      if (input && !String(input.value || '').trim() && data[key] != null && data[key] !== '') input.placeholder = '默认 ' + data[key];
    });
    ACE_MUSIC_SAMPLING_STAGES.forEach(function (stage) {
      ACE_MUSIC_SAMPLING_FIELDS.forEach(function (field) {
        var input = document.getElementById('ace-music-sampling-' + stage + '-' + field);
        var value = data.sampling && data.sampling[stage] && data.sampling[stage][field];
        if (input && !String(input.value || '').trim() && value != null) input.placeholder = '默认 ' + value;
      });
    });
  } catch (_) {}
}

function aceMusicSessionEventsUrl(target, id, since) {
  var query = new URLSearchParams();
  query.set('host', String(target.host || ''));
  query.set('port', String(target.port || ''));
  query.set('id', String(id || ''));
  query.set('since', String(since || 0));
  return '/api/ace/session-events?' + query.toString();
}

async function aceMusicPollSessionEvents() {
  if (!aceMusicPanelState.submittedIds.length) return;
  var target = aceMusicReadTarget();
  if (!target.ok) return;
  var active = aceMusicPanelState.submittedIds.slice(-8);
  var updates = await Promise.all(active.map(async function (id) {
    try {
      var data = await apiJson(aceMusicSessionEventsUrl(target, id, aceMusicPanelState.sessionCursors[id] || 0), { method: 'GET', timeoutMs: 5000 });
      if (!data || !data.ok) return null;
      aceMusicPanelState.sessionCursors[id] = data.nextSeq || 0;
      return { id: id, data: data };
    } catch (_) {
      return null;
    }
  }));
  updates.filter(Boolean).forEach(function (update) {
    var row = aceMusicPanelState.sessions.find(function (session) { return session.id === update.id; });
    var progress = update.data.progress || {};
    var generated = Number(update.data.generatedSeconds) || (row ? Number(row.seconds) : 0);
    var status = update.data.status || (row && row.status) || 'unknown';
    if (row) {
      row.status = status;
      row.seconds = generated;
      if (update.data.metadata) {
        row.bpm = update.data.metadata.bpm || row.bpm;
        row.keyscale = update.data.metadata.keyscale || row.keyscale;
        row.timesignature = update.data.metadata.timesignature || row.timesignature;
        row.language = update.data.metadata.language || row.language;
      }
      if (progress.stage) row.stage = progress.stage;
    }
    if (['complete', 'stopped', 'failed', 'paused'].indexOf(status) >= 0) {
      aceMusicPanelState.submittedIds = aceMusicPanelState.submittedIds.filter(function (submittedId) { return submittedId !== update.id; });
      delete aceMusicPanelState.sessionCursors[update.id];
    }
  });
  aceMusicRenderTaskList();
}

function aceMusicDetectLyricLanguage() {
  var versions = ['original', 'translation', 'custom'];
  for (var i = 0; i < versions.length; i++) {
    var built = aceMusicBuildLyrics(versions[i]);
    if (!built.cleaned.text) continue;
    var han = 0, kana = 0;
    var text = built.cleaned.text;
    for (var c = 0; c < text.length; c++) {
      var code = text.charCodeAt(c);
      if (code >= 0x3040 && code <= 0x30ff) kana++;
      else if (code >= 0x4e00 && code <= 0x9fff) han++;
    }
    if (kana > han) return 'ja';
    if (han > 0) return 'zh-Hans';
    if (/[A-Za-z]/.test(text)) return 'en';
  }
  return '';
}

function aceMusicRefreshBeatMetadata(song) {
  if (typeof readBeatDiskCache !== 'function') return Promise.resolve();
  var current = song || (typeof currentLyricSong === 'function' ? currentLyricSong() : null);
  var key = aceMusicSongKey(current);
  if (!key || (typeof beatMapCache !== 'undefined' && beatMapCache && beatMapCache[key])) return Promise.resolve();
  return Promise.resolve(readBeatDiskCache(key)).then(function (map) {
    if (map && typeof beatMapCache !== 'undefined' && beatMapCache) beatMapCache[key] = map;
    aceMusicCollectSongMetadata(current);
  }).catch(function () {});
}

function aceMusicCollectSongMetadata(song) {
  song = song || (typeof currentLyricSong === 'function' ? currentLyricSong() : null);
  var duration = aceMusicCurrentDurationSeconds();
  var stableKey = aceMusicSongKey(song);
  var map = null;
  if (stableKey && typeof beatMapCache !== 'undefined' && beatMapCache) map = beatMapCache[stableKey];
  if (!map && typeof currentBeatMap !== 'undefined' && currentBeatMap && stableKey && aceMusicSongKey(typeof currentLyricSong === 'function' ? currentLyricSong() : null) === stableKey) map = currentBeatMap;
  var bpmResult = aceMusicInferBpm(map);
  var language = aceMusicDetectLyricLanguage();
  var src = (typeof audio !== 'undefined' && audio && (audio.currentSrc || audio.src)) || '';
  var result = {
    title: song ? String(song.name || song.title || '') : '',
    artist: song ? String(song.artist || '') : '',
    album: song ? String(song.album || '') : '',
    provider: song ? String(song.provider || song.source || '') : '',
    stableId: stableKey,
    queueLength: (typeof playQueue !== 'undefined' && Array.isArray(playQueue)) ? playQueue.length : 0,
    duration: duration,
    format: src ? aceMusicAudioExtension(src, '') : '',
    bpm: bpmResult.bpm,
    bpmSource: bpmResult.source,
    bpmConfidence: bpmResult.confidence,
    timeSignature: '',
    keyScale: '',
    language: language,
    bitrate: song ? (song.bitrate || song.br || '') : ''
  };
  aceMusicPanelState.metadata = result;
  aceMusicRenderSongMetadata(result);
  if (document.getElementById('ace-music-bpmAuto')?.checked) {
    var bpmInput = document.getElementById('ace-music-bpm');
    if (bpmInput && result.bpm) bpmInput.value = String(result.bpm);
  }
  return result;
}

function aceMusicInferBpm(map) {
  var candidates = [];
  var gridStep = Number(map && map.gridStep);
  if (isFinite(gridStep) && gridStep > 0.08 && gridStep < 2) candidates.push({ value: 60 / gridStep, source: 'beat-map', confidence: Math.min(1, Math.max(.25, map.visualBeatCount ? map.visualBeatCount / Math.max(16, map.duration / gridStep) : .35)) });
  var beats = map && (map.cameraBeats || map.kicks || map.beats);
  if (Array.isArray(beats) && beats.length >= 8) {
    var times = beats.map(function (beat) { return typeof beat === 'number' ? beat : Number(beat && beat.time); }).filter(function (value) { return isFinite(value); }).sort(function (a, b) { return a - b; });
    var intervals = [];
    for (var i = 1; i < times.length; i++) intervals.push(times[i] - times[i - 1]);
    intervals.sort(function (a, b) { return a - b; });
    var median = intervals[Math.floor(intervals.length / 2)] || 0;
    if (median > 0.08 && median < 2) candidates.push({ value: 60 / median, source: 'beat-intervals', confidence: Math.min(1, beats.length / 64) });
  }
  if (typeof rtBeat !== 'undefined' && Number(rtBeat.tempoGap) > 0.08 && Number(rtBeat.tempoGap) < 2) {
    candidates.push({ value: 60 / Number(rtBeat.tempoGap), source: 'live-analysis', confidence: Math.min(1, Number(rtBeat.tempoConfidence) || .25) });
  }
  if (candidates.length) candidates.sort(function (a, b) { return b.confidence - a.confidence; });
  for (var c = 0; c < candidates.length; c++) {
    var candidate = candidates[c];
    var normalized = aceMusicNormalizeBpm(candidate.value);
    if (normalized > 0) return { bpm: normalized, source: candidate.source, confidence: candidate.confidence };
  }
  return { bpm: 0, source: '', confidence: 0 };
}

function aceMusicNormalizeBpm(value) {
  var bpm = Number(value);
  if (!isFinite(bpm) || bpm <= 0) return 0;
  while (bpm > 180 && (bpm / 2) >= 40) bpm /= 2;
  while (bpm < 60 && (bpm * 2) <= 300) bpm *= 2;
  if (bpm < 40 || bpm > 300) return 0;
  return Math.round(bpm * 10) / 10;
}

function aceMusicRenderSongMetadata(meta) {
  var grid = document.getElementById('ace-music-meta-grid');
  var status = document.getElementById('ace-music-meta-status');
  if (!grid) return;
  meta = meta || aceMusicPanelState.metadata || {};
  grid.textContent = '';
  var items = [
    ['歌曲', meta.title || '未载入'],
    ['歌手', meta.artist || '—'],
    ['来源', meta.provider || '—'],
    ['稳定 ID', meta.stableId || '—'],
    ['队列', String(meta.queueLength || 0) + ' 首'],
    ['时长', meta.duration ? (meta.duration.toFixed(1) + ' s') : '未知'],
    ['格式', meta.format || '未知'],
    ['BPM', meta.bpm ? (meta.bpm + ' · ' + (meta.bpmSource === 'live-analysis' ? '低置信' : '节奏分析')) : '未识别'],
    ['拍号/调性', '需手动填写'],
    ['歌词语言', ({ ja: '日文', 'zh-Hans': '中文', en: '英文' })[meta.language] || (meta.language || '未推断')]
  ];
  items.forEach(function (entry) {
    var box = document.createElement('div');
    box.className = 'ace-music-meta-item';
    var label = document.createElement('strong');
    label.textContent = entry[0];
    var value = document.createElement('span');
    value.textContent = String(entry[1]);
    box.appendChild(label);
    box.appendChild(document.createTextNode('：' + value.textContent));
    grid.appendChild(box);
  });
  if (status) {
    if (meta.bpm) status.textContent = 'BPM 置信度 ' + Math.round((meta.bpmConfidence || 0) * 100) + '%';
    else status.textContent = '等待节奏分析';
  }
}

async function aceMusicAnalyzeCurrentBpm() {
  if (aceMusicPanelState.activeOperation) return;
  var song = typeof currentLyricSong === 'function' ? currentLyricSong() : null;
  if (!song) {
    aceMusicSetStatus('当前没有可分析的歌曲。', 'fail');
    return;
  }
  if (typeof analyzeAudioBeats !== 'function' || typeof fetchBeatPrefetchAudioUrl !== 'function') {
    aceMusicSetStatus('当前版本缺少本地节奏分析入口。', 'fail');
    return;
  }
  var key = aceMusicSongKey(song);
  var actionToken = aceMusicBeginOperation('analyze', '正在解析当前歌曲 BPM…');
  aceMusicLog('开始分析当前歌曲 BPM：' + aceMusicCurrentSongName());
  try {
    var cachedMap = (typeof beatMapCache !== 'undefined' && beatMapCache && key) ? beatMapCache[key] : null;
    if (!cachedMap && typeof readBeatDiskCache === 'function') {
      cachedMap = await readBeatDiskCache(key);
      if (actionToken !== aceMusicPanelState.operationToken) return;
      if (cachedMap && typeof beatMapCache !== 'undefined' && beatMapCache) beatMapCache[key] = cachedMap;
    }
    if (cachedMap) {
      aceMusicCollectSongMetadata(song);
      var cachedMeta = aceMusicPanelState.metadata || {};
      aceMusicSetStatus(cachedMeta.bpm ? ('已有节拍分析结果：BPM ' + cachedMeta.bpm) : '已有节拍图，但无法可靠归一 BPM，请手动填写。', cachedMeta.bpm ? 'good' : 'fail');
      aceMusicEndOperation(actionToken);
      return;
    }
    var audioUrl = typeof fetchBeatPrefetchAudioUrl === 'function' ? await fetchBeatPrefetchAudioUrl(song) : '';
    if (actionToken !== aceMusicPanelState.operationToken) return;
    if (!audioUrl) {
      var local = song.localUrl || (typeof audio !== 'undefined' && audio && (audio.currentSrc || audio.src)) || '';
      if (local && local.indexOf('blob:') === 0) audioUrl = local;
    }
    if (!audioUrl) throw new Error('当前歌曲没有可重新分析的音频地址，请先播放或载入完整音频。');
    aceMusicSetOperationProgress('正在下载并分析 BPM…');
    var beatToken = (typeof beatMapToken !== 'undefined') ? beatMapToken : 0;
    var map = await analyzeAudioBeats(audioUrl, aceMusicCurrentDurationSeconds(), beatToken, { background: true, song: song });
    if (actionToken !== aceMusicPanelState.operationToken) return;
    if (!map) throw new Error('节奏分析没有返回结果。');
    if (typeof beatMapCache !== 'undefined' && beatMapCache && key) beatMapCache[key] = map;
    if (typeof writeBeatDiskCache === 'function') Promise.resolve(writeBeatDiskCache(key, map, song, 'mr')).catch(function () {});
    aceMusicCollectSongMetadata(song);
    var meta = aceMusicPanelState.metadata || {};
    aceMusicSetStatus(meta.bpm ? ('已识别 BPM ' + meta.bpm) : '已分析节拍，但无法可靠归一 BPM，请手动填写。', meta.bpm ? 'good' : 'fail');
    aceMusicLog(meta.bpm ? ('BPM 分析成功：' + meta.bpm + '（' + meta.bpmSource + '）') : 'BPM 分析完成，但无法可靠归一', meta.bpm ? 'good' : 'fail');
    if (typeof showToast === 'function') showToast(meta.bpm ? ('BPM 识别为 ' + meta.bpm) : 'BPM 识别失败');
    aceMusicRefreshQueue(true);
  } catch (err) {
    if (actionToken !== aceMusicPanelState.operationToken) return;
    aceMusicSetStatus(String((err && err.message) || 'BPM 分析失败。'), 'fail');
    aceMusicLog('BPM 分析失败：' + String((err && err.message) || err), 'fail');
    if (typeof showToast === 'function') showToast('BPM 分析失败');
  }
  aceMusicEndOperation(actionToken);
}

function aceMusicDefaultCaption(song) {
  var meta = aceMusicPanelState.metadata || {};
  var label = song ? aceMusicSongLabel(song) : aceMusicSongLabel({ name: meta.title, artist: meta.artist });
  return label || 'Mineradio';
}

function aceMusicSyncCaption(song, force) {
  var area = document.getElementById('ace-music-caption');
  if (!area) return;
  var key = aceMusicSongKey(song || (typeof currentLyricSong === 'function' ? currentLyricSong() : null));
  if (force || key !== aceMusicPanelState.captionSongKey) {
    area.value = aceMusicDefaultCaption(song);
    aceMusicPanelState.captionDirty = false;
    aceMusicPanelState.captionSongKey = key;
  } else if (!aceMusicPanelState.captionDirty) {
    area.value = aceMusicDefaultCaption(song);
  }
}

function aceMusicPrefillDefaults() {
  var meta = aceMusicPanelState.metadata || aceMusicCollectSongMetadata();
  var caption = document.getElementById('ace-music-caption');
  if (caption) {
    var label = aceMusicDefaultCaption();
    caption.value = meta.bpm ? (label + ', around ' + meta.bpm + ' BPM') : label;
    aceMusicPanelState.captionDirty = false;
  }
  var bpmInput = document.getElementById('ace-music-bpm');
  if (bpmInput && meta.bpm) bpmInput.value = String(meta.bpm);
  var timeInput = document.getElementById('ace-music-timesignature');
  if (timeInput && !String(timeInput.value || '').trim()) timeInput.placeholder = '4（未自动识别）';
  aceMusicSavePrefs();
  aceMusicSetStatus('已使用当前歌曲信息预填，可继续手工修改。', 'good');
  aceMusicUpdateButtonStates();
}

async function aceMusicEnsureConnection(options) {
  options = options || {};
  var target = aceMusicReadTarget();
  if (!target.ok) return target;
  var changed = aceMusicPanelState.appliedHost !== target.host || aceMusicPanelState.appliedPort !== target.port;
  if (aceMusicPanelState.connected && aceMusicPanelState.ready && !changed) return target;
  aceMusicSetBadge('自动连接中');
  aceMusicSetStatus('正在自动连接 ACE Music…');
  try {
    var data = await apiJson('/api/ace/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: target.host, port: target.port }),
      timeoutMs: 8000
    });
    if (!data || !data.ok) {
      aceMusicInvalidateConnection((data && (data.message || data.code)) || '无法自动连接 ACE Music。');
      aceMusicLog('自动连接失败：' + String((data && (data.message || data.code)) || '未知错误'), 'fail');
      return { ok: false, message: (data && (data.message || data.code)) || '无法自动连接 ACE Music。' };
    }
    aceMusicPanelState.connected = true;
    aceMusicPanelState.ready = !!data.ready;
    aceMusicPanelState.appliedHost = target.host;
    aceMusicPanelState.appliedPort = target.port;
    aceMusicPanelState.identity = data.identity || null;
    aceMusicPanelState.info = data.info || null;
    aceMusicSetBadge(data.ready ? '已连接' : '未就绪', data.ready ? 'good' : 'fail');
    aceMusicSetStatus(data.ready ? 'ACE 服务就绪。' : ('已连接，但服务未就绪：' + (data.readiness || data.message || 'unknown')), data.ready ? 'good' : 'fail');
    if (options.requireReady && !data.ready) return { ok: false, message: 'ACE 服务尚未 ready。' };
    aceMusicRefreshQueue(true);
    return target;
  } catch (err) {
    aceMusicInvalidateConnection('自动连接 ACE Music 失败。');
    aceMusicLog('自动连接失败：' + String((err && err.message) || err), 'fail');
    return { ok: false, message: String((err && err.message) || '自动连接 ACE Music 失败。') };
  }
}

function aceMusicSetCoverStatus(text, kind) {
  var node = document.getElementById('ace-music-cover-status');
  if (!node) return;
  node.textContent = String(text || '');
  node.classList.toggle('good', kind === 'good');
  node.classList.toggle('fail', kind === 'fail');
}

function aceMusicRenderEventLog() {
  var list = document.getElementById('ace-music-event-log');
  if (!list) return;
  list.textContent = '';
  var rows = aceMusicPanelState.events.slice(-80).reverse();
  rows.forEach(function (entry) {
    var row = document.createElement('div');
    row.className = 'ace-music-event-row';
    if (entry.kind) row.classList.add(entry.kind);
    var time = document.createElement('time');
    var date = new Date(entry.at || Date.now());
    time.textContent = date.toLocaleTimeString([], { hour12: false });
    var message = document.createElement('span');
    message.textContent = String(entry.message || '');
    row.appendChild(time);
    row.appendChild(message);
    list.appendChild(row);
  });
}

function aceMusicLog(message, kind) {
  aceMusicPanelState.events.push({ at: Date.now(), message: String(message || ''), kind: kind || '' });
  if (aceMusicPanelState.events.length > 120) aceMusicPanelState.events.splice(0, aceMusicPanelState.events.length - 120);
  aceMusicRenderEventLog();
}

function aceMusicClearEventLog() {
  aceMusicPanelState.events = [];
  aceMusicRenderEventLog();
}

function aceMusicCurrentSongName() {
  var song = typeof currentLyricSong === 'function' ? currentLyricSong() : null;
  return aceMusicSongLabel(song);
}

function aceMusicAudioExtension(src, contentType) {
  var type = String(contentType || '').toLowerCase();
  if (type.indexOf('flac') >= 0) return 'flac';
  if (type.indexOf('mpeg') >= 0 || type.indexOf('mp3') >= 0) return 'mp3';
  if (type.indexOf('mp4') >= 0 || type.indexOf('m4a') >= 0 || type.indexOf('aac') >= 0) return 'm4a';
  if (type.indexOf('wav') >= 0 || type.indexOf('wave') >= 0) return 'wav';
  if (type.indexOf('ogg') >= 0) return 'ogg';
  try {
    var url = new URL(src, location.href);
    var target = url.searchParams.get('url') || url.pathname || '';
    var match = String(target).match(/\.(flac|mp3|m4a|aac|wav|ogg)(?:[?#]|$)/i);
    if (match) return match[1].toLowerCase();
  } catch (_) {}
  return 'mp3';
}

function aceMusicSafeFilenamePart(value) {
  return String(value == null ? '' : value)
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
}

function aceMusicAudioFilename(song, extension) {
  var name = aceMusicSafeFilenamePart((song && (song.name || song.title)) || 'mineradio-audio');
  var artist = aceMusicSafeFilenamePart(song && song.artist);
  var base = name + (artist ? (' - ' + artist) : '');
  return (base || 'mineradio-audio') + '.' + (extension || 'mp3');
}

function aceMusicCurrentDurationSeconds() {
  var duration = 0;
  if (typeof getPlaybackDurationSeconds === 'function') {
    try { duration = Number(getPlaybackDurationSeconds()) || 0; } catch (_) { duration = 0; }
  }
  if (!duration && typeof playbackDurationFromSong === 'function') {
    try {
      var song = typeof currentLyricSong === 'function' ? currentLyricSong() : null;
      duration = Number(playbackDurationFromSong(song)) || 0;
    } catch (_) { duration = 0; }
  }
  if (!duration && typeof audio !== 'undefined' && audio && isFinite(audio.duration)) duration = Number(audio.duration) || 0;
  if (!isFinite(duration) || duration <= 0) return 0;
  return Math.max(0.08, Math.min(600, Math.round(duration * 10) / 10));
}

function aceMusicBytes(text) {
  var value = String(text == null ? '' : text);
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(value).length : value.length * 3;
}

function aceMusicSyncDurationInput() {
  var auto = document.getElementById('ace-music-durationAuto');
  var input = document.getElementById('ace-music-duration');
  if (!auto || !input) return;
  if (auto.checked) {
    var duration = aceMusicCurrentDurationSeconds();
    input.value = duration ? String(duration) : '';
    input.placeholder = duration ? '' : '未知（由 ACE 决定）';
    input.disabled = true;
  } else {
    input.disabled = false;
    input.placeholder = '0.08–600';
  }
}

function aceMusicReadDurationParam() {
  var auto = document.getElementById('ace-music-durationAuto');
  var input = document.getElementById('ace-music-duration');
  if (auto && auto.checked) {
    var followed = aceMusicCurrentDurationSeconds();
    return { ok: true, value: followed > 0 ? followed : null };
  }
  var raw = input ? String(input.value || '').trim() : '';
  if (!raw) return { ok: true, value: null };
  var value = Number(raw);
  if (!isFinite(value) || value < 0.08 || value > 600) {
    return { ok: false, message: '目标长度必须在 0.08–600 秒之间。' };
  }
  return { ok: true, value: Math.round(value * 10) / 10 };
}

function aceMusicReadSeedParam() {
  var input = document.getElementById('ace-music-seed');
  var raw = input ? String(input.value || '').trim() : '';
  if (!raw) return { ok: true, value: null };
  if (!/^-?\d+$/.test(raw)) return { ok: false, message: 'Seed 必须是整数，或留空随机。' };
  var value = Number(raw);
  if (!Number.isSafeInteger(value)) return { ok: false, message: 'Seed 超出整数范围。' };
  return { ok: true, value: value };
}

function aceMusicNormalizeLine(text) {
  return String(text == null ? '' : text)
    .replace(/[\u3000\s]+/g, ' ')
    .trim()
    .toLowerCase();
}

function aceMusicIsMetadataLine(text, song) {
  var raw = String(text == null ? '' : text).trim();
  if (!raw) return true;
  if (typeof isNoLyricText === 'function' && isNoLyricText(raw)) return true;
  if (/^\[(ti|ar|al|by|offset|re|ve|length|kana|au|encoding|lang):[^\]]*\]$/i.test(raw)) return true;
  if (/^(作词|作曲|编曲|制作人|监制|出品|发行|录音|混音|母带|和声|吉他|贝斯|鼓|弦乐|词|曲|演唱|原唱|翻唱|策划|统筹|宣传|美术|设计|特别鸣谢|鸣谢|版权|op|sp)\s*[:：]/i.test(raw)) return true;
  if (/^(lyrics?|lyricist|composer|composed|arranger|arranged|producer|produced|mixed|mix|mastered|mastering|recorded|recording|vocals?|executive producer|music|words|written)(\s+by)?\s*[:：-]/i.test(raw)) return true;
  var norm = aceMusicNormalizeLine(raw);
  if (!norm) return true;
  if (norm === 'undefined' || norm === 'null' || norm === 'nan') return true;
  song = song || {};
  var title = aceMusicNormalizeLine(song.name || song.title || '');
  var artist = aceMusicNormalizeLine(song.artist || '');
  if (title && norm === title) return true;
  if (artist && norm === artist) return true;
  if (title && artist) {
    if (norm === aceMusicNormalizeLine(title + ' - ' + artist)) return true;
    if (norm === aceMusicNormalizeLine(title + ' – ' + artist)) return true;
    if (norm === aceMusicNormalizeLine(title + ' — ' + artist)) return true;
  }
  var versionMarker = /(?:[\[(（【]\s*)?(?:live|remix|demo|instrumental|acoustic|cover|remaster(?:ed)?|现场版|现场|重制版|重制|伴奏|纯音乐|试听|片段|版)(?:\s*[\])）】])?$/i;
  if (versionMarker.test(norm)) {
    var withoutMarker = norm.replace(versionMarker, '').replace(/[\s\-–—_]+$/g, '').trim();
    if (!withoutMarker) return true;
    if (title && withoutMarker === title) return true;
  }
  return false;
}

function aceMusicCleanLyrics(lines, song) {
  var source = Array.isArray(lines) ? lines : [];
  var out = [];
  var dropped = 0;
  for (var i = 0; i < source.length; i++) {
    var line = source[i] || {};
    if (line.fallback) { dropped++; continue; }
    var text = String(line.text == null ? '' : line.text).replace(/\r/g, '').trim();
    if (!text) { dropped++; continue; }
    if (aceMusicIsMetadataLine(text, song)) { dropped++; continue; }
    out.push(text);
  }
  var joined = out.join('\n');
  var bytes = typeof TextEncoder !== 'undefined'
    ? new TextEncoder().encode(joined).length
    : joined.length * 3;
  return {
    text: joined,
    lines: out.length,
    chars: joined.length,
    bytes: bytes,
    dropped: dropped,
    empty: !joined
  };
}

function aceMusicVersionLines(version) {
  var song = typeof currentLyricSong === 'function' ? currentLyricSong() : null;
  if (!song) return { song: null, lines: [], label: ACE_MUSIC_VERSION_LABELS[version] || '' };
  var original = (typeof originalLyricsState !== 'undefined' && originalLyricsState && Array.isArray(originalLyricsState.lines))
    ? originalLyricsState.lines : [];
  var translation = (typeof originalLyricsState !== 'undefined' && originalLyricsState && Array.isArray(originalLyricsState.translationLines))
    ? originalLyricsState.translationLines : [];
  if (!translation.length && Array.isArray(lyricsTranslationLines)) translation = lyricsTranslationLines;
  if (version === 'translation') {
    return { song: song, lines: translation, label: ACE_MUSIC_VERSION_LABELS.translation };
  }
  if (version === 'custom') {
    var entry = typeof getCustomLyricEntry === 'function' ? getCustomLyricEntry(song) : null;
    var customLines = [];
    if (entry && String(entry.text || '').trim() && typeof parseCustomLyricText === 'function') {
      customLines = parseCustomLyricText(entry.text);
    }
    return { song: song, lines: customLines, label: ACE_MUSIC_VERSION_LABELS.custom };
  }
  if (!original.length && typeof lyricSourceMode !== 'undefined' && lyricSourceMode !== 'custom' && Array.isArray(lyricsLines)) {
    original = lyricsLines;
  }
  return { song: song, lines: original, label: ACE_MUSIC_VERSION_LABELS.original };
}

function aceMusicBuildLyrics(version) {
  var picked = aceMusicVersionLines(version);
  var cleaned = aceMusicCleanLyrics(picked.lines, picked.song);
  return { song: picked.song, version: version, label: picked.label, cleaned: cleaned };
}

function aceMusicSetStatus(text, kind) {
  var node = document.getElementById('ace-music-status');
  if (!node) return;
  node.textContent = String(text || '');
  node.classList.toggle('good', kind === 'good');
  node.classList.toggle('fail', kind === 'fail');
}

function aceMusicSetBadge(text, kind) {
  var node = document.getElementById('ace-music-conn-badge');
  if (!node) return;
  node.textContent = String(text || '');
  node.classList.toggle('good', kind === 'good');
  node.classList.toggle('fail', kind === 'fail');
}

function aceMusicSyncVersionButtons() {
  var select = document.getElementById('ace-music-version');
  var seg = document.getElementById('ace-music-version-seg');
  if (!select || !seg) return;
  Array.prototype.forEach.call(seg.querySelectorAll('[data-ace-version]'), function (btn) {
    var version = btn.getAttribute('data-ace-version');
    var option = null;
    for (var i = 0; i < select.options.length; i++) {
      if (select.options[i].value === version) { option = select.options[i]; break; }
    }
    if (!option) return;
    btn.textContent = option.textContent;
    btn.disabled = !!option.disabled;
    btn.classList.toggle('active', version === select.value);
  });
}

function aceMusicSetSubmitEnabled() {
  aceMusicUpdateButtonStates();
}

function aceMusicUpdateVersionOptions() {
  var select = document.getElementById('ace-music-version');
  if (!select) return;
  var counts = {};
  for (var v in ACE_MUSIC_VERSION_LABELS) {
    var built = aceMusicBuildLyrics(v);
    counts[v] = built.cleaned.lines;
    var option = null;
    for (var i = 0; i < select.options.length; i++) {
      if (select.options[i].value === v) { option = select.options[i]; break; }
    }
    if (!option) continue;
    option.textContent = ACE_MUSIC_VERSION_LABELS[v] + (counts[v] ? '（' + counts[v] + ' 行）' : '（不可用）');
    option.disabled = !counts[v];
  }
  var current = select.value;
  if (!counts[current]) {
    var first = Object.keys(ACE_MUSIC_VERSION_LABELS).filter(function (key) { return counts[key] > 0; })[0];
    select.value = first || 'original';
  }
  aceMusicSyncVersionButtons();
}

function aceMusicUpdateSummaryFromText() {
  var area = document.getElementById('ace-music-preview');
  var summary = document.getElementById('ace-music-preview-summary');
  var text = area ? String(area.value || '') : '';
  var trimmed = text.trim();
  var lines = trimmed ? trimmed.split(/\r?\n/).filter(function (line) { return line.trim(); }).length : 0;
  var bytes = aceMusicBytes(text);
  if (summary) {
    if (!lines) summary.textContent = '歌词输入（无可用歌词）';
    else if (bytes > 60 * 1024) summary.textContent = '歌词输入（' + lines + ' 行，超过 60 kB）';
    else summary.textContent = '歌词输入（' + lines + ' 行，' + text.length + ' 字，' + bytes + ' B）';
  }
  aceMusicSetSubmitEnabled();
}

function aceMusicUpdatePreview(force) {
  var select = document.getElementById('ace-music-version');
  var before = select ? select.value : 'original';
  aceMusicUpdateVersionOptions();
  var version = select ? select.value : before;
  if (select && select.value !== before) force = true;
  var area = document.getElementById('ace-music-preview');
  if (!force && aceMusicPanelState.lyricsDirty) {
    aceMusicUpdateSummaryFromText();
    return;
  }
  var built = aceMusicBuildLyrics(version);
  if (area) area.value = built.cleaned.text;
  aceMusicPanelState.lyricsDirty = false;
  aceMusicUpdateSummaryFromText();
}

function aceMusicSetVersion(version) {
  var select = document.getElementById('ace-music-version');
  if (!select) return;
  select.value = version;
  aceMusicPanelState.lyricsDirty = false;
  aceMusicSavePrefs();
  aceMusicUpdatePreview(true);
}

function aceMusicInvalidateConnection(reason) {
  aceMusicPanelState.connected = false;
  aceMusicPanelState.ready = false;
  aceMusicPanelState.coverReady = false;
  aceMusicPanelState.uploadedId = '';
  aceMusicPanelState.uploadedSeconds = 0;
  aceMusicPanelState.uploadedSource = '';
  aceMusicPanelState.uploadedSongKey = '';
  aceMusicPanelState.identity = null;
  aceMusicPanelState.info = null;
  aceMusicPanelState.appliedHost = '';
  aceMusicPanelState.appliedPort = 0;
  aceMusicPanelState.statusError = '';
  aceMusicSetBadge('未连接');
  aceMusicSetStatus(reason || '连接参数已修改，请重新测试连接。');
  aceMusicSetCoverStatus('连接已失效，需要重新检查并上传', '');
  aceMusicRenderStatus(null);
  aceMusicSetSubmitEnabled();
}

function aceMusicReadTarget() {
  var hostInput = document.getElementById('ace-music-host');
  var portInput = document.getElementById('ace-music-port');
  if (!hostInput || !portInput) return { ok: false, message: 'ACE 设置控件不存在。' };
  var host = String(hostInput.value || '').trim();
  var port = Number(portInput.value);
  if (!host) return { ok: false, message: '请输入 ACE 所在 IP。' };
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, message: '端口必须是 1–65535 的整数。' };
  return { ok: true, host: host, port: port };
}

async function aceMusicTestConnection() {
  if (aceMusicPanelState.activeOperation) return;
  var token = aceMusicBeginOperation('test', '正在连接 ACE Music…');
  aceMusicLog('开始连接 ACE ' + String(aceMusicGetValue('ace-music-host') || '') + ':' + String(aceMusicGetValue('ace-music-port') || ''));
  try {
    var target = aceMusicReadTarget();
    if (!target.ok) throw new Error(target.message);
    var data = await apiJson('/api/ace/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: target.host, port: target.port }),
      timeoutMs: 8000
    });
    if (token !== aceMusicPanelState.operationToken) return;
    if (!data || !data.ok) throw new Error((data && (data.message || data.code)) || '无法连接 ACE Music。');
    aceMusicPanelState.connected = true;
    aceMusicPanelState.ready = !!data.ready;
    aceMusicPanelState.appliedHost = target.host;
    aceMusicPanelState.appliedPort = target.port;
    aceMusicPanelState.identity = data.identity || null;
    aceMusicPanelState.info = data.info || null;
    var version = (data.identity && data.identity.version) ? (' v' + data.identity.version) : '';
    aceMusicSetBadge(data.ready ? '已连接' : '未就绪', data.ready ? 'good' : 'fail');
    aceMusicSetStatus('已连接 acemusic' + version + '，' + (data.ready ? '服务就绪。' : ('但服务未就绪：' + (data.readiness || data.message || 'readiness 非 ready'))), data.ready ? 'good' : 'fail');
    aceMusicLog('连接' + (data.ready ? '成功' : '失败：服务未就绪') + '，acemusic' + version, data.ready ? 'good' : 'fail');
    aceMusicSavePrefs();
    await aceMusicRefreshQueue(true);
    aceMusicRefreshSampleDefaults();
  } catch (err) {
    if (token !== aceMusicPanelState.operationToken) return;
    aceMusicInvalidateConnection(String((err && err.message) || '连接 ACE Music 失败。'));
    aceMusicLog('连接失败：' + String((err && err.message) || '未知错误'), 'fail');
    if (typeof showToast === 'function') showToast('ACE Music 连接失败');
  }
  aceMusicEndOperation(token);
}

function aceMusicProxyUrl(path, params) {
  var query = new URLSearchParams();
  query.set('host', String(params.host || ''));
  query.set('port', String(params.port || ''));
  if (params.filename) query.set('filename', String(params.filename));
  if (params.workspace) query.set('workspace', String(params.workspace));
  return '/api/ace/' + path + '?' + query.toString();
}

function aceMusicUploadCacheKey(target, songKey) {
  return String(target.host || '') + ':' + String(target.port || '') + ':' + String(songKey || '');
}

function aceMusicReadUploadCache() {
  try {
    var raw = JSON.parse(window.localStorage.getItem(ACE_MUSIC_UPLOAD_CACHE_KEY) || '{}') || {};
    return raw && typeof raw === 'object' ? raw : {};
  } catch (_) {
    return {};
  }
}

function aceMusicWriteUploadCache() {
  try {
    var entries = Object.keys(aceMusicPanelState.uploadCache).map(function (key) {
      return [key, aceMusicPanelState.uploadCache[key]];
    }).sort(function (a, b) {
      return Number((b[1] && b[1].updatedAt) || 0) - Number((a[1] && a[1].updatedAt) || 0);
    }).slice(0, 20);
    var compact = {};
    entries.forEach(function (entry) { compact[entry[0]] = entry[1]; });
    window.localStorage.setItem(ACE_MUSIC_UPLOAD_CACHE_KEY, JSON.stringify(compact));
  } catch (_) {}
}

function aceMusicSaveUploadCache(target, songKey, values) {
  if (!target || !songKey || !values || !values.id) return;
  var key = aceMusicUploadCacheKey(target, songKey);
  var old = aceMusicPanelState.uploadCache[key] || {};
  aceMusicPanelState.uploadCache[key] = {
    id: String(values.id || old.id || ''),
    seconds: Number(values.seconds || old.uploadedSeconds || old.seconds || 0),
    source: String(values.source || old.source || 'library').slice(0, 32),
    score: values.score == null ? String(old.score || '') : String(values.score).slice(0, 50 * 1024),
    updatedAt: Date.now()
  };
  aceMusicWriteUploadCache();
}

function aceMusicClearUploadCache(target, songKey) {
  if (!target || !songKey) return;
  delete aceMusicPanelState.uploadCache[aceMusicUploadCacheKey(target, songKey)];
  aceMusicWriteUploadCache();
}

async function aceMusicRestoreUploadCache() {
  if (aceMusicPanelState.restoringUpload || aceMusicPanelState.activeOperation) return false;
  var song = typeof currentLyricSong === 'function' ? currentLyricSong() : null;
  var songKey = aceMusicSongKey(song);
  var target = aceMusicReadTarget();
  var cached = target.ok && songKey ? aceMusicPanelState.uploadCache[aceMusicUploadCacheKey(target, songKey)] : null;
  if (!cached || !cached.id) return false;
  aceMusicPanelState.restoringUpload = true;
  aceMusicSetCoverStatus('正在检查 ACE 曲库中的上传与转写记录…', '');
  aceMusicLog('检查「' + aceMusicCurrentSongName() + '」是否已在 ACE 曲库');
  aceMusicUpdateButtonStates();
  try {
    var data = await apiJson(aceMusicProxyUrl('session', { host: target.host, port: target.port, id: cached.id }) + '&id=' + encodeURIComponent(cached.id), { method: 'GET', timeoutMs: 8000 });
    if (!data || !data.ok) {
      aceMusicClearUploadCache(target, songKey);
      if (aceMusicPanelState.uploadedId === cached.id) {
        aceMusicPanelState.uploadedId = '';
        aceMusicPanelState.uploadedSeconds = 0;
        aceMusicPanelState.uploadedSource = '';
        aceMusicPanelState.uploadedSongKey = '';
        aceMusicSetCoverStatus('ACE 曲库中已没有这首歌，需要重新上传', '');
      }
      aceMusicLog('上传记录已失效，需要重新上传', 'fail');
      return false;
    }
    aceMusicPanelState.uploadedId = cached.id;
    aceMusicPanelState.uploadedSongKey = songKey;
    aceMusicPanelState.uploadedSource = cached.source || 'library';
    aceMusicPanelState.uploadedSeconds = aceMusicNormalizeDurationSeconds(cached.seconds || data.seconds || aceMusicCurrentDurationSeconds());
    var scoreArea = document.getElementById('ace-music-score');
    if (scoreArea && cached.score) scoreArea.value = String(cached.score);
    if (scoreArea && !String(scoreArea.value || '').trim()) {
      aceMusicSetCoverStatus('正在读取服务器上已转写的 ABC，最长约 12 分钟…', '');
      aceMusicLog('本地没有 ABC，正在读取服务器已转写结果');
      try {
        var scoreData = await apiJson('/api/ace/score', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ host: target.host, port: target.port, id: cached.id }),
          timeoutMs: ACE_MUSIC_SCORE_TIMEOUT_MS
        });
        if (scoreData && scoreData.ok && scoreData.abc) {
          scoreArea.value = String(scoreData.abc || '');
          aceMusicPanelState.uploadedSource = String(scoreData.source || 'sheetsage2');
          aceMusicPanelState.uploadedSeconds = aceMusicNormalizeDurationSeconds(scoreData.seconds || aceMusicPanelState.uploadedSeconds || aceMusicCurrentDurationSeconds());
          aceMusicSaveUploadCache(target, songKey, {
            id: cached.id,
            seconds: aceMusicPanelState.uploadedSeconds,
            source: aceMusicPanelState.uploadedSource,
            score: scoreArea.value
          });
          aceMusicLog('服务器 ABC 读取成功：' + String(scoreData.source || 'sheetsage2') + '，' + aceMusicPanelState.uploadedSeconds.toFixed(1) + 's', 'good');
        }
      } catch (scoreErr) {
        aceMusicLog('服务器 ABC 读取失败：' + String((scoreErr && scoreErr.message) || scoreErr), 'fail');
      }
    }
    var hasScore = !!(scoreArea && String(scoreArea.value || '').trim());
    var songName = aceMusicCurrentSongName();
    aceMusicSetCoverStatus(hasScore
      ? ('已复用「' + songName + '」的上传与 ABC')
      : ('已复用「' + songName + '」的上传记录，可直接转写'), 'good');
    aceMusicSetStatus(hasScore
      ? ('「' + songName + '」已在 ACE 曲库并完成转写，无需重新上传。')
      : ('「' + songName + '」已存在于 ACE 曲库，无需重新上传。'), 'good');
    aceMusicLog(hasScore ? ('已恢复上传与乐谱：' + songName) : ('已恢复上传记录：' + songName), 'good');
    aceMusicUpdateButtonStates();
    return true;
  } catch (err) {
    aceMusicLog('恢复 ACE 上传记录失败：' + String((err && err.message) || err), 'fail');
    return false;
  } finally {
    aceMusicPanelState.restoringUpload = false;
  }
}

function aceMusicNormalizeDurationSeconds(value) {
  var duration = Number(value);
  if (!isFinite(duration) || duration <= 0) return 0;
  return Math.max(0.08, Math.min(600, Math.round(duration * 10) / 10));
}

function aceMusicSetBusy(value) {
  aceMusicPanelState.busy = !!value;
  aceMusicUpdateButtonStates();
}

function aceMusicSetCoverBusy(value) {
  aceMusicPanelState.coverBusy = !!value;
  aceMusicUpdateButtonStates();
}

async function aceMusicCheckCover() {
  if (aceMusicPanelState.activeOperation) return;
  var token = aceMusicBeginOperation('cover-check', '正在检查 SheetSage2 翻唱环境…');
  aceMusicLog('开始检查 SheetSage2 翻唱环境');
  try {
    var target = await aceMusicEnsureConnection({});
    if (token !== aceMusicPanelState.operationToken) return;
    if (!target.ok) throw new Error(target.message);
    var data = await apiJson(aceMusicProxyUrl('cover', target), { method: 'GET', timeoutMs: 10000 });
    if (token !== aceMusicPanelState.operationToken) return;
    var ready = !!(data && data.ok && (data.ready === true || data.ready === 'true' || data.ready === 1));
    aceMusicPanelState.coverReady = ready;
    if (ready) aceMusicSetCoverStatus('翻唱环境就绪 · ' + (data.device || 'cuda'), 'good');
    else aceMusicSetCoverStatus('翻唱环境未就绪：' + String((data && (data.error || data.message || data.code)) || '未知原因'), 'fail');
    aceMusicLog('翻唱环境检查' + (ready ? '成功' : '失败') + '：' + (ready ? (data.device || 'cuda') : String((data && (data.error || data.message || data.code)) || '未知原因')), ready ? 'good' : 'fail');
    aceMusicRefreshQueue(true);
  } catch (err) {
    if (token !== aceMusicPanelState.operationToken) return;
    aceMusicPanelState.coverReady = false;
    aceMusicSetCoverStatus(String((err && err.message) || '检查翻唱环境失败。'), 'fail');
    aceMusicLog('翻唱环境检查失败：' + String((err && err.message) || err), 'fail');
    if (typeof showToast === 'function') showToast('翻唱环境检查失败');
  }
  aceMusicEndOperation(token);
}

async function aceMusicUploadCurrentAudio() {
  if (aceMusicPanelState.activeOperation) return;
  var token = aceMusicBeginOperation('upload', '正在准备上传当前歌曲…');
  var songName = aceMusicCurrentSongName();
  aceMusicLog('开始上传「' + songName + '」');
  try {
    var target = await aceMusicEnsureConnection({});
    if (token !== aceMusicPanelState.operationToken) return;
    if (!target.ok) throw new Error(target.message);
    aceMusicSetOperationProgress('正在读取当前音频…');
    var audioResult = await aceMusicGetAudioBytes();
    if (token !== aceMusicPanelState.operationToken) return;
    if (!audioResult.ok) throw new Error(audioResult.message);
    aceMusicLog('音频读取完成：' + aceMusicFormatBytes(audioResult.byteLength) + '，开始上传');
    aceMusicSetOperationProgress('正在上传 ' + aceMusicFormatBytes(audioResult.byteLength) + '…');
    var lastUploadLogAt = 0;
    var uploadResult = await aceMusicXhrRequest({
      method: 'POST',
      url: aceMusicProxyUrl('upload-audio', { host: target.host, port: target.port, filename: audioResult.filename }),
      headers: { 'Content-Type': audioResult.contentType },
      body: audioResult.buffer,
      timeoutMs: ACE_MUSIC_UPLOAD_TIMEOUT_MS,
      onUploadProgress: function (loaded, total) {
        if (token !== aceMusicPanelState.operationToken) return;
        aceMusicSetOperationProgress('上传 ACE ' + aceMusicFormatBytes(loaded) + (total ? (' / ' + aceMusicFormatBytes(total)) : ''));
        var now = Date.now();
        if (now - lastUploadLogAt >= 5000 || (total && loaded >= total)) {
          lastUploadLogAt = now;
          aceMusicLog('上传进度 ' + aceMusicFormatBytes(loaded) + (total ? (' / ' + aceMusicFormatBytes(total)) : ''));
        }
      }
    });
    if (token !== aceMusicPanelState.operationToken) return;
    var data = uploadResult.data;
    if (!data || !data.ok || !data.id) throw new Error((data && (data.message || data.code)) || 'ACE 上传响应无效。');
    aceMusicPanelState.uploadedId = String(data.id);
    aceMusicPanelState.uploadedSongKey = aceMusicSongKey(typeof currentLyricSong === 'function' ? currentLyricSong() : null);
    aceMusicPanelState.uploadedSource = 'library';
    var songSeconds = Number((data.song && (data.song.duration || data.song.seconds)) || data.seconds || 0);
    aceMusicPanelState.uploadedSeconds = aceMusicNormalizeDurationSeconds(songSeconds || aceMusicCurrentDurationSeconds());
    aceMusicSaveUploadCache(target, aceMusicPanelState.uploadedSongKey, {
      id: aceMusicPanelState.uploadedId,
      seconds: aceMusicPanelState.uploadedSeconds,
      source: 'library',
      score: ''
    });
    aceMusicSetCoverStatus('「' + songName + '」已上传到 ACE 曲库，可转写乐谱', 'good');
    aceMusicSetStatus('「' + songName + '」上传成功：' + aceMusicFormatBytes(audioResult.byteLength) + '，ACE ID ' + aceMusicShortSessionId(aceMusicPanelState.uploadedId), 'good');
    aceMusicLog('上传成功：' + songName + '，ACE ID ' + aceMusicShortSessionId(aceMusicPanelState.uploadedId), 'good');
    if (typeof showToast === 'function') showToast('ACE Music 已收到当前音频');
    aceMusicRefreshQueue(true);
  } catch (err) {
    if (token !== aceMusicPanelState.operationToken) return;
    aceMusicPanelState.uploadedId = '';
    aceMusicPanelState.uploadedSeconds = 0;
    aceMusicPanelState.uploadedSource = '';
    aceMusicPanelState.uploadedSongKey = '';
    aceMusicSetCoverStatus(String((err && err.message) || '上传当前音频失败。'), 'fail');
    aceMusicSetStatus(String((err && err.message) || '上传当前音频失败。'), 'fail');
    aceMusicLog('上传失败：' + String((err && err.message) || err), 'fail');
    if (typeof showToast === 'function') showToast('ACE 音频上传失败');
  }
  aceMusicEndOperation(token);
}

async function aceMusicFetchScore() {
  if (aceMusicPanelState.activeOperation) return;
  if (!aceMusicPanelState.uploadedId) {
    aceMusicSetCoverStatus('请先上传当前歌曲。', 'fail');
    return;
  }
  var token = aceMusicBeginOperation('score', 'SheetSage2 正在转写 ABC…');
  var scoreSongName = aceMusicCurrentSongName();
  aceMusicSetCoverStatus('正在转写「' + scoreSongName + '」，长曲可能需要数分钟（上限 12 分钟）…', '');
  aceMusicLog('开始转写 ABC：' + scoreSongName + '，ACE ID ' + aceMusicShortSessionId(aceMusicPanelState.uploadedId));
  try {
    var target = await aceMusicEnsureConnection({});
    if (token !== aceMusicPanelState.operationToken) return;
    if (!target.ok) throw new Error(target.message);
    var uploadedId = aceMusicPanelState.uploadedId;
    var data = await apiJson('/api/ace/score', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: target.host, port: target.port, id: uploadedId }),
      timeoutMs: ACE_MUSIC_SCORE_TIMEOUT_MS
    });
    if (token !== aceMusicPanelState.operationToken) return;
    if (!data || !data.ok || !data.abc) {
      throw new Error(data && data.code === 'ACE_SHEETSAGE2_MISSING'
        ? ('SheetSage2 未安装或未配置：' + String(data.message || ''))
        : String((data && (data.message || data.code)) || 'ACE 转谱失败。'));
    }
    var scoreArea = document.getElementById('ace-music-score');
    if (scoreArea) scoreArea.value = String(data.abc || '');
    aceMusicPanelState.uploadedSource = String(data.source || 'sheetsage2');
    aceMusicPanelState.uploadedSeconds = aceMusicNormalizeDurationSeconds(data.seconds || aceMusicPanelState.uploadedSeconds || aceMusicCurrentDurationSeconds());
    aceMusicSaveUploadCache(target, aceMusicPanelState.uploadedSongKey || aceMusicSongKey(typeof currentLyricSong === 'function' ? currentLyricSong() : null), {
      id: uploadedId,
      seconds: aceMusicPanelState.uploadedSeconds,
      source: aceMusicPanelState.uploadedSource,
      score: String(data.abc || '')
    });
    aceMusicSetCoverStatus('「' + scoreSongName + '」ABC 已读取：' + aceMusicPanelState.uploadedSource + ' · ' + aceMusicPanelState.uploadedSeconds.toFixed(1) + 's', 'good');
    aceMusicSetStatus('ABC 乐谱已填入翻唱输入框：' + scoreSongName, 'good');
    aceMusicLog('转写成功：' + scoreSongName + '，来源 ' + aceMusicPanelState.uploadedSource + '，时长 ' + aceMusicPanelState.uploadedSeconds.toFixed(1) + 's', 'good');
    aceMusicSyncDurationInput();
    aceMusicUpdateButtonStates();
    if (typeof showToast === 'function') showToast('ACE Music 乐谱转写完成');
    aceMusicRefreshQueue(true);
  } catch (err) {
    if (token !== aceMusicPanelState.operationToken) return;
    aceMusicSetCoverStatus(String((err && err.message) || 'ACE 转谱失败。'), 'fail');
    aceMusicSetStatus(String((err && err.message) || 'ACE 转谱失败。'), 'fail');
    aceMusicLog('转写失败：' + String((err && err.message) || err), 'fail');
    if (typeof showToast === 'function') showToast('ACE 乐谱转写失败');
  }
  aceMusicEndOperation(token);
}

function aceMusicReadNumberParam(id, min, max, integer, label) {
  var raw = String(aceMusicGetValue(id) || '').trim();
  if (!raw) return { ok: true, value: null };
  var value = Number(raw);
  if (!isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    return { ok: false, message: label + ' 必须在 ' + min + '–' + max + (integer ? ' 之间的整数' : ' 之间') + '。' };
  }
  return { ok: true, value: integer ? value : Math.round(value * 1000) / 1000 };
}

function aceMusicReadBpmParam() {
  var auto = aceMusicGetChecked('ace-music-bpmAuto');
  var meta = aceMusicPanelState.metadata || aceMusicCollectSongMetadata();
  if (auto && meta.bpm) return { ok: true, value: meta.bpm };
  return aceMusicReadNumberParam('ace-music-bpm', 20, 300, false, 'BPM');
}

function aceMusicReadAdvancedParams() {
  var result = { ok: true, body: {} };
  var checks = [
    ['ace-music-timesignature', 1, 16, true, '拍号'],
    ['ace-music-steps', 1, 200, true, '推理步数'],
    ['ace-music-cfg', 0, 20, false, 'CFG'],
    ['ace-music-redo', 0, 256, true, '接缝重算'],
    ['ace-music-score-batch', 1, 128, true, '曲谱批次']
  ];
  var mapped = ['timesignature', 'steps', 'cfg_scale', 'redo', 'score_batch'];
  for (var i = 0; i < checks.length; i++) {
    var parsed = aceMusicReadNumberParam(checks[i][0], checks[i][1], checks[i][2], checks[i][3], checks[i][4]);
    if (!parsed.ok) return { ok: false, message: parsed.message };
    if (parsed.value != null) result.body[mapped[i]] = parsed.value;
  }
  var keyscale = aceMusicSafeString(aceMusicGetValue('ace-music-keyscale'), 32);
  if (keyscale) result.body.keyscale = keyscale;
  var sampler = aceMusicSafeString(aceMusicGetValue('ace-music-sampler'), 24);
  if (sampler) result.body.sampler = sampler;
  var workspace = aceMusicSafeString(aceMusicGetValue('ace-music-workspace'), 60);
  if (workspace && workspace !== 'default') result.body.workspace = workspace;
  var streaming = aceMusicGetValue('ace-music-streaming');
  if (streaming === 'true') result.body.streaming = true;
  else if (streaming === 'false') result.body.streaming = false;
  var sampling = {};
  ACE_MUSIC_SAMPLING_STAGES.forEach(function (stage) {
    var stageValues = {};
    ACE_MUSIC_SAMPLING_FIELDS.forEach(function (field) {
      var id = 'ace-music-sampling-' + stage + '-' + field;
      var raw = String(aceMusicGetValue(id) || '').trim();
      if (!raw) return;
      var limits = { temperature: [0, 2], top_k: [0, 200], top_p: [0, 1], penalty: [0.5, 2], window: [0, 4096] }[field];
      var parsed = aceMusicReadNumberParam(id, limits[0], limits[1], field === 'top_k' || field === 'window', stage + '.' + field);
      if (!parsed.ok) {
        result.ok = false;
        result.message = parsed.message;
        return;
      }
      if (parsed.value != null) stageValues[field] = parsed.value;
    });
    if (!result.ok) return;
    if (Object.keys(stageValues).length) sampling[stage] = stageValues;
  });
  if (!result.ok) return result;
  if (Object.keys(sampling).length) result.body.sampling = sampling;
  return result;
}

function aceMusicBuildSessionPayload(options) {
  options = options || {};
  if (!aceMusicPanelState.ready) return { ok: false, message: '请先测试连接，等待 ACE 服务就绪。' };
  var target = aceMusicReadTarget();
  if (!target.ok) return { ok: false, message: target.message };
  var versionSelect = document.getElementById('ace-music-version');
  var built = aceMusicBuildLyrics(versionSelect ? versionSelect.value : 'original');
  var area = document.getElementById('ace-music-preview');
  var lyrics = area ? String(area.value || '').trim() : '';
  var scoreArea = document.getElementById('ace-music-score');
  var score = options.requireScore ? String(scoreArea ? scoreArea.value || '' : '').trim() : '';
  if (options.requireScore && !score) return { ok: false, message: '请先上传并转写乐谱，或手动粘贴 ABC。' };
  if (!lyrics && !score) return { ok: false, message: options.requireScore ? '请先粘贴 ABC 乐谱，或填写歌词。' : '清洗后没有可提交的歌词，请换一个歌词版本或手动填写。' };
  if (aceMusicBytes(lyrics) > 60 * 1024) return { ok: false, message: '歌词超过 60 kB，无法提交。' };
  if (aceMusicBytes(score) > 50 * 1024) return { ok: false, message: 'ABC 乐谱超过 50 kB，无法提交。' };
  if (aceMusicBytes(lyrics) + aceMusicBytes(score) > 58 * 1024) return { ok: false, message: '歌词与乐谱合计超过 58 kB，请为高级参数保留空间。' };
  var captionInput = document.getElementById('ace-music-caption');
  var caption = captionInput ? String(captionInput.value || '').trim() : '';
  if (!caption) caption = aceMusicSongLabel(built.song);
  var durationParam = aceMusicReadDurationParam();
  if (!durationParam.ok) return { ok: false, message: durationParam.message };
  var seedParam = aceMusicReadSeedParam();
  if (!seedParam.ok) return { ok: false, message: seedParam.message };
  var bpmParam = aceMusicReadBpmParam();
  if (!bpmParam.ok) return { ok: false, message: bpmParam.message };
  var advanced = aceMusicReadAdvancedParams();
  if (!advanced.ok) return { ok: false, message: advanced.message };
  var concurrency = Number(aceMusicGetValue('ace-music-concurrency')) || 1;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) concurrency = 1;
  var batch = Number(aceMusicGetValue('ace-music-batch')) || 1;
  if (!Number.isInteger(batch) || batch < 1 || batch > 8) batch = 1;
  var requestBody = {
    host: target.host,
    port: target.port,
    caption: caption,
    lyrics: lyrics,
    batch: batch,
    concurrency: concurrency
  };
  var effectiveDuration = durationParam.value != null ? durationParam.value : aceMusicNormalizeDurationSeconds(options.fallbackDuration);
  if (effectiveDuration != null && effectiveDuration > 0) requestBody.duration = effectiveDuration;
  if (seedParam.value != null) requestBody.seed = seedParam.value;
  if (bpmParam.value != null) requestBody.bpm = bpmParam.value;
  if (score) requestBody.score = score;
  Object.assign(requestBody, advanced.body);
  return { ok: true, body: requestBody, lyrics: lyrics, score: score };
}

async function aceMusicSubmitSessionRequest(requestBody, mode, token) {
  var lyricsLines = requestBody.lyrics ? requestBody.lyrics.split(/\r?\n/).filter(function (line) { return line.trim(); }).length : 0;
  var scoreLines = requestBody.score ? requestBody.score.split(/\r?\n/).filter(function (line) { return line.trim(); }).length : 0;
  aceMusicSetOperationProgress(mode === 'cover'
    ? ('正在提交翻唱（' + lyricsLines + ' 行歌词，' + scoreLines + ' 行乐谱）…')
    : ('正在提交当前歌词（' + lyricsLines + ' 行）…'));
  try {
    var data = await apiJson('/api/ace/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(requestBody),
      timeoutMs: 12000
    });
    if (token && token !== aceMusicPanelState.operationToken) return;
    if (!data || !data.ok) throw new Error(String((data && (data.message || data.code)) || 'ACE 提交失败。'));
    var batchIds = data.payload && Array.isArray(data.payload.batch) ? data.payload.batch : [];
    if (!batchIds.length && data.id) batchIds = [data.id];
    aceMusicPanelState.submittedIds = aceMusicPanelState.submittedIds.concat(batchIds.map(String)).slice(-8);
    aceMusicPanelState.lastId = data.id || '';
    aceMusicPanelState.lastStatus = data.status || '';
    var title = data.payload && data.payload.song && data.payload.song.title ? ('，歌名 ' + data.payload.song.title) : '';
    if (batchIds.length > 1) {
      aceMusicSetStatus('已提交 ' + batchIds.length + ' 首：' + batchIds.slice(0, 8).map(aceMusicShortSessionId).join('、') + (data.status ? ('（' + data.status + '）') : '') + title, 'good');
    } else {
      aceMusicSetStatus((mode === 'cover' ? '已提交翻唱：' : '已提交新歌：') + aceMusicShortSessionId(data.id) + (data.status ? ('（' + data.status + '）') : '') + title, 'good');
    }
    aceMusicLog((mode === 'cover' ? '翻唱提交成功：' : '歌词提交成功：') + batchIds.map(aceMusicShortSessionId).join('、') + '，' + (data.status || 'queued'), 'good');
    if (typeof showToast === 'function') showToast(batchIds.length > 1 ? ('ACE Music 已提交 ' + batchIds.length + ' 首') : (mode === 'cover' ? 'ACE Music 已收到翻唱请求' : 'ACE Music 已收到歌词'));
    await aceMusicRefreshQueue(true);
  } catch (err) {
    if (token && token !== aceMusicPanelState.operationToken) return;
    aceMusicSetStatus(String((err && err.message) || '提交 ACE Music 失败，请检查服务状态。'), 'fail');
    aceMusicLog((mode === 'cover' ? '翻唱提交失败：' : '歌词提交失败：') + String((err && err.message) || err), 'fail');
    if (typeof showToast === 'function') showToast('ACE Music 提交失败');
  }
  aceMusicEndOperation(token);
}

async function aceMusicSubmitCurrentLyrics() {
  if (aceMusicPanelState.activeOperation) return;
  var token = aceMusicBeginOperation('submit', '正在连接并校验歌词提交参数…');
  try {
    var target = await aceMusicEnsureConnection({ requireReady: true });
    if (token !== aceMusicPanelState.operationToken) return;
    if (!target.ok) {
      aceMusicSetStatus(target.message, 'fail');
      aceMusicEndOperation(token);
      return;
    }
    var payload = aceMusicBuildSessionPayload({ requireScore: false });
    if (!payload.ok) {
      aceMusicSetStatus(payload.message, 'fail');
      aceMusicEndOperation(token);
      return;
    }
    aceMusicSavePrefs();
    await aceMusicSubmitSessionRequest(payload.body, 'lyrics', token);
  } catch (err) {
    if (token !== aceMusicPanelState.operationToken) return;
    aceMusicSetStatus(String((err && err.message) || '提交歌词失败。'), 'fail');
    aceMusicEndOperation(token);
  }
}

async function aceMusicSubmitCover() {
  if (aceMusicPanelState.activeOperation) return;
  var token = aceMusicBeginOperation('submit', '正在连接并校验翻唱提交参数…');
  try {
    var target = await aceMusicEnsureConnection({ requireReady: true });
    if (token !== aceMusicPanelState.operationToken) return;
    if (!target.ok) {
      aceMusicSetStatus(target.message, 'fail');
      aceMusicEndOperation(token);
      return;
    }
    var payload = aceMusicBuildSessionPayload({ requireScore: true, fallbackDuration: aceMusicPanelState.uploadedSeconds });
    if (!payload.ok) {
      aceMusicSetStatus(payload.message, 'fail');
      aceMusicEndOperation(token);
      return;
    }
    aceMusicSavePrefs();
    await aceMusicSubmitSessionRequest(payload.body, 'cover', token);
  } catch (err) {
    if (token !== aceMusicPanelState.operationToken) return;
    aceMusicSetStatus(String((err && err.message) || '提交翻唱失败。'), 'fail');
    aceMusicEndOperation(token);
  }
}

function aceMusicHasActiveTasks() {
  return (aceMusicPanelState.sessions || []).some(function (row) {
    return ['created', 'queued', 'running', 'pausing'].indexOf(String(row.status || '')) >= 0;
  });
}

function aceMusicRefreshPanel() {
  if (!document.getElementById('ace-music-panel')) return;
  var song = typeof currentLyricSong === 'function' ? currentLyricSong() : null;
  var key = aceMusicSongKey(song);
  aceMusicSyncDurationInput();
  aceMusicCollectSongMetadata(song);
  aceMusicRefreshBeatMetadata(song);
  if (key !== aceMusicPanelState.songKey) {
    var identityChanged = !aceMusicPanelState.uploadedSongKey || aceMusicPanelState.uploadedSongKey !== key;
    aceMusicPanelState.songKey = key;
    aceMusicPanelState.lyricFetchAttemptKey = '';
    aceMusicPanelState.lyricsDirty = false;
    aceMusicSyncCaption(song, true);
    if (identityChanged) {
      aceMusicPanelState.uploadedId = '';
      aceMusicPanelState.uploadedSeconds = 0;
      aceMusicPanelState.uploadedSource = '';
      aceMusicPanelState.uploadedSongKey = '';
      var scoreArea = document.getElementById('ace-music-score');
      if (scoreArea) scoreArea.value = '';
      aceMusicSetCoverStatus('当前歌曲已切换，需要重新上传', '');
    }
    aceMusicUpdatePreview(true);
  } else {
    aceMusicSyncCaption(song, false);
    if (aceMusicPanelState.uploadedSongKey && aceMusicPanelState.uploadedSongKey !== key) {
      aceMusicPanelState.uploadedId = '';
      aceMusicPanelState.uploadedSeconds = 0;
      aceMusicPanelState.uploadedSource = '';
      aceMusicPanelState.uploadedSongKey = '';
      aceMusicSetCoverStatus('当前歌曲已切换，需要重新上传', '');
    }
  }
  if (!aceMusicPanelState.uploadedId && key) aceMusicRestoreUploadCache();
  var original = (typeof originalLyricsState !== 'undefined' && originalLyricsState) || {};
  var hasLyrics = aceMusicHasUsableLyrics(original.lines) || aceMusicHasUsableLyrics(original.translationLines);
  if (song && !hasLyrics) aceMusicRequestLyrics(song, key);
  var select = document.getElementById('ace-music-version');
  var before = select ? select.value : '';
  aceMusicUpdateVersionOptions();
  if (select && select.value !== before) {
    aceMusicPanelState.lyricsDirty = false;
    aceMusicUpdatePreview(true);
  } else if (!aceMusicPanelState.lyricsDirty) {
    aceMusicUpdatePreview(false);
  } else {
    aceMusicUpdateSummaryFromText();
  }
  aceMusicUpdateButtonStates();
}

function aceMusicHandleTargetCommit() {
  var target = aceMusicReadTarget();
  aceMusicSavePrefs();
  if (!target.ok) {
    aceMusicSetBadge('地址无效', 'fail');
    aceMusicSetStatus(target.message, 'fail');
    return;
  }
  if (aceMusicPanelState.appliedHost && aceMusicPanelState.appliedPort &&
      (target.host !== aceMusicPanelState.appliedHost || target.port !== aceMusicPanelState.appliedPort)) {
    aceMusicInvalidateConnection('ACE 地址已改变，动作会自动重新测试连接。');
    aceMusicRefreshQueue(true);
  }
  if (!aceMusicPanelState.uploadedId) aceMusicRestoreUploadCache();
}

function aceMusicInitAdvancedValue(input, value) {
  if (input) input.value = value == null ? '' : String(value);
}

function aceMusicBindParamPersistence(ids) {
  ids.forEach(function (id) {
    var input = document.getElementById(id);
    if (!input) return;
    var eventName = input.tagName === 'SELECT' || input.type === 'checkbox' ? 'change' : 'input';
    input.addEventListener(eventName, function () {
      aceMusicSavePrefs();
      aceMusicUpdateButtonStates();
    });
  });
}

function aceMusicInit() {
  var host = document.getElementById('ace-music-host');
  var port = document.getElementById('ace-music-port');
  var version = document.getElementById('ace-music-version');
  if (!host || !port || !version) return;
  var prefs = aceMusicReadPrefs();
  host.value = prefs.host;
  port.value = String(prefs.port);
  version.value = prefs.version;
  var auto = document.getElementById('ace-music-durationAuto');
  var duration = document.getElementById('ace-music-duration');
  var seed = document.getElementById('ace-music-seed');
  var batch = document.getElementById('ace-music-batch');
  var concurrency = document.getElementById('ace-music-concurrency');
  var bpmAuto = document.getElementById('ace-music-bpmAuto');
  var bpm = document.getElementById('ace-music-bpm');
  if (auto) auto.checked = prefs.durationAuto;
  if (duration) duration.value = prefs.duration > 0 ? String(prefs.duration) : '';
  if (seed) seed.value = prefs.seed;
  if (batch) batch.value = String(prefs.batch);
  if (concurrency) concurrency.value = String(prefs.concurrency);
  if (bpmAuto) bpmAuto.checked = prefs.bpmAuto;
  if (bpm) bpm.value = prefs.bpm;
  aceMusicInitAdvancedValue(document.getElementById('ace-music-timesignature'), prefs.timesignature);
  aceMusicInitAdvancedValue(document.getElementById('ace-music-keyscale'), prefs.keyscale);
  aceMusicInitAdvancedValue(document.getElementById('ace-music-workspace'), prefs.workspace);
  aceMusicInitAdvancedValue(document.getElementById('ace-music-sampler'), prefs.sampler);
  aceMusicInitAdvancedValue(document.getElementById('ace-music-steps'), prefs.steps);
  aceMusicInitAdvancedValue(document.getElementById('ace-music-cfg'), prefs.cfg);
  aceMusicInitAdvancedValue(document.getElementById('ace-music-redo'), prefs.redo);
  aceMusicInitAdvancedValue(document.getElementById('ace-music-score-batch'), prefs.scoreBatch);
  aceMusicInitAdvancedValue(document.getElementById('ace-music-streaming'), prefs.streaming);
  ACE_MUSIC_SAMPLING_STAGES.forEach(function (stage) {
    ACE_MUSIC_SAMPLING_FIELDS.forEach(function (field) {
      aceMusicInitAdvancedValue(document.getElementById('ace-music-sampling-' + stage + '-' + field), prefs.sampling[stage][field]);
    });
  });
  [host, port].forEach(function (input) {
    input.addEventListener('input', aceMusicSavePrefs);
    input.addEventListener('change', aceMusicHandleTargetCommit);
    input.addEventListener('blur', aceMusicHandleTargetCommit);
  });
  version.addEventListener('change', function () {
    aceMusicPanelState.lyricsDirty = false;
    aceMusicSavePrefs();
    aceMusicUpdatePreview(true);
  });
  var seg = document.getElementById('ace-music-version-seg');
  if (seg) seg.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-ace-version]') : null;
    if (!btn || btn.disabled) return;
    aceMusicSetVersion(btn.getAttribute('data-ace-version'));
  });
  if (auto) auto.addEventListener('change', function () {
    aceMusicSyncDurationInput();
    aceMusicSavePrefs();
  });
  if (bpmAuto) bpmAuto.addEventListener('change', function () {
    aceMusicCollectSongMetadata();
    aceMusicSavePrefs();
  });
  aceMusicBindParamPersistence([
    'ace-music-duration', 'ace-music-seed', 'ace-music-batch', 'ace-music-concurrency', 'ace-music-bpm',
    'ace-music-timesignature', 'ace-music-keyscale', 'ace-music-workspace', 'ace-music-sampler',
    'ace-music-steps', 'ace-music-cfg', 'ace-music-redo', 'ace-music-score-batch', 'ace-music-streaming'
  ].concat(ACE_MUSIC_SAMPLING_STAGES.reduce(function (all, stage) {
    return all.concat(ACE_MUSIC_SAMPLING_FIELDS.map(function (field) {
      return 'ace-music-sampling-' + stage + '-' + field;
    }));
  }, [])));
  var lyricsArea = document.getElementById('ace-music-preview');
  if (lyricsArea) lyricsArea.addEventListener('input', function () {
    aceMusicPanelState.lyricsDirty = true;
    aceMusicUpdateSummaryFromText();
  });
  var captionArea = document.getElementById('ace-music-caption');
  if (captionArea) captionArea.addEventListener('input', function () {
    aceMusicPanelState.captionDirty = true;
    aceMusicUpdateButtonStates();
  });
  var test = document.getElementById('ace-music-test');
  if (test) test.addEventListener('click', aceMusicTestConnection);
  var refresh = document.getElementById('ace-music-refresh');
  if (refresh) refresh.addEventListener('click', function () {
    aceMusicPanelState.lyricsDirty = false;
    aceMusicPanelState.lyricFetchAttemptKey = '';
    aceMusicSyncDurationInput();
    var song = typeof currentLyricSong === 'function' ? currentLyricSong() : null;
    var songKey = aceMusicSongKey(song);
    aceMusicCollectSongMetadata(song);
    aceMusicSyncCaption(song, true);
    var original = (typeof originalLyricsState !== 'undefined' && originalLyricsState) || {};
    if (song && !aceMusicHasUsableLyrics(original.lines) && !aceMusicHasUsableLyrics(original.translationLines)) {
      aceMusicRequestLyrics(song, songKey);
    } else {
      aceMusicUpdatePreview(true);
    }
    aceMusicSetStatus('歌词输入已按当前版本刷新。');
  });
  var submit = document.getElementById('ace-music-submit');
  if (submit) submit.addEventListener('click', aceMusicSubmitCurrentLyrics);
  var scoreArea = document.getElementById('ace-music-score');
  if (scoreArea) scoreArea.addEventListener('input', function () {
    aceMusicUpdateButtonStates();
    var target = aceMusicReadTarget();
    var songKey = aceMusicPanelState.uploadedSongKey || aceMusicSongKey(typeof currentLyricSong === 'function' ? currentLyricSong() : null);
    if (target.ok && aceMusicPanelState.uploadedId && songKey) {
      aceMusicSaveUploadCache(target, songKey, {
        id: aceMusicPanelState.uploadedId,
        seconds: aceMusicPanelState.uploadedSeconds,
        source: aceMusicPanelState.uploadedSource,
        score: scoreArea.value
      });
    }
  });
  var coverCheck = document.getElementById('ace-music-cover-check');
  if (coverCheck) coverCheck.addEventListener('click', aceMusicCheckCover);
  var upload = document.getElementById('ace-music-upload');
  if (upload) upload.addEventListener('click', aceMusicUploadCurrentAudio);
  var scoreFetch = document.getElementById('ace-music-score-fetch');
  if (scoreFetch) scoreFetch.addEventListener('click', aceMusicFetchScore);
  var coverSubmit = document.getElementById('ace-music-cover-submit');
  if (coverSubmit) coverSubmit.addEventListener('click', aceMusicSubmitCover);
  var queueRefresh = document.getElementById('ace-music-refresh-queue');
  if (queueRefresh) queueRefresh.addEventListener('click', function () { aceMusicRefreshQueue(true); });
  var cancel = document.getElementById('ace-music-cancel');
  if (cancel) cancel.addEventListener('click', aceMusicCancelOperation);
  var analyze = document.getElementById('ace-music-analyze-bpm');
  if (analyze) analyze.addEventListener('click', aceMusicAnalyzeCurrentBpm);
  var prefill = document.getElementById('ace-music-prefill-defaults');
  if (prefill) prefill.addEventListener('click', aceMusicPrefillDefaults);
  var clearLog = document.getElementById('ace-music-clear-log');
  if (clearLog) clearLog.addEventListener('click', aceMusicClearEventLog);
  var panel = document.getElementById('ace-music-panel');
  if (panel) panel.addEventListener('focusin', function () {
    aceMusicRefreshPanel();
    aceMusicRefreshQueue(true);
  });
  aceMusicPanelState.songKey = aceMusicSongKey(typeof currentLyricSong === 'function' ? currentLyricSong() : null);
  aceMusicPanelState.uploadedSongKey = '';
  aceMusicPanelState.uploadCache = aceMusicReadUploadCache();
  aceMusicLog('ACE Music 设置面板已载入');
  aceMusicRenderEventLog();
  aceMusicSyncDurationInput();
  aceMusicUpdatePreview(true);
  aceMusicCollectSongMetadata();
  aceMusicSyncCaption(typeof currentLyricSong === 'function' ? currentLyricSong() : null, true);
  aceMusicRestoreUploadCache();
  aceMusicRefreshQueue(false);
  var lastPanelRefresh = 0, lastQueueRefresh = 0;
  setInterval(function () {
    var node = document.getElementById('ace-music-panel');
    if (!node || !node.offsetParent) return;
    var now = Date.now();
    var active = !!aceMusicPanelState.activeOperation || aceMusicHasActiveTasks();
    aceMusicUpdateOperationProgress();
    if (now - lastPanelRefresh >= 3000) {
      lastPanelRefresh = now;
      aceMusicRefreshPanel();
    }
    if (now - lastQueueRefresh >= (active ? 1000 : 3000)) {
      lastQueueRefresh = now;
      aceMusicRefreshQueue(false);
      if (aceMusicPanelState.submittedIds.length) aceMusicPollSessionEvents();
    }
  }, 250);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', aceMusicInit);
else aceMusicInit();