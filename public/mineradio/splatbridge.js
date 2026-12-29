/* SplatCard 深度融合层（附加在 Mineradio 舞台上，GPL-3.0）：
   1) 把我们的功能面板注入 Mineradio 自己的视觉控制台（#fx-panel）；
   2) 让主应用把实时 3D 高斯画布挂进舞台（iframe 内）；
   3) 面板控件（时间/氛围/生成特效/3D 显示/AI 作画/上传/转 3D）通过 postMessage 驱动主应用。 */
(function () {
  'use strict';
  var CH = 'splatcard';
  var panel, statusEl, promptEl, img3d, bg, launcherBtn;
  var fxOn = true, show3d = true, lastImage = '';

  function post(msg) {
    try {
      if (window.parent && window.parent !== window) window.parent.postMessage(msg, '*');
      else if (window.opener) window.opener.postMessage(msg, '*');
    } catch (e) {}
  }
  function setStatus(t) { if (statusEl) statusEl.textContent = t; }
  function setBackground(url) { if (bg) bg.style.backgroundImage = url ? 'url("' + url + '")' : 'none'; }
  function set3d(png) {
    if (!img3d) return;
    if (png) { img3d.src = png; img3d.classList.add('show'); } else img3d.classList.remove('show');
  }
  function markOn(container, attr, val) {
    if (!container) return;
    var btns = container.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) btns[i].classList.toggle('on', btns[i].getAttribute(attr) === val);
  }
  function control(action, value) { post({ source: CH, type: 'splat-control', action: action, value: value }); }

  function build() {
    bg = document.createElement('div'); bg.id = 'splatbridge-bg'; document.documentElement.appendChild(bg);
    img3d = document.createElement('img'); img3d.id = 'splatbridge-3d'; img3d.alt = '3D 卡片'; document.documentElement.appendChild(img3d);
    panel = document.createElement('div'); panel.id = 'splatbridge-panel';
    panel.innerHTML =
      '<div class="sb-head"><b>SplatCard</b><span>AI × 3D × 音乐舞台</span><button id="sb-collapse" type="button" title="收起">–</button></div>' +
      '<div class="sb-body">' +
      '<div class="sb-label">AI 作画 → 3D</div>' +
      '<textarea id="sb-prompt" rows="2" placeholder="描述画面，例如：暮色山谷里的玻璃小屋，萤火"></textarea>' +
      '<div class="sb-row"><button id="sb-ai" type="button">AI 作画并转 3D</button><button id="sb-upload" type="button">上传图片</button></div>' +
      '<div class="sb-row" style="margin-top:6px"><button id="sb-to3d" class="sb-primary" type="button">转成 3D 卡片</button></div>' +
      '<div class="sb-label">卡片渲染（主应用 3D 高斯 + 氛围粒子）</div>' +
      '<div class="sb-seg" id="sb-time"><button data-t="dawn" type="button">晨</button><button data-t="noon" type="button" class="on">午</button><button data-t="night" type="button">夜</button></div>' +
      '<div class="sb-seg" id="sb-ambient"><button data-a="off" type="button" class="on">关</button><button data-a="firefly" type="button">萤火</button><button data-a="dust" type="button">尘埃</button><button data-a="snow" type="button">雪花</button><button data-a="petal" type="button">樱瓣</button><button data-a="star" type="button">星屑</button></div>' +
      '<div class="sb-row"><button id="sb-fx" type="button">生成特效：开</button><button id="sb-3d" type="button">3D 卡片：显示</button></div>' +
      '<div class="sb-status" id="sb-status">就绪 · 面板已接入 Mineradio 视觉控制台</div>' +
      '<input id="sb-file" type="file" accept="image/*" hidden />' +
      '</div>' +
      '<button id="sb-launcher" class="sb-launcher" type="button">展开 SplatCard 面板</button>';
    // 注入 Mineradio 自己的视觉控制台面板
    var fxPanel = document.getElementById('fx-panel');
    if (fxPanel) { fxPanel.appendChild(panel); panel.classList.add('sb-embedded'); setStatus('已嵌入 Mineradio 视觉控制台'); }
    else document.documentElement.appendChild(panel);
    // 常驻入口：一键打开 Mineradio 的视觉控制台并定位到 SplatCard 区块
    var floatBtn = document.createElement('button');
    floatBtn.id = 'sb-launcher-float'; floatBtn.type = 'button'; floatBtn.textContent = 'S · SplatCard';
    document.documentElement.appendChild(floatBtn);
    floatBtn.addEventListener('click', function () {
      if (fxPanel) fxPanel.classList.add('show');
      panel.classList.remove('sb-min');
      try { panel.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {}
    });

    statusEl = panel.querySelector('#sb-status');
    promptEl = panel.querySelector('#sb-prompt');
    launcherBtn = panel.querySelector('#sb-launcher');
    var file = panel.querySelector('#sb-file');
    panel.querySelector('#sb-collapse').addEventListener('click', function () { panel.classList.add('sb-min'); });
    launcherBtn.addEventListener('click', function () { panel.classList.remove('sb-min'); });
    panel.querySelector('#sb-upload').addEventListener('click', function () { file.click(); });

    function ingest(dataUrl, title, prompt) {
      lastImage = dataUrl;
      setBackground(dataUrl);
      post({ source: CH, type: 'splat-image', image: dataUrl, title: title, prompt: prompt || '' });
    }
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      if (!f) return;
      var fr = new FileReader();
      fr.onload = function () {
        ingest(String(fr.result), (f.name || 'photo').replace(/\.[^.]+$/, ''), '');
        setStatus('已接收图片 · 正在生成 3D…');
      };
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
          ingest(String(fr.result), p.slice(0, 24), p);
          setStatus('AI 已生成并转 3D…');
        };
        fr.readAsDataURL(blob);
      }).catch(function (e) { setStatus('AI 作画失败：' + e.message); });
    });
    panel.querySelector('#sb-to3d').addEventListener('click', function () {
      if (!lastImage) { setStatus('先上传或 AI 作画一张图'); return; }
      post({ source: CH, type: 'splat-generate', image: lastImage, title: (promptEl.value || '').trim().slice(0, 24) || 'splatcard', prompt: (promptEl.value || '').trim() });
      setStatus('已请求主应用生成 3D…');
    });

    var timeEl = panel.querySelector('#sb-time');
    timeEl.addEventListener('click', function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest('button') : null;
      if (!b) return;
      var t = b.getAttribute('data-t');
      markOn(timeEl, 'data-t', t); control('time', t);
    });
    var ambEl = panel.querySelector('#sb-ambient');
    ambEl.addEventListener('click', function (ev) {
      var b = ev.target && ev.target.closest ? ev.target.closest('button') : null;
      if (!b) return;
      var a = b.getAttribute('data-a');
      markOn(ambEl, 'data-a', a); control('ambient', a);
    });
    var fxBtn = panel.querySelector('#sb-fx');
    fxBtn.addEventListener('click', function () {
      fxOn = !fxOn; fxBtn.textContent = '生成特效：' + (fxOn ? '开' : '关');
      fxBtn.classList.toggle('on', fxOn); control('fx', fxOn);
    });
    var b3Btn = panel.querySelector('#sb-3d');
    b3Btn.addEventListener('click', function () {
      show3d = !show3d; b3Btn.textContent = '3D 卡片：' + (show3d ? '显示' : '隐藏');
      control('3d', show3d);
    });

    window.addEventListener('message', function (ev) {
      var m = ev.data;
      if (!m || m.source !== 'splatcard-host') return;
      if (m.type === 'splat-state') {
        if (m.image) { lastImage = m.image; setBackground(m.image); }
        if (m.png) set3d(m.png);
        if (m.time) markOn(timeEl, 'data-t', m.time);
        if (m.ambient) markOn(ambEl, 'data-a', m.ambient);
        setStatus('已同步：' + (m.title || 'SplatCard'));
      } else if (m.type === 'splat-3d') {
        set3d(m.png || '');
        setStatus('3D 卡片已就位 · ' + (m.title || ''));
      }
    });
    window.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') set3d(''); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build); else build();
  window.addEventListener('load', function () {
    post({ source: CH, type: 'splat-ready' });
    setTimeout(function () { post({ source: CH, type: 'splat-ready' }); }, 1500);
  });
})();
