/* SplatCard 桥接层（附加在 Mineradio 舞台页面上，GPL-3.0）：
   与父页面（SplatCard 主应用）通过 postMessage 通信：接收图片/标题、请求 AI 作画、请求转 3D，
   显示 3D 卡片快照与背景。不修改 Mineradio 自身逻辑。 */
(function () {
  'use strict';
  var panel, statusEl, promptEl, img3d, bg;
  var CH = 'splatcard';
  function post(msg) {
    try {
      if (window.parent && window.parent !== window) window.parent.postMessage(msg, '*');
      else if (window.opener) window.opener.postMessage(msg, '*');
    } catch (e) {}
  }
  function setStatus(t) { if (statusEl) statusEl.textContent = t; }
  function setBackground(dataUrl) {
    if (!bg) return;
    bg.style.backgroundImage = dataUrl ? 'url("' + dataUrl + '")' : 'none';
  }
  function set3d(png) {
    if (!img3d) return;
    if (png) { img3d.src = png; img3d.classList.add('show'); } else img3d.classList.remove('show');
  }
  function build() {
    bg = document.createElement('div'); bg.id = 'splatbridge-bg'; document.documentElement.appendChild(bg);
    img3d = document.createElement('img'); img3d.id = 'splatbridge-3d'; img3d.alt = '3D 卡片'; document.documentElement.appendChild(img3d);
    panel = document.createElement('div'); panel.id = 'splatbridge-panel';
    panel.innerHTML =
      '<div class="sb-head"><b>SplatCard</b><span>× Mineradio 舞台</span></div>' +
      '<textarea id="sb-prompt" rows="2" placeholder="描述画面（AI 作画用）"></textarea>' +
      '<div class="sb-row"><button id="sb-upload" type="button">上传图片</button><button id="sb-ai" type="button">AI 作画</button></div>' +
      '<div class="sb-row" style="margin-top:6px"><button id="sb-to3d" class="sb-primary" type="button">转成 3D 卡片</button><button id="sb-close" type="button">收起</button></div>' +
      '<div class="sb-status" id="sb-status">就绪 · 和你的 SplatCard 连通</div>' +
      '<input id="sb-file" type="file" accept="image/*" hidden />';
    document.documentElement.appendChild(panel);
    statusEl = panel.querySelector('#sb-status');
    promptEl = panel.querySelector('#sb-prompt');
    var file = panel.querySelector('#sb-file');
    var lastImage = '';
    panel.querySelector('#sb-upload').addEventListener('click', function () { file.click(); });
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      if (!f) return;
      var fr = new FileReader();
      fr.onload = function () { lastImage = String(fr.result); setBackground(lastImage); post({ source: CH, type: 'splat-image', image: lastImage, title: (f.name || 'photo').replace(/\.[^.]+$/, '') }); setStatus('已发送图片 · 等待主应用生成；也可点「转成 3D 卡片」'); };
      fr.readAsDataURL(f);
    });
    panel.querySelector('#sb-ai').addEventListener('click', function () {
      var p = (promptEl.value || '').trim();
      if (!p) { setStatus('先写一句画面描述'); return; }
      setStatus('AI 作画中…');
      var url = 'https://image.pollinations.ai/prompt/' + encodeURIComponent(p) + '?width=640&height=480&seed=' + Math.floor(Math.random() * 1e9) + '&nologo=true';
      fetch(url).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.blob(); }).then(function (blob) {
        var fr = new FileReader();
        fr.onload = function () {
          lastImage = String(fr.result); setBackground(lastImage);
          post({ source: CH, type: 'splat-image', image: lastImage, title: p.slice(0, 24), prompt: p });
          setStatus('已生成 · 点「转成 3D 卡片」让主应用生成 3D');
        };
        fr.readAsDataURL(blob);
      }).catch(function (e) { setStatus('AI 作画失败：' + e.message); });
    });
    panel.querySelector('#sb-to3d').addEventListener('click', function () {
      if (!lastImage) { setStatus('先上传或 AI 作画一张图'); return; }
      post({ source: CH, type: 'splat-generate', image: lastImage, title: (promptEl.value || '').trim().slice(0, 24) || 'splatcard' });
      setStatus('已请求主应用生成 3D…');
    });
    panel.querySelector('#sb-close').addEventListener('click', function () { panel.style.display = 'none'; });
    window.addEventListener('message', function (ev) {
      var m = ev.data;
      if (!m || m.source !== 'splatcard-host') return;
      if (m.type === 'splat-state') {
        if (m.image) { lastImage = m.image; setBackground(m.image); }
        if (m.png) set3d(m.png);
        setStatus('已同步：' + (m.title || 'SplatCard'));
      } else if (m.type === 'splat-3d') {
        set3d(m.png || '');
        setStatus('3D 卡片已就位 · ' + (m.title || ''));
      }
    });
    window.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') set3d(''); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build); else build();
  window.addEventListener('load', function () { post({ source: CH, type: 'splat-ready' }); setTimeout(function () { post({ source: CH, type: 'splat-ready' }); }, 1500); });
})();
