// ============================================================
//  本地曲库目录分组 — 导入过的目录在歌单面板与 3D 歌单架上呈现成歌单卡。
//  卡片是曲库索引的视图，曲目不被复制进 built-in-playlists.json，
//  localUrl 每次取页时现签，所以 mediaToken 轮换或盘符重挂都不会留下死链。
// ============================================================
function localPlaylistPageApiAvailable() {
  return !!(window.desktopWindow && typeof window.desktopWindow.readLocalMusicTracksPage === 'function');
}
function localPlaylistTracksPage(groupId, options) {
  options = options || {};
  if (!localPlaylistPageApiAvailable()) {
    return Promise.resolve({
      ok: false,
      tracks: [],
      total: 0,
      nextOffset: 0,
      hasMore: false,
      error: 'LOCAL_LIBRARY_PAGE_UNAVAILABLE'
    });
  }
  return Promise.resolve(window.desktopWindow.readLocalMusicTracksPage(
    String(groupId || 'all'),
    Number(options.offset) || 0,
    Number(options.limit) || PLAYLIST_LAZY_BATCH_SIZE
  )).catch(function (error) {
    return {
      ok: false,
      tracks: [],
      total: 0,
      nextOffset: 0,
      hasMore: false,
      error: String((error && error.message) || 'LOCAL_LIBRARY_PAGE_FAILED')
    };
  });
}
function firstLocalCoverForTracks(tracks) {
  for (var i = 0; i < tracks.length; i++) if (tracks[i] && tracks[i].cover) return tracks[i].cover;
  return '';
}
// 内置歌单存的是逐条快照，`localUrl` 里的 cap/v 是加入那一刻签的。mediaToken 存在索引里，
// 索引重建或换机后旧快照会变成 404，看起来就像"文件丢了"。凡是把本地曲目交给播放链的入口，
// 都先按 localFileId 用当前曲库重新签发。
function localLibraryTrackMap() {
  var map = Object.create(null);
  (Array.isArray(persistentLocalLibraryTracks) ? persistentLocalLibraryTracks : []).forEach(function (track) {
    var id = String((track && (track.localFileId || track.localKey)) || '').replace(/^local:/, '');
    if (id) map[id] = track;
  });
  return map;
}
function rehydrateLocalTrackUrl(track, libraryMap) {
  if (!track) return track;
  var isLocal = track.provider === 'local' || track.source === 'local' || track.type === 'local' || track.localFileId || track.localKey || track.localUrl;
  if (!isLocal) return track;
  var id = String(track.localFileId || '').replace(/^local:/, '');
  // 只有"声称自己是曲库条目"的才需要重签。选择器临时导入的 blob 曲目没有 localFileId，
  // 也永远不可能出现在曲库里，标成丢失会把本会话内还能播的一行误杀。
  var claimsLibraryIdentity = /^[a-f0-9]{24}$/.test(id) || /^mineradio-local:\/\/(audio|cover)\//.test(String(track.localUrl || ''));
  if (!claimsLibraryIdentity) return track;
  libraryMap = libraryMap || localLibraryTrackMap();
  var fallbackId = id || String(track.localKey || '').replace(/^local:/, '');
  var live = fallbackId ? libraryMap[fallbackId] : null;
  if (!live) {
    track.localMissing = true;
    return track;
  }
  track.localFileId = live.localFileId || id;
  track.localUrl = live.localUrl;
  track.cover = live.cover || '';
  track.localRootId = live.localRootId || track.localRootId || '';
  track.localMissing = live.localMissing === true;
  if (live.duration) track.duration = live.duration;
  if (live.name) track.name = track.name || live.name;
  return track;
}
function rehydrateLocalTrackUrls(tracks) {
  var list = Array.isArray(tracks) ? tracks : [];
  if (!list.length) return list;
  var hasLocal = list.some(function (track) {
    return track && (track.provider === 'local' || track.source === 'local' || track.type === 'local' || track.localUrl);
  });
  if (!hasLocal) return list;
  var libraryMap = localLibraryTrackMap();
  return list.map(function (track) { return rehydrateLocalTrackUrl(track, libraryMap); });
}
function normalizeLocalPlaylistGroups(result) {
  var tracks = result && Array.isArray(result.tracks) ? result.tracks : [];
  var roots = result && result.roots && Array.isArray(result.roots.roots) ? result.roots.roots : [];
  var groups = [];
  if (tracks.length) {
    groups.push({
      id: 'all',
      provider: 'local',
      source: 'local',
      name: '全部本地歌曲',
      creator: '本地曲库',
      trackCount: tracks.length,
      cover: firstLocalCoverForTracks(tracks),
      shelfPane: 'mine',
      subscribed: false
    });
  }
  roots.forEach(function (root) {
    if (!root || !root.id) return;
    var own = [];
    for (var i = 0; i < tracks.length; i++) {
      if (tracks[i] && tracks[i].localRootId === root.id) own.push(tracks[i]);
    }
    groups.push({
      id: 'root:' + root.id,
      provider: 'local',
      source: 'local',
      name: root.label || root.id,
      creator: '本地曲库',
      trackCount: Number(root.trackCount) || own.length,
      cover: firstLocalCoverForTracks(own),
      shelfPane: 'mine',
      subscribed: false,
      localRootId: root.id,
      localRootPath: root.path || '',
      localMissingCount: Number(root.missingCount) || 0
    });
  });
  return groups;
}
function applyLocalPlaylistSnapshot(result, opts) {
  opts = opts || {};
  if (!result || result.ok !== true) return false;
  if (Array.isArray(result.tracks)) {
    persistentLocalLibraryTracks = result.tracks.map(function (song) { return cloneSong(song); });
  }
  localPlaylistGroups = normalizeLocalPlaylistGroups(result);
  // 重扫不只改卡片：正在播的队列与已展开的歌单详情里那些行也是同一批曲目，
  // 不回写 localMissing，标灰和跳过就都看不到。
  applyLocalLibraryStateToRows(result.tracks);
  if (typeof rebuildUserPlaylistsFromCatalog === 'function') {
    rebuildUserPlaylistsFromCatalog({
      animate: !!opts.animate,
      preserveScroll: opts.preserveScroll !== false,
      reason: opts.reason || 'local-playlist-groups'
    });
  }
  return true;
}
function refreshLocalPlaylistGroups(force) {
  if (!window.desktopWindow || typeof window.desktopWindow.listLocalMusicLibrary !== 'function') return Promise.resolve(false);
  if (localPlaylistLoadPromise && !force) return localPlaylistLoadPromise;
  var request = window.desktopWindow.listLocalMusicLibrary().then(function (result) {
    if (!result || result.ok !== true) throw new Error(result && result.error || 'LOCAL_LIBRARY_READ_FAILED');
    return applyLocalPlaylistSnapshot(result, { reason: force ? 'local-playlist-refresh' : 'local-playlist-groups' });
  }).catch(function (error) {
    console.warn('[LocalPlaylistGroups]', error);
    return false;
  }).finally(function () {
    if (localPlaylistLoadPromise === request) localPlaylistLoadPromise = null;
  });
  localPlaylistLoadPromise = request;
  return request;
}
function localPlaylistErrorMessage(result, fallback) {
  var code = String((result && result.error) || '');
  if (code === 'LOCAL_LIBRARY_ROOT_NOT_FOUND') return '这个本地目录已经不在曲库里了';
  if (code === 'LOCAL_LIBRARY_PAGE_UNAVAILABLE') return '当前版本无法读取本地曲库分页，请合并本地曲库分支后重试';
  return fallback || '本地歌单读取失败';
}
function renameLocalPlaylistGroup(id, currentName) {
  var rootId = String(id || '');
  if (rootId.indexOf('root:') === 0) rootId = rootId.slice(5);
  if (!rootId || !window.desktopWindow || typeof window.desktopWindow.renameLocalMusicRoot !== 'function') {
    if (typeof showToast === 'function') showToast('当前环境无法重命名本地目录');
    return Promise.resolve(false);
  }
  var name = typeof appTextInput === 'function'
    ? appTextInput({ title: '重命名本地目录', value: String(currentName || ''), maxLength: 400 })
    : Promise.resolve(null);
  return name.then(function (label) {
    if (label == null || !String(label).trim()) return false;
    return window.desktopWindow.renameLocalMusicRoot(rootId, String(label).trim());
  }).then(function (result) {
    if (!result || result.ok !== true) {
      if (typeof showToast === 'function') showToast((result && result.error) || '重命名失败');
      return false;
    }
    return refreshLocalPlaylistGroups(true);
  }).catch(function (error) {
    console.warn('[LocalPlaylistRename]', error);
    return false;
  });
}
function removeLocalPlaylistTracks(ids) {
  ids = Array.isArray(ids) ? ids.filter(Boolean) : [ids].filter(Boolean);
  if (!ids.length) return Promise.resolve(false);
  var playing = typeof currentCoverSong === 'function' ? currentCoverSong() : null;
  var playingId = playing ? String(playing.localFileId || playing.localKey || '').replace(/^local:/, '') : '';
  if (playingId && ids.map(String).indexOf(playingId) >= 0) {
    if (typeof showToast === 'function') showToast('正在播的这首先切走再移除');
    return Promise.resolve(false);
  }
  if (!window.desktopWindow || typeof window.desktopWindow.removeLocalMusicTracks !== 'function') {
    if (typeof showToast === 'function') showToast('当前环境无法移除本地歌曲');
    return Promise.resolve(false);
  }
  return window.desktopWindow.removeLocalMusicTracks(ids).then(function (result) {
    if (!result || result.ok !== true) {
      if (typeof showToast === 'function') showToast(localPlaylistErrorMessage(result, '移除失败'));
      return false;
    }
    applyLocalPlaylistSnapshot(result);
    if (typeof saveLastPlaybackSnapshot === 'function') saveLastPlaybackSnapshot(true, 'local-tracks-removed');
    if (typeof renderQueuePanel === 'function') safeRenderQueuePanel('local-tracks-removed');
    if (typeof showToast === 'function') showToast('已从曲库移除 ' + ids.length + ' 首（不删除硬盘文件）');
    return true;
  }).catch(function (error) {
    console.warn('[LocalPlaylistRemove]', error);
    return false;
  });
}
// Dropping an imported directory used to mean clicking 移除 on every row. This collects the whole
// root (paged, so a 5000-file folder is not one giant IPC) and hands the ids to removeLocalPlaylistTracks,
// which keeps the "currently playing" refusal and the snapshot/refresh path.
function collectLocalRootTrackIds(rootId, onPage) {
  var group = 'root:' + String(rootId || '');
  var ids = [];
  var offset = 0;
  var steps = 0;
  function page() {
    if (steps >= 400) return Promise.resolve({ ok: false, error: 'LOCAL_ROOT_TOO_LARGE' });
    steps += 1;
    return window.desktopWindow.readLocalMusicTracksPage(group, offset, 240).then(function (result) {
      if (!result || result.ok !== true) return { ok: false, error: (result && result.error) || 'LOCAL_LIBRARY_PAGE_FAILED' };
      var tracks = Array.isArray(result.tracks) ? result.tracks : [];
      tracks.forEach(function (track) {
        var fileId = String(track && track.localFileId || '');
        if (fileId) ids.push(fileId);
      });
      offset += tracks.length;
      if (typeof onPage === 'function') onPage(ids.length);
      return result.hasMore === true && tracks.length ? page() : { ok: true, ids: ids, total: Number(result.total) || ids.length };
    });
  }
  return page();
}
function removeLocalPlaylistRoot(rootId, rootName) {
  var id = String(rootId || '').trim();
  if (!id) return Promise.resolve(false);
  if (!window.desktopWindow || typeof window.desktopWindow.readLocalMusicTracksPage !== 'function' || typeof window.desktopWindow.removeLocalMusicTracks !== 'function') {
    if (typeof showToast === 'function') showToast('当前环境无法移除本地目录');
    return Promise.resolve(false);
  }
  // window.confirm still works in Electron (unlike prompt), and this destroys user-curated state.
  if (typeof window.confirm === 'function'
    && !window.confirm('把「' + String(rootName || '该目录') + '」里的本地歌曲全部从曲库移除？硬盘上的文件不会被删除。')) return Promise.resolve(false);
  return collectLocalRootTrackIds(id).then(function (collected) {
    if (!collected || collected.ok !== true) {
      if (typeof showToast === 'function') showToast(collected && collected.error === 'LOCAL_ROOT_TOO_LARGE'
        ? '这个目录太大，请逐页移除'
        : '读取目录内容失败，未做任何改动');
      return false;
    }
    if (!collected.ids.length) {
      if (typeof showToast === 'function') showToast('这个目录已经没有歌曲了');
      return false;
    }
    return removeLocalPlaylistTracks(collected.ids);
  }).catch(function (error) {
    console.warn('[LocalPlaylistRemoveRoot]', error);
    return false;
  });
}
function applyLocalLibraryStateToRows(tracks) {
  var byId = Object.create(null);
  (Array.isArray(tracks) ? tracks : []).forEach(function (track) {
    if (track && track.localFileId) byId[track.localFileId] = track;
  });
  if (!Object.keys(byId).length) return 0;
  var touched = 0;
  var patch = function (rows) {
    if (!Array.isArray(rows)) return;
    rows.forEach(function (row) {
      if (!row) return;
      var id = String(row.localFileId || row.localKey || '').replace(/^local:/, '');
      var live = id ? byId[id] : null;
      if (!live) return;
      row.localMissing = live.localMissing === true;
      if (live.localUrl) row.localUrl = live.localUrl;
      if (live.cover) row.cover = live.cover;
      touched += 1;
    });
  };
  patch(typeof playQueue !== 'undefined' ? playQueue : null);
  if (typeof playlistPanelDetailState !== 'undefined' && playlistPanelDetailState) patch(playlistPanelDetailState.tracks);
  return touched;
}
var localLibraryReplugTimer = 0;
var localLibraryReplugDelayMs = 0;
var localLibraryReplugAttempts = 0;
var localLibraryAbsentRootCount = 0;
var LOCAL_LIBRARY_REPLUG_BASE_MS = 15000;
var LOCAL_LIBRARY_REPLUG_MAX_MS = 300000;
var LOCAL_LIBRARY_REPLUG_MAX_ATTEMPTS = 12;

var localLibraryWatchNudgeBound = false;
var localLibraryWatchLastTickAt = 0;

function stopLocalLibraryReplugWatch() {
  if (localLibraryReplugTimer) {
    clearTimeout(localLibraryReplugTimer);
    localLibraryReplugTimer = 0;
  }
  localLibraryReplugDelayMs = 0;
  localLibraryReplugAttempts = 0;
  if (localLibraryWatchNudgeBound) {
    localLibraryWatchNudgeBound = false;
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('focus', handleLocalLibraryWatchNudge);
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', handleLocalLibraryWatchVisibility);
    }
  }
}

function runLocalLibraryReplugTick() {
  if (localLibraryReplugTimer) {
    clearTimeout(localLibraryReplugTimer);
    localLibraryReplugTimer = 0;
  }
  localLibraryWatchLastTickAt = Date.now();
  verifyLocalPlaylistLibrary({ rootsOnly: true, quiet: true }).then(function (ok) {
    // A failed probe is usually the share being slow, not the watch ending: keep trying, same backoff.
    if (ok !== true) { armLocalLibraryReplugWatch(); return; }
    if (localLibraryAbsentRootCount > 0) {
      armLocalLibraryReplugWatch();
      return;
    }
    // The folders are back. A roots-only pass deliberately skips per-file stats, so the grey flags
    // are still set: one full rescan clears them on the live rows and says so once.
    verifyLocalPlaylistLibrary({});
  });
}

// A backgrounded or minimized window throttles timers, so the backoff alone can leave the rows grey
// for minutes after the user plugs the drive back in. Alt-tabbing back is the moment they expect the
// library to be correct, so nudge the probe then — rate limited so focus spam cannot hammer a dead share.
function handleLocalLibraryWatchNudge() {
  if (!localLibraryReplugTimer) return;
  if (Date.now() - localLibraryWatchLastTickAt < 3000) return;
  runLocalLibraryReplugTick();
}
function handleLocalLibraryWatchVisibility() {
  if (typeof document !== 'undefined' && document.hidden) return;
  handleLocalLibraryWatchNudge();
}
function bindLocalLibraryWatchNudge() {
  if (localLibraryWatchNudgeBound) return;
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  localLibraryWatchNudgeBound = true;
  window.addEventListener('focus', handleLocalLibraryWatchNudge);
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', handleLocalLibraryWatchVisibility);
  }
}

// Re-plugging the drive should light the rows back up without the user hunting for a button, but a
// tight poll on a dead share is exactly what the NAS hang guard exists to avoid. Roots-only,
// doubling from 15s up to 5min, and abandoned after ~an hour so an ejected disk nobody intends to
// return does not keep the app poking it forever.
function armLocalLibraryReplugWatch() {
  if (localLibraryReplugTimer || localLibraryReplugAttempts >= LOCAL_LIBRARY_REPLUG_MAX_ATTEMPTS) return;
  localLibraryReplugDelayMs = localLibraryReplugDelayMs
    ? Math.min(localLibraryReplugDelayMs * 2, LOCAL_LIBRARY_REPLUG_MAX_MS)
    : LOCAL_LIBRARY_REPLUG_BASE_MS;
  localLibraryReplugAttempts += 1;
  bindLocalLibraryWatchNudge();
  localLibraryReplugTimer = setTimeout(function () {
    localLibraryReplugTimer = 0;
    runLocalLibraryReplugTick();
  }, localLibraryReplugDelayMs);
}

function verifyLocalPlaylistLibrary(opts) {
  opts = opts || {};
  var quiet = opts.quiet === true;
  var request = {};
  if (opts.rootsOnly === true) request.rootsOnly = true;
  if (!window.desktopWindow || typeof window.desktopWindow.verifyLocalMusicLibrary !== 'function') {
    if (!quiet && typeof showToast === 'function') showToast('当前环境无法重新扫描本地曲库');
    return Promise.resolve(false);
  }
  if (!quiet && typeof showToast === 'function') showToast('正在检查本地曲库…');
  return window.desktopWindow.verifyLocalMusicLibrary(request).then(function (result) {
    if (!result || result.ok !== true) {
      if (!quiet && typeof showToast === 'function') showToast(localPlaylistErrorMessage(result, '重新扫描失败'));
      return false;
    }
    applyLocalPlaylistSnapshot(result);
    if (typeof renderQueuePanel === 'function') safeRenderQueuePanel('local-library-verify');
    var missing = (result.verify && result.verify.missing) || 0;
    var restored = (result.verify && result.verify.restored) || 0;
    var absentRoots = (result.verify && Array.isArray(result.verify.absentRoots)) ? result.verify.absentRoots.length : 0;
    localLibraryAbsentRootCount = absentRoots;
    if (absentRoots > 0) armLocalLibraryReplugWatch();
    // A roots-only probe must never cancel a running watch: it deliberately skips the per-file pass,
    // so stopping here would leave the grey flags set until the user intervened. Only a full rescan
    // (or the watcher's own recovery pass) may end it.
    else if (opts.rootsOnly !== true) stopLocalLibraryReplugWatch();
    if (result.limits && result.limits.loadNotice === 'LOCAL_LIBRARY_RECORDS_TRUNCATED' && typeof showToast === 'function') {
      showToast('曲库已达索引上限，只加载了前 ' + result.limits.maxRecords + ' 首');
    }
    if (typeof showToast !== 'function') return true;
    if (quiet) {
      // A boot check stays silent unless it actually found something unreadable: "all good" at every
      // startup would be noise, and the boot probe only checks roots so "restored" is not meaningful.
      if (missing) showToast('有 ' + missing + ' 首本地歌曲暂时读不到（硬盘断开或文件已移动，可在目录卡点“重新扫描”）');
      return true;
    }
    showToast(missing
      ? ('有 ' + missing + ' 首本地歌曲暂时读不到' + (restored ? ('，已恢复 ' + restored + ' 首') : ''))
      : ('本地曲库全部可用' + (restored ? ('，已恢复 ' + restored + ' 首') : '')));
    return true;
  }).catch(function (error) {
    console.warn('[LocalPlaylistVerify]', error);
    if (!quiet && typeof showToast === 'function') showToast('重新扫描失败');
    return false;
  });
}

var localLibraryBootCheckDone = false;
function scheduleLocalLibraryBootCheck() {
  if (localLibraryBootCheckDone) return Promise.resolve(false);
  localLibraryBootCheckDone = true;
  var hasLibrary = (typeof localPlaylistGroups !== 'undefined' && Array.isArray(localPlaylistGroups)
    && localPlaylistGroups.some(function (group) { return (Number(group && group.trackCount) || 0) > 0; }));
  if (!hasLibrary) return Promise.resolve(false);
  return verifyLocalPlaylistLibrary({ rootsOnly: true, quiet: true });
}
