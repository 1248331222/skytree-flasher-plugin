/* 天树刷机 · 文件系统封装（ctx.fileApi） */
(function (root) {
  'use strict';

  function fs() {
    var d = root.dioxamine;
    if (!d || !d.fs) throw new Error('当前宿主不支持文件系统 API');
    return d.fs;
  }

  function join(a, b) {
    if (!a) return b;
    if (!b) return a;
    if (b.charAt(0) === '/') return b;
    return a.replace(/\/+$/, '') + '/' + b.replace(/^\/+/, '');
  }

  function normalizeAbs(p, romDir) {
    p = String(p || '').replace(/\\/g, '/').replace(/^["']|["']$/g, '');
    if (!p) return p;
    if (p.charAt(0) === '/') return p;
    return romDir ? join(romDir, p) : p;
  }

  /** 简单通配符转正则 */
  function globToRegExp(pattern) {
    var re = pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\\\*/g, '[^/]*')
      .replace(/\*/g, '[^/]*')
      .replace(/\?/g, '[^/]');
    return new RegExp('^' + re + '$', 'i');
  }

  function listAll(dirPath) {
    var f = fs();
    return Promise.resolve(f.list(dirPath)).then(function (res) {
      if (!res) return [];
      if (Array.isArray(res)) return res;
      return res.entries || [];
    });
  }

  async function glob(pattern, baseDir) {
    var p = String(pattern || '').replace(/\\/g, '/');
    if (!p) return [];
    var dir, namePattern;
    var slash = p.lastIndexOf('/');
    if (slash >= 0) {
      dir = p.substring(0, slash) || (p.charAt(0) === '/' ? '/' : baseDir);
      if (dir && dir.charAt(0) !== '/' && baseDir) dir = join(baseDir, dir);
      namePattern = p.substring(slash + 1);
    } else {
      dir = baseDir || '';
      namePattern = p;
    }
    if (!dir) return [];
    var re = globToRegExp(namePattern);
    var entries = await listAll(dir);
    var files = [];
    entries.forEach(function (e) {
      var name = e.name || String(e.path || '').split('/').pop();
      if (!e.isDirectory && re.test(name)) {
        files.push(e.path || join(dir, name));
      }
    });
    files.sort();
    return files;
  }

  async function exists(p) {
    try {
      var f = fs();
      if (f.exists) return await f.exists(p);
      var st = await f.stat(p);
      return !!(st && st.exists);
    } catch (e) {
      return false;
    }
  }

  async function read(pText, encoding) {
    var f = fs();
    try {
      var res = await f.readText(pText, 4194304);
      if (typeof res === 'string') return res;
      return res && res.text !== undefined ? res.text : '';
    } catch (e) {
      if (encoding) return '';
      throw e;
    }
  }

  function readBinary(pText) {
    var f = fs();
    return f.readFile(pText);
  }

  root.SkyFileApi = {
    join: join,
    normalizeAbs: normalizeAbs,
    glob: glob,
    exists: exists,
    read: read,
    list: listAll,
    readBinary: readBinary,
    fs: fs
  };
})(typeof window !== 'undefined' ? window : globalThis);
