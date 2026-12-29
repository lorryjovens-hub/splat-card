'use strict';

// Tuning for 反转机器 (preset 21), exposed as 动效 → 反转机器 in the visual console.
// Defaults live in INVERSION_SCHEMA (02-visual/26-inversion-machine-preset.js); this file is the
// store and the console bindings. These values only mean something while the preset is on.

var INVERSION_TUNING_STORE_KEY = 'mineradio-inversion-machine-tuning-v1';

function inversionTuningClamp(key, value) {
  var spec = INVERSION_SCHEMA[key];
  var next = Number(value);
  if (!spec || !isFinite(next)) return null;
  return Math.min(spec.max, Math.max(spec.min, next));
}

var inversionTuning = (function () {
  var out = {};
  var saved = null;
  try { saved = JSON.parse(window.localStorage.getItem(INVERSION_TUNING_STORE_KEY) || 'null'); } catch (_) {}
  Object.keys(INVERSION_SCHEMA).forEach(function (key) {
    var raw = saved && saved[key] !== undefined ? saved[key] : INVERSION_SCHEMA[key].def;
    var next = inversionTuningClamp(key, raw);
    out[key] = next === null ? INVERSION_SCHEMA[key].def : next;
  });
  return out;
})();

function inversionTuningSave() {
  try { window.localStorage.setItem(INVERSION_TUNING_STORE_KEY, JSON.stringify(inversionTuning)); } catch (_) {}
}

function inversionTuningFormat(key) {
  var spec = INVERSION_SCHEMA[key];
  if (!spec) return '';
  var value = inversionTuning[key];
  if (spec.kind === 'count') return String(Math.round(value));
  if (key === 'width') return String(Math.round(value * 100) / 100);
  if (key === 'scale') return String(Math.round(value * 10) / 10);
  if (key === 'detail') return String(Math.round(value * 1000) / 1000);
  if (key === 'corner') return String(Math.round(value * 100) / 100);
  if (key === 'noiseFreq') return String(Math.round(value * 10) / 10);
  if (key === 'shakeDecay') return String(Math.round(value * 10) / 10) + '/s';
  if (key === 'snowLead') return String(Math.round(value * 10) / 10) + 's';
  if (key === 'scanFreq') return String(Math.round(value));
  if (key === 'dropFade') return String(Math.round(value * 10) / 10) + 's';
  if (key === 'boltNear' || key === 'boltFar') return String(Math.round(value * 100) / 100) + 'u';
  return Math.round(value * 100) + '%';
}

function inversionTuningSyncInputs() {
  Object.keys(INVERSION_SCHEMA).forEach(function (key) {
    var input = document.getElementById('fx-inversion' + key);
    if (!input) return;
    input.value = String(inversionTuning[key]);
    var output = input.parentNode ? input.parentNode.querySelector('output') : null;
    if (output) output.textContent = inversionTuningFormat(key);
  });
}

function inversionTuningApply() {
  if (typeof inversionPresetIsActive !== 'function' || !inversionPresetIsActive()) return true;
  if (typeof markRenderInteraction === 'function') markRenderInteraction('inversion-machine-tuning');
  return true;
}

function setInversionTuning(key, value) {
  var spec = INVERSION_SCHEMA[key];
  var next = inversionTuningClamp(key, value);
  if (!spec || next === null) return false;
  inversionTuning[key] = next;
  inversionTuningSave();
  inversionTuningSyncInputs();
  inversionTuningApply();
  return true;
}

function resetInversionTuningValue(id, key, btn) {
  var spec = INVERSION_SCHEMA[key];
  if (!spec) return false;
  if (!setInversionTuning(key, spec.def)) return false;
  if (typeof animateFxResetButton === 'function') animateFxResetButton(btn);
  if (typeof showToast === 'function') showToast('已恢复默认数值');
  return true;
}

function bindInversionTuningResetButtons() {
  if (typeof ensureFxSliderResetButton !== 'function') return;
  Object.keys(INVERSION_SCHEMA).forEach(function (key) {
    ensureFxSliderResetButton('fx-inversion' + key, key, resetInversionTuningValue);
  });
}

function resetInversionTuning() {
  Object.keys(INVERSION_SCHEMA).forEach(function (key) {
    inversionTuning[key] = INVERSION_SCHEMA[key].def;
  });
  inversionTuningSave();
  inversionTuningSyncInputs();
  inversionTuningApply();
  if (typeof showToast === 'function') showToast('反转机器参数已恢复默认');
  return true;
}

function initInversionTuningControls() {
  inversionTuningSave();
  bindInversionTuningResetButtons();
  inversionTuningSyncInputs();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initInversionTuningControls);
else initInversionTuningControls();