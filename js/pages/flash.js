/* 天树刷机 · 线刷页 */
(function (root) {
  'use strict';
  function errMsg(e) {
    if (root.SkyErrors && root.SkyErrors.errText) return root.SkyErrors.errText(e);
    return (e && e.message) ? e.message : String(e);
  }


  var el = {};
  var uiStarted = false;
  var pendingChoice = null;
  var rowCache = [];
  var argsRaf = null;

  function $(id) { return document.getElementById(id); }
  function log() { return root.SkyLogger; }
  function state() { return root.SkyState; }
  function bridge() { return root.SkyBridge; }
  function registry() { return root.SkyParserRegistry; }
  function steps() { return root.SkySteps; }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function toast(msg, dur) { bridge().toast(msg, dur || 'short'); }

  function initUI() {
    if (uiStarted) return;
    uiStarted = true;
    el = {
      page: $('page-flash'),
      scriptPath: $('flashScriptPath'),
      pick: $('flashPickBtn'),
      parse: $('flashParseBtn'),
      manage: $('flashManageBtn'),
      featureKey: $('flashFeatureKey'),
      parserInfo: $('flashParserInfo'),
      argsWrap: $('flashArgsWrap'),
      argsInput: $('flashArgsInput'),
      stepsList: $('flashStepsList'),
      emptyHint: $('flashEmptyHint'),
      startBtn: $('flashStartBtn'),
      stopBtn: $('flashStopBtn'),
      clearBtn: $('flashClearBtn'),
      progressBar: $('flashProgressBar'),
      startFill: $('flashStartFill'),
      startLabel: $('flashStartBtn') ? $('flashStartBtn').querySelector('.exec-label') : null,
      progressText: $('flashProgressText'),
      execStatus: $('flashExecStatus'),
      execStatusMain: $('flashExecStatusMain'),
      execStatusSub: $('flashExecStatusSub'),
      parserDialog: $('parserDialog'),
      parserList: $('parserList'),
      parserGuideBtn: $('parserGuideBtn'),
      parserExportBtn: $('parserExportBtn'),
      parserPromptBtn: $('parserPromptBtn'),
      parserInstallFileBtn: $('parserInstallFileBtn'),
      parserInstallUrlBtn: $('parserInstallUrlBtn'),
      parserCloseBtn: $('parserCloseBtn'),
      guideDialog: $('guideDialog'),
      guideBody: $('guideBody'),
      guideCloseBtn: $('guideCloseBtn'),
      choiceDialog: $('choiceDialog'),
      choicePrompt: $('choicePrompt'),
      choiceOptions: $('choiceOptions'),
      choiceCloseBtn: $('choiceCloseBtn'),
      browserDialog: $('browserDialog'),
      browserTitle: $('browserTitle'),
      browserCloseBtn: $('browserCloseBtn'),
      browserUpBtn: $('browserUpBtn'),
      browserPath: $('browserPath'),
      browserList: $('browserList'),
      browserDirBar: $('browserDirBar'),
      browserSelectDirBtn: $('browserSelectDirBtn'),
      browserMkdirBtn: $('browserMkdirBtn'),
      inputDialog: $('inputDialog'),
      inputDialogTitle: $('inputDialogTitle'),
      inputDialogHint: $('inputDialogHint'),
      inputDialogField: $('inputDialogField'),
      inputDialogError: $('inputDialogError'),
      inputDialogOk: $('inputDialogOk'),
      inputDialogCancel: $('inputDialogCancel'),
      inputDialogClose: $('inputDialogClose')
    };
    if (!el.page) return;

    el.pick && el.pick.addEventListener('click', onPickScript);
    el.parse && el.parse.addEventListener('click', onParse);
    el.manage && el.manage.addEventListener('click', openParserManager);
    el.startBtn && el.startBtn.addEventListener('click', onStartOrToggle);
    el.stopBtn && el.stopBtn.addEventListener('click', onStop);
    el.clearBtn && el.clearBtn.addEventListener('click', onClear);
    el.stepsList && el.stepsList.addEventListener('click', onStepsListClick);
    if (el.argsInput) {
      el.argsInput.setAttribute('placeholder', '根据需求输入参数或无视');
      ['input', 'keyup', 'change', 'compositionend'].forEach(function (evt) {
        el.argsInput.addEventListener(evt, onArgsInput);
      });
    }

    el.parserCloseBtn && el.parserCloseBtn.addEventListener('click', function () { closeModal(el.parserDialog); });
    el.guideCloseBtn && el.guideCloseBtn.addEventListener('click', function () { closeModal(el.guideDialog); });
    el.guideBody && (root.SkyGuide = root.SkyGuide || null);
    el.choiceCloseBtn && el.choiceCloseBtn.addEventListener('click', function () {
      closeModal(el.choiceDialog);
      if (resolveChoice) { var r = resolveChoice; resolveChoice = null; r(0); }
    });
    el.parserGuideBtn && el.parserGuideBtn.addEventListener('click', openGuide);
    el.parserExportBtn && el.parserExportBtn.addEventListener('click', exportGuide);
    el.parserPromptBtn && el.parserPromptBtn.addEventListener('click', copyAiPrompt);
    el.parserInstallFileBtn && el.parserInstallFileBtn.addEventListener('click', installParserFromFile);
    el.parserInstallUrlBtn && el.parserInstallUrlBtn.addEventListener('click', installParserFromUrl);
    el.browserCloseBtn && el.browserCloseBtn.addEventListener('click', function () {
      closeModal(el.browserDialog);
      browserState.onFile = null;
      browserPickHandler = null;
      if (el.browserDirBar) el.browserDirBar.style.display = 'none';
    });
    el.browserSelectDirBtn && el.browserSelectDirBtn.addEventListener('click', function () {
      if ((browserState.mode !== 'dir' && browserState.mode !== 'ota') || !browserState.dir) return;
      finishBrowserPick(browserState.dir);
    });
    el.browserMkdirBtn && el.browserMkdirBtn.addEventListener('click', async function () {
      if (browserState.mode !== 'dir' || !browserState.dir) return;
      var name = await askInput('新建文件夹', '请输入文件夹名称（在当前目录下创建）：', '');
      if (name === null || name === undefined) return;
      name = String(name).trim();
      if (!name) return;
      if (/[\\/:*?"<>|]/.test(name) || name === '.' || name === '..') {
        toast('文件夹名称无效', 'long');
        return;
      }
      var target = browserState.dir.replace(/\/+$/, '') + '/' + name;
      try {
        await root.dioxamine.fs.mkdirs(target);
        await renderBrowser(target);
        toast('已创建文件夹：' + name);
      } catch (e) {
        toast('创建失败：' + errMsg(e), 'long');
      }
    });
    el.browserUpBtn && el.browserUpBtn.addEventListener('click', function () {
      if (!browserState.dir) return;
      var parent = browserState.dir.replace(/\/+$/, '').split('/').slice(0, -1).join('/') || '/';
      // 记住当前模式和已注册的回调（例如 OTA 选择），不要把模式重置
      openBrowser(parent, browserState.mode, browserPickHandler);
    });

    document.addEventListener('click', function (ev) {
      var t = ev.target;
      if (t && t.dataset && t.dataset.parserAction) {
        var act = t.dataset.parserAction;
        var key = t.dataset.key;
        if (act === 'uninstall') onUninstallParser(key);
      }
    });

    root.SkyExecutor.on('stepStart', function (p) { onStepStart(p); });
    root.SkyExecutor.on('stepEnd', function (p) { onStepEnd(p); });
    root.SkyExecutor.on('stepProgress', function (p) { updateStepProgress(p); });
    root.SkyExecutor.on('finished', function (p) { finishExecuting(p); });
    root.SkyExecutor.on('failed', function (p) { renderFailedStep(p.step, p.index, p.error); });
    root.SkyExecutor.on('reconnectWait', function (p) { renderReconnect(p); });

    state().on('task', function (t) { syncButton(t); scheduleStatus(); });
  }

  function closeModal(node) {
    if (node) node.classList.remove('show');
  }
  function openModal(node) {
    if (node) node.classList.add('show');
  }

  function stepRowHtml(st, i) {
    var s = state().get();
    var disabled = !!st.disabled;
    var isFailed = s.task.failedIndex === i;
    var isRunning = s.task.index === i && (s.task.status === 'running' || s.task.status === 'paused');
    var isDone = !disabled && Array.isArray(s.task.done) && s.task.done.indexOf(i) >= 0;
    var tag = st.type.toUpperCase();
    var skySteps = steps();
    var title = st.customLabel || ((skySteps && skySteps.describe) ? skySteps.describe(st) : (st.label || ''));
    var sub = (skySteps && skySteps.detail) ? skySteps.detail(st) : '';
    return '' +
      '<div class="step-row' + (disabled ? ' step-disabled' : '') + (isFailed ? ' step-failed' : '') + (isRunning ? ' step-running' : '') + (isDone ? ' step-done' : '') + '" data-idx="' + i + '">' +
      '  <div class="step-main">' +
      '    <div class="step-title"><span class="step-tag">' + esc(tag) + '</span>' + (isDone ? '<span class="step-ok">✓</span>' : '') + esc(title) + (disabled && st._autoDeleted ? '<span class="step-auto">已自动删除</span>' : '') + '</div>' +
      '    <div class="step-sub">' + esc(sub) + '</div>' +
      '    <div class="step-progress"><i style="width:' + (st._progress || 0) + '%"></i></div>' +
      '    <div class="step-err">' + (isFailed && st._error ? esc(st._error) : '') + '</div>' +
      '  </div>' +
      '  <button class="step-del" data-step-action="' + (disabled ? 'restore' : 'delete') + '" data-idx="' + i + '" style="background:' + (disabled ? '#2f9e5b' : '#c0392b') + '">' + (disabled ? '还原' : '删除') + '</button>' +
      '</div>';
  }

  function cacheRow(elRow, html) {
    return {
      html: html,
      el: elRow,
      bar: elRow ? elRow.querySelector('.step-progress i') : null
    };
  }

  function syncRowHtml(i) {
    var stepsArr = state().get().flashPage.steps || [];
    var row = rowCache[i];
    if (!row || i < 0 || i >= stepsArr.length) return;
    var html = stepRowHtml(stepsArr[i], i);
    if (html === row.html) return;
    if (!row.el || !row.el.parentNode) { render(); return; }
    var tmp = document.createElement('div');
    tmp.innerHTML = html;
    var newEl = tmp.firstElementChild;
    if (!newEl) { render(); return; }
    row.el.parentNode.replaceChild(newEl, row.el);
    rowCache[i] = cacheRow(newEl, html);
  }

  function syncRow(i) {
    if (!el.stepsList) return;
    var stepsArr = state().get().flashPage.steps || [];
    if (typeof i !== 'number' || i < 0 || i >= stepsArr.length) return;
    if (rowCache.length !== stepsArr.length) { render(); return; }
    syncRowHtml(i);
  }

  function onStepsListClick(ev) {
    var t = ev.target;
    while (t && t !== el.stepsList) {
      if (t.dataset && t.dataset.stepAction) {
        toggleStep(Number(t.dataset.idx));
        return;
      }
      t = t.parentNode;
    }
  }

  function render() {
    if (!el.stepsList) return;
    var s = state().get();
    var fp = s.flashPage;
    var stepsArr = fp.steps || [];
    if (!stepsArr.length) {
      el.emptyHint.style.display = 'block';
      el.stepsList.innerHTML = '';
      rowCache = [];
      return;
    }
    el.emptyHint.style.display = 'none';
    if (rowCache.length !== stepsArr.length || el.stepsList.children.length !== stepsArr.length) {
      var htmls = stepsArr.map(stepRowHtml);
      el.stepsList.innerHTML = htmls.join('');
      rowCache = [];
      for (var i = 0; i < stepsArr.length; i++) {
        rowCache.push(cacheRow(el.stepsList.children[i], htmls[i]));
      }
      return;
    }
    for (var k = 0; k < stepsArr.length; k++) syncRowHtml(k);
  }

  function shortPath(p) {
    p = String(p || '');
    var i = p.lastIndexOf('/');
    return i >= 0 ? p.substring(i + 1) : p;
  }

  function toggleStep(idx) {
    var s = state().get();
    var fp = s.flashPage;
    if (s.task.status === 'running' || s.task.status === 'paused') {
      toast('任务进行中，无法修改步骤');
      return;
    }
    if (!fp.steps[idx]) return;
    var next = !fp.steps[idx].disabled;
    [fp.steps[idx], fp.parsedSteps[idx]].forEach(function (st) {
      if (!st) return;
      st.disabled = next;
      if (!next) {
        // 用户手动还原：记下来，之后改参数/重新渲染不再自动删除
        st._flashCheckRestored = true;
        st._autoDeleted = false;
      }
    });
    syncRow(idx);
  }

  function stepDisplayLabel(st) {
    if (!st) return '';
    var skySteps = steps();
    return st.customLabel || ((skySteps && skySteps.describe) ? skySteps.describe(st) : (st.label || ''));
  }

  function stepProgressLine(st) {
    if (!st) return '';
    var text = stepDisplayLabel(st);
    var pct = Math.round(st._progress || 0);
    if (pct > 0) text += ' · ' + pct + '%';
    if (st._bytesTotal > 0) {
      text += ' · 已发送 ' + formatSize(st._bytesCurrent) + ' / ' + formatSize(st._bytesTotal);
    }
    return text;
  }

  var statusTimer = null;
  function scheduleStatus() {
    if (statusTimer) return;
    statusTimer = setTimeout(function () { statusTimer = null; renderStatus(); }, 80);
  }

  function renderStatus() {
    if (!el.execStatus) return;
    var s = state().get();
    var t = s.task || {};
    var fp = s.flashPage || {};
    var total = t.total || 0;
    var completed = t.completed || 0;
    var ordinal = t.ordinal || 0;
    var main = '', sub = '';
    if (t.status === 'running') {
      main = '正在刷写 ' + ordinal + '/' + total + ' · 已完成 ' + completed + ' 步';
      sub = stepProgressLine(fp.steps && fp.steps[t.index]);
    } else if (t.status === 'paused') {
      main = '已暂停 · 第 ' + ordinal + '/' + total + ' 步';
      sub = stepProgressLine(fp.steps && fp.steps[t.index]);
    } else if (t.status === 'failed') {
      main = '第 ' + ordinal + ' 步失败 · 已完成 ' + completed + '/' + total;
      var fs = fp.steps && fp.steps[t.failedIndex];
      if (fs) {
        sub = stepDisplayLabel(fs);
        if (fs._error) sub += ' · ' + fs._error;
      }
    } else if (t.status === 'success') {
      main = '已完成 ' + total + '/' + total;
    } else if (t.status === 'cancelled') {
      main = '已终止 · 已完成 ' + completed + '/' + total;
    }
    if (!main) {
      el.execStatus.classList.remove('show');
      if (el.execStatusMain) el.execStatusMain.textContent = '';
      if (el.execStatusSub) el.execStatusSub.textContent = '';
      return;
    }
    el.execStatus.classList.add('show');
    if (el.execStatusMain) el.execStatusMain.textContent = main;
    if (el.execStatusSub) el.execStatusSub.textContent = sub;
  }

  function onStepStart(p) {
    var s = state().get();
    var fp = s.flashPage;
    if (p && fp.steps[p.index]) fp.steps[p.index]._progress = 0;
    var idx = (p && typeof p.index === 'number') ? p.index : s.task.index;
    if (idx > 0) syncRow(idx - 1);
    syncRow(idx);
    var total = (p && p.total) || s.task.total || 0;
    var completed = (p && typeof p.completed === 'number') ? p.completed : (s.task.completed || 0);
    if (total) setProgress((completed / total) * 100);
    renderStatus();
  }

  function onStepEnd(p) {
    var s = state().get();
    var total = (p && p.total) || s.task.total || 0;
    var completed = (p && typeof p.completed === 'number') ? p.completed : (s.task.completed || 0);
    if (total) setProgress((completed / total) * 100);
    syncRow((p && typeof p.index === 'number') ? p.index : s.task.index);
    renderStatus();
  }

  function updateStepProgress(p) {
    var s = state().get();
    var fp = s.flashPage;
    var i = (p && typeof p.index === 'number') ? p.index : s.task.index;
    var st = fp.steps[i];
    if (st) {
      st._progress = p.percentage || 0;
      st._bytesCurrent = p.current;
      st._bytesTotal = p.total;
      var row = rowCache[i];
      var bar = row && row.bar;
      if (bar) bar.style.width = (p.percentage || 0) + '%';
    }
    var total = s.task.total || 0;
    var completed = s.task.completed || 0;
    if (total) setProgress(((completed + (p.percentage || 0) / 100) / total) * 100);
    scheduleStatus();
  }

  function setProgress(pct) {
    pct = Math.max(0, Math.min(100, pct));
    if (el.progressBar) el.progressBar.style.width = pct + '%';
    if (el.startFill) el.startFill.style.width = pct + '%';
    if (el.progressText) el.progressText.textContent = Math.round(pct) + '%';
  }

  function renderFailedStep(step, idx, error) {
    var s = state().get();
    var fp = s.flashPage;
    if (fp.steps[idx]) {
      fp.steps[idx]._error = errMsg(error);
    }
    syncRow(idx);
    renderStatus();
    toast('失败：' + errMsg(error), 'long');
  }

  function finishExecuting(payload) {
    var status = payload && payload.status ? payload.status : payload;
    var s = state().get();
    var total = (payload && typeof payload.total === 'number') ? payload.total : (s.task.total || 0);
    var completed = (payload && typeof payload.completed === 'number') ? payload.completed : (s.task.completed || 0);
    if (status === 'success') setProgress(100);
    else if (total) setProgress((completed / total) * 100);
    else setProgress(0);
    render();
    renderStatus();
  }

  function renderReconnect(p) {
    if (p.phase === 'initial') toast('等待设备重连，请重新授权 OTG', 'long');
  }

  function syncButton(task) {
    var btn = el.startBtn;
    if (!btn) return;
    btn.classList.remove('is-running', 'is-paused');
    var label = task.status === 'running' ? '暂停刷写'
      : (task.status === 'paused' || task.status === 'failed') ? '继续刷写' : '开始刷写';
    if (el.startLabel) el.startLabel.textContent = label; else btn.textContent = label;
    if (task.status === 'running') btn.classList.add('is-running');
    else if (task.status === 'paused' || task.status === 'failed') btn.classList.add('is-paused');
    if (task.status === 'idle' || task.status === 'cancelled' || task.status === 'success') {
      if (el.startFill) el.startFill.style.width = '0%';
    }
    if (el.stopBtn) el.stopBtn.disabled = !(task.status === 'running' || task.status === 'paused' || task.status === 'failed');
    if (task.status === 'running' || task.status === 'paused') {
      if (el.parse) el.parse.disabled = true;
      if (el.pick) el.pick.disabled = true;
    } else {
      if (el.parse) el.parse.disabled = false;
      if (el.pick) el.pick.disabled = false;
    }
  }

  /* ===== 文件浏览器：直接取得脚本真实路径（不再复制到沙盒） ===== */
  var browserState = { dir: '', startRoot: '/sdcard', mode: 'script', onFile: null };  // script | parser | ota
  var browserPickHandler = null;

  async function ensureStorage() {
    var has = await bridge().hasStorageAccess();
    if (has) return true;
    var res = await root.dioxamine.showDialog({
      title: '需要存储权限',
      message: '当前没有全部存储权限，无法浏览刷机包目录。请点击「去授权」到系统「所有文件访问」页面开启后返回。',
      buttons: ['取消', '去授权']
    });
    if (res && res.buttonIndex === 1) {
      try { await root.dioxamine.fs.requestAccess(); } catch (e) {}
    }
    return await bridge().hasStorageAccess();
  }

  async function openBrowser(dir, mode, onFile) {
    var has = await ensureStorage();
    if (!has) { toast('没有存储权限，无法浏览文件', 'long'); return; }
    browserState.mode = mode || browserState.mode || 'script';
    browserState.dir = dir || browserState.startRoot;
    browserPickHandler = typeof onFile === 'function' ? onFile : null;
    browserState.onFile = browserPickHandler;
    openModal(el.browserDialog);
    if (el.browserTitle) {
      el.browserTitle.textContent = browserState.mode === 'parser'
        ? '选择解析器文件（.js）'
        : (browserState.mode === 'ota'
            ? '选择卡刷包或镜像文件夹'
            : (browserState.mode === 'dir' ? '选择输出目录' : '选择刷机脚本（.sh / .bat）'));
    }
    if (el.browserDirBar) el.browserDirBar.style.display = (browserState.mode === 'dir' || browserState.mode === 'ota') ? 'flex' : 'none';
    if (el.browserSelectDirBtn) el.browserSelectDirBtn.textContent = browserState.mode === 'ota' ? '选择当前文件夹' : '选择当前目录';
    await renderBrowser(browserState.dir);
  }

  function finishBrowserPick(path, mode) {
    var cb = browserPickHandler;
    mode = mode || browserState.mode;
    closeModal(el.browserDialog);
    browserState.onFile = null;
    browserPickHandler = null;
    if (el.browserDirBar) el.browserDirBar.style.display = 'none';
    if (cb) { try { cb(path); } catch (e) { console.error(e); } return; }
    if (mode === 'parser') installParserFromPath(path);
    else selectScriptPath(path);
  }

  async function renderBrowser(dir) {
    browserState.dir = dir;
    if (el.browserPath) el.browserPath.textContent = dir;
    if (!el.browserList) return;
    el.browserList.innerHTML = '<div class="browser-empty">加载中…</div>';
    var entries = [];
    try {
      var res = await root.dioxamine.fs.list(dir);
      entries = Array.isArray(res) ? res : (res && res.entries) || [];
    } catch (e) {
      el.browserList.innerHTML = '<div class="browser-empty">无法读取目录：' + esc(errMsg(e)) + '</div>';
      return;
    }
    if (!entries.length) {
      el.browserList.innerHTML = '<div class="browser-empty">（空目录）</div>';
      return;
    }
    // 目录在前，匹配文件在后
    var fileRe = browserState.mode === 'parser'
      ? /\.js$/i
      : (browserState.mode === 'ota' ? /\.(zip|bin)$/i : /\.(sh|bat|cmd)$/i);
    var scripts = browserState.mode === 'dir' ? [] : entries.filter(function (en) {
      return !en.isDirectory && fileRe.test(en.name || '');
    });
    var dirs = entries.filter(function (en) { return en.isDirectory; });
    var html = '';
    dirs.forEach(function (en) {
      html += '<div class="browser-row" data-browser-dir="' + esc(en.path || (dir + '/' + en.name)) + '">' +
        '<span class="b-ico">📁</span><span class="b-name">' + esc(en.name) + '</span></div>';
    });
    scripts.forEach(function (en) {
      html += '<div class="browser-row" data-browser-file="' + esc(en.path || (dir + '/' + en.name)) + '">' +
        '<span class="b-ico">📄</span><span class="b-name">' + esc(en.name) + '</span>' +
        '<span class="b-size">' + formatSize(en.size) + '</span></div>';
    });
    el.browserList.innerHTML = html || ('<div class="browser-empty">' +
      (browserState.mode === 'parser'
        ? '没有找到 .js 解析器文件'
        : (browserState.mode === 'ota'
            ? '没有找到 .zip / .bin 卡刷包（可进入镜像文件夹后点「选择当前文件夹」）'
            : (browserState.mode === 'dir' ? '（没有子文件夹，可直接选择当前目录）' : '没有找到 .sh / .bat 脚本'))) + '</div>');

    Array.prototype.forEach.call(el.browserList.querySelectorAll('[data-browser-dir]'), function (row) {
      row.addEventListener('click', function () { renderBrowser(row.dataset.browserDir); });
    });
    Array.prototype.forEach.call(el.browserList.querySelectorAll('[data-browser-file]'), function (row) {
      row.addEventListener('click', function () {
        var filePath = row.dataset.browserFile;
        var mode = browserState.mode;
        if (mode === 'dir') return;
        finishBrowserPick(filePath, mode);
      });
    });
  }

  function formatSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    if (n < 1024 * 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    return (n / 1024 / 1024 / 1024 / 1024).toFixed(2) + ' TB';
  }

  async function selectScriptPath(path) {
    try {
      var res = await root.dioxamine.fs.readText(path, 4194304);
      var s = state().get();
      s.flashPage.scriptPath = path;
      s.flashPage.scriptName = path.split('/').pop();
      s.flashPage.scriptContent = typeof res === 'string' ? res : (res && res.text) || '';
      s.flashPage.featureKey = '';
      s.flashPage.parsedSteps = [];
      s.flashPage.steps = [];
      s.flashPage.hasParams = false;
      s.flashPage.args = '';
      if (el.argsInput) el.argsInput.value = '';
      if (el.argsWrap) el.argsWrap.style.display = 'none';
      if (el.featureKey) el.featureKey.textContent = '尚未解析';
      if (el.scriptPath) el.scriptPath.textContent = path;
      render();
      log().info('线刷', '已选择脚本（真实路径）：' + path + '，脚本目录：' + path.replace(/\/[^/]*$/, ''));
      toast('已选择：' + path.split('/').pop());
    } catch (e) {
      log().error('线刷', '读取脚本失败：' + errMsg(e));
      toast('读取脚本失败：' + errMsg(e), 'long');
    }
  }

  async function pickStartRoot() {
    try {
      var roots = await bridge().fsRoots();
      var list = (roots && roots.roots) || [];
      var shared = list.find(function (r) { return r.kind === 'shared'; })
        || list.find(function (r) { return r.path === '/sdcard'; });
      if (shared) return shared.path;
      var first = list.find(function (r) { return r.readable; });
      return first ? first.path : '/sdcard';
    } catch (e) { return '/sdcard'; }
  }

  async function onPickScript() {
    try {
      await openBrowser(await pickStartRoot(), 'script');
    } catch (e) {
      if (String(errMsg(e) || '').indexOf('取消') >= 0) return;
      log().error('线刷', '选择脚本失败：' + errMsg(e));
      toast('选择失败：' + errMsg(e), 'long');
    }
  }

  function classifyContent(content, fileName) {
    var C = root.SkyFeatureComposer;
    if (!C) throw new Error('特征分类组合器未加载');
    return C.classify(content, fileName);
  }

  async function onParse() {
    var s = state().get();
    var fp = s.flashPage;
    if (!fp.scriptContent) {
      toast('请先选择刷机脚本');
      return;
    }
    try {
      log().info('线刷', '开始解析脚本…');
      var cls = classifyContent(fp.scriptContent, fp.scriptName || '');
      fp.featureKey = cls.key;
      fp.hasParams = cls.hasParams;
      if (el.featureKey) el.featureKey.textContent = cls.key || '未识别';
      var reg = registry();
      if (!reg || !reg.has(cls.key)) {
        var msg = '未匹配到解析器「' + cls.key + '」，请安装或开发 ' + cls.key + '.js';
        log().warn('线刷', msg);
        showMissingParser(cls.key, fp.scriptContent);
        return;
      }
      var ctx = {
        fileApi: root.SkyFileApi,
        extraArgs: fp.args || '',
        romDir: fp.scriptPath ? fp.scriptPath.replace(/\/[^/]*$/, '') : '',
        scriptPath: fp.scriptPath || ''
      };
      var res = await reg.run(cls.key, fp.scriptContent, ctx, {
        onChoice: function (choice) { return askChoice(choice); }
      });
      var prepared = steps().prepare(res.steps);
      if (steps().applyFlashCheckDefault) steps().applyFlashCheckDefault(prepared);
      fp.parsedSteps = prepared;
      fp.args = '';
      if (el.argsInput) el.argsInput.value = '';
      fp.steps = prepared.map(function (st) { return Object.assign({}, st, { disabled: !!st.disabled, _progress: 0 }); });
      // 参数输入框：脚本含参数占位符（%* / $@ / %1 / $1 …）时显示
      var needArgs = !!(cls.hasParams || prepared.some(hasPlaceholder));
      if (el.argsWrap) el.argsWrap.style.display = needArgs ? 'block' : 'none';
      if (el.argsInput) {
        el.argsInput.setAttribute('placeholder', '根据需求输入参数或无视');
        if (!needArgs) el.argsInput.value = '';
      }
      if (el.parserInfo) el.parserInfo.textContent = '解析器：' + res.parser + '（' + res.source + '）· 步骤 ' + fp.steps.length;
      // 解析后立即按当前参数（默认空）做一次占位符替换：
      // 否则用户按提示「无视」留空且从不触碰参数框时，字面 %* 会传给 fastboot 报错。
      applyArgs();
      log().info('线刷', '解析完成：' + cls.key + ' → ' + fp.steps.length + ' 步');
      // 交互 yield：选择
      if (prepared.some(function (x) { return x.type === 'wait_reconnect'; })) {
        bridge().dialog({
          title: '模式切换提示',
          message: '当前脚本会重启到另一模式（Fastboot / Bootloader）继续刷写，步骤列表中已自动插入「等待设备重连」步骤。',
          buttons: ['知道了']
        });
      }
    } catch (e) {
      log().error('线刷', '解析失败：' + errMsg(e));
      toast('解析失败：' + errMsg(e), 'long');
    }
  }

  function hasPlaceholder(st) {
    var S = steps();
    return !!(S && typeof S.hasPlaceholder === 'function' && S.hasPlaceholder(st));
  }

  function applyArgs() {
    var s = state().get();
    var fp = s.flashPage;
    var args = fp.args || '';
    // 文本中的占位符替换（不改变 parsedSteps 原件，从原件重新渲染）
    fp.steps = fp.parsedSteps.map(function (st) {
      var ns = steps().applyArgsToStep(st, args);
      ns.disabled = !!st.disabled;
      ns._progress = 0;
      return ns;
    });
    if (steps().applyFlashCheckDefault) steps().applyFlashCheckDefault(fp.steps);
    if (el.argsWrap) el.argsWrap.style.display = (fp.hasParams || fp.parsedSteps.some(hasPlaceholder)) ? 'block' : 'none';
    render();
  }

  function scheduleApplyArgs() {
    if (argsRaf) return;
    var run = function () { argsRaf = null; applyArgs(); };
    argsRaf = (typeof requestAnimationFrame === 'function') ? requestAnimationFrame(run) : setTimeout(run, 16);
  }

  function onArgsInput() {
    var s = state().get();
    var fp = s.flashPage;
    var val = el.argsInput ? el.argsInput.value : '';
    if (val === (fp.args || '')) return;
    fp.args = val;
    scheduleApplyArgs();
  }

  async function onStartOrToggle() {
    var ex = root.SkyExecutor;
    var status = ex.getStatus();
    var s = state().get();
    if (status === 'running') {
      ex.pause();
      return;
    }
    if (status === 'paused' || status === 'failed') {
      ex.resume();
      return;
    }
    // idle：传完整步骤列表，执行器自己跳过 disabled 步骤并统计可执行步骤数
    var allSteps = s.flashPage.steps || [];
    var enabledSteps = allSteps.filter(function (st) { return !st.disabled; });
    if (!enabledSteps.length) { toast('没有可刷写的步骤'); return; }
    var ok = await bridge().confirm('确认刷写', '将按步骤顺序刷入 ' + enabledSteps.length + ' 步，刷机有风险，请确认机型匹配且设备已在 Fastboot 模式连接。', '开始刷写', '取消');
    if (!ok) return;
    allSteps.forEach(function (st) {
      st._progress = 0;
      st._error = '';
      st._bytesCurrent = 0;
      st._bytesTotal = 0;
    });
    render();
    ex.start(allSteps).catch(function (e) {
      log().error('线刷', '执行异常：' + errMsg(e));
    });
  }

  function onStop() {
    var st = root.SkyExecutor.getStatus();
    root.SkyExecutor.stop();
    render();
    toast((st === 'running' || st === 'paused') ? '正在终止，等待当前步骤结束' : '已终止并复位');
  }

  async function onClear() {
    var s = state().get();
    if (s.task.status === 'running' || s.task.status === 'paused') { toast('任务进行中，无法清空'); return; }
    s.flashPage.steps = [];
    s.flashPage.parsedSteps = [];
    s.flashPage.featureKey = '';
    s.task.index = -1;
    s.task.failedIndex = -1;
    root.SkyExecutor.reset();
    setProgress(0);
    render();
    if (el.progressText) el.progressText.textContent = '';
    if (el.execStatus) el.execStatus.classList.remove('show');
    toast('已清空步骤');
  }

  /* ===== 解析器管理 ===== */
  function openParserManager() {
    openModal(el.parserDialog);
    renderParserList();
  }

  function renderParserList() {
    var reg = registry();
    if (!reg || !el.parserList) return;
    var list = reg.list();
    el.parserList.innerHTML = list.map(function (p) {
      var isBuiltin = p.source === 'builtin';
      return '<div class="parser-row">' +
        '<div class="parser-name">' + esc(p.key) + '</div>' +
        '<div class="parser-meta">' + (isBuiltin ? '内置' : '外部') + ' · ' + esc(p.filename) + '</div>' +
        (isBuiltin ? '<span class="parser-badge">不可卸载</span>' :
          '<button class="btn-glass small danger" data-parser-action="uninstall" data-key="' + esc(p.key) + '">卸载</button>') +
        '</div>';
    }).join('') || '<div class="hint">暂无解析器</div>';
    var nBuiltin = (typeof reg.builtinKeys === 'function') ? reg.builtinKeys().length : 0;
    el.parserList.innerHTML += '<div class="hint parser-hint">内置 ' + nBuiltin +
      ' 个特征键解析器；未匹配到的特征键不会兜底，会提示安装或开发对应的解析器；外部同名解析器优先。</div>';
  }

  async function installParserFromFile() {
    await openBrowser(await pickStartRoot(), 'parser');
  }

  /** 从真实路径安装解析器；特征键由文件名推导，可改（内置输入弹窗） */
  async function installParserFromPath(path) {
    try {
      var res = await root.dioxamine.fs.readText(path, 2097152);
      var code = typeof res === 'string' ? res : (res && res.text) || '';
      if (!code.trim()) { toast('文件为空，无法安装', 'long'); return; }
      // 安装前先校验：语法与可执行性（给用户明确的原因）
      try {
        var probe = registry().parseExternalCode(code);
        if (typeof probe !== 'function') throw new Error('解析器文件里没有找到可用的 parse 函数（应导出 parse(content, ctx)）');
      } catch (ve) {
        var msg = (ve && ve.message) ? ve.message : String(ve);
        var reason = /Unexpected end of input|Unexpected token/i.test(msg)
          ? '解析器代码不完整或有语法错误（' + msg + '）'
          : msg;
        log().error('解析器', '安装校验失败：' + reason + '（文件：' + path + '）');
        bridge().dialog({
          title: '解析器安装失败',
          message: '无法安装该解析器：\n' + reason + '\n\n请检查解析器文件是否完整、是否导出 parse(content, ctx)。',
          buttons: ['知道了']
        });
        return;
      }
      var defaultKey = String(path).split('/').pop().replace(/\.js$/i, '');
      var key = await askInput('安装解析器', '文件名 <特征键>.js；确认或修改解析器特征键：', defaultKey);
      if (key === null || key === undefined) return;
      key = String(key).trim().replace(/\.js$/i, '');
      if (!/^[a-z0-9_]+$/.test(key)) { toast('特征键只能包含小写字母、数字和下划线', 'long'); return; }
      await registry().installFromText(key, code);
      log().info('解析器', '已安装解析器：' + key + '（来源：' + path + '）');
      toast('已安装 ' + key);
      renderParserList();
      refreshInstallHint();
    } catch (e) {
      log().error('解析器', '安装失败：' + errMsg(e));
      toast('安装失败：' + errMsg(e), 'long');
    }
  }

  /** 插件内置输入弹窗（替代 window.prompt） */
  function askInput(title, hint, defaultValue) {
    return new Promise(function (resolve) {
      if (!el.inputDialog) { resolve(null); return; }
      el.inputDialogTitle.textContent = title || '输入';
      el.inputDialogHint.textContent = hint || '';
      el.inputDialogField.value = defaultValue || '';
      el.inputDialogError.textContent = '';
      openModal(el.inputDialog);
      setTimeout(function () { try { el.inputDialogField.focus(); } catch (e) {} }, 50);
      function done(v) {
        closeModal(el.inputDialog);
        el.inputDialogOk.removeEventListener('click', onOk);
        el.inputDialogCancel.removeEventListener('click', onCancel);
        el.inputDialogClose.removeEventListener('click', onCancel);
        el.inputDialogField.removeEventListener('keydown', onKey);
        resolve(v);
      }
      function onOk() { done(el.inputDialogField.value); }
      function onCancel() { done(null); }
      function onKey(ev) { if (ev.key === 'Enter') { ev.preventDefault(); onOk(); } }
      el.inputDialogOk.addEventListener('click', onOk);
      el.inputDialogCancel.addEventListener('click', onCancel);
      el.inputDialogClose.addEventListener('click', onCancel);
      el.inputDialogField.addEventListener('keydown', onKey);
    });
  }

  async function installParserFromUrl() {
    try {
      var url = await askInput('直链安装', '请输入解析器 JS 直链 URL（仅支持 http/https）：', '');
      if (url === null || url === undefined || !String(url).trim()) return;
      url = String(url).trim();
      if (!/^https?:\/\//i.test(url)) { toast('只支持 http/https 网址', 'long'); return; }
      var key = await askInput('直链安装', '请输入解析器特征键（文件名 <特征键>.js）：', '');
      if (key === null || key === undefined) return;
      key = String(key).trim().replace(/\.js$/i, '');
      if (!/^[a-z0-9_]+$/.test(key)) { toast('特征键只能包含小写字母、数字和下划线', 'long'); return; }
      var appRoot = await bridge().appRootPath();
      var dir = appRoot.replace(/\/+$/, '') + '/parsers';
      try { await root.dioxamine.fs.mkdirs(dir); } catch (e) {}
      // 先下载到临时位置，校验后再由 installFromText 写入正式解析器文件，避免重复落盘
      var tmp = dir + '/.download-' + Date.now().toString(36) + '.js';
      toast('正在下载解析器…', 'long');
      try {
        await root.dioxamine.http.download(url, tmp, { overwrite: true });
        var res = await root.dioxamine.fs.readText(tmp, 2097152);
        var code = typeof res === 'string' ? res : (res && res.text) || '';
        if (!code.trim()) { toast('下载的文件为空，无法安装', 'long'); return; }
        await registry().installFromText(key, code);
      } finally {
        try { await root.dioxamine.fs.delete(tmp, false); } catch (_) {}
      }
      toast('已安装 ' + key);
      renderParserList();
      refreshInstallHint();
    } catch (e) {
      log().error('解析器', '直链安装失败：' + errMsg(e));
      toast('直链安装失败：' + errMsg(e), 'long');
    }
  }

  async function onUninstallParser(key) {
    var ok = await bridge().confirm('卸载解析器', '确定卸载外部解析器 ' + key + '？', '卸载', '取消');
    if (!ok) return;
    try {
      await registry().remove(key);
      toast('已卸载 ' + key);
      renderParserList();
    } catch (e) {
      toast('卸载失败：' + errMsg(e), 'long');
    }
  }

  function showMissingParser(key, content) {
    var s = state().get();
    s.flashPage.missingKey = key;
    var msg = '未匹配到解析器「' + key + '」，请安装或开发 ' + key + '.js';
    openModal(el.parserDialog);
    renderParserList();
    refreshInstallHint(key);
  }

  function refreshInstallHint(missingKey) {
    // 在解析器弹窗里追加提示区块
    var hint = el.parserList && el.parserList.parentNode ? el.parserList.parentNode.querySelector('.parser-hint') : null;
    if (!hint) {
      hint = document.createElement('div');
      hint.className = 'parser-hint';
      el.parserList.parentNode.insertBefore(hint, el.parserList);
    }
    if (!missingKey) { hint.innerHTML = ''; return; }
    hint.innerHTML = '<div class="warn-text">未匹配到解析器「' + esc(missingKey) + '」，请安装或开发 ' + esc(missingKey) + '.js</div>' +
      '<button class="btn-glass small" id="missingCopyBtn">复制 AI 提示词</button>';
    var btn = document.getElementById('missingCopyBtn');
    if (btn) btn.addEventListener('click', function () { copyAiPrompt(missingKey); });
  }

  /* ===== 指南 / 提示词 ===== */
  async function loadGuide() {
    if (root.SkyParserGuide && root.SkyParserGuide.text) return root.SkyParserGuide.text;
    var appRoot = await bridge().appRootPath();
    var tries = [
      'file:///android_asset/plugin/docs/parser-guide.md',
      (appRoot ? appRoot.replace(/\/+$/, '') : '') + '/docs/parser-guide.md'
    ];
    for (var i = 0; i < tries.length; i++) {
      try {
        var res = await fetch(tries[i]);
        if (res && res.ok) {
          root.SkyParserGuide = root.SkyParserGuide || {};
          root.SkyParserGuide.text = await res.text();
          return root.SkyParserGuide.text;
        }
      } catch (e) {}
    }
    return (root.SkyParserGuide && root.SkyParserGuide.text) || '';
  }

  async function openGuide() {
    openModal(el.guideDialog);
    var text = await loadGuide();
    if (el.guideBody) el.guideBody.textContent = text || '（指南未加载：请通过根目录 docs/parser-guide.md 提供）';
  }

  async function exportGuide() {
    try {
      var text = await loadGuide();
      if (!text) throw new Error('指南内容为空');
      var target = await root.dioxamine.requestFilePicker('create');
      if (!target || !target.requestId) return;
      var appRoot = await bridge().appRootPath();
      var tmpDir = appRoot.replace(/\/+$/, '') + '/export';
      try { await root.dioxamine.fs.mkdirs(tmpDir); } catch (e) {}
      var tmp = tmpDir + '/parser-guide.md';
      await root.dioxamine.fs.writeText(tmp, text);
      await root.dioxamine.fs.exportUri(tmp, target.requestId);
      toast('指南已导出');
    } catch (e) {
      toast('导出失败：' + errMsg(e), 'long');
    }
  }

  async function buildAiPrompt(key, content) {
    var guide = await loadGuide();
    var k = key || state().get().flashPage.missingKey || state().get().flashPage.featureKey || '<特征键>';
    var script = content || state().get().flashPage.scriptContent || '<脚本内容>';
    return '你是「天树刷机」插件（Dioxamine WebView JS 环境）的解析器开发者。\n' +
      '请严格照以下《解析器开发指南》编写一个解析器：\n\n' +
      '【待开发解析器名（特征键）】' + k + '\n' +
      '【目标脚本内容】\n' + script + '\n\n' +
      '要求：\n' +
      '1. 解析器文件名必须为 ' + k + '.js，导出 parse(content, ctx)；\n' +
      '2. 通配符用 ctx.fileApi.glob() 展开为真实绝对路径；\n' +
      '3. 相对路径用 ctx.romDir 拼接；占位符（%*、$@ 等）保留不自行替换；\n' +
      '4. 输出步骤对象格式严格按指南的 Step 模型（type/partition/file/prefixParams/target/...）；\n' +
      '5. 仅返回 .js 文件完整代码，不要解释。\n\n' +
      '《解析器开发指南》全文：\n' + guide;
  }

  async function copyAiPrompt(explicitKey) {
    var s = state().get();
    var key = explicitKey || s.flashPage.missingKey || s.flashPage.featureKey;
    var promptText = await buildAiPrompt(key);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(promptText);
      } else {
        var ta = document.createElement('textarea');
        ta.value = promptText; document.body.appendChild(ta); ta.select();
        document.execCommand('copy'); document.body.removeChild(ta);
      }
      toast('已复制 AI 提示词');
      log().info('解析器', '已复制 AI 提示词（' + key + '）');
    } catch (e) {
      toast('复制失败：' + errMsg(e), 'long');
    }
  }

  /* ===== 交互选择弹窗 ===== */
  function askChoice(choice) {
    return new Promise(function (resolve) {
      pendingChoice = choice;
      resolveChoice = resolve;
      if (!el.choiceDialog) { resolve(0); return; }
      el.choicePrompt.textContent = choice.prompt || '请选择';
      el.choiceOptions.innerHTML = '';
      (choice.options || []).forEach(function (opt, i) {
        var btn = document.createElement('button');
        btn.className = 'btn-glass';
        btn.textContent = opt;
        btn.addEventListener('click', function () {
          closeModal(el.choiceDialog);
          pendingChoice = null;
          var r = resolveChoice; resolveChoice = null;
          log().info('线刷', '用户选择：' + (i + 1) + ' · ' + opt);
          if (r) r(i);
        });
        el.choiceOptions.appendChild(btn);
      });
      openModal(el.choiceDialog);
    });
  }

  var resolveChoice = null;

  root.SkyFlashPage = {
    initUI: initUI,
    render: render,
    onPickScript: onPickScript,
    onParse: onParse,
    openParserManager: openParserManager,
    classifyContent: classifyContent,
    copyAiPrompt: copyAiPrompt,
    openBrowser: openBrowser,
    pickStartRoot: pickStartRoot,
    ensureStorage: ensureStorage,
    selectScriptPath: selectScriptPath,
    installParserFromPath: installParserFromPath
  };
})(typeof window !== 'undefined' ? window : globalThis);
