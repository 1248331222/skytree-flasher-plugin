/* 天树刷机 · 应用入口 */
(function (root) {
  'use strict';
  function errMsg(e) {
    if (root.SkyErrors && root.SkyErrors.errText) return root.SkyErrors.errText(e);
    return (e && e.message) ? e.message : String(e);
  }


  var app = {
    activeTab: 'device',
    pollTimer: null,
    tabIndicator: null
  };

  function $(id) { return document.getElementById(id); }
  function log() { return root.SkyLogger; }
  function bridge() { return root.SkyBridge; }
  function state() { return root.SkyState; }

  function setupTheme() {
    var d = root.dioxamine;
    var html = document.documentElement;
    function applyTheme(theme) {
      theme = theme || {};
      var isDark = !!theme.isDark;
      var uiTheme = null;
      try {
        if (d && d.ui && typeof d.ui.getTheme === 'function') uiTheme = d.ui.getTheme();
      } catch (e) { uiTheme = null; }
      if (typeof theme.isDark !== 'boolean' && uiTheme && typeof uiTheme.isDark === 'boolean') {
        isDark = uiTheme.isDark;
      }
      html.classList.toggle('theme-dark', isDark);
      html.setAttribute('data-theme', isDark ? 'dark' : 'light');
      // 宿主液态玻璃开关：开启且系统支持时才对插件自身页面启用模糊
      var liquid = typeof theme.liquidGlass === 'boolean'
        ? theme.liquidGlass
        : !!(uiTheme && uiTheme.liquidGlass);
      html.classList.toggle('liquid-glass', liquid);
      // 兼容宿主 data-dioxamine-theme（保留宿主自身设置，不反向覆盖）
      if (!html.getAttribute('data-dioxamine-theme')) {
        html.setAttribute('data-dioxamine-theme', isDark ? 'dark' : 'light');
      }
    }
    var t = d && d.getTheme ? d.getTheme() : { isDark: false };
    applyTheme(t);
    if (d && d.onThemeChange) {
      d.onThemeChange(function (theme) { applyTheme(theme); });
    }
    // prefers-reduced-motion
    if (root.matchMedia) {
      var mq = root.matchMedia('(prefers-reduced-motion: reduce)');
      if (mq && mq.matches) html.classList.add('reduce-motion');
    }
  }

  function setupTabs() {
    var bar = $('tabbar');
    var tabs = document.querySelectorAll('#tabbar .tab');
    app.tabIndicator = $('tabIndicator');
    Array.prototype.forEach.call(tabs, function (tab, index) {
      tab.addEventListener('click', function () {
        switchTab(tab.dataset.tab);
        updateTabIndicator();
      });
      if (bar) {
        tab.addEventListener('pointerdown', function (ev) {
          if (ev.pointerType === 'mouse' && ev.button !== 0) return;
          previewTabIndicator(tab);
        });
      }
    });
    if (bar) {
      bar.addEventListener('pointerup', function () { updateTabIndicator(); });
      bar.addEventListener('pointercancel', function () { updateTabIndicator(); });
      bar.addEventListener('pointerleave', function () { updateTabIndicator(); });
      root.addEventListener('resize', function () { updateTabIndicator(); });
      bar.addEventListener('scroll', function () { updateTabIndicator(); }, true);
    }
    updateTabIndicator();
  }

  /** 指示器定位到指定 tab（不改变 active 状态），用于按压预览 */
  function previewTabIndicator(tab) {
    var ind = app.tabIndicator;
    var bar = $('tabbar');
    if (!ind || !bar || !tab) return;
    var barRect = bar.getBoundingClientRect();
    var r = tab.getBoundingClientRect();
    if (r.width <= 0) return;
    // 留出胶囊内边距，贴近 tab 外框
    var pad = 3;
    ind.style.opacity = '1';
    ind.style.left = (r.left - barRect.left + bar.scrollLeft + pad) + 'px';
    ind.style.width = Math.max(0, r.width - pad * 2) + 'px';
  }

  /** 根据当前 active tab 更新指示器位置 */
  function updateTabIndicator() {
    var ind = app.tabIndicator;
    var bar = $('tabbar');
    if (!ind || !bar) return;
    var active = document.querySelector('#tabbar .tab.active');
    if (!active) { ind.style.opacity = '0'; return; }
    previewTabIndicator(active);
  }

  function switchTab(name) {
    if (!name) return;
    app.activeTab = name;
    document.querySelectorAll('#tabbar .tab').forEach(function (t) {
      t.classList.toggle('active', t.dataset.tab === name);
    });
    document.querySelectorAll('.page').forEach(function (p) {
      p.classList.toggle('active', p.id === 'page-' + name);
    });
    if (name === 'device') {
      root.SkyDevicePage.initUI();
      root.SkyDevicePage.startPolling();
    } else if (name === 'flash') {
      root.SkyFlashPage.initUI();
      root.SkyFlashPage.render();
    } else if (name === 'about') {
      if (root.SkyAboutPage && root.SkyAboutPage.initUI) root.SkyAboutPage.initUI();
    } else if (name === 'tools') {
      if (root.SkyToolsPage && root.SkyToolsPage.initUI) root.SkyToolsPage.initUI();
    }
    updateTabIndicator();
  }

  /* ===== 顶部胶囊 ===== */
  var STATUS_CLASSES = ['state-disconnected', 'state-adb', 'state-fastboot', 'state-flashing', 'state-error'];

  function setCapsuleStatus(kind, text) {
    var box = $('capsuleStatus');
    var txt = $('capsuleText');
    var dot = $('capsuleDot');
    if (!box) return;
    box.classList.remove.apply(box.classList, STATUS_CLASSES);
    var map = {
      disconnected: 'state-disconnected',
      adb: 'state-adb',
      fastboot: 'state-fastboot',
      flashing: 'state-flashing',
      error: 'state-error'
    };
    box.classList.add(map[kind] || 'state-disconnected');
    if (txt) txt.textContent = text || '';
    if (dot) dot.className = 'status-dot' + (kind === 'flashing' ? ' pulse' : '');
  }

  function renderCapsuleFromConnection() {
    var c = state().get().connection;
    var t = state().get().task;
    if (t && (t.status === 'running' || t.status === 'paused')) {
      var name = c.model ? ' · ' + c.model : '';
      setCapsuleStatus('flashing', '刷写中' + name);
      return;
    }
    if (t && t.status === 'failed') {
      setCapsuleStatus('error', '执行失败，请查看日志');
      return;
    }
    if (c.mode === 'adb') setCapsuleStatus('adb', 'ADB' + (c.model ? ' · ' + c.model : ''));
    else if (c.mode === 'fastboot') setCapsuleStatus('fastboot', 'Fastboot' + (c.model ? ' · ' + c.model : ''));
    else setCapsuleStatus('disconnected', '未连接，请点击检测按钮连接');
  }

  /** 检测按钮：先取设备列表（adb + fastboot），弹列表供选择；无列表能力返回 null */
  async function pickDeviceFromList() {
    var modal = $('deviceDialog');
    var listEl = $('deviceList');
    if (!modal || !listEl) return null;
    var b = bridge();
    var caps = b.hostCapabilities() || b.caps();
    if (!caps.listDevices) return null;

    var groups = [];
    var adbList = { supported: false, devices: [] };
    var fbList = { supported: false, devices: [] };
    try { if (caps.adbListDevices) adbList = await b.listDevices('adb'); } catch (e) { adbList.reason = errMsg(e); }
    try { fbList = await b.listDevices('fastboot'); } catch (e) { fbList.reason = errMsg(e); }

    var rows = [];
    function pushGroup(kind, title, res) {
      if (!res || !res.supported) return;
      (res.devices || []).forEach(function (d) {
        rows.push({
          kind: kind,
          id: d.id || d.serial || d.deviceName || d.label,
          title: d.label || d.deviceName || d.serial || d.id || kind,
          meta: [d.mode, d.state, d.transport, d.serial, d.deviceName].filter(function (x) { return !!x; }).join(' · '),
          active: res.activeDeviceId != null && String(res.activeDeviceId) === String(d.id)
        });
      });
    }
    pushGroup('fastboot', 'Fastboot', fbList);
    pushGroup('adb', 'ADB', adbList);

    if (!rows.length) {
      var reason = '';
      if (!fbList.supported) reason = fbList.reason || '';
      if (!adbList.supported) reason = reason || adbList.reason || '';
      return null; // 交给调用方回退
    }

    listEl.innerHTML = rows.map(function (r, i) {
      return '<div class="device-row" data-device-idx="' + i + '">' +
        '<span class="dev-ico">' + (r.kind === 'fastboot' ? '⚡' : '📱') + '</span>' +
        '<div class="dev-main">' +
        '<div class="dev-name">' + esc(r.title) + (r.active ? ' · 当前' : '') + '</div>' +
        '<div class="dev-meta">' + esc(r.kind.toUpperCase() + ' · ' + r.meta) + '</div>' +
        '</div></div>';
    }).join('');
    modal.classList.add('show');

    return await new Promise(function (resolve) {
      devicePickCancel = resolve;
      Array.prototype.forEach.call(listEl.querySelectorAll('[data-device-idx]'), function (row) {
        row.addEventListener('click', async function () {
          var r = rows[Number(row.dataset.deviceIdx)];
          modal.classList.remove('show');
          devicePickCancel = null;
          try {
            await bridge().selectDevice(r.kind, r.id);
            log().info('系统', '已选择设备：' + r.kind + ' · ' + r.title + '（' + r.id + '）');
            resolve(true);
          } catch (e) {
            log().error('系统', '选择设备失败：' + errMsg(e));
            bridge().toast('选择设备失败：' + errMsg(e), 'long');
            resolve(false);
          }
        });
      });
    });
  }

  function updateFilesButton() {
    var btn = $('btnFiles');
    if (!btn) return;
    bridge().hasStorageAccess().then(function (has) {
      btn.classList.toggle('cap-files-ok', !!has);
      btn.classList.toggle('cap-files-off', !has);
    }).catch(function () {
      btn.classList.add('cap-files-off');
    });
  }

  function setupCapsule() {
    var detect = $('btnDetect');
    var files = $('btnFiles');
    var logBtn = $('btnLog');

    detect && detect.addEventListener('click', async function () {
      try {
        // 1) 先找存储权限问题
        var has = await bridge().hasStorageAccess();
        updateFilesButton();
        if (!has) {
          await bridge().dialog({
            title: '存储权限',
            message: '当前没有全部存储权限，请点击插件胶囊顶部『文件』获取权限，或到系统应用管理 → 本插件宿主 App → 权限，开启「所有文件访问」。',
            buttons: ['知道了']
          });
        }
        // 2) 有设备列表能力时弹列表让用户选；否则回退到读当前活动设备
        var picked = await pickDeviceFromList();
        // false = 用户主动取消选择；null = 无列表能力/无设备，才回退刷新
        if (picked === false) return;
        if (picked === null) {
          // 列表不可用/无设备：回退刷新
          var r = await root.SkyDevicePage.refresh();
          renderCapsuleFromConnection();
          if (r.mode === 'disconnected') {
            bridge().toast('未检测到设备，请先在 App 中连接目标机', 'long');
          }
          return;
        }
        // 3) 选中后刷新状态
        await root.SkyDevicePage.refresh();
        renderCapsuleFromConnection();
        bridge().toast('已选择设备');
      } catch (e) {
        log().error('系统', '检测失败：' + errMsg(e));
        bridge().toast('检测失败：' + errMsg(e), 'long');
      }
    });

    var closeDev = $('deviceCloseBtn');
    if (closeDev) closeDev.addEventListener('click', function () {
      var m = $('deviceDialog'); if (m) m.classList.remove('show');
      if (typeof devicePickCancel === 'function') { var f = devicePickCancel; devicePickCancel = null; f(false); }
    });

    files && files.addEventListener('click', async function () {
      try {
        var has = await bridge().hasStorageAccess();
        if (has) {
          bridge().toast('已有全部存储权限', 'long');
          return;
        }
        await bridge().dialog({
          title: '需要存储权限',
          message: '当前没有全部存储权限。点击「去授权」跳到系统「所有文件访问」页面，开启后返回插件。',
          buttons: ['取消', '去授权']
        }).then(async function (res) {
          if (res && res.buttonIndex === 1) {
            try {
              await root.dioxamine.fs.requestAccess();
            } catch (e) {
              log().error('系统', '请求存储权限失败：' + errMsg(e));
            }
          }
        });
        updateFilesButton();
      } catch (e) {
        log().error('系统', '存储权限检查失败：' + errMsg(e));
      }
    });

    logBtn && logBtn.addEventListener('click', openLogSheet);
    updateFilesButton();
  }

  /* ===== 日志 ===== */
  var logLastId = 0;
  var LOG_DOM_MAX = 2000;

  function logLineClass(e) {
    return e.level === 'ERROR' ? 'log-line log-error' : (e.level === 'WARN' ? 'log-line log-warn' : 'log-line');
  }

  function logShownMessage(e) {
    // 只翻译错误/警告；INFO 日志（设备输出、进度、成功信息）原样显示
    var shown = e.message;
    if ((e.level === 'ERROR' || e.level === 'WARN') && root.SkyErrors && root.SkyErrors.zh) {
      shown = root.SkyErrors.zh(e.message);
    }
    return shown;
  }

  function logLineHtml(e) {
    return '<div class="' + logLineClass(e) + '">[' + esc(e.time) + '] [' + e.level + '] [' + esc(e.source) + '] ' + esc(logShownMessage(e)) + '</div>';
  }

  function renderLogs() {
    var body = $('logBody');
    if (!body) return;
    var all = log().all();
    body.innerHTML = all.map(logLineHtml).join('');
    logLastId = all.length ? all[all.length - 1].id : 0;
    body.scrollTop = body.scrollHeight;
  }

  function appendLogEntry(e) {
    if (!e) { renderLogs(); return; }
    var body = $('logBody');
    if (!body) return;
    if (e.id !== logLastId + 1) { renderLogs(); return; }
    var div = document.createElement('div');
    div.className = logLineClass(e);
    div.textContent = '[' + e.time + '] [' + e.level + '] [' + e.source + '] ' + logShownMessage(e);
    body.appendChild(div);
    while (body.childElementCount > LOG_DOM_MAX && body.firstElementChild) body.removeChild(body.firstElementChild);
    logLastId = e.id;
    body.scrollTop = body.scrollHeight;
  }

  function openLogSheet() {
    var sheet = $('logSheet');
    if (!sheet) return;
    renderLogs();
    sheet.classList.add('show');
  }

  function setupLogSheet() {
    var sheet = $('logSheet');
    if (!sheet) return;
    var close = $('logCloseBtn'); var clearBtn = $('logClearBtn'); var copyBtn = $('logCopyBtn');
    close && close.addEventListener('click', function () { sheet.classList.remove('show'); });
    clearBtn && clearBtn.addEventListener('click', function () { log().clear(); renderLogs(); });
    copyBtn && copyBtn.addEventListener('click', async function () {
      try {
        var text = log().text();
        if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(text);
        else {
          var ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); document.body.removeChild(ta);
        }
        bridge().toast('已复制全文');
      } catch (e) { bridge().toast('复制失败：' + errMsg(e), 'long'); }
    });
    sheet.addEventListener('click', function (ev) { if (ev.target === sheet) sheet.classList.remove('show'); });
    log().subscribe(function (entry) {
      if (sheet.classList.contains('show')) appendLogEntry(entry);
    });
  }

  var devicePickCancel = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ===== 返回键：先关闭插件内弹窗，再交给宿主（后台运行 / 退出插件） ===== */
  var BACK_CLOSE = [
    ['inputDialog', 'inputDialogClose'],
    ['browserDialog', 'browserCloseBtn'],
    ['choiceDialog', 'choiceCloseBtn'],
    ['guideDialog', 'guideCloseBtn'],
    ['parserDialog', 'parserCloseBtn'],
    ['sponsorDialog', 'sponsorCloseBtn'],
    ['otaDialog', 'otaCloseBtn'],
    ['deviceDialog', 'deviceCloseBtn'],
    ['logSheet', 'logCloseBtn']
  ];

  function closeTopOverlay() {
    for (var i = 0; i < BACK_CLOSE.length; i++) {
      var node = $(BACK_CLOSE[i][0]);
      if (!node || !node.classList.contains('show')) continue;
      var btn = $(BACK_CLOSE[i][1]);
      if (btn) btn.click();
      else node.classList.remove('show');
      return true;
    }
    return false;
  }

  function setupBackButton() {
    var d = root.dioxamine;
    if (!d || typeof d.onBackButton !== 'function') return;
    d.onBackButton(function () {
      closeTopOverlay();
    });
  }

  async function init() {
    try {
      if (!root.dioxamine) {
        if (typeof root.addEventListener === 'function') {
          await new Promise(function (resolve) { root.addEventListener('dioxamine-bridge-ready', resolve, { once: true }); });
        } else {
          log().warn('系统', '未检测到 Dioxamine Bridge（调试环境）');
        }
      }
      var caps = await bridge().loadHostCapabilities();
      log().info('系统', '插件启动，能力检测：' + JSON.stringify(caps));
      var ver = bridge().appInfo() || {};
      log().info('系统', '宿主：' + (ver.appName || '') + ' ' + (ver.versionName || '') + ' (' + (ver.versionCode || '?') + ')');
      if (!caps.fastbootExec) log().warn('系统', '宿主不支持 fastboot.exec（需要 Dioxamine 增强版 v0.0.7+），线刷参数能力受限');
      if (!caps.fs) log().warn('系统', '当前宿主不支持文件系统 API（storage）');
      if (!caps.flashFile) log().warn('系统', '当前宿主不支持 fastpath 按路径刷写（flashFile）');

      setupTheme();
      setupTabs();
      setupCapsule();
      setupLogSheet();
      setupBackButton();
      root.SkyDevicePage.initUI();
      root.SkyDevicePage.startPolling();

      state().on('connection', function () { renderCapsuleFromConnection(); });
      state().on('task', function () { renderCapsuleFromConnection(); });

      // 解析器加载
      var appRoot = await bridge().appRootPath();
      if (appRoot) state().get().storage.appRoot = appRoot;
      else log().warn('系统', '无法确定应用私有目录，外部解析器不可用');
      try { await root.SkyParserRegistry.init(appRoot || ''); }
      catch (e) { log().warn('系统', '加载解析器失败：' + errMsg(e)); }

      // 日志文件落盘（可选）
      // 若需要落盘可在此调用 setSink

      // 首次刷新
      await root.SkyDevicePage.refresh();
      renderCapsuleFromConnection();
      updateFilesButton();
      root.SkyFlashPage.initUI();
      switchTab('device');
      log().info('系统', '插件已就绪');
    } catch (e) {
      log().error('系统', '初始化失败：' + errMsg(e));
      console.error(e);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  root.SkyApp = { switchTab: switchTab, init: init };
})(typeof window !== 'undefined' ? window : globalThis);
