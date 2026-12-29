applyDiyMode(diyPlayerMode, { save: false });
bindFxPanel();
applySavedLyricPaletteState();
bindQualityControl();
bindAudioOutputControls();
bindVolumeControls();
initControlGlassSurface();
bindPlayerControlAnimations();
scheduleUiWarmTask(function () {
  updateControlGlassDisplacementMap();
  updateSearchBoxGlassDisplacementMap();
  updateSearchPillGlassDisplacementMap();
  try {
    if (renderer && renderer.compile && scene && camera) renderer.compile(scene, camera);
  } catch (e) { }
}, 900);
applyUserCapsuleAutoHideState();
applyFxFabAutoHideState();
initializeDesktopCloseBehavior();
applyStartupAutoplayUi();
applyControlsAutoHidePreference();
applyDesktopLyricsState(false);
applyWallpaperModeState(false);
setShelfMode(fx.shelf);
if (fx.shelf === 'side') setShelfPinnedOpen(!!fx.shelfPinnedOpen, true, false);
var restoredPlaybackAtStartup = restoreLastPlaybackSnapshot();
var persistedLocalLibraryRestorePromise = Promise.resolve(restorePersistedLocalLibrary()).then(function (restored) {
  if (restored) restoredPlaybackAtStartup = true;
  else if (!restoredLastPlaybackSnapshot) restoredPlaybackAtStartup = false;
  return restored;
}, function () { return false; });
var builtInPlaylistRestorePromise = typeof refreshBuiltInPlaylists === 'function'
  ? Promise.resolve(refreshBuiltInPlaylists(false))
  : Promise.resolve(false);
var localPlaylistGroupsRestorePromise = typeof refreshLocalPlaylistGroups === 'function'
  ? Promise.resolve(refreshLocalPlaylistGroups(false))
  : Promise.resolve(false);
// A drive that is already away when the app boots has to show greyed rows before the user presses
// play. Chained off both restore promises so the cards exist, and never awaited: the probe must not
// hold up startup. Roots only, so a large NAS library costs one stat per folder instead of per file.
var localLibraryBootCheckPromise = Promise.all([persistedLocalLibraryRestorePromise, localPlaylistGroupsRestorePromise])
  .then(function () {
    return typeof scheduleLocalLibraryBootCheck === 'function' ? scheduleLocalLibraryBootCheck() : false;
  }, function () { return false; });
applyStartupStarfieldPreset();
switchPlaylistTab(queueViewTab, { save: false, animate: false, refresh: false });
applyPlaylistPanelPinState(false);
if (fx.floatLayer) createFloatLayer();
if (fx.particleLyrics) createLyricsParticles();
if (fx.backCover) createBackCoverLayer();
initIdleGuideCanvas();
var startupLoginStatusPromise = Promise.all([refreshLoginStatus(), refreshQQLoginStatus({ forceVip: true, reason: 'startup' }), refreshKugouLoginStatus(), refreshQishuiLoginStatus(), persistedLocalLibraryRestorePromise, builtInPlaylistRestorePromise, localPlaylistGroupsRestorePromise]);
startQQLoginStatusAutoRefresh();
startKugouLoginStatusAutoRefresh();
startQishuiLoginStatusAutoRefresh();
if (typeof setupFullscreenDiyLayoutTracking === 'function') setupFullscreenDiyLayoutTracking();
if (startupLoginStatusPromise && startupLoginStatusPromise.then) {
  startupLoginStatusPromise.then(function () {
    if (hasAnyPlatformLogin()) {
      refreshUserPlaylists(true);
      loadHomeDiscover(true);
    }
    if (restoredPlaybackAtStartup) queueStartupAutoplayAfterHomeReveal('login-status');
    if (document.body.classList.contains('splash-active')) return;
    var homeShown = updateEmptyHomeVisibility({ forceLoad: hasAnyPlatformLogin() });
    if (!hasAnyPlatformLogin()) maybeRunStartupLoginGuide('status');
    else if (!homeShown) maybeRunStartupLoginGuide('status');
  }, function () {
    if (restoredPlaybackAtStartup) queueStartupAutoplayAfterHomeReveal('login-status');
  });
} else if (restoredPlaybackAtStartup) {
  queueStartupAutoplayAfterHomeReveal('startup');
}
var collectNameInput = document.getElementById('collect-new-name');
if (collectNameInput) {
  collectNameInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      createPlaylistFromCollect();
    }
  });
}
var customLyricInput = document.getElementById('custom-lyric-input');
if (customLyricInput) {
  customLyricInput.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      saveCustomLyricForCurrent();
    }
  });
  customLyricInput.addEventListener('input', function () {
    if (typeof updateCustomLyricDraftHint === 'function') updateCustomLyricDraftHint();
  });
}
var customLyricTabs = document.getElementById('custom-lyric-tabs');
if (customLyricTabs) {
  customLyricTabs.addEventListener('click', function (e) {
    var button = e.target && e.target.closest ? e.target.closest('button') : null;
    if (!button) return;
    if (button.getAttribute('data-custom-lyric-tab-add')) {
      if (typeof addCustomLyricLanguage === 'function') addCustomLyricLanguage();
      return;
    }
    var tab = button.getAttribute('data-custom-lyric-tab');
    if (tab && typeof switchCustomLyricTab === 'function') switchCustomLyricTab(tab);
  });
}
var customLyricSourceLang = document.getElementById('custom-lyric-source-lang');
if (customLyricSourceLang) {
  customLyricSourceLang.addEventListener('change', function () {
    if (typeof setCustomLyricSourceLang === 'function') setCustomLyricSourceLang(customLyricSourceLang.value);
  });
}
var customLyricTargetLang = document.getElementById('custom-lyric-target-lang');
if (customLyricTargetLang) {
  customLyricTargetLang.addEventListener('change', function () {
    if (typeof setCustomLyricTargetLang === 'function') setCustomLyricTargetLang(customLyricTargetLang.value);
  });
}
safeRenderQueuePanel('startup');
if (!restoredPlaybackAtStartup) {
  restoredPlaybackAtStartup = restoreLastPlaybackSnapshot();
  if (restoredPlaybackAtStartup) queueStartupAutoplayAfterHomeReveal('startup-restore');
}
safeRenderQueuePanel('startup-restore');
updateCustomCoverButton();
updateCustomLyricControls();
updateLikeButtons();
setTimeout(initUpdatePreview, 9000);
window.addEventListener('beforeunload', function () {
  saveLastPlaybackSnapshot(true, 'beforeunload');
});

// ============================================================
//  主循环
