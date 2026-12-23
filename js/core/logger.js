/* 天树刷机 · 运行日志（内存 ring buffer + 可选落盘） */
(function (root) {
  'use strict';

  var MAX = 2000;
  var entries = new Array(MAX);
  var start = 0;
  var count = 0;
  var listeners = [];
  var sink = null; // function(type, line) => Promise
  var counter = 0;

  function pad(n, l) { return String(n).padStart(l || 2, '0'); }
  function now() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' +
      pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function fmt(entry) {
    return '[' + entry.time + '] [' + entry.level + '] [' + entry.source + '] ' + entry.message;
  }

  function push(level, source, message) {
    var text = (message === undefined || message === null) ? '' : String(message);
    var entry = { id: ++counter, time: now(), level: level, source: source || '系统', message: text };
    if (count < MAX) {
      entries[(start + count) % MAX] = entry;
      count++;
    } else {
      entries[start] = entry;
      start = (start + 1) % MAX;
    }
    listeners.slice().forEach(function (fn) { try { fn(entry); } catch (e) {} });
    if (sink) {
      try { Promise.resolve(sink(entry, fmt(entry))).catch(function () {}); } catch (e) {}
    }
    return entry;
  }

  function info(source, msg) { return push('INFO', source, msg); }
  function warn(source, msg) { return push('WARN', source, msg); }
  function error(source, msg) { return push('ERROR', source, msg); }

  function all() {
    var out = new Array(count);
    for (var i = 0; i < count; i++) out[i] = entries[(start + i) % MAX];
    return out;
  }
  function text() {
    var out = new Array(count);
    for (var i = 0; i < count; i++) out[i] = fmt(entries[(start + i) % MAX]);
    return out.join('\n');
  }
  function clear() {
    for (var i = 0; i < MAX; i++) entries[i] = undefined;
    start = 0;
    count = 0;
    listeners.slice().forEach(function (fn) { try { fn(null); } catch (e) {} });
  }
  function subscribe(fn) { listeners.push(fn); return function () { var i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }; }
  function setSink(fn) { sink = fn; }

  root.SkyLogger = {
    info: info, warn: warn, error: error,
    all: all, text: text, clear: clear, subscribe: subscribe, setSink: setSink,
    fmt: fmt
  };
})(typeof window !== 'undefined' ? window : globalThis);
