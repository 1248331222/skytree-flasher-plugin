/*
 * 天树刷机 · 特征分类组合器
 * 扫描脚本文本，按类别获取变体，组合成特征键（如 bat_nested_for_if_percent_indirect）。
 * 模型参考 flash-tool: static/js/core/classifier.js（类别 + 变体）。
 */
(function (root) {
  'use strict';

  var BAT_CATEGORIES = {
    loop: {
      for: /\bfor\s+%%\w+\s+in\s+\(/i,
      for_f: /\bfor\s+\/f/i,
      nested_for: null // post-process
    },
    condition: { if: /\bif\s+/i },
    branch: {
      goto: null, // post-process: goto + :label
      call: /\bcall\s+:/i,
      interactive: /\b(set\s+\/p|choice\s+\/)/i
    },
    variable: {
      percent: /%(?!%)([A-Z_][A-Z0-9_]*)%|%(?!%)(~[fdpnxstrz]+)?\d/i,
      delayed: /!(?![\w]*errorlevel)([A-Z_][A-Z0-9_]*)!/i
    },
    tool_ref: {
      direct: /(?:^|\n)\s*(?:fastboot|adb)\s/im,
      indirect: /%(?=[\w]*)(?:[\w]*(?:TOOL|PATH|FASTBOOT)[\w]*%)/i,
      prefixed: /"[^"]*(?:fastboot|adb)\.(?:exe|bat|cmd)"/i
    },
    decompress: {
      zstd: /\bzstd\b/i,
      p7zip: /\b7z[aer]?\b/i,
      unzip: /\bunzip\b/i
    }
  };

  var SH_CATEGORIES = {
    loop: {
      for: /\bfor\s+(?!\(\()\w+\s+in\b/,
      cfor: /\bfor\s+\(\(/,
      while: /\bwhile\s+/
    },
    condition: {
      if: /\bif\s+[\[(]/,
      case: /\bcase\s+\S+\s+in\b/
    },
    function_def: { defined: /(?:^|\n)\s*(?:function\s+\w+|\w+\s*\(\))\s*\{/ },
    expansion: {
      dollar_sub: /\$\(/,
      backtick: /`[^`]+`/,
      dollar_brace: /\$\{/
    },
    structure: {
      pipe: /\|/,
      redirect: /[<>]{1,2}/
    },
    path_util: { dirname: /\b(?:dirname|readlink|pwd|realpath)\b/ },
    decompress: {
      zstd: /\bzstd\b/i,
      p7zip: /\b7z[aer]?\b/i,
      unzip: /\bunzip\b/i
    }
  };

  function detectCategory(text, variants) {
    for (var name in variants) {
      if (name === 'none') continue;
      var re = variants[name];
      if (re && re.test(text)) return name;
    }
    return 'none';
  }

  function detectScriptType(content, fileName) {
    var ext = '';
    if (fileName) {
      var dot = fileName.lastIndexOf('.');
      if (dot >= 0) ext = fileName.substring(dot).toLowerCase();
    }
    if (ext === '.sh') return 'sh';
    if (ext === '.bat' || ext === '.cmd') return 'bat';
    var first = (content.trim().split('\n')[0] || '');
    if (/^#!\s*\/(?:bin\/)(?:ba)?sh/i.test(first)) return 'sh';
    if (/@echo|@rem|\bset\s+["']?[A-Za-z_]/i.test(content) || /\r\n/.test(content) && /%[A-Z_]+%/.test(content)) return 'bat';
    if (/\$\{|\$\(|\bif\s+\[/.test(content)) return 'sh';
    return 'bat';
  }

  function classify(content, fileName) {
    if (typeof content !== 'string' || !content) {
      return { scriptType: 'unknown', key: '', hasParams: false, features: {} };
    }
    var text = content.trim();
    var scriptType = detectScriptType(text, fileName);
    var categories = scriptType === 'sh' ? SH_CATEGORIES : BAT_CATEGORIES;
    var features = {};
    for (var cat in categories) {
      features[cat] = detectCategory(text, categories[cat]);
    }
    if (scriptType === 'bat') {
      var forCount = (text.match(/\bfor\s+%%\w+\s+in\b/gi) || []).length;
      if (forCount >= 2) features.loop = 'nested_for';
      var hasGoto = /\bgoto\s+:?\w+/i.test(text);
      var hasLabel = /^:\w+/m.test(text);
      if (hasGoto && hasLabel) features.branch = 'goto';
    }
    // 组合结构中的变体为 0 时填 none，保证顺序
    var hasParams = scriptType === 'sh' ? /\$[1-9@*]/.test(text) : /%\*|%[1-9]/.test(text);
    // 特征键: 脚本类型 + 按类别顺序的非 none 变体
    var parts = [scriptType];
    for (var c in categories) {
      if (features[c] && features[c] !== 'none') parts.push(features[c]);
    }
    return { scriptType: scriptType, key: parts.join('_'), hasParams: hasParams, features: features };
  }

  root.SkyFeatureComposer = {
    classify: classify,
    BAT_CATEGORIES: BAT_CATEGORIES,
    SH_CATEGORIES: SH_CATEGORIES
  };
})(typeof window !== 'undefined' ? window : globalThis);
