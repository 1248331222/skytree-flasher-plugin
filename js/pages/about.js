/* 天树刷机 · 关于页 + 插件自更新 */
(function (root) {
  'use strict';

  var PLUGIN_FALLBACK = { version: '0.4.7', versionCode: 29 };
  // 线上地址优先：plugin.json 配了 updateJson 时由宿主默认使用；否则用本机更新源
  var LOCAL_UPDATE_SOURCE = '/sdcard/1/天树刷机/update.json';

  var CHANGELOG = [
    {
      version: '0.4.7', versionCode: 29,
      notes: [
        '同步解析器开发指南至宿主 v0.0.37：flashall/update、flash:raw、boot 重打包、format 真正格式化等命令已支持，补充宿主版本差异与刷前检查变化。',
        'README 增加解析器开发指南入口。',
        '精简页面与核心脚本中的未使用变量、DOM 引用和重复校验逻辑。'
      ]
    },
    {
      version: '0.4.6', versionCode: 28,
      notes: [
        '适配宿主 v0.0.36：补充 PARTITION_NOT_FOUND / IMAGE_TOO_LARGE / FASTBOOTD_REQUIRED 错误提示；重连超时提示更明确。',
        '格式化 data 改为 fastboot -w + fastboot format userdata（-w 已含 metadata 擦除，不再重复）；卡刷转线刷脚本同步。',
        '设备页刷新增加重入保护，避免宿主 fastboot 操作锁下轮询堆积；移除死代码。',
        '关于页优先按宿主能力清单判断插件自更新与更新源类型。',
        '同步解析器开发指南（v0.0.36 刷前检查、-w 语义、动态槽位）；返回键先关闭插件内弹窗。'
      ]
    },
    {
      version: '0.4.5', versionCode: 27,
      notes: [
        '修复终止刷写时步骤计数多算、完成列表出现 -1、结束事件重复触发的问题；终止提示更准确。',
        '修复等待设备重连时 waitForDevice 返回空被误判为成功的问题；重连失败定位到等待步骤，点击继续不再重跑重启。',
        '修复卡刷转线刷取消时在准备/校验阶段仍被标记取消、后续误报「操作已取消」的问题。',
        '修复镜像文件夹模式下镜像文件名大小写与真实路径不一致、以及已含槽位后缀的分区名被拼成 boot_ab 的问题。',
        '修复 flash_check 步骤自动删除状态在解析后被重置、设备选择弹窗取消被误报为未检测到设备的问题。',
        '「去线刷页」在选择脚本后自动解析；修正本机更新源路径错字。',
        '修复 outputFile 无斜杠时解压输出目录推导错误；输出目录校验会折叠 . / ..，防止绕过。',
        '解析器直链安装改为先下载到临时文件再安装；参数输入不再逐字符写日志；重新打开转换弹窗保留已修改的 super 参数。'
      ]
    },
    {
      version: '0.4.4', versionCode: 26,
      notes: [
        '适配宿主 v0.0.34：OTA 转换优先使用 archive.payloadToSuper，逻辑分区直接打包进 super.img，不再落地中间镜像；旧宿主自动回退 payloadExtract + superPack。',
        'zipPack 支持宿主 auto 压缩（.img 等用 store，脚本等用 deflate）；旧宿主回退 deflate level 1。',
        '进度显示新增 preparingPayload 阶段；payload 解析结果显示存储方式（stored/deflated）。'
      ]
    },
    {
      version: '0.4.3', versionCode: 25,
      notes: [
        '卡刷转线刷支持选择镜像文件夹（MT 管理器提取后的 .img 文件夹），默认原地生成，跳过 payload 解压；文件夹只接受 .img 镜像。',
        '生成的脚本新增三种清理选项：默认（不清理）、双清（fastboot erase data + fastboot erase cache）、格式化 data。',
        '选择前显示卡刷包 / 文件夹说明提示，选择后隐藏；文件选择器支持选择当前文件夹。',
        '设备页「双清」改为 fastboot erase data + fastboot erase cache，确认弹窗与提示同步更新。'
      ]
    },
    {
      version: '0.4.2', versionCode: 24,
      notes: [
        '性能优化：日志改为环形缓冲并增量渲染，步骤列表按行增量更新，参数输入合并到渲染帧。',
        '卡刷转线刷：输出目录已存在时逐文件重命名覆盖，不再整目录复制；zip 线刷包改用速度优先的压缩级别。',
        '转换脚本自检与残留镜像清理改用一次目录读取，减少桥接往返。',
        '设备轮询在刷机任务执行期间暂停，任务结束后自动刷新；设备状态查询改为并发。'
      ]
    },
    {
      version: '0.4.1', versionCode: 23,
      notes: [
        '设备页互换「重启模块」与「切换卡槽」的位置，重启模块现已前置。'
      ]
    },
    {
      version: '0.4.0', versionCode: 22,
      notes: [
        '设备页新增「数据清理」：Fastboot 模式下支持双清和格式化 data。',
        '双清执行 fastboot -w；格式化 data 依次执行 fastboot -w、fastboot erase metadata、fastboot format userdata。',
        '清理前二次确认，执行中禁用按钮并记录命令输出。'
      ]
    },
    {
      version: '0.3.9', versionCode: 21,
      notes: [
        '修复设备页「重启模块」的 FASTBOOT 按钮在 ADB 模式下误用 reboot bootloader 的问题。',
        'FASTBOOT 重启现在使用 reboot fastboot（fastbootd）；步骤执行器 ADB 模式的 fastboot/fastbootd 目标同步修正。'
      ]
    },
    {
      version: '0.3.8', versionCode: 20,
      notes: [
        '修复液态玻璃模式下「开始刷写」按钮被磨砂半透明背景覆盖、颜色变浅的问题。',
        '开始刷写保持实心强调色，运行中橙色、暂停/继续绿色。'
      ]
    },
    {
      version: '0.3.7', versionCode: 19,
      notes: [
        '修复日志窗口把所有 INFO 英文日志误加上「操作失败：」前缀的问题。',
        '日志只翻译 WARN / ERROR，INFO 原样显示；无法翻译的英文不再强行加「操作失败：」。'
      ]
    },
    {
      version: '0.3.5', versionCode: 17,
      notes: [
        '底部标签栏适配宿主液态玻璃风格：胶囊磨砂底、滑动胶囊指示器、按压跟随与水波感。',
        '保留「关于」竖排窄标签与五个标签布局。'
      ]
    },
    {
      version: '0.3.4', versionCode: 16,
      notes: [
        '主题改为跟随宿主 v0.0.30 的液态玻璃主题变量与强调色。',
        '卡片、按钮、标签栏和弹窗改为同色系磨砂样式；宿主开启液态玻璃时启用背景模糊。',
        '旧宿主无主题变量时保留原配色，深浅色自动跟随宿主。'
      ]
    },
    {
      version: '0.3.3', versionCode: 15,
      notes: [
        '缩小卡刷转线刷底部日志窗高度（约减半）。'
      ]
    },
    {
      version: '0.3.2', versionCode: 14,
      notes: [
        '卡刷转线刷日志窗固定在底部，增大日志窗和字号，提升可读性。',
        '进度改为显示在状态文字行的图形背景上。',
        '逻辑分区下方新增可折叠的“更多分区”，可单独勾选其他分区作为逻辑分区，默认折叠且不勾选。',
        '标题后增加红色测试范围提示，标题栏空间不足时自动换行。'
      ]
    },
    {
      version: '0.3.1', versionCode: 13,
      notes: [
        '修复卡刷转线刷的文件选择器被转换弹窗遮挡的问题。',
        '输出目录新增文件夹选择按钮，可在所选目录下自动追加 OTA 名称子目录。',
        '新增可选「同时打包 zip 线刷包」，默认不勾选，由宿主 v0.0.18 原生 zipPack 生成。'
      ]
    },
    {
      version: '0.3.0', versionCode: 12,
      notes: [
        '工具页新增「卡刷转线刷」：读取完整 OTA 的 payload.bin，提取镜像并打包 super.img。',
        '支持选择逻辑分区、修改 super 参数、可选 fastboot oem cdms。',
        '生成 flash_all.bat 与 flash_all.sh，preloader 双刷，其余分区 _ab，最后 set_active a 重启。',
        '需要 Dioxamine 增强版 v0.0.17+ 的原生 payload/super API。'
      ]
    },
    {
      version: '0.2.9', versionCode: 11,
      notes: [
        '更新插件图标和作者信息。'
      ]
    },
    {
      version: '0.2.8', versionCode: 10,
      notes: [
        '接入线上插件更新源，支持在插件内检查和安装新版本。'
      ]
    },
    {
      version: '0.2.7', versionCode: 9,
      notes: [
        '新增「关于」页面：版本更新说明、插件更新、软件简介。',
        '底部新增竖排「关于」小标签，位于线刷和工具之间。',
        '接入宿主插件自更新入口，支持检查和安装新版插件。'
      ]
    },
    {
      version: '0.2.6', versionCode: 8,
      notes: [
        '去掉刷写执行中的命令确认弹窗，safe 步骤直接执行并记日志。',
        'confirm 步骤自动通过，不再弹窗。',
        'flash_check 步骤默认删除并跳过执行，可手动点还原。',
        '同步解析器开发指南与内嵌指南。'
      ]
    },
    {
      version: '0.2.5', versionCode: 7,
      notes: [
        '占位符空输入时默认不输出任何内容，步骤列表不再残留 %* 等符号。',
        '占位符替换覆盖 slot、target、label 等字段，并清理替换后的空字段。',
        '同步解析器开发指南。'
      ]
    },
    {
      version: '0.2.4', versionCode: 6,
      notes: [
        '补正解析器开发指南：ctx.extraArgs 保留字段、placeholder 合并规则、decompress 字段、wait_reconnect 自动插入。'
      ]
    },
    {
      version: '0.2.3', versionCode: 5,
      notes: [
        '移除通用解析器兜底，未匹配的特征键明确提示安装或开发对应解析器。'
      ]
    },
    {
      version: '0.2.2', versionCode: 4,
      notes: [
        '内置 22 个特征键解析器，替换旧解析器包；外部同名解析器仍可覆盖。'
      ]
    },
    {
      version: '0.2.1', versionCode: 3,
      notes: [
        '刷写进度提示：统计可执行步骤总数、已完成数和当前步骤序号。'
      ]
    },
    {
      version: '0.2.0', versionCode: 2,
      notes: [
        '适配 Dioxamine 增强版 v0.0.7+，改用宿主 fastboot.exec 执行刷写。',
        '增加宿主能力探测和版本兼容提示。'
      ]
    }
  ];

  var el = {};
  var started = false;
  var state = {
    info: null,
    latest: null,
    busy: false,
    updating: false
  };

  function $(id) { return document.getElementById(id); }
  function bridge() { return root.SkyBridge; }
  function log() { return root.SkyLogger; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function pluginApi() {
    var d = root.dioxamine;
    return d && d.plugin ? d.plugin : null;
  }

  /** 宿主能力清单里的 plugin 段（可能为 null） */
  function pluginCaps() {
    var b = bridge();
    var host = b && b.hostCapabilities ? b.hostCapabilities() : null;
    return host && host.plugin ? host.plugin : null;
  }

  function apiReady() {
    var api = pluginApi();
    var pc = pluginCaps();
    if (pc && pc.selfUpdate === false) return false;
    return !!(api && typeof api.getInfo === 'function' &&
      typeof api.checkUpdate === 'function' && typeof api.installUpdate === 'function');
  }

  function errText(e) {
    var code = e && e.code;
    var map = {
      PERMISSION_DENIED: '缺少网络权限，无法检查插件更新',
      PLUGIN_NOT_INSTALLED: '宿主无法读取当前插件信息',
      NO_UPDATE_SOURCE: '尚未配置插件更新源',
      INVALID_SOURCE: '更新源地址无效',
      UPDATE_CHECK_FAILED: '检查更新失败，请检查网络或更新源',
      UPDATE_ID_MISMATCH: '更新源与当前插件不匹配',
      DOWNLOAD_FAILED: '下载更新包失败',
      CHECKSUM_MISMATCH: '更新包校验失败',
      INVALID_UPDATE_PACKAGE: '更新包无效',
      NO_UPDATE: '已是最新版本',
      VERSION_CHANGED: '插件版本已变化，请重试',
      INSTALL_FAILED: '安装更新失败',
      UPDATE_IN_PROGRESS: '已有更新任务在进行中',
      CANCELLED: '已取消更新'
    };
    if (code && map[code]) return map[code];
    var b = bridge();
    if (b && b.errText) {
      try { return b.errText(e); } catch (_) {}
    }
    return (e && e.message) ? e.message : String(e || '未知错误');
  }

  function formatSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  function setStatus(text, tone) {
    if (!el.status) return;
    el.status.textContent = text || '';
    el.status.classList.remove('ok', 'err', 'warn');
    if (tone) el.status.classList.add(tone);
  }

  function setProgress(pct, visible) {
    if (el.progressWrap) el.progressWrap.style.display = visible ? 'block' : 'none';
    if (el.progressBar) el.progressBar.style.width = Math.max(0, Math.min(100, pct || 0)) + '%';
  }

  function setButtons() {
    if (el.checkBtn) el.checkBtn.disabled = state.busy;
    if (el.updateBtn) {
      el.updateBtn.style.display = (state.latest && !state.updating) ? '' : 'none';
      el.updateBtn.disabled = state.busy;
    }
    if (el.cancelBtn) {
      el.cancelBtn.style.display = state.updating ? '' : 'none';
      el.cancelBtn.disabled = !state.updating;
    }
  }

  function renderVersion(info) {
    if (el.version) {
      if (info && info.version) {
        el.version.innerHTML = 'v' + esc(info.version) +
          ' <span class="about-vcode">versionCode ' + esc(info.versionCode) + '</span>';
      } else {
        el.version.innerHTML = 'v' + esc(PLUGIN_FALLBACK.version) +
          ' <span class="about-vcode">versionCode ' + esc(PLUGIN_FALLBACK.versionCode) + '</span>';
      }
    }
    renderChangelog(info && info.version);
  }

  function renderChangelog(currentVersion) {
    if (!el.changelog) return;
    var openIdx = 0;
    if (currentVersion) {
      for (var i = 0; i < CHANGELOG.length; i++) {
        if (CHANGELOG[i].version === currentVersion) { openIdx = i; break; }
      }
    }
    el.changelog.innerHTML = CHANGELOG.map(function (entry, idx) {
      var notes = (entry.notes || []).map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('');
      return '<details class="changelog-item' + (idx === openIdx ? ' changelog-current' : '') + '"' +
        (idx === openIdx ? ' open' : '') + '>' +
        '<summary><span class="changelog-ver">v' + esc(entry.version) + '</span>' +
        '<span class="changelog-code">versionCode ' + esc(entry.versionCode) + '</span></summary>' +
        '<ul class="changelog-notes">' + notes + '</ul>' +
        '</details>';
    }).join('');
  }

  function renderHost() {
    if (!el.host) return;
    var b = bridge();
    var info = b && b.appInfo ? b.appInfo() : null;
    if (info && (info.appName || info.versionName)) {
      el.host.textContent = (info.appName || 'Dioxamine') +
        (info.versionName ? ' ' + info.versionName : '') +
        (info.versionCode != null ? ' (' + info.versionCode + ')' : '');
    } else {
      el.host.textContent = 'Dioxamine 增强版';
    }
  }

  function renderSourceHint(info) {
    if (!el.hint) return;
    if (info && (info.hasUpdateJson || info.updateJson)) {
      el.hint.textContent = '更新源：线上更新（plugin.json 已配置）。只更新「天树刷机」插件本身。';
    } else {
      el.hint.textContent = '更新源：本机 update.json（线上地址尚未配置时回退）。只更新「天树刷机」插件本身。';
    }
  }

  async function refreshInfo() {
    renderHost();
    if (!apiReady()) {
      renderVersion(null);
      renderSourceHint(null);
      setStatus('当前宿主版本不支持插件自更新，请到 App 插件页手动安装新包。', 'warn');
      if (el.checkBtn) el.checkBtn.disabled = true;
      return;
    }
    try {
      var info = await pluginApi().getInfo();
      state.info = info || null;
      renderVersion(state.info);
      renderSourceHint(state.info);
      setStatus('');
    } catch (e) {
      renderVersion(null);
      setStatus('读取插件版本信息失败：' + errText(e), 'err');
    }
    setButtons();
  }

  function updateOptions() {
    var info = state.info;
    var opts = {};
    if (!(info && (info.hasUpdateJson || info.updateJson))) {
      // 仅在宿主声明支持本机路径更新源（或未提供能力清单）时回退到本机 update.json
      var pc = pluginCaps();
      var sources = pc && Array.isArray(pc.updateSources) ? pc.updateSources : null;
      if (!sources || sources.indexOf('path') >= 0) opts.source = LOCAL_UPDATE_SOURCE;
    }
    return opts;
  }

  async function checkUpdate() {
    if (state.busy) return;
    var api = pluginApi();
    if (!apiReady()) { setStatus('当前宿主不支持插件自更新。', 'warn'); return; }
    state.busy = true;
    state.latest = null;
    setButtons();
    setStatus('正在检查更新…');
    try {
      if (!state.info) {
        try { state.info = await api.getInfo(); } catch (_) {}
      }
      var res = await api.checkUpdate(updateOptions());
      if (res && res.available && res.latest) {
        state.latest = res.latest;
        setStatus('发现新版本 v' + res.latest.version +
          '（versionCode ' + res.latest.versionCode + '），点击「立即更新」。', 'ok');
      } else {
        setStatus('已是最新版本' + (state.info && state.info.version ? ' v' + state.info.version : '') + '。', 'ok');
      }
      if (log()) log().info('关于', '检查插件更新：' + JSON.stringify(res || {}));
    } catch (e) {
      if (log()) log().warn('关于', '检查插件更新失败：' + errText(e));
      setStatus(errText(e), 'err');
    } finally {
      state.busy = false;
      setButtons();
    }
  }

  function onProgress(p) {
    if (!p) return;
    var phase = p.phase || '';
    if (phase === 'checking') {
      setProgress(0, true);
      setStatus('正在检查更新…');
    } else if (phase === 'downloading') {
      var pct = (p.total > 0 && p.current >= 0) ? Math.floor(p.current / p.total * 100) : 0;
      setProgress(pct, true);
      setStatus('正在下载更新包 ' + pct + '%' +
        (p.total > 0 && p.current >= 0 ? '（' + formatSize(p.current) + ' / ' + formatSize(p.total) + '）' : ''));
    } else if (phase === 'verifying') {
      setProgress(100, true);
      setStatus('正在校验更新包…');
    } else if (phase === 'confirming') {
      setStatus('等待宿主确认安装…', 'warn');
    } else if (phase === 'installing') {
      setStatus('正在安装更新…');
    }
  }

  async function installUpdate() {
    if (state.busy || !state.latest) return;
    var api = pluginApi();
    if (!apiReady()) { setStatus('当前宿主不支持插件自更新。', 'warn'); return; }
    state.busy = true;
    state.updating = true;
    setButtons();
    setProgress(0, true);
    setStatus('开始更新…');
    try {
      var opts = updateOptions();
      opts.onProgress = onProgress;
      var res = await api.installUpdate(opts);
      if (res && res.updated) {
        state.latest = null;
        setProgress(100, true);
        setStatus('已更新到 v' + res.version + '，请重新打开插件生效。', 'ok');
        if (log()) log().info('关于', '插件更新完成：' + JSON.stringify(res));
      } else {
        setStatus('更新未完成，请重试。', 'warn');
      }
    } catch (e) {
      var tone = (e && e.code === 'CANCELLED') ? 'warn' : 'err';
      if (log()) log().warn('关于', '插件更新失败：' + errText(e));
      setStatus(errText(e), tone);
    } finally {
      state.busy = false;
      state.updating = false;
      setButtons();
      setProgress(0, false);
    }
  }

  async function cancelUpdate() {
    var api = pluginApi();
    if (!api || typeof api.cancelUpdate !== 'function') return;
    try {
      var res = await api.cancelUpdate();
      if (res && res.cancelled) setStatus('正在取消更新…', 'warn');
      else setStatus('当前没有进行中的更新。', 'warn');
    } catch (e) {
      setStatus(errText(e), 'err');
    }
  }

  function initUI() {
    if (started) return;
    started = true;
    el = {
      version: $('aboutVersion'),
      changelog: $('aboutChangelog'),
      hint: $('aboutUpdateHint'),
      status: $('aboutUpdateStatus'),
      checkBtn: $('aboutCheckBtn'),
      updateBtn: $('aboutUpdateBtn'),
      cancelBtn: $('aboutCancelBtn'),
      progressWrap: $('aboutUpdateProgressWrap'),
      progressBar: $('aboutUpdateProgress'),
      host: $('aboutHostVersion')
    };
    if (el.checkBtn) el.checkBtn.addEventListener('click', checkUpdate);
    if (el.updateBtn) el.updateBtn.addEventListener('click', installUpdate);
    if (el.cancelBtn) el.cancelBtn.addEventListener('click', cancelUpdate);
    renderChangelog(null);
    refreshInfo();
  }

  root.SkyAboutPage = {
    initUI: initUI,
    refresh: refreshInfo,
    checkUpdate: checkUpdate
  };
})(typeof window !== 'undefined' ? window : globalThis);
