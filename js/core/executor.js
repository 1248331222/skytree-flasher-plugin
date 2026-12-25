/* 天树刷机 · 步骤执行引擎 */
(function (root) {
  'use strict';

  var CFG = {
    waitReconnectInitialMs: 3000,
    waitReconnectPollMs: 3000,
    waitReconnectTimeoutMs: 150000,
    waitReconnectSettleMs: 2000
  };

  var status = 'idle';
  var running = false;
  var steps = [];
  var index = -1;
  var paused = false;
  var cancelRequested = false;
  var failedIndex = -1;
  var totalExecutable = 0;
  var completedCount = 0;
  var doneIndices = [];
  var doneSet = new Set();
  var ordinalCache = [];
  var pauseWaiters = [];
  var decisionWaiters = [];
  var listeners = {};

  function log() { return root.SkyLogger || { info: function () {}, warn: function () {}, error: function () {} }; }
  function state() { return root.SkyState; }
  function bridge() { return root.SkyBridge; }

  function on(evt, fn) {
    (listeners[evt] = listeners[evt] || []).push(fn);
    return function () {
      var arr = listeners[evt] || [];
      var i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    };
  }
  function emit(evt, payload) {
    (listeners[evt] || []).slice().forEach(function (fn) {
      try { fn(payload); } catch (e) { console.error(e); }
    });
  }

  function isEnabled(step) { return !!(step && !step.disabled); }

  /** 当前 index 在「可执行步骤」中的 1 基序号 */
  function executableOrdinal(idx) {
    if (idx < 0) return 0;
    if (ordinalCache.length) {
      if (idx >= ordinalCache.length) idx = ordinalCache.length - 1;
      return ordinalCache[idx] || 0;
    }
    var n = 0;
    for (var i = 0; i <= idx && i < steps.length; i++) {
      if (isEnabled(steps[i])) n++;
    }
    return n;
  }

  function buildOrdinalCache() {
    ordinalCache = new Array(steps.length);
    var n = 0;
    for (var i = 0; i < steps.length; i++) {
      if (isEnabled(steps[i])) n++;
      ordinalCache[i] = n;
    }
  }

  function syncState(extra) {
    var st = state();
    if (!st) return;
    var total = totalExecutable;
    var progress = status === 'success' ? 1 : (total ? Math.max(0, Math.min(1, completedCount / total)) : 0);
    st.setTask(Object.assign({
      status: status,
      steps: steps,
      index: index,
      failedIndex: failedIndex,
      total: total,
      completed: completedCount,
      done: doneIndices.slice(),
      ordinal: index >= 0 ? executableOrdinal(index) : 0,
      progress: progress
    }, extra || {}));
  }

  function setStatus(s) {
    status = s;
    syncState();
  }

  function abort(name, message) {
    var e = new Error(message || '用户中止');
    e.name = name || 'AbortError';
    return e;
  }

  function waitUnpaused() {
    if (!paused || cancelRequested) return Promise.resolve();
    return new Promise(function (resolve) { pauseWaiters.push(resolve); });
  }
  function releasePauseWaiters() {
    var w = pauseWaiters; pauseWaiters = [];
    w.forEach(function (r) { r(); });
  }

  function waitDecision() {
    if (cancelRequested) return Promise.resolve('stop');
    return new Promise(function (resolve) { decisionWaiters.push(resolve); });
  }
  function releaseDecision(v) {
    var w = decisionWaiters; decisionWaiters = [];
    w.forEach(function (r) { r(v); });
  }

  function hasPlaceholder(step) {
    var S = root.SkySteps;
    return !!(S && typeof S.hasPlaceholder === 'function' && S.hasPlaceholder(step));
  }

  function sleep(ms) {
    return new Promise(function (resolve) {
      var end = Date.now() + ms;
      function tick() {
        if (cancelRequested) return resolve();
        var left = end - Date.now();
        if (left <= 0) return resolve();
        setTimeout(tick, Math.min(left, 200));
      }
      tick();
    });
  }

  function requireFastboot() {
    var b = bridge();
    if (!b) throw new Error('Bridge 未就绪');
    return b.raw();
  }


  function capsNow() {
    var b = root.SkyBridge;
    if (!b) return {};
    try {
      var h = b.hostCapabilities && b.hostCapabilities();
      if (h) return h;
      return b.caps ? b.caps() : {};
    } catch (e) { return {}; }
  }

  /** 把字符串按空白切分成 token（支持单/双引号与反斜杠转义） */
  function splitCommand(text) {
    var out = [], cur = '', quote = null;
    var s = String(text == null ? '' : text);
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (quote) {
        if (ch === quote) { quote = null; }
        else if (ch === '\\' && quote === '"' && i + 1 < s.length) { cur += s[++i]; }
        else cur += ch;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === '\\' && i + 1 < s.length) { cur += s[++i]; continue; }
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        if (cur) { out.push(cur); cur = ''; }
        continue;
      }
      cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  }

  /** 前缀参数：放在 fastboot 命令动作之前（--disable-verity / -S 64M / --slot=a …） */
  function prefixFlags(step) {
    var flags = [];
    if (step.prefixParams) flags = flags.concat(Array.isArray(step.prefixParams) ? step.prefixParams : splitCommand(step.prefixParams));
    return flags.filter(function (f) { return !!f; });
  }

  /** 附加参数：放在 flash 命令之后（fastboot flash <分区> <文件> [params]） */
  function trailingParams(step) {
    var flags = [];
    if (step.params) flags = flags.concat(Array.isArray(step.params) ? step.params : splitCommand(step.params));
    return flags.filter(function (f) { return !!f; });
  }

  /** 把 raw 步骤转成 exec 可用的 argv */
  function rawArgv(step) {
    var raw = String(step.raw || step.command || '').trim();
    if (!raw) return null;
    if (/^fastboot\s+/i.test(raw)) raw = raw.replace(/^fastboot\s+/i, '');
    // 若仍是 wire 形态（command:part:size），转成 CLI 形态
    if (/^[a-z-]+:[^\s]+$/i.test(raw)) {
      var segs = raw.split(':');
      return [segs[0]].concat(segs.slice(1).filter(function (x) { return x !== ''; }));
    }
    return splitCommand(raw);
  }

  /** 生成 exec 的 argv；返回 null 表示该步骤不走 fastboot（如 ADB） */
  function buildExecArgv(step) {
    switch (step.type) {
      case 'flash':
        return prefixFlags(step).concat(['flash', step.partition, step.file], trailingParams(step));
      case 'erase':
        return prefixFlags(step).concat(['erase', step.partition], trailingParams(step));
      case 'format':
        return prefixFlags(step).concat(['format', step.partition], trailingParams(step));
      case 'reboot': {
        var t = String(step.target || 'system').toLowerCase();
        if (t === 'fastbootd') t = 'fastboot';
        return ['reboot', t];
      }
      case 'set_active':
        return ['set_active', step.slot || step.partition];
      case 'raw':
        return rawArgv(step);
      default:
        return null;
    }
  }

  /** 统一走 fastboot.exec（v0.0.7）。返回宿主的 { exitCode, stdout, stderr, warnings } */
  async function runExec(step) {
    var b = bridge();
    var d = requireFastboot();
    var caps = capsNow();
    if (!d || !d.fastboot || typeof d.fastboot.exec !== 'function') {
      throw new Error('当前宿主不支持 fastboot.exec（需要 Dioxamine 增强版 v0.0.7 及以上）');
    }
    var argv = buildExecArgv(step);
    if (!argv || !argv.length) throw new Error('无法为该步骤生成 fastboot 命令');
    var dev = await b.fastbootActive();
    if (!dev) throw new Error('当前没有已连接的 Fastboot 设备，请先在 App 中连接并进入 Fastboot 模式');

    var res;
    try {
      res = await d.fastboot.exec(argv, {
        onOutput: function (text) {
          if (text) log().info('执行器', String(text));
        },
        onProgress: function (p) {
          var pct = p && typeof p.percentage === 'number' ? p.percentage : 0;
          emit('stepProgress', {
            step: step,
            index: index,
            percentage: pct,
            current: p ? p.current : undefined,
            total: p ? p.total : undefined,
            status: p ? p.status : undefined,
            raw: p
          });
        }
      });
    } catch (e) {
      throw e;
    }
    if (res && Array.isArray(res.warnings)) {
      res.warnings.forEach(function (w) { if (w) log().warn('执行器', String(w)); });
    }
    if (res && typeof res.exitCode === 'number' && res.exitCode !== 0) {
      var msg = (res.stderr || '').trim() || (res.stdout || '').trim() || '设备返回失败';
      var err = new Error(msg);
      err.code = 'DEVICE_FAIL';
      err.stdout = res.stdout || '';
      throw err;
    }
    return res;
  }

  async function execFlash(step) {
    // 主通道：fastboot.exec（参数化 CLI 语义，--disable-verity / -S / --slot 等都由宿主处理）
    await runExec(step);
  }

  async function execErase(step) {
    await runExec(step);
  }

  async function execFormat(step) {
    await runExec(step);
  }

  async function execReboot(step) {
    // ADB 模式：走 shell reboot（不经过 fastboot.exec）
    var dev = await bridge().fastbootActive();
    if (!dev) {
      var d = requireFastboot();
      var adb = await bridge().adbActive();
      if (adb && d && d.adb && d.adb.shellExec) {
        var target = String(step.target || 'system').toLowerCase();
        // fastboot / fastbootd 目标：reboot fastboot 进入 fastbootd，不是 reboot bootloader
        var cmds = {
          system: 'reboot',
          recovery: 'reboot recovery',
          bootloader: 'reboot bootloader',
          fastboot: 'reboot fastboot',
          fastbootd: 'reboot fastboot'
        };
        await d.adb.shellExec(cmds[target] || 'reboot');
        return;
      }
      throw new Error('当前没有已连接的设备，请先在 App 中连接并进入 Fastboot 模式');
    }
    await runExec(step);
  }

  async function execSetActive(step) {
    await runExec(step);
  }

  async function execRaw(step) {
    var d = requireFastboot();
    if (step.adapter === 'adb') {
      var cmds = splitCommand(String(step.raw || step.command || '').replace(/^adb\s+/i, ''));
      if (!cmds.length) throw new Error('原始命令为空');
      var adb = await bridge().adbActive();
      if (!adb) throw new Error('当前没有已连接的 ADB 设备，请先在 App 中连接并开启 USB 调试');
      if (!d || !d.adb || !d.adb.shellExec) throw new Error('当前宿主不支持 ADB shell');
      var joined = cmds.join(' ');
      if (cmds[0].toLowerCase() === 'shell') joined = cmds.slice(1).join(' ');
      await d.adb.shellExec(joined);
      return;
    }
    // fastboot：交给 exec 做 CLI 语义执行
    await runExec(step);
  }

  function isAllowedRaw(cmd) {
    var c = String(cmd || '').trim();
    return /^(getvar:|oem\s|flashing\s|set_active:|erase:|delete-logical-partition:|create-logical-partition:|resize-logical-partition:|update-super|snapshot-update:|devices$|continue$|shutdown$|reboot(-|$)|-w$)/i.test(c);
  }

  async function execWait(step) {
    await sleep(Math.max(0, Number(step.ms) || 0));
  }

  async function execWaitReconnect(step) {
    var b = bridge();
    var c = CFG;
    log().info('执行器', '等待设备重连（' + (step.target || '') + '）：先等待 ' + (c.waitReconnectInitialMs / 1000) + ' 秒');
    emit('reconnectWait', { phase: 'initial', target: step.target });
    b.toast('等待设备重连，请重新授权 OTG', 'long');
    await sleep(c.waitReconnectInitialMs);
    if (cancelRequested) throw abort();

    var caps = capsNow();
    var d = requireFastboot();
    var canWait = !!(caps.waitForDevice && d && d.fastboot && typeof d.fastboot.waitForDevice === 'function');

    if (canWait) {
      var remaining = c.waitReconnectTimeoutMs;
      try {
        emit('reconnectWait', { phase: 'poll', target: step.target, elapsed: 0 });
        var dev = await d.fastboot.waitForDevice(remaining);
        // waitForDevice 超时返回 null/undefined 时视为未重连，不能当作成功
        var okDev = !!dev && dev.connected !== false;
        if (okDev) {
          log().info('执行器', '检测到设备重连，等待 ' + (c.waitReconnectSettleMs / 1000) + ' 秒后继续');
          emit('reconnectWait', { phase: 'connected', target: step.target });
          await sleep(c.waitReconnectSettleMs);
          if (cancelRequested) throw abort();
          return;
        }
        throw new Error('重连失败，请确认');
      } catch (e) {
        if (e && e.code === 'CANCELLED') throw abort();
        var err = new Error('重连失败，请确认');
        err.stepIndex = index;
        err.cause = e;
        throw err;
      }
    }

    // 旧宿主兜底：3 秒轮询
    var start = Date.now();
    while (Date.now() - start < c.waitReconnectTimeoutMs) {
      if (cancelRequested) throw abort();
      var dev2 = await b.fastbootActive();
      if (dev2) {
        log().info('执行器', '检测到设备重连，等待 ' + (c.waitReconnectSettleMs / 1000) + ' 秒后继续');
        emit('reconnectWait', { phase: 'connected', target: step.target });
        await sleep(c.waitReconnectSettleMs);
        return;
      }
      var left = c.waitReconnectTimeoutMs - (Date.now() - start);
      log().info('执行器', '未检测到设备，' + Math.min(c.waitReconnectPollMs, left) / 1000 + ' 秒后重试');
      emit('reconnectWait', { phase: 'poll', target: step.target, elapsed: Date.now() - start });
      await sleep(Math.min(c.waitReconnectPollMs, Math.max(0, left)));
    }
    var err2 = new Error('重连失败，请确认');
    err2.stepIndex = index;
    throw err2;
  }

  function dirOf(p) {
    var s = String(p || '');
    var i = s.lastIndexOf('/');
    if (i > 0) return s.slice(0, i);
    if (i === 0) return '/';
    return '';
  }

  async function execDecompress(step) {
    var d = requireFastboot();
    if (!d || !d.archive || !d.archive.extract) throw new Error('当前宿主不支持解压');
    var fmt = String(step.format || '').toLowerCase();
    if (fmt === 'zstd' || fmt === '7z' || fmt === 'zip') {
      if (fmt === 'zstd' || fmt === '7z') {
        // 宿主只支持 zip/tar/gz
        var det = d.archive.detect ? await d.archive.detect(step.inputFile) : null;
        if (!det || !det.supported) throw new Error('当前宿主不支持 ' + fmt + ' 解压');
      }
      var dest = step.outputDir || (step.outputFile ? dirOf(step.outputFile) : '') || dirOf(step.inputFile) || '.';
      await d.archive.extract(step.inputFile, dest, { overwrite: true });
      if (step.outputFile) {
        var exists = await root.SkyFileApi.exists(step.outputFile);
        if (!exists) throw new Error('解压后未找到 ' + step.outputFile);
      }
      return;
    }
    throw new Error('未知解压格式：' + fmt);
  }

  async function executeStep(step) {
    if (step.safe) {
      // 执行期间不再弹确认框：safe 仅保留为风险标记，直接执行并记日志
      log().info('执行器', '已关闭安全确认，直接执行：' + (step.label || step.type));
    }
    if (hasPlaceholder(step)) {
      log().warn('执行器', '步骤含未填写的占位符，按空参数继续：' + (step.placeholder || step.label || ''));
    }
    switch (step.type) {
      case 'flash': return await execFlash(step);
      case 'erase': return await execErase(step);
      case 'format': return await execFormat(step);
      case 'reboot': return await execReboot(step);
      case 'set_active': return await execSetActive(step);
      case 'raw': return await execRaw(step);
      case 'wait': return await execWait(step);
      case 'wait_reconnect': return await execWaitReconnect(step);
      case 'confirm': {
        // 确认类步骤自动通过，不弹窗
        log().info('执行器', '已自动确认：' + (step.label || step.message || '确认步骤'));
        return;
      }
      case 'decompress': return await execDecompress(step);
      default: throw new Error('未知步骤类型：' + step.type);
    }
  }

  async function run() {
    running = true;
    try {
      while (index + 1 < steps.length) {
        if (cancelRequested) return await finish('cancelled');
        if (paused) {
          await waitUnpaused();
          continue;
        }
        index++;
        var step = steps[index];
        syncState();
        if (step.disabled) {
          log().info('执行器', '跳过已删除步骤：' + step.label);
          emit('stepEnd', { step: step, index: index, skipped: true, total: totalExecutable, completed: completedCount });
          continue;
        }
        var curOrdinal = executableOrdinal(index);
        emit('stepStart', { step: step, index: index, ordinal: curOrdinal, total: totalExecutable, completed: completedCount });
        log().info('执行器', '开始：' + step.label);
        try {
          await executeStep(step);
          if (cancelRequested) return await finish('cancelled');
          completedCount++;
          if (!doneSet.has(index)) { doneSet.add(index); doneIndices.push(index); }
          syncState();
          emit('stepEnd', { step: step, index: index, ordinal: curOrdinal, total: totalExecutable, completed: completedCount, skipped: false });
          log().info('执行器', '完成：' + step.label);
        } catch (e) {
          if (cancelRequested || (e && (e.name === 'AbortError' || e.code === 'CANCELLED'))) return await finish('cancelled');
          var failIdx = (e && typeof e.stepIndex === 'number') ? e.stepIndex : index;
          failedIndex = failIdx;
          index = failIdx; // 让状态的 ordinal/index 指向真正失败的步骤
          setStatus('failed');
          log().error('执行器', '失败：' + (steps[failIdx] ? steps[failIdx].label : '') + ' — ' + ((root.SkyBridge && root.SkyBridge.errText) ? root.SkyBridge.errText(e) : ((e && e.message) || e)));
          emit('failed', { step: steps[failIdx], index: failIdx, ordinal: executableOrdinal(failIdx), total: totalExecutable, completed: completedCount, error: e });
          var decision = await waitDecision();
          if (cancelRequested || decision === 'stop') return await finish('cancelled');
          // 继续 → 从失败步骤重试
          index = failIdx - 1;
          setStatus('running');
        }
      }
      if (cancelRequested) return await finish('cancelled');
      await finish('success');
    } catch (e) {
      running = false;
      log().error('执行器', (root.SkyBridge && root.SkyBridge.errText) ? root.SkyBridge.errText(e) : ((e && e.message) || String(e)));
      failedIndex = index;
      setStatus('failed');
      emit('failed', { step: steps[index], index: index, ordinal: executableOrdinal(index), total: totalExecutable, completed: completedCount, error: e });
    }
  }

  async function finish(s) {
    running = false;
    status = s;
    paused = false;
    var p = s === 'success' ? 1 : (totalExecutable ? Math.max(0, Math.min(1, completedCount / totalExecutable)) : 0);
    syncState({ progress: p, message: s, total: totalExecutable, completed: completedCount });
    log()[s === 'failed' ? 'error' : 'info']('执行器', '任务结束：' + s);
    emit('finished', { status: s, total: totalExecutable, completed: completedCount });
  }

  function start(stepsIn) {
    if (status === 'running' || status === 'paused') {
      return Promise.reject(new Error('任务正在运行'));
    }
    if (status === 'failed' && decisionWaiters.length) {
      return Promise.reject(new Error('任务等待处理失败'));
    }
    var SkySteps = root.SkySteps;
    steps = SkySteps ? SkySteps.prepare(stepsIn) : (stepsIn || []);
    buildOrdinalCache();
    totalExecutable = steps.filter(isEnabled).length;
    completedCount = 0;
    doneIndices = [];
    doneSet = new Set();
    index = -1;
    failedIndex = -1;
    paused = false;
    cancelRequested = false;
    setStatus('running');
    return run();
  }

  function pause() {
    if (status !== 'running') return false;
    paused = true;
    setStatus('paused');
    log().info('执行器', '已暂停');
    return true;
  }

  function resume() {
    if (status === 'paused') {
      paused = false;
      setStatus('running');
      releasePauseWaiters();
      log().info('执行器', '继续');
      return true;
    }
    if (status === 'failed') {
      setStatus('running');
      releaseDecision('continue');
      log().info('执行器', '重试失败步骤');
      return true;
    }
    return false;
  }

  function stop() {
    var runActive = running;
    cancelRequested = true;
    paused = false;
    releasePauseWaiters();
    releaseDecision('stop');
    if (status === 'running' || status === 'paused' || status === 'failed') {
      log().info('执行器', '终止任务');
      // 通知宿主取消正在进行的 fastboot 操作（v0.0.7 fastboot.cancel）
      var cancelledInHost = false;
      var b = root.SkyBridge;
      if (b && typeof b.cancelFastboot === 'function') cancelledInHost = b.cancelFastboot();
      log().info('执行器', cancelledInHost ? '已请求宿主取消当前 fastboot 操作' : '当前宿主不支持取消正在进行的操作，将在当前步骤结束后停止');
      // 运行中的任务由 run() 观察到 cancelRequested 后统一调用 finish('cancelled')，
      // 这里不再改 index / 提前发 finished，避免异步步骤返回后重复计数或收尾两次。
      if (!runActive) {
        var finalTotal = totalExecutable;
        var finalCompleted = completedCount;
        status = 'cancelled';
        paused = false;
        failedIndex = -1;
        syncState({ status: 'cancelled', progress: finalTotal ? finalCompleted / finalTotal : 0, total: finalTotal, completed: finalCompleted });
        emit('finished', { status: 'cancelled', total: finalTotal, completed: finalCompleted });
      }
    }
    return true;
  }

  function reset() {
    if (status === 'running' || status === 'paused') return false;
    status = 'idle';
    steps = [];
    totalExecutable = 0;
    completedCount = 0;
    doneIndices = [];
    doneSet = new Set();
    ordinalCache = [];
    index = -1;
    failedIndex = -1;
    paused = false;
    cancelRequested = false;
    syncState({ status: 'idle', progress: 0, message: '', total: 0, completed: 0, done: [], ordinal: 0 });
    return true;
  }

  function getStatus() { return status; }
  function getSteps() { return steps; }
  function getIndex() { return index; }

  root.SkyExecutor = {
    config: CFG,
    start: start, pause: pause, resume: resume, stop: stop, reset: reset,
    on: on,
    getStatus: getStatus, getSteps: getSteps, getIndex: getIndex,
    isAllowedRaw: isAllowedRaw
  };
})(typeof window !== 'undefined' ? window : globalThis);
