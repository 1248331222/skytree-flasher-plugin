/* 天树刷机 · 工具页：卡刷转线刷 */
(function (root) {
  'use strict';

  var el = {};
  var started = false;
  var state = {
    busy: false,
    cancelled: false,
    taskId: '',
    otaPath: '',
    inspect: null,
    outputDir: '',
    lastOutDir: '',
    lastScriptBat: '',
    lastScriptSh: '',
    lastSuperSize: 0,
    lastZipPath: '',
    taskKind: ''
  };

  function $(id) { return document.getElementById(id); }
  function bridge() { return root.SkyBridge; }
  function log() { return root.SkyLogger; }
  function core() { return root.SkyOta2Fastboot; }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function errText(e) {
    if (root.SkyErrors && root.SkyErrors.errText) return root.SkyErrors.errText(e);
    return (e && e.message) ? e.message : String(e || '未知错误');
  }

  function formatSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    if (n < 1024 * 1024 * 1024 * 1024) return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    return (n / 1024 / 1024 / 1024 / 1024).toFixed(2) + ' TB';
  }

  function addLog(msg) {
    if (!el.log) return;
    var line = '[' + new Date().toTimeString().slice(0, 8) + '] ' + msg;
    el.log.textContent += (el.log.textContent ? '\n' : '') + line;
    el.log.scrollTop = el.log.scrollHeight;
  }

  function setStatus(text, tone) {
    if (!el.status) return;
    el.status.textContent = text || '';
    el.status.className = 'ota-status' + (tone ? ' ' + tone : '');
  }

  function setProgress(pct) {
    // 进度图形显示在状态文字所在行的背景（otaStatusFill）
    var v = Math.max(0, Math.min(100, Number(pct) || 0));
    if (el.statusFill) el.statusFill.style.width = v + '%';
  }

  function clearProgress() {
    if (el.statusFill) el.statusFill.style.width = '0%';
  }

  function setBusy(busy) {
    state.busy = !!busy;
    if (el.startBtn) el.startBtn.disabled = busy || !state.inspect || !state.inspect.isFull || !canStart();
    if (el.cancelBtn) el.cancelBtn.disabled = !busy;
    if (el.pickBtn) el.pickBtn.disabled = busy;
    if (el.outDirPickBtn) el.outDirPickBtn.disabled = busy;
    if (el.makeZip) el.makeZip.disabled = busy;
    if (el.closeBtn) el.closeBtn.disabled = false;
  }

  function canStart() {
    if (!state.inspect || !state.inspect.isFull) return false;
    var selected = selectedLogical();
    return selected.length > 0 || !hasLogicalInOta();
  }

  function hasLogicalInOta() {
    if (!state.inspect) return false;
    var logical = core().LOGICAL_PARTITIONS;
    var hasDefault = (state.inspect.partitions || []).some(function (p) { return logical.indexOf(p.name) >= 0; });
    return hasDefault || extraPartitions().length > 0;
  }

  function selectedLogical() {
    var out = [];
    [el.logicalList, el.extraLogicalList].forEach(function (box) {
      if (!box) return;
      Array.prototype.forEach.call(box.querySelectorAll('input[data-logical]'), function (cb) {
        if (cb.checked) out.push(cb.dataset.logical);
      });
    });
    return out;
  }

  /** 额外分区（不属于默认逻辑列表，可手动勾选为逻辑分区） */
  function extraPartitions() {
    if (!state.inspect) return [];
    var known = core().LOGICAL_PARTITIONS;
    return (state.inspect.partitions || []).filter(function (p) {
      if (!p || !p.name) return false;
      if (known.indexOf(p.name) >= 0) return false;
      if (String(p.name).toLowerCase() === 'super') return false;
      if (core().isPreloaderName(p.name)) return false;
      return true;
    });
  }

  function apiReady() {
    var d = root.dioxamine;
    var a = d && d.archive;
    var b = root.SkyBridge;
    if (!a || typeof a.payloadInspect !== 'function' ||
      typeof a.payloadExtract !== 'function' || typeof a.superPack !== 'function') return false;
    if (b && typeof b.hostCapabilities === 'function') {
      var caps = b.hostCapabilities();
      if (caps && caps.archive && caps.archive.payloadInspect === false) return false;
    }
    return true;
  }

  function zipApiReady() {
    var d = root.dioxamine;
    var a = d && d.archive;
    if (!a || typeof a.zipPack !== 'function') return false;
    var b = root.SkyBridge;
    if (b && typeof b.hostCapabilities === 'function') {
      var caps = b.hostCapabilities();
      if (caps && caps.archive && caps.archive.zipPack === false) return false;
    }
    return true;
  }

  function resetResult() {
    state.inspect = null;
    state.outputDir = '';
    state.lastOutDir = '';
    state.lastScriptBat = '';
    state.lastScriptSh = '';
    state.lastZipPath = '';
    if (el.inspectResult) el.inspectResult.innerHTML = '';
    if (el.inspectHint) el.inspectHint.textContent = '仅支持完整 OTA（v2 payload.bin）。';
    if (el.logicalSection) el.logicalSection.style.display = 'none';
    if (el.superSection) el.superSection.style.display = 'none';
    if (el.logicalList) el.logicalList.innerHTML = '';
    if (el.toFlashBtn) el.toFlashBtn.style.display = 'none';
    clearProgress();
    setStatus('');
    if (el.extraLogical) el.extraLogical.open = false;
    if (el.extraLogicalList) el.extraLogicalList.innerHTML = '';
    if (el.extraSummary) el.extraSummary.textContent = '更多分区（可设为逻辑分区）';
    setBusy(false);
  }

  function fillDefaults() {
    var c = core();
    var d = c.defaultSuperSettings();
    if (el.superSize) el.superSize.value = c.formatHex(d.superSize);
    if (el.groupMaxA) el.groupMaxA.value = c.formatDecimal(d.groupMaxA);
    if (el.groupMaxB) el.groupMaxB.value = c.formatDecimal(d.groupMaxB);
    if (el.metadataMax) el.metadataMax.value = c.formatDecimal(d.metadataMaxSize);
    if (el.metadataSlots) el.metadataSlots.value = c.formatDecimal(d.metadataSlotCount);
    if (el.blockSize) el.blockSize.value = String(d.logicalBlockSize);
  }

  function renderInspect(info) {
    if (!el.inspectResult) return;
    var parts = info.partitions || [];
    var total = 0;
    parts.forEach(function (p) { total += Number(p.size) || 0; });
    var logicalNames = core().LOGICAL_PARTITIONS;
    var logicalInOta = parts.filter(function (p) { return logicalNames.indexOf(p.name) >= 0; });
    var html = '' +
      '<div class="ota-kv"><span>标签</span><b>' + (info.version != null ? 'payload v' + esc(info.version) : '—') + '</b></div>' +
      '<div class="ota-kv"><span>类型</span><b>' + (info.isFull ? '完整 OTA' : '增量/非完整 OTA') + '</b></div>' +
      '<div class="ota-kv"><span>分区</span><b>' + parts.length + ' 个</b></div>' +
      '<div class="ota-kv"><span>镜像总大小</span><b>' + esc(formatSize(total)) + '</b></div>' +
      '<div class="ota-kv"><span>块大小</span><b>' + esc(info.blockSize || 4096) + '</b></div>' +
      '<div class="ota-partitions">' + parts.map(function (p) {
        var comp = (p.compression && p.compression.length) ? p.compression.join('/') : '无';
        return '<div class="ota-part-row"><span class="ota-part-name">' + esc(p.name) + '</span>' +
          '<span class="ota-part-meta">' + esc(formatSize(p.size)) + ' · ' + esc(comp) + '</span></div>';
      }).join('') + '</div>' +
      (logicalInOta.length ? '' : '<div class="hint warn-text">未发现默认逻辑分区，将全部按物理分区生成脚本，不打包 super。</div>') +
      ((info.warnings && info.warnings.length) ? '<div class="hint warn-text">' + esc(info.warnings.join('；')) + '</div>' : '');
    el.inspectResult.innerHTML = html;

    if (el.inspectHint) {
      el.inspectHint.textContent = info.isFull
        ? '已读取 payload 清单。'
        : '这是增量或不完整的 OTA，当前工具不支持转换。';
    }

    var extra = extraPartitions();
    var showLogical = logicalInOta.length > 0 || extra.length > 0;
    if (el.logicalList) {
      el.logicalList.innerHTML = logicalInOta.map(function (p) {
        return '<label class="ota-check"><input type="checkbox" data-logical="' + esc(p.name) + '" checked> ' +
          esc(p.name) + ' <span class="ota-part-meta">' + esc(formatSize(p.size)) + '</span></label>';
      }).join('');
    }
    if (el.extraLogicalList) {
      el.extraLogicalList.innerHTML = extra.map(function (p) {
        return '<label class="ota-check"><input type="checkbox" data-logical="' + esc(p.name) + '"> ' +
          esc(p.name) + ' <span class="ota-part-meta">' + esc(formatSize(p.size)) + '</span></label>';
      }).join('');
    }
    if (el.extraLogical) {
      el.extraLogical.open = false;
      el.extraLogical.style.display = extra.length ? 'block' : 'none';
    }
    if (el.extraSummary) {
      el.extraSummary.textContent = '更多分区（可设为逻辑分区）· ' + extra.length + ' 个，默认不选';
    }
    if (el.logicalSection) el.logicalSection.style.display = showLogical ? 'block' : 'none';
    if (el.superSection) el.superSection.style.display = showLogical ? 'block' : 'none';
    [el.logicalList, el.extraLogicalList].forEach(function (box) {
      if (!box) return;
      Array.prototype.forEach.call(box.querySelectorAll('input[data-logical]'), function (cb) {
        cb.addEventListener('change', function () { setBusy(state.busy); });
      });
    });
  }

  async function inspectPath(path) {
    var d = root.dioxamine;
    if (!apiReady()) {
      setStatus('当前宿主不支持 OTA payload 解析（需要 Dioxamine 增强版 v0.0.17+）。', 'err');
      return;
    }
    if (!/\.(zip|bin)$/i.test(path)) {
      setStatus('请选择 .zip 完整 OTA 卡刷包。', 'err');
      return;
    }
    resetResult();
    setBusy(true);
    setStatus('正在读取 payload 清单…');
    addLog('读取：' + path);
    try {
      var info = await d.archive.payloadInspect(path, {});
      state.inspect = info;
      state.otaPath = path;
      if (el.path) el.path.textContent = path;
      renderInspect(info);
      state.outputDir = core().defaultOutputDir(path);
      if (el.outDir) el.outDir.value = state.outputDir;
      addLog('清单读取完成：' + (info.partitions || []).length + ' 个分区，isFull=' + info.isFull);
      if (!info.isFull) {
        setStatus('检测到增量/非完整 OTA，当前工具只支持完整 OTA。', 'err');
        log().warn('工具', 'OTA 不是完整包：' + path);
      } else {
        setStatus('清单已读取，请确认逻辑分区与 super 参数。');
      }
    } catch (e) {
      state.inspect = null;
      setStatus('读取失败：' + errText(e), 'err');
      addLog('读取失败：' + errText(e));
      log().error('工具', '读取 OTA 清单失败：' + errText(e));
    } finally {
      setBusy(false);
    }
  }

  async function onPick() {
    if (state.busy) return;
    try {
      var fp = root.SkyFlashPage;
      var dir = fp && fp.pickStartRoot ? await fp.pickStartRoot() : '/sdcard';
      await fp.openBrowser(dir, 'ota', function (path) {
        inspectPath(path);
      });
    } catch (e) {
      setStatus('选择文件失败：' + errText(e), 'err');
    }
  }

  /** 当前输出目录的上级目录（已填入输入框且合法时）；否则取默认 OTA 输出目录 */
  function currentOutParent() {
    var current = (el.outDir && el.outDir.value ? el.outDir.value : state.outputDir || '').trim();
    if (current) {
      current = normalizeDir(current);
      var slash = current.lastIndexOf('/');
      if (slash > 0) return current.slice(0, slash);
    }
    if (state.otaPath) return normalizeDir(core().DEFAULT_BASE_OUT);
    return '/sdcard/Download';
  }

  async function onPickOutDir() {
    if (state.busy) return;
    var fp = root.SkyFlashPage;
    if (!fp || typeof fp.openBrowser !== 'function') {
      setStatus('当前版本不支持文件夹选择器。', 'err');
      return;
    }
    try {
      var start = currentOutParent();
      // 从输出目录的上级开始；不存在时逐级回退到存在的目录
      var d = root.dioxamine;
      while (start && start !== '/' && d && d.fs && d.fs.exists) {
        var ok = false;
        try { ok = await d.fs.exists(start); } catch (_) { ok = false; }
        if (ok) break;
        var idx = start.lastIndexOf('/');
        start = idx > 0 ? start.slice(0, idx) : '/sdcard';
      }
      if (!start) start = '/sdcard';
      await fp.openBrowser(start, 'dir', function (dir) {
        applyChosenDir(dir);
      });
    } catch (e) {
      setStatus('选择目录失败：' + errText(e), 'err');
    }
  }

  /** 所选目录 + 自动追加 <OTA名> 子目录 */
  function applyChosenDir(dir) {
    var base = normalizeDir(dir);
    if (!base) return;
    var parts = base.split('/').filter(function (x) { return x; });
    if (parts.length < 2) {
      setStatus('请选择更具体的目录，不能使用存储根目录。', 'err');
      return;
    }
    var name = state.otaPath ? core().sanitizeName(String(state.otaPath).split('/').pop()) : 'OTA';
    var finalDir = base + '/' + name;
    try { finalDir = assertSafeOutDir(finalDir); }
    catch (e) { setStatus(errText(e), 'err'); return; }
    state.outputDir = finalDir;
    if (el.outDir) el.outDir.value = finalDir;
  }

  var lastProgressLog = { key: '', at: 0 };

  function onProgress(p) {
    if (!p) return;
    var phase = p.phase || '';
    var msg = p.message || phase;
    if (phase === 'checking') {
      setStatus(msg, '');
    } else if (phase === 'extracting') {
      var pct = Number(p.percent) || 0;
      setProgress(pct);
      setStatus('正在提取' + (p.partition ? ' ' + p.partition : '') + '… ' + pct + '%');
    } else if (phase === 'packing') {
      var ppct = Number(p.percent) || 0;
      setProgress(ppct);
      setStatus((state.taskKind === 'zip' ? '正在打包 zip… ' : '正在打包 super… ') + ppct + '%');
    } else if (phase === 'verifying') {
      setStatus(msg || '正在校验…');
    } else if (phase === 'done') {
      setProgress(100);
    } else if (phase === 'cancelled') {
      setStatus('已取消', 'warn');
    }
    // 日志节流：状态变化或每 2 秒记录一条，避免刷屏
    var key = phase + '|' + (p.partition || '') + '|' + (p.message || '');
    var now = Date.now();
    if (key !== lastProgressLog.key || now - lastProgressLog.at > 2000) {
      lastProgressLog.key = key;
      lastProgressLog.at = now;
      if (p.partition && p.current != null && p.total != null) {
        addLog((phase || 'task') + ' · ' + p.partition + ' · ' +
          formatSize(p.current) + ' / ' + formatSize(p.total));
      } else if (phase) {
        var extra = state.taskKind === 'zip' ? 'zip ' : '';
        addLog(extra + phase + (p.message ? '：' + p.message : ''));
      }
    }
  }

  async function cancel() {
    if (!state.busy) return;
    state.cancelled = true;
    var d = root.dioxamine;
    try {
      if (d && d.archive && d.archive.cancel) {
        var res = await d.archive.cancel(state.taskId || '');
        if (res && res.cancelled === false) {
          addLog('当前没有可取消的活跃任务（可能正在准备或校验）');
        } else {
          addLog('已请求取消任务');
        }
        setStatus('正在取消…', 'warn');
      }
    } catch (e) {
      addLog('取消失败：' + errText(e));
    }
  }

  function readSuperSettings() {
    var c = core();
    return {
      superSize: c.parseNumber(el.superSize && el.superSize.value, 'super 大小'),
      groupMaxA: c.parseNumber(el.groupMaxA && el.groupMaxA.value, 'main_a 组上限'),
      groupMaxB: c.parseNumber(el.groupMaxB && el.groupMaxB.value, 'main_b 组上限'),
      metadataMaxSize: c.parseNumber(el.metadataMax && el.metadataMax.value, 'metadata 大小'),
      metadataSlotCount: c.parseNumber(el.metadataSlots && el.metadataSlots.value, 'metadata 槽数'),
      logicalBlockSize: c.parseNumber(el.blockSize && el.blockSize.value, '逻辑块大小'),
      headerVersion: '10.2',
      virtualAb: true,
      sparse: true
    };
  }

  function makeTaskId(prefix) {
    return prefix + '-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36);
  }

  function normalizeDir(p) {
    return String(p || '').replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  }

  /** 输出目录安全校验：拒绝根目录、共享存储根等过浅路径，避免误删 */
  function assertSafeOutDir(outDir) {
    var d = normalizeDir(outDir);
    if (!d) throw new Error('输出目录不能为空');
    if (d.charAt(0) !== '/') throw new Error('输出目录必须是绝对路径');
    var parts = d.split('/').filter(function (x) { return x; });
    if (parts.length < 3) throw new Error('输出目录过浅，请选择更具体的目录：' + d);
    var low = d.toLowerCase();
    var allowed = low.indexOf('/sdcard/') === 0 || low.indexOf('/storage/') === 0 ||
      low.indexOf('/mnt/media_rw/') === 0 || (root.SkyState && root.SkyState.get &&
      (function () {
        var st = root.SkyState.get();
        var appRoot = st && st.storage && st.storage.appRoot;
        return appRoot && d.indexOf(appRoot) === 0;
      })());
    if (!allowed) throw new Error('输出目录必须位于共享存储或应用目录下');
    return d;
  }

  function assertNotInside(outDir, filePath) {
    var d = normalizeDir(outDir);
    var f = normalizeDir(filePath);
    if (f === d || f.indexOf(d + '/') === 0) {
      throw new Error('输出目录包含源 OTA 卡刷包，请换一个输出目录');
    }
  }

  /** 同文件系统优先 rename（O(1)）；目标已存在时先暂存旧文件；仅 rename 不可用时才桥接复制 */
  async function moveFileInto(d, srcPath, dstPath) {
    try {
      var rn = await d.fs.rename(srcPath, dstPath);
      if (rn && rn.renamed !== false) return true;
    } catch (_) {}
    var backup = dstPath + '.dt-old-' + Date.now().toString(36);
    var movedOld = false;
    try {
      if (await d.fs.exists(dstPath)) {
        var rb = await d.fs.rename(dstPath, backup);
        if (rb && rb.renamed !== false) movedOld = true;
        else throw new Error('无法暂存旧文件');
      }
      var rn2 = await d.fs.rename(srcPath, dstPath);
      if (rn2 && rn2.renamed !== false) {
        if (movedOld) { try { await d.fs.delete(backup, false); } catch (_) {} }
        return true;
      }
      throw new Error('重命名失败');
    } catch (e) {
      if (movedOld) { try { await d.fs.rename(backup, dstPath); } catch (_) {} }
      await d.fs.copy(srcPath, dstPath, { overwrite: true });
      try { await d.fs.delete(srcPath, false); } catch (_) {}
      return true;
    }
  }

  async function verifyScripts(outputDir, plan, scripts) {
    var d = root.dioxamine;
    var reg = root.SkyParserRegistry;
    var C = root.SkyFeatureComposer;
    if (!reg || !C) return;
    var fp = root.SkyFlashPage;
    var ctxBase = {
      fileApi: root.SkyFileApi,
      extraArgs: '',
      romDir: outputDir,
      scriptPath: outputDir + '/flash_all.bat'
    };
    var problems = [];
    var list = [['flash_all.bat', scripts.bat], ['flash_all.sh', scripts.sh]];
    // 一次列出输出目录，避免每条命令 × 两个脚本反复桥接 exists
    var outputNames = null;
    try {
      var outList = await d.fs.list(outputDir);
      var outEntries = Array.isArray(outList) ? outList : (outList && outList.entries) || [];
      outputNames = {};
      outEntries.forEach(function (en) {
        var nm = en && (en.name || String(en.path || '').split('/').pop());
        if (nm) outputNames[nm] = true;
      });
    } catch (_) { outputNames = null; }
    for (var i = 0; i < list.length; i++) {
      var name = list[i][0];
      var content = list[i][1];
      try {
        var cls = fp && fp.classifyContent ? fp.classifyContent(content, name) : C.classify(content, name);
        if (!cls || !cls.key) { problems.push(name + ' 无法识别特征键'); continue; }
        if (!reg.has(cls.key)) { problems.push(name + ' 没有可用的解析器（' + cls.key + '）'); continue; }
        var ctx = Object.assign({}, ctxBase, { scriptPath: outputDir + '/' + name });
        var res = await reg.run(cls.key, content, ctx, { onChoice: function () { return 0; } });
        var parsed = res && res.steps ? res.steps : [];
        var flashes = parsed.filter(function (s) { return s.type === 'flash'; });
        var actives = parsed.filter(function (s) { return s.type === 'set_active'; });
        var reboots = parsed.filter(function (s) { return s.type === 'reboot'; });
        if (flashes.length < plan.commands.length) problems.push(name + ' 解析步骤数不足');
        if (!actives.some(function (s) { return String(s.slot || '').toLowerCase() === 'a'; })) problems.push(name + ' 缺少 set_active a');
        if (!reboots.length) problems.push(name + ' 缺少 reboot');
        for (var j = 0; j < plan.commands.length; j++) {
          var cmd = plan.commands[j];
          var hit = flashes.some(function (s) {
            return s.partition === cmd.partition && String(s.file || '').replace(/\\/g, '/') === (outputDir + '/' + cmd.file);
          });
          if (!hit) problems.push(name + ' 未解析到：' + cmd.partition + ' → ' + cmd.file);
          // 命令引用的镜像必须真实存在于输出目录
          var cmdName = String(cmd.file).split('/').pop();
          var exists = false;
          if (outputNames) exists = !!outputNames[cmdName];
          else {
            try { exists = await d.fs.exists(outputDir + '/' + cmd.file); } catch (_) {}
          }
          if (!exists) problems.push(name + ' 引用的镜像不存在：' + cmd.file);
        }
      } catch (e) {
        problems.push(name + ' 解析失败：' + errText(e));
      }
    }
    if (problems.length) throw new Error('生成脚本自检失败：' + problems.join('；'));
  }

  async function onStart() {
    if (state.busy) return;
    if (!state.inspect) { setStatus('请先选择并读取 OTA 卡刷包。', 'err'); return; }
    if (!state.inspect.isFull) { setStatus('只支持完整 OTA，不能转换增量包。', 'err'); return; }
    if (!apiReady()) { setStatus('当前宿主不支持 OTA 转换（需要 Dioxamine 增强版 v0.0.17+）。', 'err'); return; }

    var d = root.dioxamine;
    var c = core();
    var fp = root.SkyFlashPage;
    var logicalSelected = selectedLogical();
    var logicalInOta = hasLogicalInOta();
    if (logicalInOta && !logicalSelected.length) {
      setStatus('请至少选择一个要打包进 super.img 的逻辑分区。', 'err');
      return;
    }

    var outDir = (el.outDir && el.outDir.value ? el.outDir.value : state.outputDir || '').trim().replace(/\/+$/, '');
    try {
      outDir = assertSafeOutDir(outDir);
      assertNotInside(outDir, state.otaPath);
    } catch (e) {
      setStatus(errText(e), 'err');
      return;
    }
    var superSettings = null;
    if (logicalSelected.length) {
      try { superSettings = readSuperSettings(); }
      catch (e) { setStatus(errText(e), 'err'); return; }
    } else if (state.superSize) {
      superSettings = null;
    }

    var wantZip = !!(el.makeZip && el.makeZip.checked);
    if (wantZip && !zipApiReady()) {
      setStatus('当前宿主不支持 zipPack（需要 Dioxamine 增强版 v0.0.18+）', 'err');
      return;
    }
    var selectedExtra = extraPartitions().filter(function (p) { return logicalSelected.indexOf(p.name) >= 0; });
    if (selectedExtra.length) {
      var okExtra = await bridge().confirm('把更多分区设为逻辑分区',
        '你将把以下分区打包进 super.img：\n' + selectedExtra.map(function (p) { return p.name; }).join('、') +
        '\n\n请确认设备 super 布局与分区类型兼容，否则可能导致无法开机。是否继续？', '继续', '取消');
      if (!okExtra) return;
    }

    state.cancelled = false;
    state.lastZipPath = '';
    state.taskKind = '';
    setBusy(true);
    setStatus('准备转换…');
    addLog('输出目录：' + outDir);
    // 临时目录放在输出目录的父目录下（不能放在 outDir 内部，否则重命名/删除会误伤）
    var outParent = outDir.replace(/\/[^/]+$/, '') || '/';
    var tempDir = outParent + '/.ota-tmp-' + Date.now().toString(36);
    var extractDir = tempDir;
    var movedOutput = false;
    var createdOutput = false;
    var zipWarning = '';

    try {
      // 目标目录已存在时确认，避免覆盖
      var exists = false;
      try { exists = await d.fs.exists(outDir); } catch (_) {}
      if (exists) {
        var ok = await bridge().confirm('输出目录已存在', '输出目录已存在：\n' + outDir + '\n\n继续将覆盖其中的同名文件，是否继续？', '继续', '取消');
        if (!ok) { setStatus('已取消'); setBusy(false); return; }
      }

      // 1) 提取全部 payload 分区到临时目录
      setProgress(0);
      setStatus('正在提取 payload 分区…');
      state.taskId = makeTaskId('extract');
      addLog('开始提取 payload（临时目录）：' + extractDir);
      // 选择打包 super 时不必提取 OTA 自带的 super.img，节省大量空间与时间
      // 未勾选的逻辑分区不提取、不打包、也不生成刷写命令
      var logicalNames = c.LOGICAL_PARTITIONS;
      var extraNames = extraPartitions().map(function (p) { return p.name; });
      var allLogicalCandidates = logicalNames.concat(extraNames);
      // 只有确实要打包 super 时，未勾选的默认逻辑分区才不提取、不生成物理分区命令；
      // 未勾选的额外分区仍按普通物理分区处理。
      var uncheckedDefaultLogical = (state.inspect.partitions || [])
        .map(function (p) { return p.name; })
        .filter(function (n) { return logicalNames.indexOf(n) >= 0 && logicalSelected.indexOf(n) < 0; });
      var extractParts = (state.inspect.partitions || []).map(function (p) { return p.name; });
      if (logicalSelected.length) {
        extractParts = extractParts.filter(function (n) {
          return n !== 'super' && uncheckedDefaultLogical.indexOf(n) < 0;
        });
      } else {
        // 没有勾选任何逻辑分区：不生成 super，全部按物理分区处理（包含 super，如果 OTA 有）
      }
      var extract = await d.archive.payloadExtract(state.otaPath, extractDir, {
        partitions: extractParts,
        overwrite: true,
        verify: true,
        taskId: state.taskId,
        onProgress: onProgress
      });
      if (state.cancelled) throw new Error('操作已取消');
      addLog('提取完成：' + extract.files + ' 个文件，' + formatSize(extract.bytes));
      if (extract.skipped && extract.skipped.length) addLog('跳过已有文件：' + extract.skipped.join('、'));

      // 2) 生成镜像计划
      var plan = c.buildImagePlan(state.inspect.partitions, extract.partitions, logicalSelected, {
        oemCdms: !!(el.cdms && el.cdms.checked)
      });
      if (!plan.commands.length) throw new Error('没有可刷写的镜像');
      if (logicalSelected.length && uncheckedDefaultLogical.length) {
        plan.warnings.push('以下默认逻辑分区未勾选，未打包进 super，也未生成刷写命令：' + uncheckedDefaultLogical.join('、'));
      }
      var uncheckedExtra = extraNames.filter(function (n) { return logicalSelected.indexOf(n) < 0; });
      if (logicalSelected.length && uncheckedExtra.length) {
        plan.warnings.push('以下额外分区未勾选为逻辑分区，仍按普通物理分区生成 _ab 刷写命令：' + uncheckedExtra.join('、'));
      }
      if (plan.warnings.length) plan.warnings.forEach(function (w) { addLog('提示：' + w); });

      // 3) 打包 super（如果选择了逻辑分区）
      if (plan.hasGeneratedSuper) {
        if (!superSettings) throw new Error('super 参数缺失');
        var images = plan.logical.map(function (x) {
          return { partition: x.partition, path: x.path };
        });
        var superOpts = c.buildSuperOptions(superSettings, extractDir + '/super.img', images);
        state.taskId = makeTaskId('super');
        superOpts.taskId = state.taskId;
        superOpts.onProgress = onProgress;
        setStatus('正在打包 super.img…');
        addLog('开始打包 super.img：' + images.length + ' 个逻辑分区');
        var pack = await d.archive.superPack(superOpts);
        if (state.cancelled) throw new Error('操作已取消');
        state.lastSuperSize = pack.size || 0;
        addLog('super.img 完成：' + formatSize(pack.size) + '（raw ' + formatSize(pack.rawSize) + '，' + pack.chunks + ' chunks）');
        if (pack.warnings && pack.warnings.length) pack.warnings.forEach(function (w) { addLog('提示：' + w); });
      }

      // 4) 生成脚本
      var scripts = c.buildScripts(plan, { oemCdms: !!(el.cdms && el.cdms.checked) });
      var batPath = extractDir + '/flash_all.bat';
      var shPath = extractDir + '/flash_all.sh';
      await d.fs.writeText(batPath, scripts.bat);
      await d.fs.writeText(shPath, scripts.sh);
      addLog('已生成 flash_all.bat / flash_all.sh');

      // 5) 删除已打包进 super 的临时逻辑分区镜像（保留物理分区）
      try {
        for (var k = 0; k < plan.logical.length; k++) {
          var lf = plan.logical[k];
          if (lf.path && lf.partition !== 'super') {
            await d.fs.delete(lf.path, false);
            addLog('已删除临时逻辑分区：' + lf.file);
          }
        }
        // 注意：生成 super 时已跳过提取 OTA 自带的 super.img，这里的 super.img 是刚打包出来的，
        // 不能按 skippedSuper 去删，否则会把新 super 删掉。
      } catch (e) {
        addLog('删除临时逻辑分区失败（可手动清理临时目录）：' + errText(e));
      }

      // 5.1) 脚本自检：先在临时目录验证，失败时不会污染最终输出目录
      await verifyScripts(extractDir, plan, scripts);

      // 6) 移动到最终输出目录
      // 目标已存在时不整体删除目录（避免误删用户文件），只覆盖本次生成的文件
      var moveOk = false;
      if (!exists) {
        try {
          var rn = await d.fs.rename(extractDir, outDir);
          moveOk = !!(rn && rn.renamed !== false);
        } catch (_) {
          moveOk = false;
        }
      }
      if (!moveOk) {
        try { await d.fs.mkdirs(outDir); } catch (_) {}
        var entries = await d.fs.list(extractDir);
        var list = Array.isArray(entries) ? entries : (entries && entries.entries) || [];
        for (var i = 0; i < list.length; i++) {
          var en = list[i];
          if (en.isDirectory) continue;
          // 输出目录已存在：逐文件重命名覆盖，避免整目录经桥接复制
          await moveFileInto(d, en.path || (extractDir + '/' + en.name), outDir + '/' + en.name);
        }
        try { await d.fs.delete(extractDir, true); } catch (_) {}
      }
      movedOutput = true;
      createdOutput = !exists;
      // 6.1) 清理输出目录中残留的旧产物：逻辑分区镜像不应出现在最终线刷包里
      var hasSuperCommand = plan.commands.some(function (c2) { return String(c2.partition).toLowerCase() === 'super'; });
      var staleNames = c.LOGICAL_PARTITIONS.slice();
      // 若本次确实有 super 可刷（生成的或 OTA 自带），保留 super.img；否则删除残留
      if (!hasSuperCommand) staleNames.push('super');
      var staleList = null;
      try {
        var outRes = await d.fs.list(outDir);
        var outE = Array.isArray(outRes) ? outRes : (outRes && outRes.entries) || [];
        staleList = {};
        outE.forEach(function (en) {
          var nm = en && (en.name || String(en.path || '').split('/').pop());
          if (nm) staleList[nm] = true;
        });
      } catch (_) { staleList = null; }
      for (var si = 0; si < staleNames.length; si++) {
        var staleName = staleNames[si] + '.img';
        var stalePath = outDir + '/' + staleName;
        try {
          var staleExists = staleList ? !!staleList[staleName] : await d.fs.exists(stalePath);
          if (staleExists) {
            await d.fs.delete(stalePath, false);
            addLog('已删除输出目录中的旧逻辑分区镜像：' + staleName);
          }
        } catch (_) {}
      }

      // 6.2) 可选：用宿主原生的 zipPack 把最终文件夹打成 zip 线刷包
      // zip 属于附加产物：打包失败/取消时保留已转换好的文件夹，不视为整体转换失败
      if (wantZip) {
        var zipPath = outDir.replace(/\/+$/, '') + '-线刷包.zip';
        if (normalizeDir(zipPath).indexOf(normalizeDir(outDir) + '/') === 0) {
          zipWarning = 'zip 输出路径不能位于源文件夹内';
        } else {
          state.taskId = makeTaskId('zip');
          state.taskKind = 'zip';
          setStatus('正在打包 zip 线刷包…');
          addLog('开始打包 zip：' + zipPath);
          setProgress(0);
          try {
            var zipRes = await d.archive.zipPack(outDir, zipPath, {
              compression: 'deflate',
              level: 1,
              overwrite: true,
              taskId: state.taskId,
              onProgress: onProgress
            });
            if (state.cancelled) throw new Error('操作已取消');
            state.lastZipPath = zipRes && zipRes.path ? zipRes.path : zipPath;
            addLog('zip 打包完成：' + formatSize(zipRes.size) + '（' + zipRes.entries + ' 项，' + zipRes.compression + '）');
            if (zipRes.warnings && zipRes.warnings.length) zipRes.warnings.forEach(function (w) { addLog('提示：' + w); });
          } catch (ze) {
            zipWarning = errText(ze);
            if (String(zipWarning).indexOf('取消') >= 0) addLog('zip 打包已取消，文件夹已保留');
            else addLog('zip 打包失败（文件夹已保留）：' + zipWarning);
          } finally {
            state.taskKind = '';
            if (!state.lastZipPath) setProgress(0);
          }
        }
      }

      state.lastOutDir = outDir;
      state.lastScriptBat = outDir + '/flash_all.bat';
      state.lastScriptSh = outDir + '/flash_all.sh';
      clearProgress();
      if (el.toFlashBtn) el.toFlashBtn.style.display = '';
      if (zipWarning) {
        setStatus('转换完成，但 zip 线刷包未生成：' + zipWarning + '\n文件夹：' + outDir, 'warn');
        addLog('转换完成（zip 未生成）：' + outDir);
      } else {
        setStatus('转换完成：' + outDir, 'ok');
        addLog('转换完成：' + outDir);
      }
      addLog('脚本：flash_all.bat / flash_all.sh；super：' + (plan.hasGeneratedSuper ? '已生成' : '未生成'));
      if (state.lastZipPath) addLog('线刷包：' + state.lastZipPath);
      log().info('工具', 'OTA 转换完成：' + state.otaPath + ' → ' + outDir);
    } catch (e) {
      var msg = errText(e);
      if (String(msg).indexOf('取消') >= 0) {
        setStatus('已取消转换', 'warn');
        addLog('转换已取消');
      } else {
        setStatus('转换失败：' + msg, 'err');
        addLog('转换失败：' + msg);
        log().error('工具', 'OTA 转换失败：' + msg);
      }
      clearProgress();
      // 清理临时目录（不动源 OTA）
      try { await d.fs.delete(extractDir, true); } catch (_) {}
      // 如果本次新建了输出目录但转换失败，清理该目录；已有目录不整目录删除，避免误删用户文件
      if (movedOutput && createdOutput) {
        try { await d.fs.delete(outDir, true); } catch (_) {}
      }
      // 清理本次未完成的 zip 输出（zipPack 失败/取消时宿主已经清理其 .part）
      if (state.lastZipPath) {
        try {
          if (await d.fs.exists(state.lastZipPath)) await d.fs.delete(state.lastZipPath, false);
        } catch (_) {}
      }
    } finally {
      state.busy = false;
      state.cancelled = false;
      state.taskId = '';
      state.taskKind = '';
      setBusy(false);
    }
  }

  function gotoFlash() {
    var s = root.SkyState;
    if (el.dialog) el.dialog.classList.remove('show');
    if (root.SkyApp && root.SkyApp.switchTab) root.SkyApp.switchTab('flash');
    // 直接选择刚生成的脚本并解析
    if (state.lastScriptBat && root.SkyFlashPage && root.SkyFlashPage.selectScriptPath) {
      try { root.SkyFlashPage.selectScriptPath(state.lastScriptBat); } catch (_) {}
    }
  }

  function onClose() {
    if (state.busy) {
      bridge().toast('转换进行中，请先取消或等待完成');
      return;
    }
    if (el.dialog) el.dialog.classList.remove('show');
  }

  function open() {
    if (!el.dialog) return;
    if (!apiReady()) {
      bridge().toast('当前宿主不支持 OTA 转换（需要增强版 v0.0.17+）', 'long');
    }
    if (!state.otaPath) resetResult();
    if (el.log) el.log.textContent = '';
    fillDefaults();
    if (el.dialog) el.dialog.classList.add('show');
  }

  function initUI() {
    if (started) return;
    started = true;
    el = {
      page: $('page-tools'),
      openBtn: $('toolsOtaBtn'),
      dialog: $('otaDialog'),
      closeBtn: $('otaCloseBtn'),
      pickBtn: $('otaPickBtn'),
      path: $('otaPath'),
      inspectHint: $('otaInspectHint'),
      inspectResult: $('otaInspectResult'),
      logicalSection: $('otaLogicalSection'),
      logicalList: $('otaLogicalList'),
      extraLogical: $('otaExtraLogical'),
      extraLogicalList: $('otaExtraLogicalList'),
      extraSummary: $('otaExtraSummary'),
      superSection: $('otaSuperSection'),
      superSize: $('otaSuperSize'),
      groupMaxA: $('otaGroupMaxA'),
      groupMaxB: $('otaGroupMaxB'),
      metadataMax: $('otaMetadataMax'),
      metadataSlots: $('otaMetadataSlots'),
      blockSize: $('otaBlockSize'),
      cdms: $('otaCdms'),
      outDir: $('otaOutDir'),
      outDirPickBtn: $('otaOutDirPickBtn'),
      makeZip: $('otaMakeZip'),
      startBtn: $('otaStartBtn'),
      cancelBtn: $('otaCancelBtn'),
      toFlashBtn: $('otaToFlashBtn'),
      statusBox: $('otaStatusBox'),
      statusFill: $('otaStatusFill'),
      status: $('otaStatus'),
      log: $('otaLog')
    };
    el.openBtn && el.openBtn.addEventListener('click', open);
    el.closeBtn && el.closeBtn.addEventListener('click', onClose);
    el.pickBtn && el.pickBtn.addEventListener('click', onPick);
    el.outDirPickBtn && el.outDirPickBtn.addEventListener('click', onPickOutDir);
    el.makeZip && el.makeZip.addEventListener('change', function () { setBusy(state.busy); });
    el.startBtn && el.startBtn.addEventListener('click', onStart);
    el.cancelBtn && el.cancelBtn.addEventListener('click', cancel);
    el.toFlashBtn && el.toFlashBtn.addEventListener('click', gotoFlash);
    if (el.dialog) el.dialog.addEventListener('click', function (ev) {
      if (ev.target === el.dialog && !state.busy) el.dialog.classList.remove('show');
    });
    ['superSize','groupMaxA','groupMaxB','metadataMax','metadataSlots'].forEach(function (key) {
      if (el[key]) el[key].addEventListener('input', function () { setBusy(state.busy); });
    });
    fillDefaults();
  }

  root.SkyToolsPage = {
    initUI: initUI,
    render: function () {},
    open: open,
    inspectPath: inspectPath,
    onStart: onStart,
    cancel: cancel,
    state: state
  };
})(typeof window !== 'undefined' ? window : globalThis);
