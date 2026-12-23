/* 天树刷机 · Step 模型 */
(function (root) {
  'use strict';

  var TYPES = ['flash', 'erase', 'reboot', 'set_active', 'format', 'raw', 'wait', 'wait_reconnect', 'confirm', 'decompress'];

  var FA_BT_TARGETS = ['bootloader', 'fastboot', 'fastbootd'];

  function isModeSwitchTarget(target) {
    if (!target) return false;
    var t = String(target).toLowerCase().trim();
    return FA_BT_TARGETS.indexOf(t) >= 0;
  }

  function tokenContains(haystack, needle) {
    var h = ' ' + String(haystack || '').replace(/\s+/g, ' ').trim() + ' ';
    var n = String(needle || '').replace(/\s+/g, ' ').trim();
    return !!n && h.indexOf(' ' + n + ' ') >= 0;
  }

  var PLACEHOLDER_RE = /(%\*|%[1-9]|\$[@*]|\$[1-9])/;
  var PLACEHOLDER_FIELDS = [
    'partition', 'file', 'imagePath', 'slot', 'target', 'command', 'raw', 'label', 'customLabel',
    'prefixParams', 'params', 'placeholder', 'inputFile', 'outputDir', 'outputFile', 'format'
  ];

  function hasPlaceholder(step) {
    if (!step) return false;
    for (var i = 0; i < PLACEHOLDER_FIELDS.length; i++) {
      var v = step[PLACEHOLDER_FIELDS[i]];
      if (Array.isArray(v)) v = v.join(' ');
      if (typeof v === 'string' && PLACEHOLDER_RE.test(v)) return true;
    }
    return false;
  }

  /** 是否为 flash_check 类命令（raw / command 文本包含 flash_check） */
  var FLASH_CHECK_RE = /\bflash_check\b/i;
  function isFlashCheck(step) {
    if (!step) return false;
    return (typeof step.raw === 'string' && FLASH_CHECK_RE.test(step.raw)) ||
      (typeof step.command === 'string' && FLASH_CHECK_RE.test(step.command));
  }

  /**
   * 线刷页默认删除 flash_check 步骤：
   * - 标记 disabled + _autoDeleted，执行器会跳过
   * - 用户点过「还原」（_flashCheckRestored）后不再自动删除
   */
  function applyFlashCheckDefault(list) {
    (list || []).forEach(function (st) {
      if (!st || !isFlashCheck(st)) return;
      if (st._flashCheckRestored) return;
      st.disabled = true;
      st._autoDeleted = true;
    });
    return list;
  }

  function substituteArgs(str, args) {
    var a = String(args || '').trim();
    return String(str || '')
      .replace(/%\*/g, a)
      .replace(/\$[@*]/g, a)
      .replace(/%([1-9])/g, function (m, n) {
        var idx = Number(n) - 1;
        var parts = a.split(/\s+/);
        return parts[idx] || '';
      })
      .replace(/\$([1-9])/g, function (m, n) {
        var idx = Number(n) - 1;
        var parts = a.split(/\s+/);
        return parts[idx] || '';
      })
      .replace(/\s{2,}/g, ' ').trim();
  }

  function dropEmptyFields(step) {
    PLACEHOLDER_FIELDS.forEach(function (f) {
      if (!(f in step)) return;
      var v = step[f];
      if (Array.isArray(v)) {
        v = v.filter(function (x) { return !(typeof x === 'string' && !x.trim()); });
        if (!v.length) delete step[f];
        else step[f] = v;
      } else if (typeof v === 'string' && !v.trim()) {
        delete step[f];
      }
    });
    return step;
  }

  /**
   * 用输入框参数替换步骤中的占位符：
   * - 所有文本字段都参与替换（含 slot/target/label 等）
   * - 非空参数合并进 prefixParams/raw
   * - placeholder 字段不再保留；替换后为空的前缀/附加参数等字段被省略
   * 空输入时步骤里不残留 %* / %1 / $* 等占位符。
   */
  function applyArgsToStep(step, args) {
    if (!step || typeof step !== 'object') return step;
    var ns = Object.assign({}, step);
    PLACEHOLDER_FIELDS.forEach(function (f) {
      if (!(f in ns)) return;
      var v = ns[f];
      if (Array.isArray(v)) {
        ns[f] = v.map(function (x) { return typeof x === 'string' ? substituteArgs(x, args) : x; });
      } else if (typeof v === 'string') {
        ns[f] = substituteArgs(v, args);
      }
    });
    if (Array.isArray(ns.placeholder)) ns.placeholder = ns.placeholder.join(' ');
    ns = foldPlaceholder(ns);
    if ('placeholder' in ns) delete ns.placeholder;
    return dropEmptyFields(ns);
  }

  /**
   * 把已替换完成的 placeholder 参数合并到可执行字段：
   * - flash/erase/format：并入 prefixParams（放在动作前）
   * - raw：并入 raw 的 fastboot/adb 前缀之后
   * 解析器只把占位符放在 placeholder（和后缀 raw）里时，保证输入框的参数真正生效。
   */
  function foldPlaceholder(step) {
    if (!step || typeof step !== 'object') return step;
    var ph = typeof step.placeholder === 'string' ? step.placeholder.trim() : '';
    if (!ph || /(%\*|%[1-9]|\$[@*]|\$[1-9])/.test(ph)) return step;
    var s = Object.assign({}, step);
    if (s.type === 'flash' || s.type === 'erase' || s.type === 'format') {
      var pre = String(s.prefixParams || '').trim();
      if (!tokenContains(pre, ph)) s.prefixParams = (ph + (pre ? ' ' + pre : '')).trim();
    } else if (s.type === 'raw') {
      var raw = String(s.raw || '').trim();
      if (raw && !tokenContains(raw, ph)) {
        if (/^(fastboot|adb)\s+/i.test(raw)) raw = raw.replace(/^(fastboot|adb)\s+/i, '$1 ' + ph + ' ');
        else raw = ph + ' ' + raw;
        s.raw = raw;
      }
    }
    return s;
  }

  function normalize(step) {
    if (!step || typeof step !== 'object') throw new Error('无效步骤');
    var type = String(step.type || 'raw').toLowerCase();
    if (TYPES.indexOf(type) < 0) type = 'raw';
    var s = Object.assign({}, step, { type: type });
    s = foldPlaceholder(s);
    if (s.type === 'flash') {
      if (!s.partition) throw new Error('flash 步骤缺少 partition');
      if (!s.file && s.imagePath) s.file = s.imagePath;
      if (!s.file) throw new Error('flash 步骤缺少镜像路径');
      if (!s.safe) s.safe = false;
      if (s.safe === undefined) s.safe = false;
    }
    if (s.type === 'erase' || s.type === 'format') {
      if (!s.partition) throw new Error(type + ' 步骤缺少 partition');
      if (s.safe === undefined) s.safe = true;
    }
    if (s.type === 'reboot') {
      s.target = s.target || 'system';
      if (s.safe === undefined) s.safe = false;
    }
    if (s.type === 'set_active') {
      if (!s.slot && s.partition) s.slot = s.partition;
      if (!s.slot) throw new Error('set_active 步骤缺少 slot');
      if (s.safe === undefined) s.safe = true;
    }
    if (s.type === 'raw') {
      if (!s.command && !s.raw) throw new Error('raw 步骤缺少 command');
      if (s.safe === undefined) s.safe = false;
    }
    if (s.type === 'wait' && !s.ms) s.ms = 1000;
    if (s.type === 'wait_reconnect') s.target = s.target || 'bootloader';
    if (s.safe === undefined) s.safe = false;
    s.label = s.customLabel || describe(s);
    return s;
  }

  var TARGET_LABELS = {
    system: '系统',
    recovery: 'Recovery（REC）',
    bootloader: 'Bootloader（BT）',
    fastboot: 'Fastboot（FA）',
    fastbootd: 'Fastboot（FA）'
  };
  var TARGET_SHORT = {
    system: '系统',
    recovery: 'REC',
    bootloader: 'BT',
    fastboot: 'FA',
    fastbootd: 'FA'
  };

  function targetLabel(t) {
    var k = String(t || 'system').toLowerCase();
    return TARGET_LABELS[k] || k;
  }

  /** 大白话标题 */
  function describe(s) {
    var cmd = String(s.command || s.raw || '').trim();
    switch (s.type) {
      case 'flash': return '刷写 ' + (s.partition || '') + ' 分区';
      case 'erase': return '擦除 ' + (s.partition || '') + ' 分区';
      case 'format': return '格式化 ' + (s.partition || '') + ' 分区';
      case 'reboot': {
        var tl = targetLabel(s.target);
        return tl === '系统' ? '重启到系统' : '重启到 ' + tl;
      }
      case 'set_active': {
        var slot = String(s.slot || s.partition || '').toUpperCase();
        return '切换活动槽位到 ' + slot + ' 槽';
      }
      case 'raw': {
        if (cmd === '-w') return '清除数据（-w）';
        if (/^flashing\s+unlock/i.test(cmd)) return '解锁 Bootloader';
        if (/^flashing\s+lock/i.test(cmd)) return '给 Bootloader 上锁';
        if (/^oem\s+unlock/i.test(cmd)) return '解锁 Bootloader（oem）';
        if (/^oem\s+lock/i.test(cmd)) return '给 Bootloader 上锁（oem）';
        if (/^delete-logical-partition/i.test(cmd)) return '清理逻辑分区 ' + (cmd.split(':')[1] || '');
        if (/^create-logical-partition/i.test(cmd)) return '创建逻辑分区 ' + (cmd.split(':')[1] || '');
        if (/^resize-logical-partition/i.test(cmd)) return '调整逻辑分区大小 ' + (cmd.split(':')[1] || '');
        if (/^update-super/i.test(cmd)) return '更新 super 分区';
        return '执行命令：' + cmd;
      }
      case 'wait': return '等待 ' + (s.ms || 0) + ' 毫秒';
      case 'wait_reconnect': return '等待设备重连（' + (TARGET_SHORT[String(s.target || '').toLowerCase()] || s.target || '') + '）';
      case 'confirm': return '等待确认';
      case 'decompress': return '解压 ' + (s.inputFile || '');
      default: return s.type;
    }
  }

  /** 副标题（镜像地址 / 分区 / 原始命令） */
  function detail(s) {
    switch (s.type) {
      case 'flash': {
        var lines = ['镜像地址：' + (s.file || s.imagePath || '')];
        if (s.prefixParams) lines.push('前缀参数：' + s.prefixParams);
        if (s.params) lines.push('附加参数：' + s.params);
        return lines.join('\n');
      }
      case 'erase':
      case 'format': return '分区：' + (s.partition || '');
      case 'set_active': return '重启后生效';
      case 'wait_reconnect': return '每 3 秒检测一次，最多等 150 秒';
      case 'raw': {
        var out = s.command || '';
        if (s.raw && s.raw !== out) out = out ? (out + '\n原始命令：' + s.raw) : s.raw;
        return out;
      }
      case 'decompress': return (s.inputFile || '') + (s.outputFile ? ' → ' + s.outputFile : '');
      default: return '';
    }
  }

  /**
   * 规范化 + 在 reboot 到 FA/BT 后自动插入 wait_reconnect 步骤
   * @param {Array} steps
   */
  function sameTarget(a, b) {
    return String(a || '').toLowerCase() === String(b || '').toLowerCase();
  }

  /** 规范化，并在 reboot 到 FA/BT 之后自动插入 wait_reconnect（幂等，重复调用不会插两次） */
  function prepare(steps) {
    var out = [];
    (steps || []).forEach(function (raw) {
      var s = normalize(raw);
      out.push(s);
      if (s.type === 'reboot' && isModeSwitchTarget(s.target)) {
        out.push(normalize({ type: 'wait_reconnect', target: s.target }));
      }
    });
    // 去掉相邻重复的 wait_reconnect（同目标）
    var cleaned = [];
    out.forEach(function (x) {
      var prev = cleaned.length ? cleaned[cleaned.length - 1] : null;
      if (prev && x.type === 'wait_reconnect' && prev.type === 'wait_reconnect' &&
          sameTarget(prev.target, x.target)) {
        return;
      }
      cleaned.push(x);
    });
    return cleaned;
  }

  root.SkySteps = {
    TYPES: TYPES,
    isModeSwitchTarget: isModeSwitchTarget,
    normalize: normalize,
    prepare: prepare,
    describe: describe,
    detail: detail,
    targetLabel: targetLabel,
    sameTarget: sameTarget,
    foldPlaceholder: foldPlaceholder,
    hasPlaceholder: hasPlaceholder,
    substituteArgs: substituteArgs,
    applyArgsToStep: applyArgsToStep,
    isFlashCheck: isFlashCheck,
    applyFlashCheckDefault: applyFlashCheckDefault
  };
})(typeof window !== 'undefined' ? window : globalThis);
