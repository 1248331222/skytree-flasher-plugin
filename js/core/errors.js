/* 天树刷机 · 错误文案中文化
 * 宿主 Bridge（Dioxamine）抛出的错误多为英文，这里统一翻译为中文提示。
 * 用法：SkyErrors.zh(msg) 或 errText(e)
 */
(function (root) {
  'use strict';

  // 精确匹配（整句）
  var EXACT = {
    'No active fastboot device': '当前没有已连接的 Fastboot 设备，请先在 App 中连接并进入 Fastboot 模式',
    'No active device': '当前没有已连接的设备，请先在 App 中连接目标机',
    'No active ADB device': '当前没有已连接的 ADB 设备，请先在 App 中连接并开启 USB 调试',
    'Permission denied: fastboot': '没有 Fastboot 权限，请到 App 插件权限里开启',
    'Permission denied: shell': '没有 ADB shell 权限，请到 App 插件权限里开启',
    'Permission denied: network': '没有网络权限，请到 App 插件权限里开启',
    'Permission denied: storage': '没有存储权限，请到 App 插件权限里开启',
    'Permission denied: archive': '没有压缩包权限，请到 App 插件权限里开启',
    'Permission denied: pull': '没有拉取文件权限，请到 App 插件权限里开启',
    'Permission denied: push': '没有推送文件权限，请到 App 插件权限里开启',
    'Permission denied: forward': '没有端口转发权限，请到 App 插件权限里开启',
    'Permission denied: reverse': '没有反向端口转发权限，请到 App 插件权限里开启',
    'Invalid or expired safRequestId': '文件选择凭证已过期，请重新选择文件',
    'Invalid or expired localSafRequestId': '文件选择凭证已过期，请重新选择文件',
    'User cancelled file selection': '已取消文件选择',
    'User cancelled file creation': '已取消文件保存',
    'User cancelled opening external link': '已取消打开外部链接',
    'Cannot flash empty file (0 bytes)': '镜像文件为空，无法刷写',
    'Cannot boot empty file (0 bytes)': '镜像文件为空，无法启动',
    'Cannot stage empty file (0 bytes)': '镜像文件为空，无法传输',
    'Cannot stage empty data (0 bytes)': '数据为空，无法传输',
    'Invalid base64 data': '数据格式错误（Base64 无效）',
    'Invalid or closed session': '会话已关闭或无效',
    'Unsupported archive format': '不支持的压缩包格式（仅支持 ZIP / TAR / TGZ / GZ）',
    'Blocked archive entry outside destination': '压缩包内路径越界，已阻止解压（安全防护）',
    'Storage access denied': '存储访问被拒绝，请开启系统的「所有文件访问」权限',
    'Invalid URL: Missing host': '网址无效：缺少主机名',
    'URL cannot be empty': '网址不能为空',
    'URL host cannot be empty': '网址主机名不能为空',
    'URL exceeds maximum length of 2048 characters': '网址过长（最多 2048 个字符）',
    'Access to cloud metadata endpoints is blocked': '已阻止访问云元数据地址',
    'Too many redirects': '重定向次数过多',
    'Close failed': '关闭失败',
    'Resize failed': '调整大小失败',
    'Failed to open browser': '打开浏览器失败',
    'Failed to open shell': '打开终端失败',
    'Failed to flash': '刷写失败',
    'Device not found': '未找到设备',
    'Command failed': '命令执行失败',
    'Timeout': '操作超时',
    'Unknown error': '未知错误'
  };

  // 前缀匹配（忽略大小写）
  var PREFIX = [
    [/^Storage access denied for '?([^']*)'?/i, function (m) { return '存储访问被拒绝：' + m[1] + '（请确认已开启所有文件访问权限）'; }],
    [/^Permission denied: (\w+)/i, function (m) { return '没有权限：' + m[1] + '（请到 App 插件权限里开启）'; }],
    [/^Path does not exist: (.*)$/i, function (m) { return '路径不存在：' + m[1]; }],
    [/^Not a directory: (.*)$/i, function (m) { return '不是目录：' + m[1]; }],
    [/^Not a file: (.*)$/i, function (m) { return '不是文件：' + m[1]; }],
    [/^Cannot list directory: (.*)$/i, function (m) { return '无法读取目录：' + m[1]; }],
    [/^Cannot open file: (.*)$/i, function (m) { return '无法打开文件：' + m[1]; }],
    [/^Cannot read file: (.*)$/i, function (m) { return '无法读取文件：' + m[1]; }],
    [/^Cannot write file: (.*)$/i, function (m) { return '无法写入文件：' + m[1]; }],
    [/^Cannot flash an empty or missing file: (.*)$/i, function (m) { return '镜像文件为空或不存在：' + m[1]; }],
    [/^Cannot boot an empty or missing file: (.*)$/i, function (m) { return '启动镜像为空或不存在：' + m[1]; }],
    [/^Unsupported URL scheme[^:]*: (.*)$/i, function (m) { return '不支持的网址协议：' + m[1] + '（仅支持 http/https）'; }],
    [/^HTTP (\d+)/i, function (m) { return '网络请求失败（HTTP ' + m[1] + '）'; }],
    [/^File not found: (.*)$/i, function (m) { return '文件不存在：' + m[1]; }],
    [/^Remote:?'?\s*(.*)$/i, function (m) { return '设备返回错误：' + m[1]; }],
    [/^remote:?\s*(.*)$/i, function (m) { return '设备返回错误：' + m[1]; }],
    [/^unknown command/i, function () { return '设备不支持该命令'; }],
    [/^FAILED \((.*)\)/i, function (m) { return '刷写失败：' + m[1]; }],
    [/^Operation timed out/i, function () { return '操作超时，请检查设备连接'; }]
  ];

  // v0.0.7 结构化错误码 → 中文
  var CODE_ZH = {
    NO_DEVICE: '未连接设备，请先在 App 中连接目标机',
    UNSUPPORTED_ARG: '宿主不支持该参数或命令',
    CANCELLED: '操作已取消',
    TIMEOUT: '操作超时',
    PERMISSION_DENIED: '权限不足，请到 App 插件权限里开启',
    FILE_NOT_FOUND: '文件不存在',
    INVALID_ARGUMENT: '参数格式错误',
    DEVICE_FAIL: '设备返回失败',
    IO_ERROR: '传输或读写失败',
    INVALID_PAYLOAD: 'payload 文件无效或已损坏',
    UNSUPPORTED_PAYLOAD: '只支持完整 OTA，不支持增量或不完整的 payload',
    HASH_MISMATCH: '数据校验失败（哈希不一致）',
    INVALID_SUPER: 'super 参数无效',
    OUTPUT_EXISTS: '输出文件已存在',
    PARTITION_NOT_FOUND: '目标分区不存在，请确认机型与分区名是否匹配',
    IMAGE_TOO_LARGE: '镜像大小超过分区容量（请核对镜像，或加 --force 跳过检查）',
    FASTBOOTD_REQUIRED: '刷写逻辑分区需先进入 Fastbootd（fastboot reboot fastboot）'
  };

  /** 按错误码翻译（优先于 message） */
  function byCode(code, detail) {
    if (!code) return null;
    var base = CODE_ZH[String(code).toUpperCase()];
    if (!base) return null;
    return detail ? (base + '：' + detail) : base;
  }

  function zh(msg) {
    if (msg === undefined || msg === null) return '';
    var s = String(msg).trim();
    if (!s) return '';
    // 已是中文（包含 CJK 字符）直接返回
    if (/[\u4e00-\u9fa5]/.test(s)) return s;
    if (Object.prototype.hasOwnProperty.call(EXACT, s)) return EXACT[s];
    for (var i = 0; i < PREFIX.length; i++) {
      var m = s.match(PREFIX[i][0]);
      if (m) return PREFIX[i][1](m);
    }
    // 兜底：常见英文短语替换
    var fallback = s
      .replace(/No active fastboot device/gi, '未连接 Fastboot 设备')
      .replace(/No active device/gi, '未连接设备')
      .replace(/Permission denied/gi, '没有权限')
      .replace(/not found/gi, '不存在')
      .replace(/failed/gi, '失败');
    // 翻译不了的英文原样返回，不要给正常日志误加“操作失败”前缀
    return fallback;
  }

  /** 从异常对象取中文文案（优先 error.code） */
  function errText(e) {
    if (!e) return '未知错误';
    var msg = (e && e.message) ? e.message : String(e);
    if (e && e.code) {
      var translated = zh(msg);
      var known = byCode(e.code, /[\u4e00-\u9fa5]/.test(msg) ? msg : '');
      if (known) return known;
    }
    return zh(msg);
  }

  root.SkyErrors = { zh: zh, errText: errText, byCode: byCode, CODE_ZH: CODE_ZH, EXACT: EXACT };
})(typeof window !== 'undefined' ? window : globalThis);
