/* 天树刷机 · 全局状态与事件 */
(function (root) {
  'use strict';

  var listeners = {};

  var state = {
    connection: {
      mode: 'disconnected',       // disconnected | adb | fastboot
      adb: null,
      fastboot: null,
      vars: {},
      slot: null,
      lock: 'unknown',            // unlocked | locked | unknown
      model: ''
    },
    task: {
      status: 'idle',             // idle | running | paused | failed | success | cancelled
      steps: [],
      index: -1,
      failedIndex: -1,
      total: 0,
      completed: 0,
      ordinal: 0,
      done: [],
      progress: 0,
      message: ''
    },
    storage: {
      allFilesAccess: false,
      appRoot: null
    },
    flashPage: {
      scriptPath: null,
      scriptName: '',
      scriptContent: '',
      featureKey: '',
      hasParams: false,
      parsedSteps: [],
      steps: [],
      args: '',
      selectedParser: null
    }
  };

  function on(evt, fn) {
    (listeners[evt] = listeners[evt] || []).push(fn);
    return function () {
      var arr = listeners[evt] || [];
      var i = arr.indexOf(fn);
      if (i >= 0) arr.splice(i, 1);
    };
  }

  function emit(evt, payload) {
    var arr = listeners[evt] || [];
    arr.slice().forEach(function (fn) {
      try { fn(payload); } catch (e) { console.error('[state listener]', evt, e); }
    });
    // 全局通知
    (listeners['*'] || []).slice().forEach(function (fn) {
      try { fn(evt, payload, state); } catch (e) { console.error(e); }
    });
  }

  function get() { return state; }

  function setConnection(conn) {
    state.connection = Object.assign({}, state.connection, conn);
    emit('connection', state.connection);
  }

  function setTask(patch) {
    state.task = Object.assign({}, state.task, patch);
    emit('task', state.task);
  }

  root.SkyState = {
    get: get,
    on: on,
    emit: emit,
    setConnection: setConnection,
    setTask: setTask
  };
})(typeof window !== 'undefined' ? window : globalThis);
