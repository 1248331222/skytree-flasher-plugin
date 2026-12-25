/* 天树刷机 · 设备页 */
(function (root) {
  'use strict';
  function errMsg(e) {
    if (root.SkyErrors && root.SkyErrors.errText) return root.SkyErrors.errText(e);
    return (e && e.message) ? e.message : String(e);
  }

  var el = {};
  var started = false;
  var pollTimer = null;
  var dataBusy = false;
  var taskHooked = false;
  var wasTaskActive = false;

  function $(id) { return document.getElementById(id); }
  function state() { return root.SkyState; }
  function bridge() { return root.SkyBridge; }
  function log() { return root.SkyLogger; }

  function initUI() {
    if (started) return;
    started = true;
    el = {
      mode: $('devMode'),
      slot: $('devSlot'),
      lock: $('devLock'),
      hint: $('devHint'),
      slotA: $('devSlotA'),
      slotB: $('devSlotB'),
      wipeBtn: $('devWipeBtn'),
      formatDataBtn: $('devFormatDataBtn'),
      wipeHint: $('devWipeHint'),
      restartBtns: document.querySelectorAll('[data-reboot-target]'),
      prep: $('devPrep'),
      sponsorBtn: $('devSponsorBtn'),
      sponsorDialog: $('sponsorDialog'),
      sponsorClose: $('sponsorCloseBtn')
    };
    (el.restartBtns || []).forEach(function (btn) {
      btn.addEventListener('click', function () {
        rebootTo(btn.dataset.rebootTarget);
      });
    });
    el.slotA && el.slotA.addEventListener('click', function () { switchSlot('a'); });
    el.slotB && el.slotB.addEventListener('click', function () { switchSlot('b'); });
    el.wipeBtn && el.wipeBtn.addEventListener('click', function () { wipeData('double'); });
    el.formatDataBtn && el.formatDataBtn.addEventListener('click', function () { wipeData('format'); });
    el.sponsorBtn && el.sponsorBtn.addEventListener('click', function () {
      el.sponsorDialog && el.sponsorDialog.classList.add('show');
    });
    el.sponsorClose && el.sponsorClose.addEventListener('click', function () {
      el.sponsorDialog && el.sponsorDialog.classList.remove('show');
    });
    el.sponsorDialog && el.sponsorDialog.addEventListener('click', function (ev) {
      if (ev.target === el.sponsorDialog) el.sponsorDialog.classList.remove('show');
    });
  }

  function render(conn) {
    var c = conn || state().get().connection;
    var modeText = c.mode === 'fastboot' ? 'Fastboot' : (c.mode === 'adb' ? 'ADB' : '未连接');
    if (el.mode) el.mode.textContent = modeText;
    if (el.slot) el.slot.textContent = c.slot ? String(c.slot).toUpperCase() : '未知';
    if (el.lock) el.lock.textContent = c.lock === 'unlocked' ? '已解锁' : c.lock === 'locked' ? '未解锁' : '未知';

    var connected = c.mode !== 'disconnected';
    if (el.hint) {
      el.hint.textContent = connected ? '' : '未连接设备，请先在 App 中连接目标机（ADB / Fastboot），再点击顶部【检测】。';
    }
    // 无设备时禁用按钮
    (el.restartBtns || []).forEach(function (btn) { btn.disabled = !connected; });
    if (el.slotA) el.slotA.disabled = !(c.mode === 'fastboot');
    if (el.slotB) el.slotB.disabled = !(c.mode === 'fastboot');
    syncDataButtons(c.mode);
  }

  function syncDataButtons(mode) {
    var disabled = mode !== 'fastboot' || dataBusy;
    if (el.wipeBtn) el.wipeBtn.disabled = disabled;
    if (el.formatDataBtn) el.formatDataBtn.disabled = disabled;
  }

  function setWipeHint(text, tone) {
    if (!el.wipeHint) return;
    el.wipeHint.textContent = text || '';
    el.wipeHint.className = 'wipe-hint' + (tone ? ' ' + tone : '');
  }

  var refreshPromise = null;

  async function doRefresh() {
    var b = bridge();
    var st = state();
    var active = await Promise.all([b.adbActive(), b.fastbootActive()]);
    var adb = caches.adb = active[0];
    var fb = caches.fb = active[1];
    var mode = 'disconnected';
    if (fb) mode = 'fastboot'; else if (adb) mode = 'adb';
    var vars = mode === 'fastboot' ? await b.fastbootVars() : {};
    var slot = vars['current-slot'] || vars['slot'] || null;
    var lockRaw = vars['unlocked'] || vars['device-state'] || vars['secure'] || vars['verified'] || null;
    var lock = 'unknown';
    if (lockRaw != null) {
      var lr = String(lockRaw).toLowerCase();
      if (/yes|true|unlocked/.test(lr)) lock = 'unlocked';
      else if (/no|false|locked/.test(lr)) lock = 'locked';
    }
    var model = '';
    if (mode === 'adb') model = (adb && (adb.model || adb.label)) || '';
    if (mode === 'fastboot') model = (fb && (fb.deviceName || fb.label)) || vars['product'] || '';
    st.setConnection({ mode: mode, adb: adb, fastboot: fb, vars: vars, slot: slot, lock: lock, model: model });
    render();
    return { mode: mode, adb: adb, fastboot: fb, vars: vars };
  }

  /** 带重入保护的刷新：上一轮未返回时复用同一 Promise（force=true 时等它结束后再刷一次） */
  function refresh(force) {
    if (refreshPromise) {
      if (!force) return refreshPromise;
      return refreshPromise.catch(function () {}).then(function () { return refresh(true); });
    }
    refreshPromise = doRefresh().then(function (r) { refreshPromise = null; return r; },
      function (e) { refreshPromise = null; throw e; });
    return refreshPromise;
  }

  var caches = { adb: null, fb: null };

  function isTaskActive() {
    var t = state().get().task;
    return !!(t && (t.status === 'running' || t.status === 'paused'));
  }

  function hookTaskRefresh() {
    if (taskHooked) return;
    taskHooked = true;
    state().on('task', function (t) {
      var active = !!(t && (t.status === 'running' || t.status === 'paused'));
      if (wasTaskActive && !active) refresh(true).catch(function () {});
      wasTaskActive = active;
    });
  }

  function startPolling() {
    if (pollTimer) return;
    hookTaskRefresh();
    refresh().catch(function () {});
    pollTimer = setInterval(function () {
      if (document.hidden) return;
      // 刷机任务执行期间暂停轮询，避免与 fastboot 操作竞争；任务结束后自动刷新
      if (isTaskActive()) return;
      refresh().catch(function () {});
    }, 1500);
  }
  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  async function rebootTo(target) {
    var c = state().get().connection;
    if (c.mode === 'disconnected') { root.SkyBridge.toast('请先连接设备'); return; }
    var labelMap = { system: '系统', recovery: 'REC', bootloader: 'BOOTLOADER', fastboot: 'FASTBOOT' };
    var ok = await bridge().confirm('确认重启', '将设备重启到【' + (labelMap[target] || target) + '】模式，确定继续？', '重启', '取消');
    if (!ok) return;
    try {
      if (c.mode === 'adb') {
        // fastboot 目标进入 fastbootd（用户空间 fastboot），不是 bootloader
        var cmdMap = { system: 'reboot', recovery: 'reboot recovery', bootloader: 'reboot bootloader', fastboot: 'reboot fastboot' };
        var res = await bridge().shell(cmdMap[target] || 'reboot');
        log().info('设备', 'ADB 重启到 ' + target + '：' + JSON.stringify(res && res.exitCode));
      } else {
        var t = target === 'fastboot' ? 'fastboot' : target;
        await root.dioxamine.fastboot.reboot(t);
        log().info('设备', 'Fastboot 重启到 ' + t + (t === 'fastboot' ? '（fastbootd）' : ''));
      }
      bridge().toast('已发送重启指令');
      setTimeout(function () { refresh(true).catch(function () {}); }, 1200);
    } catch (e) {
      log().error('设备', '重启失败：' + errMsg(e));
      bridge().toast('重启失败：' + errMsg(e), 'long');
    }
  }

  async function switchSlot(slot) {
    var c = state().get().connection;
    if (c.mode !== 'fastboot') { bridge().toast('仅 Fastboot 模式可切换卡槽'); return; }
    var ok = await bridge().confirm('确认切换卡槽', '将设备切换到 ' + String(slot).toUpperCase() + ' 槽并重启，确定继续？', '切换', '取消');
    if (!ok) return;
    try {
      await root.dioxamine.fastboot.setActiveSlot(slot);
      log().info('设备', '切换卡槽到 ' + slot);
      bridge().toast('已切换到 ' + String(slot).toUpperCase() + ' 槽');
      await refresh(true);
    } catch (e) {
      log().error('设备', '切换卡槽失败：' + errMsg(e));
      bridge().toast('切换失败：' + errMsg(e), 'long');
    }
  }

  async function runFastbootCommand(argv) {
    var d = root.dioxamine;
    if (!d || !d.fastboot || typeof d.fastboot.exec !== 'function') {
      throw new Error('当前宿主不支持 fastboot.exec（需要 Dioxamine 增强版 v0.0.7+）');
    }
    var command = 'fastboot ' + argv.join(' ');
    log().info('设备', '执行：' + command);
    var res = await d.fastboot.exec(argv, {
      onOutput: function (text) {
        if (text) log().info('设备', String(text));
      }
    });
    if (res && Array.isArray(res.warnings)) {
      res.warnings.forEach(function (w) {
        if (w) log().warn('设备', String(w));
      });
    }
    if (res && typeof res.exitCode === 'number' && res.exitCode !== 0) {
      var msg = (res.stderr || '').trim() || (res.stdout || '').trim() || '设备返回失败';
      var err = new Error(msg);
      err.code = 'DEVICE_FAIL';
      throw err;
    }
    log().info('设备', '完成：' + command);
    return res;
  }

  async function wipeData(kind) {
    if (dataBusy) return;
    var isFormat = kind === 'format';
    var c = state().get().connection;
    if (c.mode !== 'fastboot') {
      bridge().toast('仅 Fastboot 模式可执行数据清理');
      return;
    }
    var ok = await bridge().confirm(
      isFormat ? '确认格式化 data' : '确认双清',
      isFormat
        ? '将依次执行：\nfastboot -w（依次擦除 userdata、cache、metadata）\nfastboot format userdata\n\n这会清除用户数据、缓存与 metadata，且无法恢复。确定继续？'
        : '将依次执行：\nfastboot erase data\nfastboot erase cache\n\n这会清除用户数据与缓存，且无法恢复。确定继续？',
      isFormat ? '格式化' : '双清',
      '取消'
    );
    if (!ok) return;

    c = state().get().connection;
    if (c.mode !== 'fastboot') {
      bridge().toast('设备已离开 Fastboot 模式，已取消');
      return;
    }

    // 宿主 v0.0.36 起 -w 已包含 erase userdata / cache / metadata，不再重复 erase metadata
    var commands = isFormat
      ? [['-w'], ['format', 'userdata']]
      : [['erase', 'data'], ['erase', 'cache']];
    dataBusy = true;
    syncDataButtons(c.mode);
    try {
      for (var i = 0; i < commands.length; i++) {
        var label = 'fastboot ' + commands[i].join(' ');
        setWipeHint('正在执行 ' + (i + 1) + '/' + commands.length + '：' + label, 'running');
        await runFastbootCommand(commands[i]);
      }
      var doneText = isFormat ? '格式化 data 完成，请重启到系统。' : '双清完成，请重启到系统。';
      setWipeHint(doneText, 'ok');
      log().info('设备', doneText);
      bridge().toast(isFormat ? '格式化 data 完成' : '双清完成');
      // 刷新失败不能反过来把已成功的清理操作标记为失败；强制重读，避免拿到清理前开始的轮询结果
      try { await refresh(true); } catch (_) {}
    } catch (e) {
      var msg = errMsg(e);
      setWipeHint((isFormat ? '格式化 data 失败：' : '双清失败：') + msg, 'err');
      log().error('设备', (isFormat ? '格式化 data 失败：' : '双清失败：') + msg);
      bridge().toast((isFormat ? '格式化失败：' : '双清失败：') + msg, 'long');
    } finally {
      dataBusy = false;
      syncDataButtons(state().get().connection.mode);
    }
  }

  root.SkyDevicePage = {
    initUI: initUI,
    render: render,
    refresh: refresh,
    startPolling: startPolling,
    stopPolling: stopPolling
  };
})(typeof window !== 'undefined' ? window : globalThis);
