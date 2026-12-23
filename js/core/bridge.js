/* 天树刷机 · dioxamine Bridge 封装 */
(function (root) {
  'use strict';

  function b() { return root.dioxamine; }

  function ready() {
    return new Promise(function (resolve, reject) {
      if (root.dioxamine && (root.__dioxamine_bridge_ready || typeof root.dioxamine.fs === 'object')) {
        resolve(root.dioxamine);
        return;
      }
      var done = false;
      function finish() { if (done) return; done = true; resolve(root.dioxamine); }
      root.addEventListener('dioxamine-bridge-ready', finish, { once: true });
      setTimeout(finish, 5000);
    });
  }

  var hostCapsCache = null;

  function caps() {
    var d = b();
    var fb = d && d.fastboot;
    var adb = d && d.adb;
    return {
      adb: !!(adb && adb.getActiveDevice),
      fastboot: !!(fb && fb.getActiveDevice),
      flashFile: !!(fb && fb.flashFile),
      flashOptions: !!(fb && fb.flashFile),
      fs: !!(d && d.fs && d.fs.roots),
      archive: !!(d && d.archive && d.archive.inspect),
      archivePayload: !!(d && d.archive && typeof d.archive.payloadInspect === 'function' &&
        typeof d.archive.payloadExtract === 'function'),
      archiveSuperPack: !!(d && d.archive && typeof d.archive.superPack === 'function'),
      archiveCancel: !!(d && d.archive && typeof d.archive.cancel === 'function'),
      archiveZipPack: !!(d && d.archive && typeof d.archive.zipPack === 'function'),
      network: !!(d && d.http && d.http.download),
      shell: !!(adb && adb.shellExec),
      // v0.0.7 新增（按方法存在性探测）
      fastbootExec: !!(fb && typeof fb.exec === 'function'),
      fastbootCancel: !!(fb && typeof fb.cancel === 'function'),
      waitForDevice: !!(fb && typeof fb.waitForDevice === 'function'),
      listDevices: !!(fb && typeof fb.listDevices === 'function'),
      selectDevice: !!(fb && typeof fb.selectDevice === 'function'),
      adbListDevices: !!(adb && typeof adb.listDevices === 'function'),
      adbSelectDevice: !!(adb && typeof adb.selectDevice === 'function'),
      hostCapabilitiesApi: !!(d && typeof d.getHostCapabilities === 'function'),
      structuredErrors: true,
      host: hostCapsCache
    };
  }

  /** 读取宿主能力清单（v0.0.7 getHostCapabilities），并用方法存在性兜底 */
  async function loadHostCapabilities() {
    var d = b();
    var feature = caps();
    var host = null;
    if (d && typeof d.getHostCapabilities === 'function') {
      try { host = await d.getHostCapabilities(); } catch (e) { host = null; }
    }
    hostCapsCache = host;
    var merged = Object.assign({}, feature, { host: host });
    if (host && host.archive) {
      merged.archivePayload = !!(merged.archivePayload && host.archive.payloadInspect !== false);
      merged.archiveSuperPack = !!(merged.archiveSuperPack && host.archive.superPack !== false);
      merged.archiveCancel = !!(merged.archiveCancel && host.archive.cancel !== false);
      merged.archiveZipPack = !!(merged.archiveZipPack && host.archive.zipPack !== false);
    }
    if (host && host.fastboot) {
      // 以宿主声明为准，但与方法存在性取交集（避免声明与实际不符）
      merged.fastbootExec = !!(feature.fastbootExec && host.fastboot.exec !== false);
      merged.fastbootCancel = !!(feature.fastbootCancel && host.fastboot.cancel !== false);
      merged.waitForDevice = !!(feature.waitForDevice && host.fastboot.waitForDevice !== false);
      merged.listDevices = !!(feature.listDevices && host.fastboot.listDevices !== false);
      merged.selectDevice = !!(feature.selectDevice && host.fastboot.selectDevice !== false);
      merged.verityRewrite = !!host.fastboot.verityRewrite;
      merged.flashOptions = !!(feature.flashOptions && host.fastboot.flashOptions !== false);
    }
    return merged;
  }

  function hostCapabilities() { return hostCapsCache; }

  function appInfo() {
    try {
      var d = b();
      if (d && typeof d.getAppVersion === 'function') return d.getAppVersion() || {};
    } catch (e) {}
    return {};
  }

  async function guard(fn, log) {
    try {
      return await fn();
    } catch (e) {
      var msg = (e && e.message) ? e.message : String(e);
      var zh = (root.SkyErrors && root.SkyErrors.errText) ? root.SkyErrors.errText(e) : msg;
      if (log && typeof log.error === 'function') log.error(zh);
      if (e && typeof e === 'object') e.localizedMessage = zh;
      throw e;
    }
  }

  /** 统一把错误转成中文文案（供 toast/日志/弹窗使用） */
  function errText(e) {
    if (root.SkyErrors && root.SkyErrors.errText) return root.SkyErrors.errText(e);
    return (e && e.message) ? e.message : String(e);
  }

  async function adbActive() {
    try {
      var d = b();
      if (!d || !d.adb) return null;
      var res = await d.adb.getActiveDevice();
      if (!res) return null;
      if (res.connected === false) return null;
      return res;
    } catch (e) {
      return null;
    }
  }

  async function fastbootActive() {
    try {
      var d = b();
      if (!d || !d.fastboot) return null;
      var res = await d.fastboot.getActiveDevice();
      if (!res) return null;
      if (res.connected === false) return null;
      if (res.connected === undefined && !res.id && !res.label) {
        // 兼容某些返回 null 的实现
        return null;
      }
      return res;
    } catch (e) {
      return null;
    }
  }

  async function fastbootVars() {
    try {
      var d = b();
      if (!d || !d.fastboot || !d.fastboot.getAllVariables) return {};
      var v = await d.fastboot.getAllVariables();
      return v && typeof v === 'object' ? v : {};
    } catch (e) {
      return {};
    }
  }

  async function dialog(opts) {
    var d = b();
    if (!d || typeof d.showDialog !== 'function') {
      // 浏览器调试降级
      if (typeof root.confirm === 'function') {
        var ok = root.confirm((opts.title || '') + '\n' + (opts.message || ''));
        return { buttonIndex: ok ? 1 : 0 };
      }
      return { buttonIndex: 1 };
    }
    try {
      return await d.showDialog(opts || {});
    } catch (e) {
      return { buttonIndex: 0 };
    }
  }

  async function confirm(title, message, confirmText, cancelText) {
    var res = await dialog({
      title: title || '确认',
      message: message || '',
      buttons: [cancelText || '取消', confirmText || '确认']
    });
    return !!res && res.buttonIndex === 1;
  }

  function toast(msg, dur) {
    try {
      var d = b();
      var text = (root.SkyErrors && root.SkyErrors.zh) ? root.SkyErrors.zh(msg) : msg;
      if (d && d.showToast) d.showToast(text, dur || 'short');
      else if (typeof root.console !== 'undefined') console.log('[toast]', text);
    } catch (e) { /* ignore */ }
  }

  async function fsRoots() {
    var d = b();
    if (!d || !d.fs || !d.fs.roots) throw new Error('当前宿主不支持文件系统 API');
    return await d.fs.roots();
  }

  async function hasStorageAccess() {
    try {
      var r = await fsRoots();
      return !!r.allFilesAccess;
    } catch (e) {
      return false;
    }
  }

  async function appRootPath() {
    try {
      var r = await fsRoots();
      var roots = r.roots || [];
      var app = roots.find(function (x) { return x.label === 'App private files'; });
      if (!app) app = roots.find(function (x) { return x.kind === 'app'; });
      if (!app && roots.length) app = roots[roots.length - 1];
      return app ? app.path : null;
    } catch (e) {
      return null;
    }
  }

  async function shell(cmd) {
    var d = b();
    if (!d || !d.adb || !d.adb.shellExec) throw new Error('当前宿主不支持 ADB shell');
    return await d.adb.shellExec(cmd);
  }

  /** 列表设备（adapter: 'adb' | 'fastboot'），返回 { supported, activeDeviceId, devices } */
  async function listDevices(kind) {
    var d = b();
    var ns = kind === 'adb' ? (d && d.adb) : (d && d.fastboot);
    if (!ns || typeof ns.listDevices !== 'function') return { supported: false, devices: [], reason: '宿主不支持设备列表' };
    try {
      var res = await ns.listDevices();
      if (!res) return { supported: false, devices: [], reason: '宿主未返回设备列表' };
      if (res.supported === false) return { supported: false, devices: res.devices || [], reason: res.reason || '宿主未绑定设备控制' };
      return { supported: true, activeDeviceId: res.activeDeviceId != null ? res.activeDeviceId : null, devices: res.devices || [] };
    } catch (e) {
      return { supported: false, devices: [], reason: errText(e) };
    }
  }

  async function selectDevice(kind, id) {
    var d = b();
    var ns = kind === 'adb' ? (d && d.adb) : (d && d.fastboot);
    if (!ns || typeof ns.selectDevice !== 'function') throw new Error('当前宿主不支持选择设备');
    return await ns.selectDevice(id);
  }

  /** 调用宿主 fastboot.cancel()；返回是否真的发出了取消 */
  function cancelFastboot() {
    var d = b();
    if (d && d.fastboot && typeof d.fastboot.cancel === 'function') {
      try { var r = d.fastboot.cancel(); if (r && typeof r.catch === 'function') r.catch(function () {}); return true; } catch (e) { return false; }
    }
    return false;
  }

  root.SkyBridge = {
    ready: ready,
    errText: errText,
    loadHostCapabilities: loadHostCapabilities,
    hostCapabilities: hostCapabilities,
    appInfo: appInfo,
    listDevices: listDevices,
    selectDevice: selectDevice,
    cancelFastboot: cancelFastboot,
    caps: caps,
    guard: guard,
    adbActive: adbActive,
    fastbootActive: fastbootActive,
    fastbootVars: fastbootVars,
    dialog: dialog,
    confirm: confirm,
    toast: toast,
    fsRoots: fsRoots,
    hasStorageAccess: hasStorageAccess,
    appRootPath: appRootPath,
    shell: shell,
    raw: function () { return b(); }
  };
})(typeof window !== 'undefined' ? window : globalThis);
