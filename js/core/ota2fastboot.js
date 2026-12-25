/* 天树刷机 · 卡刷转线刷核心逻辑（纯函数，便于测试） */
(function (root) {
  'use strict';

  var DEFAULT_BASE_OUT = '/sdcard/Download/天树线刷包';

  // 与附件 super_packing.md 的 turner / pad4.04 预设一致；用户可在界面修改
  var DEFAULTS = {
    superSize: 0x2C0000000,          // 11,811,160,064
    groupMaxA: 11800674304,
    groupMaxB: 11800674304,
    metadataMaxSize: 65536,
    metadataSlotCount: 3,
    logicalBlockSize: 4096,
    headerVersion: '10.2',
    virtualAb: true,
    sparse: true,
    slot: 'a',
    oemCdms: false
  };

  // 默认逻辑分区（按确认的方案）；界面按 OTA 中实际存在的分区展示
  var LOGICAL_PARTITIONS = [
    'system', 'system_ext', 'product', 'vendor', 'odm',
    'odm_dlkm', 'vendor_dlkm', 'system_dlkm', 'mi_ext', 'mi_product'
  ];

  var PRELOADER_NAMES = ['preloader_raw', 'preloader'];

  function parseNumber(value, label) {
    if (typeof value === 'number') {
      if (!isFinite(value)) throw new Error((label || '数值') + '无效');
      return value;
    }
    var s = String(value == null ? '' : value).trim().replace(/,/g, '');
    if (!s) throw new Error((label || '数值') + '不能为空');
    var n;
    if (/^0x/i.test(s)) n = parseInt(s, 16);
    else if (/^\d+$/.test(s)) n = Number(s);
    else throw new Error((label || '数值') + '格式无效：' + s);
    if (!isFinite(n) || n < 0 || Math.floor(n) !== n) throw new Error((label || '数值') + '无效：' + s);
    return n;
  }

  function formatDecimal(n) {
    return String(Number(n) || 0);
  }

  function formatHex(n) {
    var num = Number(n) || 0;
    return '0x' + num.toString(16).toUpperCase();
  }

  function sanitizeName(name) {
    var s = String(name || '').trim();
    s = s.replace(/\.zip$/i, '');
    s = s.replace(/[\\/:*?"<>|]/g, '_');
    s = s.replace(/^\.+/, '').replace(/\.+$/, '');
    s = s.replace(/\s+/g, ' ').trim();
    return s || 'OTA';
  }

  function defaultOutputDir(otaPath, baseDir) {
    var base = String(baseDir || DEFAULT_BASE_OUT).replace(/\/+$/, '');
    var name = String(otaPath || '').split('/').pop() || 'OTA.zip';
    return base + '/' + sanitizeName(name);
  }

  function stripImg(name) {
    return String(name || '').replace(/\.img$/i, '');
  }

  function partitionTarget(name) {
    var n = String(name || '').trim();
    if (!n) throw new Error('分区名不能为空');
    // 已带 _ab 或单槽位后缀（_a/_b）的分区名保持原样，避免拼出 boot_ab 这类不存在的分区名
    if (/_ab$/i.test(n) || /_(a|b)$/i.test(n)) return n;
    return n + '_ab';
  }

  function isPreloaderName(name) {
    return PRELOADER_NAMES.indexOf(String(name || '').toLowerCase()) >= 0;
  }

  /**
   * 根据 payload inspect 结果和提取结果生成刷写计划。
   * partitions: inspect 返回的 partitions（按顺序）
   * extracted: payloadExtract 返回的 partitions（含 path/size/sha256）
   * logicalNames: 用户勾选要打包进 super 的逻辑分区名
   * options: { oemCdms }
   */
  function buildImagePlan(partitions, extracted, logicalNames, options) {
    options = options || {};
    var list = Array.isArray(partitions) ? partitions.slice() : [];
    var extractedMap = {};
    (extracted || []).forEach(function (p) {
      if (p && p.name) extractedMap[p.name] = p;
    });
    var logicalSet = {};
    (logicalNames || []).forEach(function (n) {
      if (n) logicalSet[String(n)] = true;
    });

    // 只允许勾选实际存在且提取成功的分区
    var logical = [];
    var logicalMissing = [];
    (logicalNames || []).forEach(function (n) {
      if (!n) return;
      if (logicalSet[n] && extractedMap[n]) {
        logical.push({
          name: n,
          partition: n,
          path: extractedMap[n].path,
          file: extractedMap[n].file || (n + '.img'),
          size: Number(extractedMap[n].size) || 0,
          sha256: extractedMap[n].sha256 || ''
        });
      } else if (!extractedMap[n]) {
        logicalMissing.push(n);
      }
    });
    // 按 payload 顺序排列逻辑镜像
    logical.sort(function (a, b) {
      var ia = -1, ib = -1;
      list.forEach(function (p, i) {
        if (p && p.name === a.name) ia = i;
        if (p && p.name === b.name) ib = i;
      });
      return ia - ib;
    });

    var hasGeneratedSuper = logical.length > 0;
    var physical = [];
    var skippedSuper = [];
    var preloaderEntries = [];
    var otherPhysical = [];

    list.forEach(function (p) {
      if (!p || !p.name) return;
      var name = p.name;
      if (logicalSet[name] && extractedMap[name]) return;
      if (name === 'super' && hasGeneratedSuper) {
        skippedSuper.push(name);
        return;
      }
      var ex = extractedMap[name];
      if (!ex) return;
      var item = {
        name: name,
        partition: name,
        path: ex.path,
        file: ex.file || (name + '.img'),
        size: Number(ex.size) || 0,
        sha256: ex.sha256 || ''
      };
      if (isPreloaderName(name)) preloaderEntries.push(item);
      else otherPhysical.push(item);
    });

    // preloader_raw / preloader：只用其中一个文件，同时刷 preloader_a 和 preloader_b
    var warnings = [];
    if (logicalMissing.length) {
      warnings.push('以下逻辑分区在 OTA 中不存在或未提取成功，已忽略：' + logicalMissing.join('、'));
    }
    if (skippedSuper.length) {
      warnings.push('OTA 自带 super 分区镜像已忽略，将使用重新打包的 super.img。');
    }
    var preloader = null;
    if (preloaderEntries.length) {
      // 同时存在 preloader_raw 与 preloader 时优先使用 preloader_raw
      preloader = preloaderEntries.find(function (x) { return x.name === 'preloader_raw'; }) || preloaderEntries[0];
      if (preloaderEntries.length > 1) {
        warnings.push('检测到多个 preloader 镜像：' + preloaderEntries.map(function (x) { return x.file; }).join('、') +
          '，脚本使用 ' + preloader.file + '。');
      }
    }

    var commands = [];
    if (preloader) {
      commands.push({ partition: 'preloader_a', file: preloader.file });
      commands.push({ partition: 'preloader_b', file: preloader.file });
    }
    otherPhysical.forEach(function (item) {
      // super 始终直接刷到 super 分区，不加 _ab
      if (String(item.partition).toLowerCase() === 'super') {
        commands.push({ partition: 'super', file: item.file });
        return;
      }
      var target = partitionTarget(item.partition);
      if (target === item.partition && !/_ab$/i.test(item.partition)) {
        warnings.push('分区名 ' + item.partition + ' 已含槽位后缀，脚本保持原样使用 ' + target + '。');
      }
      commands.push({ partition: target, file: item.file });
    });
    if (hasGeneratedSuper) commands.push({ partition: 'super', file: 'super.img' });

    physical = preloaderEntries.concat(otherPhysical);

    return {
      commands: commands,
      logical: logical,
      physical: physical,
      preloader: preloader,
      preloaderEntries: preloaderEntries,
      otherPhysical: otherPhysical,
      hasGeneratedSuper: hasGeneratedSuper,
      generatedSuperFile: hasGeneratedSuper ? 'super.img' : '',
      skippedSuper: skippedSuper,
      warnings: warnings,
      oemCdms: !!options.oemCdms,
      wipeMode: options.wipeMode || 'none'
    };
  }

  function buildScripts(plan, options) {
    options = options || {};
    if (!plan || !Array.isArray(plan.commands)) throw new Error('缺少刷写计划');
    var cdms = plan.oemCdms !== undefined ? !!plan.oemCdms : !!options.oemCdms;
    var wipeMode = options.wipeMode !== undefined ? options.wipeMode : (plan.wipeMode || 'none');
    if (wipeMode !== 'none' && wipeMode !== 'double' && wipeMode !== 'format') {
      throw new Error('未知的脚本清理选项：' + wipeMode);
    }
    var commands = plan.commands.slice();

    var batLines = [
      '@echo off',
      'rem 天树刷机 卡刷转线刷',
      'rem 请在 Bootloader (Fastboot) 模式下运行',
      'rem 刷机有风险，请确认机型与镜像匹配'
    ];
    var shLines = [
      '#!/bin/sh',
      '# 天树刷机 卡刷转线刷',
      '# 请先进入本脚本所在目录，再运行：sh flash_all.sh',
      '# 请在 Bootloader (Fastboot) 模式下运行，刷机有风险'
    ];
    commands.forEach(function (c) {
      batLines.push('fastboot flash ' + c.partition + ' "%~dp0' + c.file + '"');
      shLines.push('fastboot flash ' + c.partition + ' "' + c.file + '"');
    });
    if (wipeMode === 'double') {
      batLines.push('fastboot erase data');
      batLines.push('fastboot erase cache');
      shLines.push('fastboot erase data');
      shLines.push('fastboot erase cache');
    } else if (wipeMode === 'format') {
      batLines.push('fastboot -w');
      batLines.push('fastboot erase metadata');
      batLines.push('fastboot format userdata');
      shLines.push('fastboot -w');
      shLines.push('fastboot erase metadata');
      shLines.push('fastboot format userdata');
    }
    if (cdms) {
      batLines.push('fastboot oem cdms');
      shLines.push('fastboot oem cdms');
    }
    batLines.push('fastboot set_active a');
    batLines.push('fastboot reboot');
    shLines.push('fastboot set_active a');
    shLines.push('fastboot reboot');

    return {
      bat: batLines.join('\r\n') + '\r\n',
      sh: shLines.join('\n') + '\n'
    };
  }

  /** 构造宿主 superPack 参数；outputPath 和 images 由调用方给出 */
  function buildSuperOptions(input, outputPath, images) {
    input = input || {};
    var superSize = parseNumber(input.superSize, 'super 大小');
    if (superSize <= 0 || superSize % 4096 !== 0) throw new Error('super 大小必须是 4096 的正整数倍');
    var groupMaxA = parseNumber(input.groupMaxA, 'main_a 组上限');
    var groupMaxB = parseNumber(input.groupMaxB, 'main_b 组上限');
    if (groupMaxA < 0 || groupMaxB < 0) throw new Error('组上限不能为负数');
    var metadataMaxSize = parseNumber(input.metadataMaxSize, 'metadata 大小');
    if (metadataMaxSize <= 0 || metadataMaxSize % 512 !== 0) throw new Error('metadata 大小必须是 512 的正整数倍');
    var metadataSlotCount = parseNumber(input.metadataSlotCount, 'metadata 槽数');
    if (metadataSlotCount <= 0) throw new Error('metadata 槽数必须大于 0');
    var logicalBlockSize = parseNumber(input.logicalBlockSize, '逻辑块大小');
    if (logicalBlockSize !== 4096) throw new Error('宿主 superPack 只支持逻辑块大小 4096');
    var headerVersion = String(input.headerVersion || DEFAULTS.headerVersion);
    if (headerVersion !== '10.2') throw new Error('宿主 superPack 只支持 header 版本 10.2');
    if (!Array.isArray(images) || !images.length) throw new Error('至少选择一个逻辑分区才能打包 super');
    images.forEach(function (img) {
      if (!img || !img.partition || !img.path) throw new Error('super 逻辑镜像参数不完整');
      if (/_(a|b)$/i.test(String(img.partition))) throw new Error('逻辑分区名不能以 _a/_b 结尾：' + img.partition);
    });
    return {
      outputPath: outputPath,
      superSize: superSize,
      slot: 'a',
      groupMaxA: groupMaxA,
      groupMaxB: groupMaxB,
      metadataMaxSize: metadataMaxSize,
      metadataSlotCount: metadataSlotCount,
      logicalBlockSize: logicalBlockSize,
      headerVersion: headerVersion,
      virtualAb: input.virtualAb !== false,
      sparse: input.sparse !== false,
      verify: true,
      overwrite: true,
      images: images
    };
  }

  /** 构造宿主 payloadToSuper 参数；直接由 payload 生成 super.img，逻辑分区不落地中间镜像 */
  function buildPayloadToSuperOptions(input, params) {
    input = input || {};
    params = params || {};
    if (!params.otaPath) throw new Error('缺少 OTA / payload 路径');
    if (!params.outputPath) throw new Error('缺少 super 输出路径');
    var superSize = parseNumber(input.superSize, 'super 大小');
    if (superSize <= 0 || superSize % 4096 !== 0) throw new Error('super 大小必须是 4096 的正整数倍');
    var groupMaxA = parseNumber(input.groupMaxA, 'main_a 组上限');
    var groupMaxB = parseNumber(input.groupMaxB, 'main_b 组上限');
    if (groupMaxA < 0 || groupMaxB < 0) throw new Error('组上限不能为负数');
    var metadataMaxSize = parseNumber(input.metadataMaxSize, 'metadata 大小');
    if (metadataMaxSize <= 0 || metadataMaxSize % 512 !== 0) throw new Error('metadata 大小必须是 512 的正整数倍');
    var metadataSlotCount = parseNumber(input.metadataSlotCount, 'metadata 槽数');
    if (metadataSlotCount <= 0) throw new Error('metadata 槽数必须大于 0');
    var logicalBlockSize = parseNumber(input.logicalBlockSize, '逻辑块大小');
    if (logicalBlockSize !== 4096) throw new Error('宿主 super 只支持逻辑块大小 4096');
    var headerVersion = String(input.headerVersion || DEFAULTS.headerVersion);
    if (headerVersion !== '10.2') throw new Error('宿主 super 只支持 header 版本 10.2');
    var logicalPartitions = Array.isArray(params.logicalPartitions) ? params.logicalPartitions.slice() : [];
    if (!logicalPartitions.length) throw new Error('至少选择一个逻辑分区才能直接生成 super');
    logicalPartitions.forEach(function (n) {
      if (!n) throw new Error('逻辑分区名不能为空');
      if (/_(a|b)$/i.test(String(n))) throw new Error('逻辑分区名不能以 _a/_b 结尾：' + n);
    });
    var physicalPartitions = Array.isArray(params.physicalPartitions) ? params.physicalPartitions.slice().filter(Boolean) : [];
    logicalPartitions.forEach(function (n) {
      if (physicalPartitions.indexOf(n) >= 0) throw new Error('逻辑分区与物理分区不能重叠：' + n);
    });
    var opts = {
      otaPath: params.otaPath,
      outputPath: params.outputPath,
      superSize: superSize,
      slot: 'a',
      groupMaxA: groupMaxA,
      groupMaxB: groupMaxB,
      metadataMaxSize: metadataMaxSize,
      metadataSlotCount: metadataSlotCount,
      logicalBlockSize: logicalBlockSize,
      headerVersion: headerVersion,
      virtualAb: input.virtualAb !== false,
      sparse: input.sparse !== false,
      verify: true,
      overwrite: true,
      logicalPartitions: logicalPartitions,
      physicalPartitions: physicalPartitions
    };
    if (params.destDir) opts.destDir = params.destDir;
    return opts;
  }

  function defaultSuperSettings() {
    return {
      superSize: DEFAULTS.superSize,
      groupMaxA: DEFAULTS.groupMaxA,
      groupMaxB: DEFAULTS.groupMaxB,
      metadataMaxSize: DEFAULTS.metadataMaxSize,
      metadataSlotCount: DEFAULTS.metadataSlotCount,
      logicalBlockSize: DEFAULTS.logicalBlockSize,
      headerVersion: DEFAULTS.headerVersion,
      virtualAb: DEFAULTS.virtualAb,
      sparse: DEFAULTS.sparse
    };
  }

  root.SkyOta2Fastboot = {
    DEFAULTS: DEFAULTS,
    LOGICAL_PARTITIONS: LOGICAL_PARTITIONS,
    DEFAULT_BASE_OUT: DEFAULT_BASE_OUT,
    parseNumber: parseNumber,
    formatDecimal: formatDecimal,
    formatHex: formatHex,
    sanitizeName: sanitizeName,
    defaultOutputDir: defaultOutputDir,
    stripImg: stripImg,
    partitionTarget: partitionTarget,
    isPreloaderName: isPreloaderName,
    buildImagePlan: buildImagePlan,
    buildScripts: buildScripts,
    buildSuperOptions: buildSuperOptions,
    buildPayloadToSuperOptions: buildPayloadToSuperOptions,
    defaultSuperSettings: defaultSuperSettings
  };
})(typeof window !== 'undefined' ? window : globalThis);
