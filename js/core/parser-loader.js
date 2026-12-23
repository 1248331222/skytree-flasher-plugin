/* 天树刷机 · 解析器加载器 / 注册表
 * - 内置解析器来自 SkyParserImpls（随插件打包）
 * - 外部解析器存于 <appRoot>/parsers/<key>.js，文件内容通过 fs.readText 读取后 new Function 执行
 * - 外部同键覆盖内置；无解析器不降级
 */
(function (root) {
  'use strict';

  var registry = new Map(); // key -> { key, source, impl, filename }（外部覆盖内置）
  var builtinMap = new Map(); // key -> 内置原始条目（卸载外部后恢复）
  var loaded = false;
  var extDir = null;

  function logger() {
    return root.SkyLogger || { info: function () {}, warn: function () {}, error: function () {} };
  }

  function externalDirPath(appRoot) {
    return (appRoot ? String(appRoot).replace(/\/+$/, '') : '') + '/parsers';
  }

  /** 注册内置解析器（具体特征键） */
  function registerBuiltins() {
    var impls = root.SkyParserImpls || {};
    Object.keys(impls).forEach(function (key) {
      var entry = {
        key: key, source: 'builtin', filename: key + '.js', impl: impls[key],
        meta: { installed_at: null, size: null }
      };
      builtinMap.set(key, entry);
      registry.set(key, entry);
    });
  }

  /** 读取外部解析器目录下的 registry.json（可选；不存在则扫描 .js） */
  async function loadExternal(appRoot) {
    var b = root.SkyBridge;
    var fs = (root.dioxamine && root.dioxamine.fs) || (b && b.raw && b.raw() && b.raw().fs);
    if (!fs) return;
    extDir = externalDirPath(appRoot);
    var entries = [];
    try {
      var res = await fs.list(extDir);
      entries = Array.isArray(res) ? res : (res && res.entries) || [];
    } catch (e) {
      // 目录不存在：没有外部解析器
      return;
    }
    for (var i = 0; i < entries.length; i++) {
      var e = entries[i];
      var name = e.name || String(e.path || '').split('/').pop();
      if (!name || !/\.js$/i.test(name)) continue;
      var key = name.replace(/\.js$/i, '');
      if (!key) continue;
      try {
        var textRes = await fs.readText(e.path || (extDir + '/' + name), 2 * 1024 * 1024);
        var code = typeof textRes === 'string' ? textRes : (textRes && textRes.text) || '';
        var impl = parseExternalCode(code);
        if (typeof impl !== 'function') {
          logger().warn('解析器', '外部解析器 ' + name + ' 未导出 parse 函数，已跳过');
          continue;
        }
        registry.set(key, {
          key: key, source: 'external', filename: name, impl: impl,
          meta: { installed_at: e.lastModified || null, size: e.size || code.length }
        });
        logger().info('解析器', '已加载外部解析器：' + name);
      } catch (err) {
        logger().error('解析器', '加载外部解析器 ' + name + ' 失败：' + (err && err.message));
      }
    }
  }

  /**
   * 外部解析器代码格式（兼容三种）：
   *  1) window.SkyParserImpls['<key>'] = function(content, ctx){ ... }
   *  2) window.SkyParserImpls['<key>'] = async function* (content, ctx){ ... }
   *  3) export function parse(content, ctx) / export default function parse
   *    或 module.exports = { parse }
   */
  function parseExternalCode(code) {
    var impl = null;
    var sandboxImpls = {};
    var moduleObj = { exports: {} };
    var exportsObj = moduleObj.exports;
    var stripped = String(code || '');

    // 把 ESM 导出转成可 new Function 执行的形式
    stripped = stripped
      .replace(/export\s+default\s+async\s+function\s*\*?\s*parse\s*\(/g, 'module.exports.parse = async function (')
      .replace(/export\s+default\s+function\s*\*?\s*parse\s*\(/g, 'module.exports.parse = function (')
      .replace(/export\s+async\s+function\s*\*\s+parse\s*\(/g, 'module.exports.parse = async function* (')
      .replace(/export\s+async\s+function\s+parse\s*\(/g, 'module.exports.parse = async function (')
      .replace(/export\s+function\s*\*\s*parse\s*\(/g, 'module.exports.parse = function* (')
      .replace(/export\s+function\s+parse\s*\(/g, 'module.exports.parse = function (')
      .replace(/export\s+default\s*\(/g, 'module.exports.parse = (')
      .replace(/^export\s+/gm, '');
    // 去掉 import 语句（不支持外部依赖）
    stripped = stripped.replace(/^\s*import\s+[^;]+;?\s*$/gm, '');

    var fn = new Function(
      'window', 'module', 'exports', 'SkyParserImpls', 'globalThis',
      '"use strict";\n' + stripped + '\nreturn module.exports;'
    );
    try {
      var ret = fn(window, moduleObj, exportsObj, sandboxImpls, window);
      var exp = ret || moduleObj.exports;
      impl = (exp && typeof exp.parse === 'function') ? exp.parse : null;
      if (!impl && typeof exp === 'function') impl = exp;
      if (!impl) {
        // 也支持通过 SkyParserImpls 注册
        var keys = Object.keys(sandboxImpls);
        for (var i = 0; i < keys.length; i++) {
          if (typeof sandboxImpls[keys[i]] === 'function') { impl = sandboxImpls[keys[i]]; break; }
        }
      }
      // 若外部直接写 window.SkyParserImpls[key] = ...，则新键也会注册进真实 impls
      Object.keys(sandboxImpls).forEach(function (k) {
        if (typeof sandboxImpls[k] === 'function') {
          (root.SkyParserImpls = root.SkyParserImpls || {})[k] = sandboxImpls[k];
        }
      });
    } catch (e) {
      throw new Error('解析器代码执行失败：' + (e && e.message));
    }
    return impl;
  }

  async function init(appRoot) {
    if (loaded) return;
    registerBuiltins();
    if (appRoot) {
      try { await loadExternal(appRoot); } catch (e) { /* 外部解析器不可用不影响内置 */ }
    }
    loaded = true;
  }

  async function refresh(appRoot) {
    registry.forEach(function (v, k) {
      if (v.source === 'external') {
        if (builtinMap.has(k)) registry.set(k, builtinMap.get(k));
        else registry.delete(k);
      }
    });
    await loadExternal(appRoot);
  }

  function has(key) {
    return registry.has(key);
  }

  function get(key) {
    return registry.get(key) || null;
  }

  function list() {
    return Array.from(registry.values()).map(function (v) {
      return { key: v.key, source: v.source, filename: v.filename, meta: v.meta };
    });
  }

  /** 已内置的具体特征键（供页面/诊断） */
  function builtinKeys() {
    return Array.from(builtinMap.keys());
  }

  /** 运行解析器：返回 { steps, choices, confirms, parser, source }
   *  options.onChoice(choice) -> Promise<number|string>（用户选择索引/键）；缺省取 0 */
  async function run(key, content, ctx, options) {
    options = options || {};
    var entry = registry.get(key);
    if (!entry) {
      var err = new Error('未匹配到解析器「' + key + '」，请安装或开发 ' + key + '.js');
      err.code = 'PARSER_NOT_FOUND';
      err.featureKey = key;
      throw err;
    }
    var impl = entry.impl;
    var gen = impl(content, ctx);
    var steps = [], choices = [], confirms = [];
    var pending = undefined;
    if (gen && typeof gen.next === 'function') {
      while (true) {
        var r = await gen.next(pending);
        if (r.done) break;
        var v = r.value;
        if (!v) continue;
        if (v.type === 'step' && v.step) {
          steps.push(v.step);
        } else if (v.type === 'choice') {
          choices.push(v);
          var answer = 0;
          if (typeof options.onChoice === 'function') {
            var ans = await options.onChoice(v);
            if (typeof ans === 'number') answer = ans;
            else if (v.meta && Array.isArray(v.meta.keys)) {
              var i = v.meta.keys.indexOf(String(ans));
              answer = i >= 0 ? i : 0;
            }
          }
          pending = answer;
          continue;
        } else if (v.type === 'confirm') {
          confirms.push(v);
        } else if (v.step) {
          steps.push(v.step);
        }
        pending = undefined;
      }
    } else if (gen && typeof gen.then === 'function') {
      var out = await gen;
      if (Array.isArray(out)) steps = out;
      else if (out && out.steps) steps = out.steps;
    } else if (Array.isArray(gen)) {
      steps = gen;
    }
    return { steps: steps, choices: choices, confirms: confirms, parser: entry.key, source: entry.source };
  }

  async function installFromText(key, code) {
    var impl = parseExternalCode(code);
    if (typeof impl !== 'function') throw new Error('解析器未导出 parse 函数');
    var fs = root.dioxamine && root.dioxamine.fs;
    if (!fs) throw new Error('当前宿主不支持文件系统 API');
    if (!extDir) throw new Error('外部解析器目录未初始化');
    try { await fs.mkdirs(extDir); } catch (e) {}
    var path = extDir + '/' + key + '.js';
    await fs.writeText(path, code);
    registry.set(key, { key: key, source: 'external', filename: key + '.js', impl: impl, meta: { installed_at: Date.now(), size: code.length } });
    return path;
  }

  async function remove(key) {
    var entry = registry.get(key);
    if (!entry) throw new Error('解析器不存在');
    if (entry.source === 'builtin') throw new Error('内置解析器不可卸载');
    var fs = root.dioxamine && root.dioxamine.fs;
    if (!fs) throw new Error('当前宿主不支持文件系统 API');
    try { await fs.delete(extDir + '/' + key + '.js', false); } catch (e) {}
    registry.delete(key);
    if (builtinMap.has(key)) registry.set(key, builtinMap.get(key));
  }

  function getExternalDir() { return extDir; }

  root.SkyParserRegistry = {
    init: init, refresh: refresh, has: has, get: get, list: list,
    run: run, installFromText: installFromText, remove: remove,
    getExternalDir: getExternalDir, parseExternalCode: parseExternalCode,
    builtinKeys: builtinKeys
  };
})(typeof window !== 'undefined' ? window : globalThis);
