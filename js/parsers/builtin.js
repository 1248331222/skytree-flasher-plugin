/* 天树刷机 · 内置解析器包
 * 由 解析器/<特征键>.js 生成（共 22 个）。
 * 未匹配到的特征键不做兜底。
 */
(function (root) {
  'use strict';
  root.SkyParserImpls = root.SkyParserImpls || {};

  /* ---- bat.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += 1;
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else fail(line, condRaw, '数值比较的操作数不是数字');
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/^set\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        if (!/devices/i.test(raw)) fail(lineNo, raw, '不支持的 for /f 结构');
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : null, line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          const om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            const desc = findLabelDescription(om[3]);
            options.push({ key: om[2], label: om[3], desc: desc });
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) fail(line, cmd, '不支持的 set /a');
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      resolveLabel(label, line, cmd);
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = 'device';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  while (pc < program.length) {
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat'] = parse;
  })();

  /* ---- bat_direct.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += 1;
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else fail(line, condRaw, '数值比较的操作数不是数字');
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/^set\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        if (!/devices/i.test(raw)) fail(lineNo, raw, '不支持的 for /f 结构');
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : null, line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          const om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            const desc = findLabelDescription(om[3]);
            options.push({ key: om[2], label: om[3], desc: desc });
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) fail(line, cmd, '不支持的 set /a');
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      resolveLabel(label, line, cmd);
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = 'device';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  while (pc < program.length) {
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_direct'] = parse;
  })();

  /* ---- bat_for_f_if_goto_percent.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([A-Za-z_]\w*):~(\d+)(?:,(\d+))?%/g, function (m, name, start, len) {
      const k = name.toUpperCase();
      if (!Object.prototype.hasOwnProperty.call(vars, k)) return m;
      const v = String(vars[k]);
      const st = parseInt(start, 10) || 0;
      return len !== undefined ? v.substr(st, parseInt(len, 10)) : v.substr(st);
    });
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%ERRORLEVEL%/gi, '0');
    s = s.replace(/!ERRORLEVEL!/gi, '0');
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        return out;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else res = false; // 未定义变量的数值比较按成功路径视为 false
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^not\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: 'not ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/\bset\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        const dv = raw.match(/%%(\w)\b/);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : (dv ? dv[1] : null), line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          let om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            options.push({ key: om[2].trim().replace(/"/g, ''), label: om[3], desc: findLabelDescription(om[3]) });
            continue;
          }
          om = t.match(/^(?:else\s+)?if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s*\(\s*$/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            let lab = null;
            for (let k = j + 1; k < Math.min(end, logical.length); k++) {
              const tt = stripLeadingAt(logical[k].text.trim());
              if (/^\)/.test(tt)) break;
              const g = tt.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
              if (g) { lab = g[1]; break; }
            }
            if (lab) options.push({ key: om[2].trim().replace(/"/g, ''), label: lab, desc: findLabelDescription(lab) });
            continue;
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) return null;
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      if (!labels.has(label)) return null;
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr' || bin === 'unzip') {
      const toks = tokens.slice(1);
      let input = '', output = '';
      for (let k = 0; k < toks.length; k++) {
        const t = toks[k];
        if ((t === '-o' || t === '-out') && k + 1 < toks.length) { output = toks[++k]; continue; }
        if (t.charAt(0) === '-') continue;
        if (!input && /\.(zst|7z|zip|gz|tar|tgz)$/i.test(t)) { input = t; continue; }
        if (input && !output) { output = t; }
      }
      if (!input) return null;
      const inAbs = normPath(input, line);
      const outAbs = output ? normPath(output, line) : inAbs.replace(/\.[^.\/]+$/, '');
      const st = { type: 'decompress', format: bin === 'unzip' ? 'zip' : bin, inputFile: inAbs, outputFile: outAbs, risk: 'MEDIUM' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = '0';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  let _pcVisits = 0;
  while (pc < program.length) {
    if (++_pcVisits > 5000) break; // 防止 `:Finish goto Finish` 之类保活死循环
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_for_f_if_goto_percent'] = parse;
  })();

  /* ---- bat_for_f_if_goto_percent_indirect.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += 1;
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else fail(line, condRaw, '数值比较的操作数不是数字');
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/^set\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        if (!/devices/i.test(raw)) fail(lineNo, raw, '不支持的 for /f 结构');
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : null, line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          const om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            const desc = findLabelDescription(om[3]);
            options.push({ key: om[2], label: om[3], desc: desc });
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) fail(line, cmd, '不支持的 set /a');
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      resolveLabel(label, line, cmd);
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = 'device';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  while (pc < program.length) {
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_for_f_if_goto_percent_indirect'] = parse;
  })();

  /* ---- bat_for_f_if_interactive_percent_zstd.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([A-Za-z_]\w*):~(\d+)(?:,(\d+))?%/g, function (m, name, start, len) {
      const k = name.toUpperCase();
      if (!Object.prototype.hasOwnProperty.call(vars, k)) return m;
      const v = String(vars[k]);
      const st = parseInt(start, 10) || 0;
      return len !== undefined ? v.substr(st, parseInt(len, 10)) : v.substr(st);
    });
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%ERRORLEVEL%/gi, '0');
    s = s.replace(/!ERRORLEVEL!/gi, '0');
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        return out;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else res = false; // 未定义变量的数值比较按成功路径视为 false
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^not\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: 'not ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/\bset\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        const dv = raw.match(/%%(\w)\b/);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : (dv ? dv[1] : null), line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          let om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            options.push({ key: om[2].trim().replace(/"/g, ''), label: om[3], desc: findLabelDescription(om[3]) });
            continue;
          }
          om = t.match(/^(?:else\s+)?if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s*\(\s*$/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            let lab = null;
            for (let k = j + 1; k < Math.min(end, logical.length); k++) {
              const tt = stripLeadingAt(logical[k].text.trim());
              if (/^\)/.test(tt)) break;
              const g = tt.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
              if (g) { lab = g[1]; break; }
            }
            if (lab) options.push({ key: om[2].trim().replace(/"/g, ''), label: lab, desc: findLabelDescription(lab) });
            continue;
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) return null;
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      if (!labels.has(label)) return null;
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr' || bin === 'unzip') {
      const toks = tokens.slice(1);
      let input = '', output = '';
      for (let k = 0; k < toks.length; k++) {
        const t = toks[k];
        if ((t === '-o' || t === '-out') && k + 1 < toks.length) { output = toks[++k]; continue; }
        if (t.charAt(0) === '-') continue;
        if (!input && /\.(zst|7z|zip|gz|tar|tgz)$/i.test(t)) { input = t; continue; }
        if (input && !output) { output = t; }
      }
      if (!input) return null;
      const inAbs = normPath(input, line);
      const outAbs = output ? normPath(output, line) : inAbs.replace(/\.[^.\/]+$/, '');
      const st = { type: 'decompress', format: bin === 'unzip' ? 'zip' : bin, inputFile: inAbs, outputFile: outAbs, risk: 'MEDIUM' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = '0';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  let _pcVisits = 0;
  while (pc < program.length) {
    if (++_pcVisits > 5000) break; // 防止 `:Finish goto Finish` 之类保活死循环
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_for_f_if_interactive_percent_zstd'] = parse;
  })();

  /* ---- bat_for_f_if_percent_direct.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([A-Za-z_]\w*):~(\d+)(?:,(\d+))?%/g, function (m, name, start, len) {
      const k = name.toUpperCase();
      if (!Object.prototype.hasOwnProperty.call(vars, k)) return m;
      const v = String(vars[k]);
      const st = parseInt(start, 10) || 0;
      return len !== undefined ? v.substr(st, parseInt(len, 10)) : v.substr(st);
    });
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%ERRORLEVEL%/gi, '0');
    s = s.replace(/!ERRORLEVEL!/gi, '0');
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        return out;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else res = false; // 未定义变量的数值比较按成功路径视为 false
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^not\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: 'not ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/\bset\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        const dv = raw.match(/%%(\w)\b/);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : (dv ? dv[1] : null), line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          let om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            options.push({ key: om[2].trim().replace(/"/g, ''), label: om[3], desc: findLabelDescription(om[3]) });
            continue;
          }
          om = t.match(/^(?:else\s+)?if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s*\(\s*$/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            let lab = null;
            for (let k = j + 1; k < Math.min(end, logical.length); k++) {
              const tt = stripLeadingAt(logical[k].text.trim());
              if (/^\)/.test(tt)) break;
              const g = tt.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
              if (g) { lab = g[1]; break; }
            }
            if (lab) options.push({ key: om[2].trim().replace(/"/g, ''), label: lab, desc: findLabelDescription(lab) });
            continue;
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) return null;
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      if (!labels.has(label)) return null;
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr' || bin === 'unzip') {
      const toks = tokens.slice(1);
      let input = '', output = '';
      for (let k = 0; k < toks.length; k++) {
        const t = toks[k];
        if ((t === '-o' || t === '-out') && k + 1 < toks.length) { output = toks[++k]; continue; }
        if (t.charAt(0) === '-') continue;
        if (!input && /\.(zst|7z|zip|gz|tar|tgz)$/i.test(t)) { input = t; continue; }
        if (input && !output) { output = t; }
      }
      if (!input) return null;
      const inAbs = normPath(input, line);
      const outAbs = output ? normPath(output, line) : inAbs.replace(/\.[^.\/]+$/, '');
      const st = { type: 'decompress', format: bin === 'unzip' ? 'zip' : bin, inputFile: inAbs, outputFile: outAbs, risk: 'MEDIUM' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = '0';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  let _pcVisits = 0;
  while (pc < program.length) {
    if (++_pcVisits > 5000) break; // 防止 `:Finish goto Finish` 之类保活死循环
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_for_f_if_percent_direct'] = parse;
  })();

  /* ---- bat_if_call_percent_zstd.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([A-Za-z_]\w*):~(\d+)(?:,(\d+))?%/g, function (m, name, start, len) {
      const k = name.toUpperCase();
      if (!Object.prototype.hasOwnProperty.call(vars, k)) return m;
      const v = String(vars[k]);
      const st = parseInt(start, 10) || 0;
      return len !== undefined ? v.substr(st, parseInt(len, 10)) : v.substr(st);
    });
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%ERRORLEVEL%/gi, '0');
    s = s.replace(/!ERRORLEVEL!/gi, '0');
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        return out;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else res = false; // 未定义变量的数值比较按成功路径视为 false
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^not\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: 'not ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/\bset\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        const dv = raw.match(/%%(\w)\b/);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : (dv ? dv[1] : null), line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          let om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            options.push({ key: om[2].trim().replace(/"/g, ''), label: om[3], desc: findLabelDescription(om[3]) });
            continue;
          }
          om = t.match(/^(?:else\s+)?if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s*\(\s*$/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            let lab = null;
            for (let k = j + 1; k < Math.min(end, logical.length); k++) {
              const tt = stripLeadingAt(logical[k].text.trim());
              if (/^\)/.test(tt)) break;
              const g = tt.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
              if (g) { lab = g[1]; break; }
            }
            if (lab) options.push({ key: om[2].trim().replace(/"/g, ''), label: lab, desc: findLabelDescription(lab) });
            continue;
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) return null;
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      if (!labels.has(label)) return null;
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr' || bin === 'unzip') {
      const toks = tokens.slice(1);
      let input = '', output = '';
      for (let k = 0; k < toks.length; k++) {
        const t = toks[k];
        if ((t === '-o' || t === '-out') && k + 1 < toks.length) { output = toks[++k]; continue; }
        if (t.charAt(0) === '-') continue;
        if (!input && /\.(zst|7z|zip|gz|tar|tgz)$/i.test(t)) { input = t; continue; }
        if (input && !output) { output = t; }
      }
      if (!input) return null;
      const inAbs = normPath(input, line);
      const outAbs = output ? normPath(output, line) : inAbs.replace(/\.[^.\/]+$/, '');
      const st = { type: 'decompress', format: bin === 'unzip' ? 'zip' : bin, inputFile: inAbs, outputFile: outAbs, risk: 'MEDIUM' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = '0';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  let _pcVisits = 0;
  while (pc < program.length) {
    if (++_pcVisits > 5000) break; // 防止 `:Finish goto Finish` 之类保活死循环
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_if_call_percent_zstd'] = parse;
  })();

  /* ---- bat_if_direct.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += 1;
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else fail(line, condRaw, '数值比较的操作数不是数字');
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/^set\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        if (!/devices/i.test(raw)) fail(lineNo, raw, '不支持的 for /f 结构');
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : null, line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          const om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            const desc = findLabelDescription(om[3]);
            options.push({ key: om[2], label: om[3], desc: desc });
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) fail(line, cmd, '不支持的 set /a');
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      resolveLabel(label, line, cmd);
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = 'device';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  while (pc < program.length) {
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_if_direct'] = parse;
  })();

  /* ---- bat_if_goto_percent.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([A-Za-z_]\w*):~(\d+)(?:,(\d+))?%/g, function (m, name, start, len) {
      const k = name.toUpperCase();
      if (!Object.prototype.hasOwnProperty.call(vars, k)) return m;
      const v = String(vars[k]);
      const st = parseInt(start, 10) || 0;
      return len !== undefined ? v.substr(st, parseInt(len, 10)) : v.substr(st);
    });
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%ERRORLEVEL%/gi, '0');
    s = s.replace(/!ERRORLEVEL!/gi, '0');
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        return out;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else res = false; // 未定义变量的数值比较按成功路径视为 false
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^not\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: 'not ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/\bset\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        const dv = raw.match(/%%(\w)\b/);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : (dv ? dv[1] : null), line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          let om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            options.push({ key: om[2].trim().replace(/"/g, ''), label: om[3], desc: findLabelDescription(om[3]) });
            continue;
          }
          om = t.match(/^(?:else\s+)?if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s*\(\s*$/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            let lab = null;
            for (let k = j + 1; k < Math.min(end, logical.length); k++) {
              const tt = stripLeadingAt(logical[k].text.trim());
              if (/^\)/.test(tt)) break;
              const g = tt.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
              if (g) { lab = g[1]; break; }
            }
            if (lab) options.push({ key: om[2].trim().replace(/"/g, ''), label: lab, desc: findLabelDescription(lab) });
            continue;
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) return null;
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      if (!labels.has(label)) return null;
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr' || bin === 'unzip') {
      const toks = tokens.slice(1);
      let input = '', output = '';
      for (let k = 0; k < toks.length; k++) {
        const t = toks[k];
        if ((t === '-o' || t === '-out') && k + 1 < toks.length) { output = toks[++k]; continue; }
        if (t.charAt(0) === '-') continue;
        if (!input && /\.(zst|7z|zip|gz|tar|tgz)$/i.test(t)) { input = t; continue; }
        if (input && !output) { output = t; }
      }
      if (!input) return null;
      const inAbs = normPath(input, line);
      const outAbs = output ? normPath(output, line) : inAbs.replace(/\.[^.\/]+$/, '');
      const st = { type: 'decompress', format: bin === 'unzip' ? 'zip' : bin, inputFile: inAbs, outputFile: outAbs, risk: 'MEDIUM' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = '0';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  let _pcVisits = 0;
  while (pc < program.length) {
    if (++_pcVisits > 5000) break; // 防止 `:Finish goto Finish` 之类保活死循环
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_if_goto_percent'] = parse;
  })();

  /* ---- bat_if_goto_percent_direct_zstd.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([A-Za-z_]\w*):~(\d+)(?:,(\d+))?%/g, function (m, name, start, len) {
      const k = name.toUpperCase();
      if (!Object.prototype.hasOwnProperty.call(vars, k)) return m;
      const v = String(vars[k]);
      const st = parseInt(start, 10) || 0;
      return len !== undefined ? v.substr(st, parseInt(len, 10)) : v.substr(st);
    });
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%ERRORLEVEL%/gi, '0');
    s = s.replace(/!ERRORLEVEL!/gi, '0');
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        return out;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else res = false; // 未定义变量的数值比较按成功路径视为 false
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^not\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: 'not ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/\bset\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        const dv = raw.match(/%%(\w)\b/);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : (dv ? dv[1] : null), line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          let om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            options.push({ key: om[2].trim().replace(/"/g, ''), label: om[3], desc: findLabelDescription(om[3]) });
            continue;
          }
          om = t.match(/^(?:else\s+)?if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s*\(\s*$/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            let lab = null;
            for (let k = j + 1; k < Math.min(end, logical.length); k++) {
              const tt = stripLeadingAt(logical[k].text.trim());
              if (/^\)/.test(tt)) break;
              const g = tt.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
              if (g) { lab = g[1]; break; }
            }
            if (lab) options.push({ key: om[2].trim().replace(/"/g, ''), label: lab, desc: findLabelDescription(lab) });
            continue;
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) return null;
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      if (!labels.has(label)) return null;
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr' || bin === 'unzip') {
      const toks = tokens.slice(1);
      let input = '', output = '';
      for (let k = 0; k < toks.length; k++) {
        const t = toks[k];
        if ((t === '-o' || t === '-out') && k + 1 < toks.length) { output = toks[++k]; continue; }
        if (t.charAt(0) === '-') continue;
        if (!input && /\.(zst|7z|zip|gz|tar|tgz)$/i.test(t)) { input = t; continue; }
        if (input && !output) { output = t; }
      }
      if (!input) return null;
      const inAbs = normPath(input, line);
      const outAbs = output ? normPath(output, line) : inAbs.replace(/\.[^.\/]+$/, '');
      const st = { type: 'decompress', format: bin === 'unzip' ? 'zip' : bin, inputFile: inAbs, outputFile: outAbs, risk: 'MEDIUM' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = '0';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  let _pcVisits = 0;
  while (pc < program.length) {
    if (++_pcVisits > 5000) break; // 防止 `:Finish goto Finish` 之类保活死循环
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_if_goto_percent_direct_zstd'] = parse;
  })();

  /* ---- bat_if_interactive_percent_indirect_zstd.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += 1;
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else fail(line, condRaw, '数值比较的操作数不是数字');
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/^set\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        if (!/devices/i.test(raw)) fail(lineNo, raw, '不支持的 for /f 结构');
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : null, line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          const om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            const desc = findLabelDescription(om[3]);
            options.push({ key: om[2], label: om[3], desc: desc });
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) fail(line, cmd, '不支持的 set /a');
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      resolveLabel(label, line, cmd);
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = 'device';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  while (pc < program.length) {
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_if_interactive_percent_indirect_zstd'] = parse;
  })();

  /* ---- bat_if_interactive_percent_zstd.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([A-Za-z_]\w*):~(\d+)(?:,(\d+))?%/g, function (m, name, start, len) {
      const k = name.toUpperCase();
      if (!Object.prototype.hasOwnProperty.call(vars, k)) return m;
      const v = String(vars[k]);
      const st = parseInt(start, 10) || 0;
      return len !== undefined ? v.substr(st, parseInt(len, 10)) : v.substr(st);
    });
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%ERRORLEVEL%/gi, '0');
    s = s.replace(/!ERRORLEVEL!/gi, '0');
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        return out;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else res = false; // 未定义变量的数值比较按成功路径视为 false
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^not\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: 'not ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/\bset\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        const dv = raw.match(/%%(\w)\b/);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : (dv ? dv[1] : null), line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          let om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            options.push({ key: om[2].trim().replace(/"/g, ''), label: om[3], desc: findLabelDescription(om[3]) });
            continue;
          }
          om = t.match(/^(?:else\s+)?if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s*\(\s*$/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            let lab = null;
            for (let k = j + 1; k < Math.min(end, logical.length); k++) {
              const tt = stripLeadingAt(logical[k].text.trim());
              if (/^\)/.test(tt)) break;
              const g = tt.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
              if (g) { lab = g[1]; break; }
            }
            if (lab) options.push({ key: om[2].trim().replace(/"/g, ''), label: lab, desc: findLabelDescription(lab) });
            continue;
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) return null;
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      if (!labels.has(label)) return null;
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr' || bin === 'unzip') {
      const toks = tokens.slice(1);
      let input = '', output = '';
      for (let k = 0; k < toks.length; k++) {
        const t = toks[k];
        if ((t === '-o' || t === '-out') && k + 1 < toks.length) { output = toks[++k]; continue; }
        if (t.charAt(0) === '-') continue;
        if (!input && /\.(zst|7z|zip|gz|tar|tgz)$/i.test(t)) { input = t; continue; }
        if (input && !output) { output = t; }
      }
      if (!input) return null;
      const inAbs = normPath(input, line);
      const outAbs = output ? normPath(output, line) : inAbs.replace(/\.[^.\/]+$/, '');
      const st = { type: 'decompress', format: bin === 'unzip' ? 'zip' : bin, inputFile: inAbs, outputFile: outAbs, risk: 'MEDIUM' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = '0';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  let _pcVisits = 0;
  while (pc < program.length) {
    if (++_pcVisits > 5000) break; // 防止 `:Finish goto Finish` 之类保活死循环
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_if_interactive_percent_zstd'] = parse;
  })();

  /* ---- bat_if_percent.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += 1;
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else fail(line, condRaw, '数值比较的操作数不是数字');
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/^set\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        if (!/devices/i.test(raw)) fail(lineNo, raw, '不支持的 for /f 结构');
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : null, line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          const om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            const desc = findLabelDescription(om[3]);
            options.push({ key: om[2], label: om[3], desc: desc });
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) fail(line, cmd, '不支持的 set /a');
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      resolveLabel(label, line, cmd);
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = 'device';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  while (pc < program.length) {
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_if_percent'] = parse;
  })();

  /* ---- bat_if_percent_zstd.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([A-Za-z_]\w*):~(\d+)(?:,(\d+))?%/g, function (m, name, start, len) {
      const k = name.toUpperCase();
      if (!Object.prototype.hasOwnProperty.call(vars, k)) return m;
      const v = String(vars[k]);
      const st = parseInt(start, 10) || 0;
      return len !== undefined ? v.substr(st, parseInt(len, 10)) : v.substr(st);
    });
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%ERRORLEVEL%/gi, '0');
    s = s.replace(/!ERRORLEVEL!/gi, '0');
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        return out;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else res = false; // 未定义变量的数值比较按成功路径视为 false
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^not\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: 'not ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/\bset\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        const dv = raw.match(/%%(\w)\b/);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : (dv ? dv[1] : null), line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          let om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            options.push({ key: om[2].trim().replace(/"/g, ''), label: om[3], desc: findLabelDescription(om[3]) });
            continue;
          }
          om = t.match(/^(?:else\s+)?if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s*\(\s*$/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            let lab = null;
            for (let k = j + 1; k < Math.min(end, logical.length); k++) {
              const tt = stripLeadingAt(logical[k].text.trim());
              if (/^\)/.test(tt)) break;
              const g = tt.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
              if (g) { lab = g[1]; break; }
            }
            if (lab) options.push({ key: om[2].trim().replace(/"/g, ''), label: lab, desc: findLabelDescription(lab) });
            continue;
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) return null;
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      if (!labels.has(label)) return null;
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr' || bin === 'unzip') {
      const toks = tokens.slice(1);
      let input = '', output = '';
      for (let k = 0; k < toks.length; k++) {
        const t = toks[k];
        if ((t === '-o' || t === '-out') && k + 1 < toks.length) { output = toks[++k]; continue; }
        if (t.charAt(0) === '-') continue;
        if (!input && /\.(zst|7z|zip|gz|tar|tgz)$/i.test(t)) { input = t; continue; }
        if (input && !output) { output = t; }
      }
      if (!input) return null;
      const inAbs = normPath(input, line);
      const outAbs = output ? normPath(output, line) : inAbs.replace(/\.[^.\/]+$/, '');
      const st = { type: 'decompress', format: bin === 'unzip' ? 'zip' : bin, inputFile: inAbs, outputFile: outAbs, risk: 'MEDIUM' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = '0';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  let _pcVisits = 0;
  while (pc < program.length) {
    if (++_pcVisits > 5000) break; // 防止 `:Finish goto Finish` 之类保活死循环
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_if_percent_zstd'] = parse;
  })();

  /* ---- bat_nested_for_if_interactive_percent_indirect.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += 1;
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else fail(line, condRaw, '数值比较的操作数不是数字');
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/^set\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        if (!/devices/i.test(raw)) fail(lineNo, raw, '不支持的 for /f 结构');
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : null, line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          const om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            const desc = findLabelDescription(om[3]);
            options.push({ key: om[2], label: om[3], desc: desc });
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) fail(line, cmd, '不支持的 set /a');
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      resolveLabel(label, line, cmd);
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = 'device';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  while (pc < program.length) {
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_nested_for_if_interactive_percent_indirect'] = parse;
  })();

  /* ---- bat_nested_for_if_percent_indirect.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += 1;
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else fail(line, condRaw, '数值比较的操作数不是数字');
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/^set\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        if (!/devices/i.test(raw)) fail(lineNo, raw, '不支持的 for /f 结构');
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : null, line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          const om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            const desc = findLabelDescription(om[3]);
            options.push({ key: om[2], label: om[3], desc: desc });
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) fail(line, cmd, '不支持的 set /a');
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      resolveLabel(label, line, cmd);
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = 'device';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  while (pc < program.length) {
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_nested_for_if_percent_indirect'] = parse;
  })();

  /* ---- bat_percent_direct.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 BAT/CMD 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const logical = [];
  const physical = source.split(/\r?\n/);
  for (let i = 0; i < physical.length; i++) {
    let text = physical[i];
    const lineNo = i + 1;
    while (/[ \t]*\^\s*$/.test(text) && i + 1 < physical.length) {
      text = text.replace(/[ \t]*\^\s*$/, '') + ' ' + physical[i + 1];
      i++;
    }
    logical.push({ text, line: lineNo });
  }

  const steps = [];
  const vars = Object.create(null);
  const labels = new Map();
  let delayed = false;
  let execCounter = 0;
  const callArgsStack = [];

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  function isComment(s) {
    return /^(?:rem\b|::)/i.test(String(s || '').trim());
  }

  function stripLeadingAt(s) {
    return String(s || '').replace(/^@+/, '').trim();
  }

  function stripQuotes(s) {
    s = String(s == null ? '' : s).trim();
    if (s.length >= 2 && s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') return s.slice(1, -1);
    return s.replace(/^"|"$/g, '');
  }

  function normPath(p, line) {
    p = stripQuotes(String(p == null ? '' : p)).replace(/\\/g, '/').replace(/\/+/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function maskQuotes(s) {
    let out = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === '"') { q = !q; out += ' '; continue; }
      out += q ? ' ' : ch;
    }
    return out;
  }

  function findBlockEnd(startIdx) {
    let depth = 1;
    for (let i = startIdx + 1; i < logical.length; i++) {
      const t = logical[i].text.trim();
      if (!t || isComment(t)) continue;
      if (/^echo\b/i.test(t)) continue;
      const masked = maskQuotes(t);
      for (let k = 0; k < masked.length; k++) {
        const c = masked[k];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            return { endIdx: i, tail: t.slice(k + 1) };
          }
        }
      }
    }
    fail(logical[startIdx].line, logical[startIdx].text, '括号块缺少结束的 )');
  }

  function splitBatchList(raw) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(raw || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === ',')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; continue; }
      if (!q && (c === ' ' || c === '\t' || c === '\r' || c === '\n')) {
        if (cur) { out.push(cur); cur = ''; }
      } else cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function isPlaceholder(t) {
    return /^(%\*|%[1-9]|\$[*@]|\$[1-9])$/.test(String(t || ''));
  }

  function findFor(stack, name) {
    for (let i = stack.length - 1; i >= 0; i--) {
      if (String(stack[i].var).toLowerCase() === String(name).toLowerCase()) return stack[i].value;
    }
    return undefined;
  }

  function forModifier(val, mods, line) {
    const full = normPath(val, line);
    const base = full.split('/').pop() || '';
    const dot = base.lastIndexOf('.');
    const name = dot >= 0 ? base.slice(0, dot) : base;
    const ext = dot >= 0 ? base.slice(dot) : '';
    const mod = String(mods || '').toLowerCase();
    if (mod.indexOf('f') >= 0) return full;
    if (mod.indexOf('n') >= 0 && mod.indexOf('x') >= 0) return base;
    if (mod.indexOf('n') >= 0) return name;
    if (mod.indexOf('x') >= 0) return ext;
    if (mod.indexOf('p') >= 0 || mod.indexOf('d') >= 0) {
      const parent = full.replace(/\/[^\/]*$/, '/');
      return parent || '/';
    }
    return full;
  }

  function substFor(text, stack, line) {
    if (!stack || !stack.length) return String(text);
    let s = String(text);
    // %%f / %%~f / %%~nf / %%~dpf：修饰符与变量字母都来自同一个字母表，
    // 采用贪婪匹配 + 回溯：%%~f => mods='f', var='f'
    s = s.replace(/%%~([fdpnx]*)([A-Za-z])/g, function (m, mods, ch) {
      const v = findFor(stack, ch);
      if (v === undefined) return m;
      return forModifier(v, mods || 'f', line);
    });
    s = s.replace(/%%([A-Za-z])/g, function (m, ch) {
      const v = findFor(stack, ch);
      return v === undefined ? m : String(v);
    });
    return s;
  }

  function resolveVars(text, stack, line) {
    let s = substFor(text, stack || [], line);
    const dp0 = romDir ? romDir.replace(/\/+$/, '') + '/' : '';
    s = s.replace(/%~dp0/gi, dp0);
    s = s.replace(/%~f0/gi, scriptPath);
    s = s.replace(/%~n0/gi, scriptPath.replace(/\\/g, '/').split('/').pop().replace(/\.[^.]+$/, ''));
    s = s.replace(/%~x0/gi, (scriptPath.replace(/\\/g, '/').match(/\.[^.]+$/) || [''])[0]);
    s = s.replace(/%(?!%)([A-Za-z_]\w*):~(\d+)(?:,(\d+))?%/g, function (m, name, start, len) {
      const k = name.toUpperCase();
      if (!Object.prototype.hasOwnProperty.call(vars, k)) return m;
      const v = String(vars[k]);
      const st = parseInt(start, 10) || 0;
      return len !== undefined ? v.substr(st, parseInt(len, 10)) : v.substr(st);
    });
    s = s.replace(/%(?!%)([^%]+)%/g, function (m, name) {
      if (name === '*' || /^[1-9]$/.test(name)) return m;
      const k = name.toUpperCase();
      return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
    });
    s = s.replace(/%ERRORLEVEL%/gi, '0');
    s = s.replace(/!ERRORLEVEL!/gi, '0');
    s = s.replace(/%~?([1-9])/g, function (m, num) {
      const args = callArgsStack.length ? callArgsStack[callArgsStack.length - 1] : null;
      if (!args) return m;
      if (args.length === 1 && args[0] === '*') return m;
      const idx = Number(num) - 1;
      return idx < args.length ? args[idx] : '';
    });
    if (delayed) {
      s = s.replace(/!([^!]+)!/g, function (m, name) {
        if (/^errorlevel$/i.test(name)) return m;
        const k = name.toUpperCase();
        return Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m;
      });
    }
    return s;
  }

  function binOf(tok) {
    const b = String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
    return b;
  }

  function riskOf(partition) {
    let p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash') {
      if (/(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
        fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
      }
    }
  }

  function makeRawStep(command, raw, opts) {
    const st = { type: 'raw', command: command, raw: raw, safe: false, risk: 'MEDIUM' };
    if (opts) {
      if (opts.safe !== undefined) st.safe = opts.safe;
      if (opts.risk) st.risk = opts.risk;
      if (opts.adapter) st.adapter = opts.adapter;
      if (opts.placeholder) st.placeholder = opts.placeholder;
    }
    return st;
  }

  function mapFastboot(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (!action) {
      if (flags.indexOf('-w') >= 0) {
        return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
      }
      return null;
    }

    // --set-active / --set-active=a / set-active
    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
    } else if (action === 'set-active' || action === '--set-active') {
      action = 'set_active';
      actionTokens = rest.slice(1);
    }

    rejectUnsupported(action, flags, line, rawLine);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawLine, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const placeholder = placeholders.length ? placeholders.join(' ') : '';
      const st = {
        type: 'flash',
        partition: partition,
        file: file,
        imagePath: file,
        safe: false,
        risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholder) st.placeholder = placeholder;
      st.raw = 'fastboot' + (placeholder ? ' ' + placeholder : '') + (prefix ? ' ' + prefix : '') +
        ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawLine, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      let slot = actionTokens[0] || '';
      if (!slot) {
        const eq = (rest[0] || '').split('=');
        slot = eq[1] || '';
      }
      if (!slot) fail(line, rawLine, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return makeRawStep(cmd, 'fastboot ' + cmd, { safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      const cmd = action + (args.length ? ':' + args.join(':') : '');
      return makeRawStep(cmd, 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''), {
        placeholder: placeholders.join(' ') || undefined
      });
    }
    if (action === 'continue' || action === 'shutdown') {
      return makeRawStep(action, 'fastboot ' + action, { risk: 'LOW' });
    }
    if (action === '-w') {
      return makeRawStep('-w', 'fastboot -w', { safe: true, risk: 'HIGH' });
    }
    fail(line, rawLine, '不支持的 fastboot 命令「' + action + '」');
  }

  function mapAdb(tokens, line, rawLine) {
    let rest = tokens.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    let action = (rest[0] || '').toLowerCase();
    let args = rest.slice(1);
    if (!action) return null;
    if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
        action === 'start-server' || action === 'kill-server') return null;
    if (action === 'reboot') {
      const target = args.join(' ') || 'system';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'shell') {
      if (/^reboot$/i.test(args[0] || '')) {
        const target = args.slice(1).join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb shell reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return makeRawStep(cmd, 'adb ' + cmd, { adapter: 'adb', risk: 'MEDIUM', placeholder: placeholders.join(' ') || undefined });
    }
    if (action === 'push' || action === 'pull' || action === 'install') {
      fail(line, rawLine, '不支持的 adb 命令「' + action + '」');
    }
    return null;
  }

  function mapCommand(tokens, line, rawLine) {
    const bin = binOf(tokens[0]);
    if (bin === 'fastboot') return mapFastboot(tokens, line, rawLine);
    if (bin === 'adb') return mapAdb(tokens, line, rawLine);
    return null;
  }

  function stripRedirections(text) {
    let out = '';
    const s = String(text || '');
    let i = 0;
    let q = null;
    while (i < s.length) {
      const c = s[i];
      if (q) {
        out += c;
        if (c === q) q = null;
        i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; out += c; i++; continue; }
      if (c === '<' || c === '>') {
        if (out.endsWith('2') && (out.length === 1 || /\s/.test(out[out.length - 2]))) out = out.slice(0, -1);
        i++;
        if (i < s.length && s[i] === '>') i++;
        if (i < s.length && s[i] === '&') {
          i++;
          while (i < s.length && /[0-9]/.test(s[i])) i++;
          continue;
        }
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (i < s.length && (s[i] === '"' || s[i] === "'")) {
          const qq = s[i++];
          while (i < s.length && s[i] !== qq) i++;
          if (i < s.length) i++;
        } else {
          while (i < s.length && !/\s/.test(s[i])) i++;
        }
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  function splitCommandList(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '&') {
        let n = 1;
        if (s[i + 1] === '&') n = 2;
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        i += n - 1;
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        return out;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function splitPipes(text) {
    const out = [];
    let cur = '';
    let q = false;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (c === '"') { q = !q; cur += c; continue; }
      if (!q && c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      if (!q && c === '|' && s[i + 1] === '|') { cur += '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  async function expandCollection(raw, stack, line) {
    let c = resolveVars(raw, stack, line).trim();
    c = stripQuotes(c);
    if (/\*|\?/.test(c)) {
      if (typeof fileApi.glob !== 'function') fail(line, raw, '文件 API 不支持 glob');
      const norm = c.replace(/\\/g, '/');
      const slash = norm.lastIndexOf('/');
      let dir = slash >= 0 ? norm.slice(0, slash) : '';
      const pattern = slash >= 0 ? norm.slice(slash + 1) : norm;
      if (dir && dir.charAt(0) !== '/') dir = normPath(dir, line);
      if (!dir) dir = romDir;
      let files = [];
      try {
        files = await fileApi.glob(pattern, dir);
      } catch (e) {
        fail(line, raw, '通配符展开失败：' + (e && e.message ? e.message : String(e)));
      }
      files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
      if (!files.length) fail(line, raw, '通配符「' + c + '」没有匹配到文件');
      const seen = new Set();
      files = files.filter(function (f) {
        const key = f.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      files.sort(function (a, b) {
        const al = a.toLowerCase(), bl = b.toLowerCase();
        return al < bl ? -1 : al > bl ? 1 : 0;
      });
      return files;
    }
    const items = splitBatchList(c);
    if (!items.length) fail(line, raw, 'for 集合为空');
    return items;
  }

  async function evalCond(condRaw, stack, line) {
    let cond = resolveVars(condRaw, stack, line).trim();
    let neg = false;
    if (/^not\s+/i.test(cond)) { neg = true; cond = cond.replace(/^not\s+/i, '').trim(); }
    let res;
    let m;
    if ((m = cond.match(/^exist\s+(.+)$/i))) {
      let p = stripQuotes(m[1].trim());
      if (!p) fail(line, condRaw, 'exist 缺少路径');
      if (/%[^%]+%/.test(p) || /![^!]+!/.test(p)) fail(line, condRaw, 'exist 条件包含未定义变量');
      p = normPath(p, line);
      if (typeof fileApi.exists === 'function') {
        try { res = !!(await fileApi.exists(p)); } catch (e) { fail(line, condRaw, '文件存在性检查失败：' + (e && e.message ? e.message : String(e))); }
      } else res = true;
    } else if ((m = cond.match(/^defined\s+([A-Za-z_]\w*)$/i))) {
      res = Object.prototype.hasOwnProperty.call(vars, m[1].toUpperCase());
    } else if ((m = cond.match(/^errorlevel\s+(\d+)$/i))) {
      res = Number(m[1]) === 0;
    } else {
      let ci = false;
      if (/^\/i\s+/i.test(cond)) { ci = true; cond = cond.replace(/^\/i\s+/i, '').trim(); }
      let eq = cond.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S+)$/);
      if (eq) {
        let a = stripQuotes(eq[1]);
        let b = stripQuotes(eq[2]);
        if (ci) { a = a.toLowerCase(); b = b.toLowerCase(); }
        res = a === b;
      } else {
        const nm = cond.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)$/i);
        if (nm) {
          const a = stripQuotes(nm[1]);
          const b = stripQuotes(nm[3]);
          const op = nm[2].toLowerCase();
          const na = Number(a), nb = Number(b);
          if (isNaN(na) || isNaN(nb)) {
            if (op === 'equ') res = a === b;
            else if (op === 'neq') res = a !== b;
            else res = false; // 未定义变量的数值比较按成功路径视为 false
          } else {
            res = op === 'equ' ? na === nb : op === 'neq' ? na !== nb : op === 'gtr' ? na > nb :
              op === 'geq' ? na >= nb : op === 'lss' ? na < nb : na <= nb;
          }
        } else {
          fail(line, condRaw, '无法求值的条件');
        }
      }
    }
    return neg ? !res : res;
  }

  function splitInlineIf(text) {
    const rest = String(text).replace(/^if\s+/i, '').trim();
    let m;
    if ((m = rest.match(/^(not\s+exist|exist)\s+("[^"]*"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(not\s+defined|defined)\s+(\w+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2], action: m[3] };
    if ((m = rest.match(/^(errorlevel\s+\d+)\s+(.+)$/i))) return { cond: m[1], action: m[2] };
    if ((m = rest.match(/^\/i\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: '/i ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^not\s+("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: 'not ' + m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|[^\s=]+)\s*==\s*("(?:[^"]*)"|\S*)\s+(.+)$/i))) return { cond: m[1] + '==' + m[2], action: m[3] };
    if ((m = rest.match(/^("(?:[^"]*)"|\S+)\s+(equ|neq|gtr|geq|lss|leq)\s+("(?:[^"]*)"|\S+)\s+(.+)$/i))) return { cond: m[1] + ' ' + m[2] + ' ' + m[3], action: m[4] };
    return null;
  }

  function makeInlineIf(raw, line) {
    const parsed = splitInlineIf(raw);
    if (!parsed) fail(line, raw, '无法解析 if 语句');
    let actionNode;
    if (/^if\s+/i.test(parsed.action)) actionNode = makeInlineIf(parsed.action, line);
    else actionNode = { kind: 'simple', text: parsed.action, line: line };
    return { kind: 'ifinline', cond: parsed.cond, actionNode: actionNode, line: line };
  }

  function findLabelDescription(label) {
    const lower = String(label).toLowerCase();
    let labelIdx = -1;
    for (let i = 0; i < logical.length; i++) {
      const t = logical[i].text.trim().replace(/^@+/, '');
      const m = t.match(/^:([A-Za-z0-9_]+)/);
      if (m && m[1].toLowerCase() === lower) { labelIdx = i; break; }
    }
    if (labelIdx < 0) return '';
    for (let j = labelIdx + 1; j < Math.min(logical.length, labelIdx + 12); j++) {
      const t = logical[j].text.trim().replace(/^@+/, '');
      const em = t.match(/^echo\s+(.+)$/i);
      if (em) return em[1].trim().replace(/^"|"$/g, '');
    }
    return '';
  }

  function parseNodes(start, end) {
    const nodes = [];
    let i = start;
    while (i < end) {
      const lineNo = logical[i].line;
      let raw = logical[i].text.trim();
      if (!raw || isComment(raw)) { i++; continue; }
      raw = stripLeadingAt(raw);
      if (!raw || isComment(raw)) { i++; continue; }

      const lm = raw.match(/^:([A-Za-z0-9_]+)$/);
      if (lm) {
        const name = lm[1].toLowerCase();
        labels.set(name, null);
        nodes.push({ kind: 'label', name: name, line: lineNo });
        i++;
        continue;
      }

      if (/\|\|\s*\(\s*$/.test(raw)) {
        const be = findBlockEnd(i);
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+\/f\b/i.test(raw)) {
        const isBlock = /\(\s*$/.test(raw);
        let be = null;
        let actionRaw = '';
        if (isBlock) {
          be = findBlockEnd(i);
          for (let k = i + 1; k < be.endIdx; k++) {
            const t = logical[k].text.trim();
            const sm = t.match(/\bset\s+"?([A-Za-z_]\w*)=/i);
            if (sm) { actionRaw = t; break; }
          }
        } else {
          const dm = raw.match(/\bdo\s+(.+)$/i);
          if (dm) actionRaw = dm[1];
        }
        const sm = actionRaw.match(/set\s+"?([A-Za-z_]\w*)=/i);
        const dv = raw.match(/%%(\w)\b/);
        nodes.push({ kind: 'forf', assignVar: sm ? sm[1] : (dv ? dv[1] : null), line: lineNo });
        i = isBlock ? be.endIdx + 1 : i + 1;
        continue;
      }

      if (/^if\b/i.test(raw) && /\(\s*$/.test(raw)) {
        const openText = raw.replace(/\(\s*$/, '').trim();
        const cond = openText.replace(/^if\s+/i, '').trim();
        const be = findBlockEnd(i);
        const thenNodes = parseNodes(i + 1, be.endIdx);
        let elseNodes = null;
        let next = be.endIdx + 1;
        const tail = String(be.tail || '').trim();
        if (/^else\b/i.test(tail)) {
          const rest = tail.replace(/^else\b/i, '').trim();
          if (rest === '') {
            // else 独占一行但没有内容：让后续行成为孤立的 else，交给下面处理
          } else if (/^\(/.test(rest)) {
            const ebe = findBlockEnd(be.endIdx);
            elseNodes = parseNodes(be.endIdx + 1, ebe.endIdx);
            next = ebe.endIdx + 1;
          } else {
            elseNodes = [{ kind: 'simple', text: rest, line: lineNo }];
            next = be.endIdx + 1;
          }
        } else {
          let j = next;
          while (j < logical.length && (!logical[j].text.trim() || isComment(logical[j].text.trim()))) j++;
          if (j < logical.length) {
            const nraw = stripLeadingAt(logical[j].text.trim());
            if (/^else\b/i.test(nraw)) {
              const rest = nraw.replace(/^else\b/i, '').trim();
              const elseLine = logical[j].line;
              if (rest === '') {
                let k = j + 1;
                while (k < logical.length && (!logical[k].text.trim() || isComment(logical[k].text.trim()))) k++;
                if (k < logical.length) {
                  const kt = stripLeadingAt(logical[k].text.trim());
                  if (/\(\s*$/.test(kt)) {
                    const ebe = findBlockEnd(k);
                    elseNodes = parseNodes(k + 1, ebe.endIdx);
                    next = ebe.endIdx + 1;
                  } else {
                    elseNodes = [{ kind: 'simple', text: kt, line: logical[k].line }];
                    next = k + 1;
                  }
                } else next = j + 1;
              } else if (/^\(\s*$/.test(rest)) {
                const ebe = findBlockEnd(j);
                elseNodes = parseNodes(j + 1, ebe.endIdx);
                next = ebe.endIdx + 1;
              } else {
                elseNodes = [{ kind: 'simple', text: rest, line: elseLine }];
                next = j + 1;
              }
            }
          }
        }
        nodes.push({ kind: 'if', cond: cond, thenNodes: thenNodes, elseNodes: elseNodes, line: lineNo });
        i = next;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw) && /\(\s*$/.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s*\(\s*$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 块');
        const be = findBlockEnd(i);
        const body = parseNodes(i + 1, be.endIdx);
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: body, line: lineNo });
        i = be.endIdx + 1;
        continue;
      }

      if (/^for\s+%%\w+\s+in\s+\(/i.test(raw)) {
        const fm = raw.match(/^for\s+%%(\w)\s+in\s+\((.*)\)\s+do\s+(.+)$/i);
        if (!fm) fail(lineNo, raw, '无法解析 for 语句');
        let bodyNode;
        if (/^if\s+/i.test(fm[3])) bodyNode = makeInlineIf(fm[3], lineNo);
        else bodyNode = { kind: 'simple', text: fm[3], line: lineNo };
        nodes.push({ kind: 'for', varName: fm[1], collection: fm[2], body: [bodyNode], line: lineNo });
        i++;
        continue;
      }

      if (/^if\b/i.test(raw)) {
        nodes.push(makeInlineIf(raw, lineNo));
        i++;
        continue;
      }

      const sp = raw.match(/^set\s+\/p\s+"?([A-Za-z_]\w*)=([^"]*)"?/i);
      if (sp) {
        const varName = sp[1];
        const options = [];
        for (let j = i + 1; j < Math.min(end, logical.length); j++) {
          const t = stripLeadingAt(logical[j].text.trim());
          if (!t) continue;
          if (/^:/.test(t)) break;
          if (/^set\s+\/p\b/i.test(t)) break;
          let om = t.match(/^if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s+goto\s+:?([A-Za-z0-9_]+)/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            options.push({ key: om[2].trim().replace(/"/g, ''), label: om[3], desc: findLabelDescription(om[3]) });
            continue;
          }
          om = t.match(/^(?:else\s+)?if\s+(?:\/i\s+)?"?[%!]?([A-Za-z_]\w*)[%!]?"?\s*==\s*"?(.+?)"?\s*\(\s*$/i);
          if (om && om[1].toLowerCase() === varName.toLowerCase()) {
            let lab = null;
            for (let k = j + 1; k < Math.min(end, logical.length); k++) {
              const tt = stripLeadingAt(logical[k].text.trim());
              if (/^\)/.test(tt)) break;
              const g = tt.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
              if (g) { lab = g[1]; break; }
            }
            if (lab) options.push({ key: om[2].trim().replace(/"/g, ''), label: lab, desc: findLabelDescription(lab) });
            continue;
          }
        }
        nodes.push({ kind: 'setp', varName: varName, promptRaw: sp[2] || '', options: options, line: lineNo });
        i++;
        continue;
      }

      nodes.push({ kind: 'simple', text: raw, line: lineNo });
      i++;
    }
    return nodes;
  }

  const program = parseNodes(0, logical.length);
  // 收集顶层标签，供 goto / call / set /p 跳转
  for (let i = 0; i < program.length; i++) {
    if (program[i].kind === 'label') labels.set(program[i].name, i);
  }

  function resolveLabel(name, line, raw) {
    const key = String(name).replace(/^:/, '').toLowerCase();
    if (key === 'eof') return 'eof';
    if (!labels.has(key)) fail(line, raw, '找不到标签 :' + key);
    return labels.get(key);
  }

  async function* executeSimpleText(text, line, forStack) {
    text = String(text).replace(/"code-var">\s*(%\*|%[1-9]|\$[*@]|\$[1-9])?/gi, '');
    let expanded = resolveVars(text, forStack, line).trim();
    expanded = stripLeadingAt(expanded);
    if (!expanded || isComment(expanded)) return null;
    // setlocal / endlocal 不参与命令拆分
    let sl = expanded.match(/^setlocal(?:\s+(.*))?$/i);
    if (sl) {
      if (/enabledelayedexpansion/i.test(sl[1] || '')) delayed = true;
      return null;
    }
    if (/^endlocal\b/i.test(expanded)) { delayed = false; return null; }
    const cleaned = stripRedirections(expanded);
    const commands = splitCommandList(cleaned);
    for (let ci = 0; ci < commands.length; ci++) {
      const cmd = commands[ci].trim();
      if (!cmd) continue;
      const sig = yield* executeSingleCommand(cmd, line, forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeSingleCommand(cmd, line, forStack) {
    // set 赋值（set /p 已在节点层处理）
    const setm = cmd.match(/^set\s+(?!\/p\b)(.*)$/i);
    if (setm) {
      let body = setm[1].trim();
      if (/^\/a\b/i.test(body)) return null;
      let quoted = false;
      if (body.charAt(0) === '"') {
        quoted = true;
        const last = body.lastIndexOf('"');
        if (last > 0) body = body.slice(1, last);
        else body = body.slice(1);
      }
      const eq = body.indexOf('=');
      if (eq < 0) return null;
      const name = body.slice(0, eq).trim();
      const val = body.slice(eq + 1);
      if (!/^[A-Za-z_]\w*$/.test(name)) fail(line, cmd, '无法解析 set 变量名');
      vars[name.toUpperCase()] = val;
      return null;
    }

    const gm = cmd.match(/^goto\s+:?([A-Za-z0-9_]+)/i);
    if (gm) {
      const label = gm[1].toLowerCase();
      if (label === 'eof') return { control: 'goto', label: 'eof' };
      resolveLabel(label, line, cmd);
      return { control: 'goto', label: label };
    }
    const cm = cmd.match(/^call\s+:?([A-Za-z0-9_]+)(?:\s+(.*))?$/i);
    if (cm) {
      const label = cm[1].toLowerCase();
      if (!labels.has(label)) return null;
      let restText = (cm[2] || '').trim();
      const args = restText ? tokenize(resolveVars(restText, forStack, line)) : [];
      return { control: 'call', label: label, args: args };
    }
    if (/^call\b/i.test(cmd)) fail(line, cmd, '不支持的 call 目标');
    if (/^exit\b/i.test(cmd)) return { control: 'exit', sub: /\/b\b/i.test(cmd) };

    // 管道：逐段解析，忽略非 fastboot 段
    const pipes = splitPipes(cmd);
    if (pipes.length > 1) {
      for (let pi = 0; pi < pipes.length; pi++) {
        const seg = pipes[pi].trim();
        if (!seg) continue;
        const sig2 = yield* executeSingleCommand(seg, line, forStack);
        if (sig2) return sig2;
      }
      return null;
    }

    const tokens = tokenize(cmd);
    if (!tokens.length) return null;
    const bin = binOf(tokens[0]);

    if (bin === 'timeout') {
      const tm = cmd.match(/\/t\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'ping') {
      const tm = cmd.match(/-n\s+(\d+)/i);
      if (!tm) return null;
      const ms = Math.max(0, (Number(tm[1]) - 1) * 1000);
      if (!ms) return null;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'sleep') {
      const tm = cmd.match(/sleep\s+(\d+)/i);
      if (!tm) return null;
      const ms = Number(tm[1]) * 1000;
      const lastStep = steps.length ? steps[steps.length - 1] : null;
      if (lastStep && lastStep.type === 'reboot' && isSwitchTarget(lastStep.target)) return null;
      const st = { type: 'wait', ms: ms, risk: 'LOW' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = mapCommand(tokens, line, cmd);
      if (!st) return null;
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    if (bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr' || bin === 'unzip') {
      const toks = tokens.slice(1);
      let input = '', output = '';
      for (let k = 0; k < toks.length; k++) {
        const t = toks[k];
        if ((t === '-o' || t === '-out') && k + 1 < toks.length) { output = toks[++k]; continue; }
        if (t.charAt(0) === '-') continue;
        if (!input && /\.(zst|7z|zip|gz|tar|tgz)$/i.test(t)) { input = t; continue; }
        if (input && !output) { output = t; }
      }
      if (!input) return null;
      const inAbs = normPath(input, line);
      const outAbs = output ? normPath(output, line) : inAbs.replace(/\.[^.\/]+$/, '');
      const st = { type: 'decompress', format: bin === 'unzip' ? 'zip' : bin, inputFile: inAbs, outputFile: outAbs, risk: 'MEDIUM' };
      steps.push(st);
      yield { type: 'step', step: st };
      return null;
    }
    // 其它非 fastboot/adb 命令（echo/pause/cls/title/chcp/cd/setlocal 等）忽略
    return null;
  }

  async function* executeNodes(nodes, forStack) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i], forStack);
      if (sig) return sig;
    }
    return null;
  }

  async function* executeNode(node, forStack) {
    if (node.kind === 'label' || node.kind === 'noop') return null;
    if (node.kind === 'forf') {
      if (node.assignVar) vars[node.assignVar.toUpperCase()] = '0';
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimpleText(node.text, node.line, forStack);
    }
    if (node.kind === 'ifinline') {
      const ok = await evalCond(node.cond, forStack, node.line);
      if (!ok) return null;
      if (node.actionNode.kind === 'ifinline') return yield* executeNode(node.actionNode, forStack);
      return yield* executeSimpleText(node.actionNode.text, node.actionNode.line, forStack);
    }
    if (node.kind === 'if') {
      const ok = await evalCond(node.cond, forStack, node.line);
      const branch = ok ? node.thenNodes : node.elseNodes;
      if (!branch) return null;
      return yield* executeNodes(branch, forStack);
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.collection, forStack, node.line);
      for (let k = 0; k < items.length; k++) {
        const nextStack = forStack.concat([{ var: node.varName, value: items[k] }]);
        const sig = yield* executeNodes(node.body, nextStack);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'setp') {
      const options = node.options || [];
      let choiceIndex = 0;
      if (options.length) {
        const labelsOpts = options.map(function (o) {
          return o.key + ' → ' + (o.desc || o.label);
        });
        const prompt = resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName);
        const picked = yield { type: 'choice', prompt: prompt, options: labelsOpts };
        choiceIndex = (typeof picked === 'number' && picked >= 0 && picked < options.length) ? picked : 0;
        const sel = options[choiceIndex];
        vars[node.varName.toUpperCase()] = sel.key;
        return { control: 'goto', label: sel.label.toLowerCase() };
      }
      // 无分支的 set /p：仍让用户选择“继续”，保持交互语义
      yield { type: 'choice', prompt: resolveVars(node.promptRaw || '', forStack, node.line).trim() || ('请选择 ' + node.varName), options: ['继续'] };
      return null;
    }
    return null;
  }

  let pc = 0;
  const callStack = [];
  let _pcVisits = 0;
  while (pc < program.length) {
    if (++_pcVisits > 5000) break; // 防止 `:Finish goto Finish` 之类保活死循环
    const node = program[pc];
    const sig = yield* executeNode(node, []);
    if (sig) {
      if (sig.control === 'exit') {
        if (sig.sub && callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto' && sig.label === 'eof') {
        if (callStack.length) { callArgsStack.pop(); pc = callStack.pop(); continue; }
        break;
      }
      if (sig.control === 'goto') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        pc = target;
        continue;
      }
      if (sig.control === 'call') {
        const target = labels.get(sig.label);
        if (target === null || target === undefined) fail(node.line, '', '找不到标签 :' + sig.label);
        callStack.push(pc + 1);
        callArgsStack.push(sig.args || []);
        pc = target;
        continue;
      }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['bat_percent_direct'] = parse;
  })();

  /* ---- sh.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 SH 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const SH_KEYWORDS = new Set([
    'if', 'then', 'elif', 'else', 'fi', 'for', 'do', 'done', 'case', 'in', 'esac',
    'while', 'until', 'function', 'select', 'time', '{', '}', '!'
  ]);

  const steps = [];
  const vars = Object.create(null);
  const functions = new Map();
  const localArgsStack = [];
  let execCounter = 0;

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  /* ---------- 预处理：续行 + 去注释 + 分号/逻辑运算切分 ---------- */

  function logicalLines() {
    const raw = source.split(/\r?\n/);
    const out = [];
    let cur = '';
    let curLine = 1;
    for (let i = 0; i < raw.length; i++) {
      let t = raw[i];
      if (!cur) curLine = i + 1;
      if (/\\\s*$/.test(t) && !/\\\\\s*$/.test(t)) {
        cur += t.replace(/\\\s*$/, ' ');
        continue;
      }
      cur += t;
      // 去行内注释（引号外）
      cur = stripComment(cur);
      if (cur.trim()) out.push({ text: cur, line: curLine });
      cur = '';
    }
    if (cur.trim()) out.push({ text: cur, line: curLine });
    return out;
  }

  function stripComment(line) {
    let q = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === q) q = null;
        else if (c === '\\' && q === '"') i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '#') {
        if (i === 0 || /\s/.test(line[i - 1])) return line.slice(0, i);
      }
    }
    return line;
  }

  function splitStatements(lineText) {
    const out = [];
    let cur = '';
    let q = null;
    let depth = 0;
    const s = String(lineText || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        cur += c;
        if (c === q) q = null;
        else if (c === '\\' && q === '"' && i + 1 < s.length) { cur += s[++i]; }
        continue;
      }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '\\' && i + 1 < s.length) { cur += c + s[++i]; continue; }
      if (c === '$' && s[i + 1] === '(') { depth++; cur += '$( '; i++; continue; }
      if (c === '(' && depth > 0) { depth++; cur += c; continue; }
      if (c === ')' && depth > 0) { depth--; cur += c; continue; }
      if (c === ';' && depth === 0) {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  const rawLogical = logicalLines();
  const tokens = [];
  for (const ll of rawLogical) {
    const parts = splitStatements(ll.text);
    for (const p of parts) {
      // 展开 then/else/do 后接命令的内联写法
      const m = p.match(/^(then|else|do)\s+(.+)$/);
      if (m && !/^(then|else|do)$/.test(p)) {
        tokens.push({ text: m[1], line: ll.line });
        tokens.push({ text: m[2], line: ll.line });
      } else {
        tokens.push({ text: p, line: ll.line });
      }
    }
  }

  /* ---------- 变量展开 ---------- */

  function isPlaceholderVar(name) {
    return name === '*' || name === '@' || /^[1-9]$/.test(name);
  }

  function commandSubstToValue(inner) {
    const t = String(inner || '').trim();
    if (/^dirname\s+("?\$0"?|"\$0"|'\$0')$/.test(t)) return romDir;
    if (/^cd\s+.*dirname\s+.*&&\s*pwd\b/i.test(t)) return romDir;
    if (/^pwd$/.test(t)) return romDir;
    if (/^readlink\s+-f\s+.*\$0/.test(t)) return scriptPath;
    if (/^realpath\s+.*\$0/.test(t)) return scriptPath;
    const dm = t.match(/^dirname\s+(.+)$/);
    if (dm) {
      let pArg = tokenize(dm[1].trim())[0] || '';
      pArg = pArg.replace(/^["']|["']$/g, '');
      if (!pArg) return romDir;
      if (pArg === '$0' || pArg === scriptPath) return romDir;
      if (pArg.charAt(0) === '/') return pArg.replace(/\/[^\/]*$/, '') || '/';
      return romDir;
    }
    return null; // unknown command substitution
  }

  function expandText(text, line, opts) {
    opts = opts || {};
    let s = String(text == null ? '' : text);
    // $(dirname "$0") / $(cd "$(dirname "$0")" && pwd) 等
    let guard = 0;
    while (guard++ < 50) {
      const start = s.indexOf('$(');
      if (start < 0) break;
      let depth = 0;
      let end = -1;
      for (let i = start + 1; i < s.length; i++) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')') {
          depth--;
          if (depth === 0) { end = i; break; }
        }
      }
      if (end < 0) break;
      const innerRaw = s.slice(start + 2, end);
      // 先展开内部变量/嵌套替换，再解析命令替换
      let inner = innerRaw;
      if (/\$[A-Za-z_{*(@0-9]/.test(innerRaw) || innerRaw.indexOf('$(') >= 0) {
        inner = expandText(innerRaw, line, { allowUnknown: true });
      }
      let val = commandSubstToValue(inner);
      if (val === null) {
        const bm = inner.trim().match(/^basename\s+(.+?)(?:\s+(\.?[A-Za-z0-9_]+))?$/);
        if (bm) {
          const parts = tokenize(bm[1].trim());
          const file = parts.length ? parts[0] : '';
          const suf = parts.length > 1 ? parts[1] : (bm[2] || '');
          let base = file.replace(/\/$/, '').split('/').pop() || '';
          if (suf && base.length >= suf.length && base.slice(-suf.length) === suf) base = base.slice(0, -suf.length);
          val = base;
        }
      }
      // 嵌套 $(dirname "$0")
      if (val === null && /\$\(dirname\b/.test(inner)) {
        const nested = expandText(inner, line, opts);
        val = commandSubstToValue(nested);
      }
      if (val === null) {
        if (opts.allowUnknown) val = '';
        else fail(line, text, '无法静态求值的命令替换 $(...)');
      }
      s = s.slice(0, start) + val + s.slice(end + 1);
    }
    // 反引号：仅支持 dirname $0 与 pwd
    const btRe = /`([^`]*)`/g;
    s = s.replace(btRe, function (m, inner) {
      const val = commandSubstToValue(inner);
      if (val !== null) return val;
      if (opts.allowUnknown) return '';
      fail(line, text, '无法静态求值的反引号命令替换');
      return m;
    });

    // 变量展开
    s = s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, function (m, name) {
      return varValue(name, m, line, opts, text);
    });
    s = s.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, function (m, name) {
      return varValue(name, m, line, opts, text);
    });
    s = s.replace(/\$(\*|@|[1-9])/g, function (m, name) {
      const local = localArgsStack.length ? localArgsStack[localArgsStack.length - 1] : null;
      if (local) {
        if (name === '*' || name === '@') return local.join(' ');
        const idx = Number(name) - 1;
        if (idx >= 0 && idx < local.length) return local[idx];
      }
      return m;
    });
    if (opts.allowUnknown) {
      s = s.replace(/\$\?/g, '0');
      s = s.replace(/\$\$/g, '0');
    }
    return s;
  }

  function varValue(name, raw, line, opts, orig) {
    if (isPlaceholderVar(name)) return raw;
    if (name === '0') return scriptPath;
    if (name === '#' || name === '?') return opts.allowUnknown ? '0' : '0';
    if (name === 'ANDROID_PRODUCT_OUT') return romDir;
    const up = name.toUpperCase();
    if (Object.prototype.hasOwnProperty.call(vars, up)) {
      const v = vars[up];
      return v === null ? (opts.allowUnknown ? '' : fail(line, orig, '变量 ' + name + ' 无法静态求值')) : v;
    }
    if (opts.allowUnknown) return '';
    fail(line, orig, '变量 ' + name + ' 未定义且无法静态求值');
    return raw;
  }

  function expandPath(text, line) {
    let s = expandText(text, line);
    s = s.trim();
    if (s.length >= 2 && ((s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') ||
        (s.charAt(0) === "'" && s.charAt(s.length - 1) === "'"))) s = s.slice(1, -1);
    return s;
  }

  function normPath(p, line) {
    p = String(p == null ? '' : p).replace(/\\/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        if (c === q) { q = null; continue; }
        if (c === '\\' && q === '"' && i + 1 < s.length) { cur += s[++i]; continue; }
        cur += c;
        continue;
      }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '\\' && i + 1 < s.length) { cur += s[++i]; continue; }
      if (/\s/.test(c)) { if (cur) { out.push(cur); cur = ''; } continue; }
      cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function splitChain(s) {
    const parts = [];
    let cur = '';
    let q = null;
    let op = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { cur += c; if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < s.length) cur += s[++i]; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '&' && s[i + 1] === '&') { parts.push({ text: cur.trim(), op: op }); cur = ''; op = '&&'; i++; continue; }
      if (c === '|' && s[i + 1] === '|') { parts.push({ text: cur.trim(), op: op }); cur = ''; op = '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) parts.push({ text: cur.trim(), op: op });
    if (!parts.length) return [];
    // op 表示该段与上一段的连接符：第一段 op=null，后续段取其前连接符
    return parts;
  }

  function splitPipes(s) {
    const out = [];
    let cur = '';
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { cur += c; if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < s.length) cur += s[++i]; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function stripRedirections(s) {
    let out = '';
    let q = null;
    const str = String(s || '');
    for (let i = 0; i < str.length; i++) {
      const c = str[i];
      if (q) { out += c; if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; out += c; continue; }
      if (c === '<' || c === '>') {
        // 跳过前面的 fd 数字（如 2>）
        if (/[0-9]$/.test(out)) out = out.replace(/[0-9]$/, '');
        i++;
        if (i < str.length && (str[i] === '>' || str[i] === '&')) i++;
        while (i < str.length && /\s/.test(str[i]) === false && str[i] !== '<' && str[i] !== '>') {
          // 处理 >&2 这类
          if (str[i] === '&') { i++; while (i < str.length && /[0-9-]/.test(str[i])) i++; break; }
          i++;
        }
        continue;
      }
      out += c;
    }
    return out.trim();
  }

  /* ---------- 环境变量赋值 ---------- */

  function assignVar(raw, line) {
    let s = String(raw).trim();
    if (/^export\s+/i.test(s)) s = s.replace(/^export\s+/i, '').trim();
    if (/^local\s+/i.test(s)) s = s.replace(/^local\s+/i, '').trim();
    const m = s.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) return null;
    const name = m[1].toUpperCase();
    let val = m[2].trim();
    // 去掉两端引号后再展开
    if ((val.charAt(0) === '"' && val.charAt(val.length - 1) === '"') ||
        (val.charAt(0) === "'" && val.charAt(val.length - 1) === "'")) val = val.slice(1, -1);
    let expanded;
    try {
      expanded = expandText(val, line, { allowUnknown: true });
      if (/\$\(|`/.test(expanded)) expanded = '';
    } catch (e) {
      expanded = '';
    }
    // 若赋值使用了无法静态求值的命令替换/变量，标记为未知（null）
    if (/^(unknown)$/.test(expanded)) expanded = null;
    vars[name] = expanded;
    return name;
  }

  /* ---------- 条件求值 ---------- */

  async function evalTest(text, line) {
    let s = String(text || '').trim();
    if (/^\[\s*\[?/.test(s)) s = s.replace(/^\[\s*\[?/, '').replace(/\]\s*\]?\s*$/, '').trim();
    let neg = false;
    if (/^!\s+/.test(s)) { neg = true; s = s.replace(/^!\s+/, ''); }
    let res;
    // 文件测试：-e/-f/-d/-L/-s
    let m = s.match(/^-([efdLs])\s+(.+)$/);
    if (m) {
      const op = m[1];
      const rawPath = m[2].trim();
      const p = normalizeTestPath(rawPath, line);
      let ex = false;
      if (typeof fileApi.exists === 'function') {
        try { ex = !!(await fileApi.exists(p)); } catch (e) { ex = false; }
      } else ex = true;
      if (op === 'e' || op === 'f') res = ex;
      else if (op === 'd') res = ex;
      else res = ex;
    } else if ((m = s.match(/^-z\s+(.+)$/))) {
      const v = testValue(m[1], line);
      res = v === '';
    } else if ((m = s.match(/^-n\s+(.+)$/))) {
      const v = testValue(m[1], line);
      res = v !== '';
    } else if ((m = s.match(/^(.+?)\s+(=|==|!=)\s+(.+)$/))) {
      const a = testValue(m[1], line);
      const b = testValue(m[3], line);
      res = m[2] === '!=' ? a !== b : a === b;
    } else if ((m = s.match(/^(.+?)\s+(-eq|-ne|-gt|-ge|-lt|-le)\s+(.+)$/))) {
      const a = Number(testValue(m[1], line));
      const b = Number(testValue(m[3], line));
      const op = m[2];
      if (isNaN(a) || isNaN(b)) {
        if (op === '-eq') res = false;
        else if (op === '-ne') res = false;
        else res = false;
      } else {
        res = op === '-eq' ? a === b : op === '-ne' ? a !== b : op === '-gt' ? a > b :
          op === '-ge' ? a >= b : op === '-lt' ? a < b : a <= b;
      }
    } else if (/^\S+$/.test(s)) {
      // [ "$VAR" ] 非空判断或命令名
      const v = testValue(s, line);
      res = v !== '' && v !== 'false';
    } else {
      fail(line, text, '无法静态求值的测试条件');
    }
    return neg ? !res : res;
  }

  function normalizeTestPath(t, line) {
    let p = expandText(t, line, { allowUnknown: true }).trim();
    if ((p.charAt(0) === '"' && p.charAt(p.length - 1) === '"') ||
        (p.charAt(0) === "'" && p.charAt(p.length - 1) === "'")) p = p.slice(1, -1);
    if (!p) return p;
    return normPath(p, line);
  }

  function testValue(t, line) {
    let p = expandText(t, line, { allowUnknown: true }).trim();
    if ((p.charAt(0) === '"' && p.charAt(p.length - 1) === '"') ||
        (p.charAt(0) === "'" && p.charAt(p.length - 1) === "'")) p = p.slice(1, -1);
    return p;
  }

  /* ---------- 命令 → Step ---------- */

  function binOf(tok) {
    return String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
  }

  function riskOf(partition) {
    const p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function isPlaceholder(t) {
    return /^(\$\*|\$@|\$[1-9]|%\*|%[1-9])$/.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash' && /(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
    }
  }

  function makeStep(tokens, line, rawCmd) {
    let toks = tokens.slice();
    const bin = binOf(toks[0]);
    let rest = toks.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (bin === 'adb') {
      if (!action) return null;
      if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
          action === 'start-server' || action === 'kill-server') return null;
      if (action === 'reboot') {
        const target = actionTokens.join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return {
        type: 'raw', command: cmd, raw: 'adb ' + cmd, adapter: 'adb', safe: false, risk: 'MEDIUM',
        placeholder: placeholders.join(' ') || undefined
      };
    }

    if (!action) {
      if (flags.indexOf('-w') >= 0) return { type: 'raw', command: '-w', raw: 'fastboot -w', safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined };
      return null;
    }

    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
      if (!slot) slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot --set-active=' + slot };
    }
    if (action === 'set-active' || action === '--set-active') {
      const slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }

    rejectUnsupported(action, flags, line, rawCmd);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawCmd, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const st = {
        type: 'flash', partition: partition, file: file, imagePath: file,
        safe: false, risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholders.length) st.placeholder = placeholders.join(' ');
      st.raw = 'fastboot' + (placeholders.length ? ' ' + placeholders.join(' ') : '') +
        (prefix ? ' ' + prefix : '') + ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawCmd, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawCmd, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      const slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return {
        type: 'raw', command: cmd, raw: 'fastboot ' + cmd, safe: true, risk: 'HIGH',
        placeholder: placeholders.join(' ') || undefined
      };
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      return {
        type: 'raw',
        command: action + (args.length ? ':' + args.join(':') : ''),
        raw: 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''),
        safe: false, risk: 'MEDIUM',
        placeholder: placeholders.join(' ') || undefined
      };
    }
    if (action === 'continue' || action === 'shutdown') {
      return { type: 'raw', command: action, raw: 'fastboot ' + action, safe: false, risk: 'LOW' };
    }
    if (action === '-w') {
      return { type: 'raw', command: '-w', raw: 'fastboot -w', safe: true, risk: 'HIGH' };
    }
    fail(line, rawCmd, '不支持的 fastboot 命令「' + action + '」');
  }

  /* ---------- 语句解析（同步 AST） ---------- */

  function parseList(start, stopFn) {
    const nodes = [];
    let i = start;
    while (i < tokens.length) {
      const raw = tokens[i].text.trim();
      const line = tokens[i].line;
      if (!raw) { i++; continue; }
      if (stopFn && stopFn(raw)) return { nodes: nodes, next: i, stop: raw, line: line };

      // 函数定义：name() { ... } / function name { ... }
      let fm = raw.match(/^(?:function\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*\)\s*\{?\s*$/);
      if (!fm) fm = raw.match(/^function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{?\s*$/);
      if (fm) {
        let j = i + 1;
        if (/\{\s*$/.test(raw) === false && raw.indexOf('{') < 0) {
          // 花括号可能在下一个 token
          if (j < tokens.length && tokens[j].text.trim() === '{') j++;
        }
        const r = parseList(j, function (t) { return /^\}/.test(t); });
        functions.set(fm[1], r.nodes);
        i = r.stop !== null ? r.next + 1 : r.next;
        continue;
      }
      if (/^function\s+/.test(raw)) fail(line, raw, '无法解析函数定义');

      if (/^if(?:\s|$)/.test(raw)) {
        const res = parseIf(i);
        nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^for(?:\s|$)/.test(raw)) {
        const res = parseFor(i);
        if (res.node) nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^case(?:\s|$)/.test(raw)) {
        const res = parseCase(i);
        nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^(while|until)\b/.test(raw)) {
        fail(line, raw, '不支持的运行期循环结构');
      }
      if (/^(if|then|elif|else|fi|for|do|done|case|esac|in)\b/.test(raw) || raw === '}' || raw === '{') {
        fail(line, raw, '无法匹配的控制结构');
      }
      nodes.push({ kind: 'simple', text: raw, line: line });
      i++;
    }
    return { nodes: nodes, next: i, stop: null, line: 0 };
  }

  function parseIf(start) {
    const line = tokens[start].line;
    let cond = tokens[start].text.trim().replace(/^if\s*/, '').replace(/\bthen\s*$/, '').trim();
    let i = start + 1;
    function skipThen(idx) {
      if (idx < tokens.length && /^then\b/.test(tokens[idx].text.trim())) return idx + 1;
      return idx;
    }
    const branches = [];
    let bodyStart = skipThen(i);
    const r1 = parseList(bodyStart, function (t) { return /^(elif|else|fi)\b/.test(t); });
    branches.push({ cond: cond, nodes: r1.nodes });
    i = r1.stop !== null ? r1.next : r1.next;
    let elseNodes = null;
    while (i < tokens.length) {
      const stop = tokens[i].text.trim();
      if (/^elif\b/.test(stop)) {
        const c = stop.replace(/^elif\s*/, '').replace(/\bthen\s*$/, '').trim();
        const bs = skipThen(i + 1);
        const rr = parseList(bs, function (t) { return /^(elif|else|fi)\b/.test(t); });
        branches.push({ cond: c, nodes: rr.nodes });
        i = rr.next;
        continue;
      }
      if (/^else\b/.test(stop)) {
        let bs = i + 1;
        if (/^else\s+\S/.test(stop)) {
          // 已在 token 化阶段拆开，这里不应出现
        }
        if (bs < tokens.length && /^then\b/.test(tokens[bs].text.trim())) bs++;
        const rr = parseList(bs, function (t) { return /^fi\b/.test(t); });
        elseNodes = rr.nodes;
        i = rr.next;
        continue;
      }
      if (/^fi\b/.test(stop)) {
        i++;
        return { node: { kind: 'if', branches: branches, elseNodes: elseNodes, line: line }, next: i };
      }
      break;
    }
    // 没有 fi：按文件尾处理，报错
    fail(line, tokens[start].text, 'if 缺少 fi');
  }

  function parseFor(start) {
    const line = tokens[start].line;
    const raw = tokens[start].text.trim();
    let m = raw.match(/^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s*(.*)$/);
    if (!m) {
      if (/^for\s+\(\(/.test(raw)) fail(line, raw, '不支持的 C 风格 for 循环');
      fail(line, raw, '无法解析 for 语句');
    }
    let varName = m[1];
    let listText = m[2].trim();
    if (/;?\s*do\s*$/.test(listText)) listText = listText.replace(/;?\s*do\s*$/, '').trim();
    let i = start + 1;
    // 下一个 token 可能是 do 或 "do <body>"
    if (i < tokens.length && /^do\b/.test(tokens[i].text.trim())) {
      i++;
    }
    const r = parseList(i, function (t) { return /^done\b/.test(t); });
    i = r.stop !== null ? r.next + 1 : r.next;
    return { node: { kind: 'for', varName: varName, listText: listText, nodes: r.nodes, line: line }, next: i };
  }

  function parseCase(start) {
    const line = tokens[start].line;
    const raw = tokens[start].text.trim();
    const m = raw.match(/^case\s+(.+?)\s+in\b/);
    if (!m) fail(line, raw, '无法解析 case 语句');
    const wordRaw = m[1];
    const items = [];
    let i = start + 1;
    while (i < tokens.length) {
      let t = tokens[i].text.trim();
      if (!t) { i++; continue; }
      if (/^esac\b/.test(t)) { i++; break; }
      // 去掉可能的 ";;"
      t = t.replace(/^;;\s*/, '').replace(/;;$/, '').trim();
      if (!t) { i++; continue; }
      const pm = t.match(/^([^)]*)\)\s*(.*)$/);
      if (!pm) {
        // 可能是模式单独一行，下一行才是命令；尝试把它当作模式
        fail(line, t, '无法解析 case 分支');
      }
      const patterns = pm[1].split('|').map(function (x) { return x.trim().replace(/^["']|["']$/g, ''); });
      const inlineBody = pm[2].trim();
      i++;
      const nodes = [];
      if (inlineBody) nodes.push({ kind: 'simple', text: inlineBody, line: line });
      // 继续读取直到下一个模式或 esac；以“ )”结尾判断模式
      while (i < tokens.length) {
        let nt = tokens[i].text.trim();
        if (!nt) { i++; continue; }
        if (/^esac\b/.test(nt)) break;
        nt = nt.replace(/;;\s*$/, '').trim();
        if (nt && /^[^)]*\)/.test(nt) && /\d|^[A-Za-z_*?"'.]/.test(nt) === false) break;
        if (/^[^)]*\)\s*/.test(nt) && !/^fastboot\b/.test(nt) && !/^adb\b/.test(nt) && !/^echo\b/.test(nt) && !/^exit\b/.test(nt) && !/^if\b/.test(nt) && !/^for\b/.test(nt)) {
          // 疑似下一个模式（含 ) ）：若之前的分支没有可见命令，可能是下一个 pattern
          if (/\)\s*$/.test(nt) || /\)\s+\S/.test(nt)) break;
        }
        if (/^;;/.test(nt)) break;
        nodes.push({ kind: 'simple', text: tokens[i].text.trim(), line: tokens[i].line });
        i++;
      }
      items.push({ patterns: patterns, nodes: nodes });
    }
    return { node: { kind: 'case', wordRaw: wordRaw, items: items, line: line }, next: i };
  }

  /* ---------- 求值与执行 ---------- */

  async function expandCollection(listText, line) {
    const expanded = expandText(listText || '', line).trim();
    if (!expanded) fail(line, listText, 'for 列表为空');
    // 尝试路径通配符
    if (/\*|\?/.test(expanded)) {
      const items = [];
      const rawItems = tokenize(expanded);
      for (const rawItem of rawItems) {
        if (/\*|\?/.test(rawItem)) {
          const norm = normPath(rawItem, line);
          const slash = norm.lastIndexOf('/');
          const dir = slash >= 0 ? norm.slice(0, slash) : romDir;
          const pat = slash >= 0 ? norm.slice(slash + 1) : norm;
          let files = [];
          if (typeof fileApi.glob === 'function') {
            try { files = await fileApi.glob(pat, dir || romDir); } catch (e) { files = []; }
          }
          files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
          if (!files.length) fail(line, listText, '通配符「' + rawItem + '」没有匹配到文件');
          files.sort();
          for (const f of files) items.push(f);
        } else {
          items.push(normPath(rawItem, line));
        }
      }
      return items;
    }
    return tokenize(expanded).map(function (x) { return x; });
  }

  async function evalCondition(condRaw, line) {
    // 支持单个 [ ] 或 [[ ]] 以及 ! 取反
    let cond = expandText(condRaw, line, { allowUnknown: true }).trim();
    if (/^!\s+/.test(cond)) {
      return !(await evalTest(cond.replace(/^!\s+/, ''), line));
    }
    return await evalTest(cond, line);
  }

  async function* executeNodes(nodes) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i]);
      if (sig && sig.control) return sig;
    }
    return null;
  }

  async function* executeNode(node) {
    if (node.kind === 'if') {
      for (const br of node.branches) {
        const ok = await evalCondition(br.cond, node.line);
        if (ok) {
          const sig = yield* executeNodes(br.nodes);
          if (sig) return sig;
          return null;
        }
      }
      if (node.elseNodes) {
        const sig = yield* executeNodes(node.elseNodes);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.listText, node.line);
      for (const it of items) {
        vars[node.varName.toUpperCase()] = it;
        const sig = yield* executeNodes(node.nodes);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'case') {
      const word = expandText(node.wordRaw, node.line, { allowUnknown: true }).trim().replace(/^["']|["']$/g, '');
      if (word === '' && /^\$/.test(node.wordRaw.trim())) {
        // 未知变量：无法决定分支
        fail(node.line, node.wordRaw, 'case 的值无法静态确定');
      }
      for (const item of node.items) {
        let matched = false;
        for (const pat of item.patterns) {
          if (pat === '*') { matched = true; break; }
          const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
          if (re.test(word)) { matched = true; break; }
        }
        if (matched) {
          const sig = yield* executeNodes(item.nodes);
          if (sig) return sig;
          return null;
        }
      }
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimple(node.text, node.line);
    }
    return null;
  }

  async function* executeSimple(rawText, line) {
    let text = rawText.trim();
    if (!text) return null;
    // 跳过无副作用结构
    if (/^[{}()]$/.test(text)) return null;
    // 变量赋值（可能 & 连接多条）
    const chainParts = splitChain(text);
    if (chainParts.length > 1) {
      let lastSuccess = true;
      for (let ci = 0; ci < chainParts.length; ci++) {
        const part = chainParts[ci];
        if (!part.text) continue;
        const op = part.op;
        if (ci > 0) {
          if (op === '&&' && !lastSuccess) continue;
          if (op === '||' && lastSuccess) continue;
        }
        const r = yield* executeSegment(part.text, line);
        if (r && r.control) return r;
        lastSuccess = r ? r.success : true;
      }
      return null;
    }
    return yield* executeSegment(text, line);
  }

  async function* executeSegment(text, line) {
    let s = text.trim();
    if (!s) return { success: true };

    // 赋值
    if (/^(?:export\s+|local\s+)?[A-Za-z_][A-Za-z0-9_]*=/.test(s)) {
      assignVar(s, line);
      return { success: true };
    }
    if (/^(export|local|declare|typeset|readonly)\b/.test(s)) {
      const parts = s.split(/\s+/);
      for (let i = 1; i < parts.length; i++) assignVar(parts[i], line);
      return { success: true };
    }

    // 独立测试命令 [ ... ]
    if (/^\[\s/.test(s) || /^\[\[/.test(s)) {
      const ok = await evalCondition(s, line);
      return { success: ok };
    }
    if (s === 'true' || s === ':') return { success: true };
    if (s === 'false') return { success: false };

    // exit / return
    let em = s.match(/^exit(?:\s+(\d+))?$/);
    if (em) return { control: 'exit', code: Number(em[1] || 0) };
    if (/^return\b/.test(s)) return { control: 'return' };

    // 函数调用（简单情况下）
    const firstWord = tokenize(s)[0] || '';
    if (functions.has(firstWord)) {
      const args = tokenize(s).slice(1);
      localArgsStack.push(args);
      const sig = yield* executeNodes(functions.get(firstWord));
      localArgsStack.pop();
      if (sig && sig.control === 'return') return { success: true };
      if (sig) return sig;
      return { success: true };
    }

    // 未定义变量作为命令 → 报错
    if (/^\$(?:\{|[A-Za-z_])/.test(s) && !/^\$\*|^\$@|^\$[1-9]/.test(s)) {
      fail(line, s, '命令由无法静态求值的变量构成');
    }

    // 管道：处理每段；刷写命令段照常解析，过滤段忽略
    const pipes = splitPipes(s);
    if (pipes.length > 1) {
      for (const seg of pipes) {
        const r = yield* executeSegment(seg, line);
        if (r && r.control) return r;
      }
      return { success: true };
    }

    // 去掉重定向
    const clean = stripRedirections(s);
    if (!clean) return { success: true };

    // 展开变量前，先解析命令名
    let expanded;
    try {
      expanded = expandText(clean, line);
    } catch (e) {
      // 允许对输出重定向类命令宽容？不，按要求报错
      throw e;
    }
    const tokens2 = tokenize(expanded);
    if (!tokens2.length) return { success: true };
    const bin = binOf(tokens2[0]);

    if (bin === 'echo' || bin === 'printf' || bin === 'cat' || bin === 'grep' || bin === 'sed' ||
        bin === 'awk' || bin === 'cut' || bin === 'head' || bin === 'tail' || bin === 'tr' ||
        bin === 'find' || bin === 'test' || bin === 'cd' || bin === 'pwd' || bin === 'mkdir' ||
        bin === 'rm' || bin === 'cp' || bin === 'mv' || bin === 'chmod' || bin === 'set' ||
        bin === 'shift' || bin === 'trap' || bin === 'umask' || bin === 'sync' || bin === 'ls' ||
        bin === 'dirname' || bin === 'basename' || bin === 'readlink' || bin === 'realpath' ||
        bin === 'getprop' || bin === 'stat' || bin === 'sleep' && false) {
      return { success: true };
    }

    if (bin === 'sleep') {
      const ms = (Number(tokens2[1]) || 0) * 1000;
      if (ms > 0) {
        const last = steps.length ? steps[steps.length - 1] : null;
        if (!(last && last.type === 'reboot' && isSwitchTarget(last.target))) {
          const st = { type: 'wait', ms: ms, risk: 'LOW' };
          steps.push(st);
          yield { type: 'step', step: st };
        }
      }
      return { success: true };
    }

    if (bin === 'unzip' || bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr') {
      if (bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr') {
        fail(line, s, '宿主执行器不支持 ' + bin + ' 解压（仅支持 zip/tar/gz）');
      }
      const args = tokens2.slice(1);
      let archive = '';
      let outDir = '';
      for (let i = 0; i < args.length; i++) {
        if (args[i] === '-d' && i + 1 < args.length) { outDir = args[++i]; continue; }
        if (args[i].charAt(0) === '-') continue;
        if (!archive) archive = args[i];
      }
      if (!archive) fail(line, s, 'unzip 缺少压缩包');
      const st = {
        type: 'decompress', format: 'zip',
        inputFile: normPath(archive, line),
        outputDir: outDir ? normPath(outDir, line) : normPath(archive, line).replace(/\.[^.\/]+$/, ''),
        risk: 'MEDIUM'
      };
      steps.push(st);
      yield { type: 'step', step: st };
      return { success: true };
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = makeStep(tokens2, line, clean);
      if (!st) return { success: true };
      // 通配符镜像展开
      if (st.type === 'flash' && /\*|\?/.test(st.file || '')) {
        const norm = st.file;
        const slash = norm.lastIndexOf('/');
        const dir = slash >= 0 ? norm.slice(0, slash) : romDir;
        const pat = slash >= 0 ? norm.slice(slash + 1) : norm;
        let files = [];
        if (typeof fileApi.glob === 'function') {
          try { files = await fileApi.glob(pat, dir || romDir); } catch (e) { files = []; }
        }
        files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
        if (!files.length) fail(line, s, '通配符「' + st.file + '」没有匹配到文件');
        files.sort();
        const seen = new Set();
        for (const f of files) {
          const key = f.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          let partName = st.partition;
          if (/\*|\?/.test(partName)) {
            partName = f.substring(f.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
          }
          const st2 = Object.assign({}, st, { partition: partName, file: f, imagePath: f });
          st2.raw = 'fastboot' + (st.prefixParams ? ' ' + st.prefixParams : '') +
            ' flash ' + partName + ' ' + f + (st.params ? ' ' + st.params : '');
          steps.push(st2);
          yield { type: 'step', step: st2 };
        }
        return { success: true };
      }
      steps.push(st);
      yield { type: 'step', step: st };
      return { success: true };
    }

    // 其它命令：静态未知的命令如果是普通 shell 工具则忽略；
    // 但形似刷写工具/脚本调用却无法解析时按契约报错。
    if (/^(fastboot|adb)/i.test(bin)) fail(line, s, '无法解析的 fastboot/adb 命令');

    // 脚本/可执行调用（例如 ./flash.sh、tools/bin）若涉及刷写无法判断 → 报错
    if (/^\.\//.test(tokens2[0]) || /\.(sh|bat|cmd|exe)$/i.test(tokens2[0])) {
      fail(line, s, '不支持外部脚本/可执行调用');
    }
    // 其余 shell 命令忽略
    return { success: true };
  }

  /* ---------- 顶层执行（带函数调用支持） ---------- */

  const top = parseList(0, null);
  const topNodes = top.nodes;

  let pc = 0;
  while (pc < topNodes.length) {
    const node = topNodes[pc];
    const sig = yield* executeNode(node);
    if (sig) {
      if (sig.control === 'exit') break;
      if (sig.control === 'return') { pc++; continue; }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['sh'] = parse;
  })();

  /* ---- sh_for_if_defined_dollar_sub_pipe_dirname.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 SH 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  let source = String(content || '').replace(/^\uFEFF/, '');
  source = stripGuards(source);
  function stripGuards(s) {
    let out = '', i = 0;
    while (i < s.length) {
      if (s[i] === '|' && s[i + 1] === '|') {
        i += 2;
        while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++;
        if (s[i] === '{') {
          let depth = 0;
          while (i < s.length) {
            const c = s[i];
            if (c === '$' && s[i + 1] === '{') { i += 2; let d = 1; while (i < s.length && d > 0) { if (s[i] === '{') d++; else if (s[i] === '}') d--; i++; } continue; }
            if (c === '{') depth++;
            else if (c === '}') { depth--; if (depth === 0) { i++; break; } }
            i++;
          }
        } else {
          while (i < s.length && s[i] !== '\n') i++;
        }
        continue;
      }
      out += s[i]; i++;
    }
    return out;
  }

  const SH_KEYWORDS = new Set([
    'if', 'then', 'elif', 'else', 'fi', 'for', 'do', 'done', 'case', 'in', 'esac',
    'while', 'until', 'function', 'select', 'time', '{', '}', '!'
  ]);

  const steps = [];
  const vars = Object.create(null);
  const functions = new Map();
  const localArgsStack = [];
  let execCounter = 0;

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  /* ---------- 预处理：续行 + 去注释 + 分号/逻辑运算切分 ---------- */

  function logicalLines() {
    const raw = source.split(/\r?\n/);
    const out = [];
    let cur = '';
    let curLine = 1;
    for (let i = 0; i < raw.length; i++) {
      let t = raw[i];
      if (!cur) curLine = i + 1;
      if (/\\\s*$/.test(t) && !/\\\\\s*$/.test(t)) {
        cur += t.replace(/\\\s*$/, ' ');
        continue;
      }
      cur += t;
      // 去行内注释（引号外）
      cur = stripComment(cur);
      if (cur.trim()) out.push({ text: cur, line: curLine });
      cur = '';
    }
    if (cur.trim()) out.push({ text: cur, line: curLine });
    return out;
  }

  function stripComment(line) {
    let q = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === q) q = null;
        else if (c === '\\' && q === '"') i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '#') {
        if (i === 0 || /\s/.test(line[i - 1])) return line.slice(0, i);
      }
    }
    return line;
  }

  function splitStatements(lineText) {
    const out = [];
    let cur = '';
    let q = null;
    let depth = 0;
    const s = String(lineText || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        cur += c;
        if (c === q) q = null;
        else if (c === '\\' && q === '"' && i + 1 < s.length) { cur += s[++i]; }
        continue;
      }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '\\' && i + 1 < s.length) { cur += c + s[++i]; continue; }
      if (c === '$' && s[i + 1] === '(') { depth++; cur += '$( '; i++; continue; }
      if (c === '(' && depth > 0) { depth++; cur += c; continue; }
      if (c === ')' && depth > 0) { depth--; cur += c; continue; }
      if (c === ';' && depth === 0) {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  const rawLogical = logicalLines();
  const tokens = [];
  for (const ll of rawLogical) {
    const parts = splitStatements(ll.text);
    for (const p of parts) {
      // 展开 then/else/do 后接命令的内联写法
      const m = p.match(/^(then|else|do)\s+(.+)$/);
      if (m && !/^(then|else|do)$/.test(p)) {
        tokens.push({ text: m[1], line: ll.line });
        tokens.push({ text: m[2], line: ll.line });
      } else {
        tokens.push({ text: p, line: ll.line });
      }
    }
  }

  /* ---------- 变量展开 ---------- */

  function isPlaceholderVar(name) {
    return name === '*' || name === '@' || /^[1-9]$/.test(name);
  }

  function commandSubstToValue(inner) {
    {
      const cm = String(inner || '').trim().match(/^command\s+-v\s+([A-Za-z0-9_.\/-]+)$/);
      if (cm) return cm[1].split('/').pop();
    }
    const t = String(inner || '').trim();
    if (/^dirname\s+("?\$0"?|"\$0"|'\$0')$/.test(t)) return romDir;
    if (/^cd\s+.*dirname\s+.*&&\s*pwd\b/i.test(t)) return romDir;
    if (/^pwd$/.test(t)) return romDir;
    if (/^readlink\s+-f\s+.*\$0/.test(t)) return scriptPath;
    if (/^realpath\s+.*\$0/.test(t)) return scriptPath;
    const dm = t.match(/^dirname\s+(.+)$/);
    if (dm) {
      let pArg = tokenize(dm[1].trim())[0] || '';
      pArg = pArg.replace(/^["']|["']$/g, '');
      if (!pArg) return romDir;
      if (pArg === '$0' || pArg === scriptPath) return romDir;
      if (pArg.charAt(0) === '/') return pArg.replace(/\/[^\/]*$/, '') || '/';
      return romDir;
    }
    return null; // unknown command substitution
  }

  function expandText(text, line, opts) {
    opts = opts || {};
    let s = String(text == null ? '' : text);
    // $(dirname "$0") / $(cd "$(dirname "$0")" && pwd) 等
    let guard = 0;
    while (guard++ < 50) {
      const start = s.indexOf('$(');
      if (start < 0) break;
      let depth = 0;
      let end = -1;
      for (let i = start + 1; i < s.length; i++) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')') {
          depth--;
          if (depth === 0) { end = i; break; }
        }
      }
      if (end < 0) break;
      const innerRaw = s.slice(start + 2, end);
      // 先展开内部变量/嵌套替换，再解析命令替换
      let inner = innerRaw;
      if (/\$[A-Za-z_{*(@0-9]/.test(innerRaw) || innerRaw.indexOf('$(') >= 0) {
        inner = expandText(innerRaw, line, { allowUnknown: true });
      }
      let val = commandSubstToValue(inner);
      if (val === null) {
        const bm = inner.trim().match(/^basename\s+(.+?)(?:\s+(\.?[A-Za-z0-9_]+))?$/);
        if (bm) {
          const parts = tokenize(bm[1].trim());
          const file = parts.length ? parts[0] : '';
          const suf = parts.length > 1 ? parts[1] : (bm[2] || '');
          let base = file.replace(/\/$/, '').split('/').pop() || '';
          if (suf && base.length >= suf.length && base.slice(-suf.length) === suf) base = base.slice(0, -suf.length);
          val = base;
        }
      }
      // 嵌套 $(dirname "$0")
      if (val === null && /\$\(dirname\b/.test(inner)) {
        const nested = expandText(inner, line, opts);
        val = commandSubstToValue(nested);
      }
      if (val === null) {
        if (opts.allowUnknown) val = '';
        else fail(line, text, '无法静态求值的命令替换 $(...)');
      }
      s = s.slice(0, start) + val + s.slice(end + 1);
    }
    // 反引号：仅支持 dirname $0 与 pwd
    const btRe = /`([^`]*)`/g;
    s = s.replace(btRe, function (m, inner) {
      const val = commandSubstToValue(inner);
      if (val !== null) return val;
      if (opts.allowUnknown) return '';
      fail(line, text, '无法静态求值的反引号命令替换');
      return m;
    });

    // 变量展开
    s = s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, function (m, name) {
      return varValue(name, m, line, opts, text);
    });
    s = s.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, function (m, name) {
      return varValue(name, m, line, opts, text);
    });
    s = s.replace(/\$(\*|@|[1-9])/g, function (m, name) {
      const local = localArgsStack.length ? localArgsStack[localArgsStack.length - 1] : null;
      if (local) {
        if (name === '*' || name === '@') return local.join(' ');
        const idx = Number(name) - 1;
        if (idx >= 0 && idx < local.length) return local[idx];
      }
      return m;
    });
    if (opts.allowUnknown) {
      s = s.replace(/\$\?/g, '0');
      s = s.replace(/\$\$/g, '0');
    }
    return s;
  }

  function varValue(name, raw, line, opts, orig) {
    if (isPlaceholderVar(name)) return raw;
    if (name === '0') return scriptPath;
    if (name === '#' || name === '?') return opts.allowUnknown ? '0' : '0';
    if (name === 'ANDROID_PRODUCT_OUT') return romDir;
    const up = name.toUpperCase();
    if (Object.prototype.hasOwnProperty.call(vars, up)) {
      const v = vars[up];
      return v === null ? (opts.allowUnknown ? '' : fail(line, orig, '变量 ' + name + ' 无法静态求值')) : v;
    }
    if (opts.allowUnknown) return '';
    fail(line, orig, '变量 ' + name + ' 未定义且无法静态求值');
    return raw;
  }

  function expandPath(text, line) {
    let s = expandText(text, line);
    s = s.trim();
    if (s.length >= 2 && ((s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') ||
        (s.charAt(0) === "'" && s.charAt(s.length - 1) === "'"))) s = s.slice(1, -1);
    return s;
  }

  function normPath(p, line) {
    p = String(p == null ? '' : p).replace(/\\/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        if (c === q) { q = null; continue; }
        if (c === '\\' && q === '"' && i + 1 < s.length) { cur += s[++i]; continue; }
        cur += c;
        continue;
      }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '\\' && i + 1 < s.length) { cur += s[++i]; continue; }
      if (/\s/.test(c)) { if (cur) { out.push(cur); cur = ''; } continue; }
      cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function splitChain(s) {
    const parts = [];
    let cur = '';
    let q = null;
    let op = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { cur += c; if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < s.length) cur += s[++i]; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '&' && s[i + 1] === '&') { parts.push({ text: cur.trim(), op: op }); cur = ''; op = '&&'; i++; continue; }
      if (c === '|' && s[i + 1] === '|') { parts.push({ text: cur.trim(), op: op }); cur = ''; op = '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) parts.push({ text: cur.trim(), op: op });
    if (!parts.length) return [];
    // op 表示该段与上一段的连接符：第一段 op=null，后续段取其前连接符
    return parts;
  }

  function splitPipes(s) {
    const out = [];
    let cur = '';
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { cur += c; if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < s.length) cur += s[++i]; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function stripRedirections(s) {
    let out = '';
    let q = null;
    const str = String(s || '');
    for (let i = 0; i < str.length; i++) {
      const c = str[i];
      if (q) { out += c; if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; out += c; continue; }
      if (c === '<' || c === '>') {
        // 跳过前面的 fd 数字（如 2>）
        if (/[0-9]$/.test(out)) out = out.replace(/[0-9]$/, '');
        i++;
        if (i < str.length && (str[i] === '>' || str[i] === '&')) i++;
        while (i < str.length && /\s/.test(str[i]) === false && str[i] !== '<' && str[i] !== '>') {
          // 处理 >&2 这类
          if (str[i] === '&') { i++; while (i < str.length && /[0-9-]/.test(str[i])) i++; break; }
          i++;
        }
        continue;
      }
      out += c;
    }
    return out.trim();
  }

  /* ---------- 环境变量赋值 ---------- */

  function assignVar(raw, line) {
    let s = String(raw).trim();
    if (/^export\s+/i.test(s)) s = s.replace(/^export\s+/i, '').trim();
    if (/^local\s+/i.test(s)) s = s.replace(/^local\s+/i, '').trim();
    const m = s.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) return null;
    const name = m[1].toUpperCase();
    let val = m[2].trim();
    // 去掉两端引号后再展开
    if ((val.charAt(0) === '"' && val.charAt(val.length - 1) === '"') ||
        (val.charAt(0) === "'" && val.charAt(val.length - 1) === "'")) val = val.slice(1, -1);
    let expanded;
    try {
      expanded = expandText(val, line, { allowUnknown: true });
      if (/\$\(|`/.test(expanded)) expanded = '';
    } catch (e) {
      expanded = '';
    }
    // 若赋值使用了无法静态求值的命令替换/变量，标记为未知（null）
    if (/^(unknown)$/.test(expanded)) expanded = null;
    vars[name] = expanded;
    return name;
  }

  /* ---------- 条件求值 ---------- */

  async function evalTest(text, line) {
    let s = String(text || '').trim();
    if (/^\[\s*\[?/.test(s)) s = s.replace(/^\[\s*\[?/, '').replace(/\]\s*\]?\s*$/, '').trim();
    let neg = false;
    if (/^!\s+/.test(s)) { neg = true; s = s.replace(/^!\s+/, ''); }
    let res;
    // 文件测试：-e/-f/-d/-L/-s
    let m = s.match(/^-([efdLsxrw])\s+(.+)$/);
    if (m) {
      const op = m[1];
      const rawPath = m[2].trim();
      const p = normalizeTestPath(rawPath, line);
      let ex = false;
      if (typeof fileApi.exists === 'function') {
        try { ex = !!(await fileApi.exists(p)); } catch (e) { ex = false; }
      } else ex = true;
      if (op === 'e' || op === 'f') res = ex;
      else if (op === 'd') res = ex;
      else res = ex;
    } else if ((m = s.match(/^-z\s+(.+)$/))) {
      const v = testValue(m[1], line);
      res = v === '';
    } else if ((m = s.match(/^-n\s+(.+)$/))) {
      const v = testValue(m[1], line);
      res = v !== '';
    } else if ((m = s.match(/^(.+?)\s+(=|==|!=)\s+(.+)$/))) {
      const a = testValue(m[1], line);
      const b = testValue(m[3], line);
      res = m[2] === '!=' ? a !== b : a === b;
    } else if ((m = s.match(/^(.+?)\s+(-eq|-ne|-gt|-ge|-lt|-le)\s+(.+)$/))) {
      const a = Number(testValue(m[1], line));
      const b = Number(testValue(m[3], line));
      const op = m[2];
      if (isNaN(a) || isNaN(b)) {
        if (op === '-eq') res = false;
        else if (op === '-ne') res = false;
        else res = false;
      } else {
        res = op === '-eq' ? a === b : op === '-ne' ? a !== b : op === '-gt' ? a > b :
          op === '-ge' ? a >= b : op === '-lt' ? a < b : a <= b;
      }
    } else if (/^\S+$/.test(s)) {
      // [ "$VAR" ] 非空判断或命令名
      const v = testValue(s, line);
      res = v !== '' && v !== 'false';
    } else {
      res = true; // 未知条件（command -v / 自定义函数等）按成功路径处理
    }
    return neg ? !res : res;
  }

  function normalizeTestPath(t, line) {
    let p = expandText(t, line, { allowUnknown: true }).trim();
    if ((p.charAt(0) === '"' && p.charAt(p.length - 1) === '"') ||
        (p.charAt(0) === "'" && p.charAt(p.length - 1) === "'")) p = p.slice(1, -1);
    if (!p) return p;
    return normPath(p, line);
  }

  function testValue(t, line) {
    let p = expandText(t, line, { allowUnknown: true }).trim();
    if ((p.charAt(0) === '"' && p.charAt(p.length - 1) === '"') ||
        (p.charAt(0) === "'" && p.charAt(p.length - 1) === "'")) p = p.slice(1, -1);
    return p;
  }

  /* ---------- 命令 → Step ---------- */

  function binOf(tok) {
    return String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
  }

  function riskOf(partition) {
    const p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function isPlaceholder(t) {
    return /^(\$\*|\$@|\$[1-9]|%\*|%[1-9])$/.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash' && /(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
    }
  }

  function makeStep(tokens, line, rawCmd) {
    let toks = tokens.slice();
    const bin = binOf(toks[0]);
    let rest = toks.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (bin === 'adb') {
      if (!action) return null;
      if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
          action === 'start-server' || action === 'kill-server') return null;
      if (action === 'reboot') {
        const target = actionTokens.join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return {
        type: 'raw', command: cmd, raw: 'adb ' + cmd, adapter: 'adb', safe: false, risk: 'MEDIUM',
        placeholder: placeholders.join(' ') || undefined
      };
    }

    if (!action) {
      if (flags.indexOf('-w') >= 0) return { type: 'raw', command: '-w', raw: 'fastboot -w', safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined };
      return null;
    }

    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
      if (!slot) slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot --set-active=' + slot };
    }
    if (action === 'set-active' || action === '--set-active') {
      const slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }

    rejectUnsupported(action, flags, line, rawCmd);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all' ||
        action === 'wait-for-device' || action === 'get-state' || action === 'fetch') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawCmd, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const st = {
        type: 'flash', partition: partition, file: file, imagePath: file,
        safe: false, risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholders.length) st.placeholder = placeholders.join(' ');
      st.raw = 'fastboot' + (placeholders.length ? ' ' + placeholders.join(' ') : '') +
        (prefix ? ' ' + prefix : '') + ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawCmd, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawCmd, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      const slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return {
        type: 'raw', command: cmd, raw: 'fastboot ' + cmd, safe: true, risk: 'HIGH',
        placeholder: placeholders.join(' ') || undefined
      };
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      return {
        type: 'raw',
        command: action + (args.length ? ':' + args.join(':') : ''),
        raw: 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''),
        safe: false, risk: 'MEDIUM',
        placeholder: placeholders.join(' ') || undefined
      };
    }
    if (action === 'continue' || action === 'shutdown') {
      return { type: 'raw', command: action, raw: 'fastboot ' + action, safe: false, risk: 'LOW' };
    }
    if (action === '-w') {
      return { type: 'raw', command: '-w', raw: 'fastboot -w', safe: true, risk: 'HIGH' };
    }
    fail(line, rawCmd, '不支持的 fastboot 命令「' + action + '」');
  }

  /* ---------- 语句解析（同步 AST） ---------- */

  function parseList(start, stopFn) {
    const nodes = [];
    let i = start;
    while (i < tokens.length) {
      const raw = tokens[i].text.trim();
      const line = tokens[i].line;
      if (!raw) { i++; continue; }
      if (stopFn && stopFn(raw)) return { nodes: nodes, next: i, stop: raw, line: line };

      // 函数定义：name() { ... } / function name { ... }
      let fm = raw.match(/^(?:function\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*\)\s*\{?\s*$/);
      if (!fm) fm = raw.match(/^function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{?\s*$/);
      if (fm) {
        let j = i + 1;
        if (/\{\s*$/.test(raw) === false && raw.indexOf('{') < 0) {
          // 花括号可能在下一个 token
          if (j < tokens.length && tokens[j].text.trim() === '{') j++;
        }
        const r = parseList(j, function (t) { return /^\}/.test(t); });
        functions.set(fm[1], r.nodes);
        i = r.stop !== null ? r.next + 1 : r.next;
        continue;
      }
      if (/^function\s+/.test(raw)) fail(line, raw, '无法解析函数定义');

      if (/^if(?:\s|$)/.test(raw)) {
        const res = parseIf(i);
        nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^for(?:\s|$)/.test(raw)) {
        const res = parseFor(i);
        if (res.node) nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^case(?:\s|$)/.test(raw)) {
        const res = parseCase(i);
        nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^(while|until)\b/.test(raw)) {
        // 运行期循环（如等待设备）按成功路径跳过整个 do..done 体
        let j = i + 1, depth = 0, started = false;
        for (; j < tokens.length; j++) {
          const w = tokens[j].text.trim();
          if (/^do\b/.test(w)) { depth++; started = true; continue; }
          if (/^done\b/.test(w)) { if (started) depth--; if (started && depth <= 0) { j++; break; } continue; }
          if (!started && /^(while|until)\b/.test(w)) depth++;
        }
        i = j;
        continue;
      }
      if (/^(if|then|elif|else|fi|for|do|done|case|esac|in)\b/.test(raw) || raw === '}' || raw === '{') {
        fail(line, raw, '无法匹配的控制结构');
      }
      nodes.push({ kind: 'simple', text: raw, line: line });
      i++;
    }
    return { nodes: nodes, next: i, stop: null, line: 0 };
  }

  function parseIf(start) {
    const line = tokens[start].line;
    let cond = tokens[start].text.trim().replace(/^if\s*/, '').replace(/\bthen\s*$/, '').trim();
    let i = start + 1;
    function skipThen(idx) {
      if (idx < tokens.length && /^then\b/.test(tokens[idx].text.trim())) return idx + 1;
      return idx;
    }
    const branches = [];
    let bodyStart = skipThen(i);
    const r1 = parseList(bodyStart, function (t) { return /^(elif|else|fi)\b/.test(t); });
    branches.push({ cond: cond, nodes: r1.nodes });
    i = r1.stop !== null ? r1.next : r1.next;
    let elseNodes = null;
    while (i < tokens.length) {
      const stop = tokens[i].text.trim();
      if (/^elif\b/.test(stop)) {
        const c = stop.replace(/^elif\s*/, '').replace(/\bthen\s*$/, '').trim();
        const bs = skipThen(i + 1);
        const rr = parseList(bs, function (t) { return /^(elif|else|fi)\b/.test(t); });
        branches.push({ cond: c, nodes: rr.nodes });
        i = rr.next;
        continue;
      }
      if (/^else\b/.test(stop)) {
        let bs = i + 1;
        if (/^else\s+\S/.test(stop)) {
          // 已在 token 化阶段拆开，这里不应出现
        }
        if (bs < tokens.length && /^then\b/.test(tokens[bs].text.trim())) bs++;
        const rr = parseList(bs, function (t) { return /^fi\b/.test(t); });
        elseNodes = rr.nodes;
        i = rr.next;
        continue;
      }
      if (/^fi\b/.test(stop)) {
        i++;
        return { node: { kind: 'if', branches: branches, elseNodes: elseNodes, line: line }, next: i };
      }
      break;
    }
    // 没有 fi：按文件尾处理，报错
    fail(line, tokens[start].text, 'if 缺少 fi');
  }

  function parseFor(start) {
    const line = tokens[start].line;
    const raw = tokens[start].text.trim();
    let m = raw.match(/^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s*(.*)$/);
    if (!m) {
      if (/^for\s+\(\(/.test(raw)) fail(line, raw, '不支持的 C 风格 for 循环');
      fail(line, raw, '无法解析 for 语句');
    }
    let varName = m[1];
    let listText = m[2].trim();
    if (/;?\s*do\s*$/.test(listText)) listText = listText.replace(/;?\s*do\s*$/, '').trim();
    let i = start + 1;
    // 下一个 token 可能是 do 或 "do <body>"
    if (i < tokens.length && /^do\b/.test(tokens[i].text.trim())) {
      i++;
    }
    const r = parseList(i, function (t) { return /^done\b/.test(t); });
    i = r.stop !== null ? r.next + 1 : r.next;
    return { node: { kind: 'for', varName: varName, listText: listText, nodes: r.nodes, line: line }, next: i };
  }

  function parseCase(start) {
    const line = tokens[start].line;
    const raw = tokens[start].text.trim();
    const m = raw.match(/^case\s+(.+?)\s+in\b/);
    if (!m) fail(line, raw, '无法解析 case 语句');
    const wordRaw = m[1];
    const items = [];
    let i = start + 1;
    while (i < tokens.length) {
      let t = tokens[i].text.trim();
      if (!t) { i++; continue; }
      if (/^esac\b/.test(t)) { i++; break; }
      // 去掉可能的 ";;"
      t = t.replace(/^;;\s*/, '').replace(/;;$/, '').trim();
      if (!t) { i++; continue; }
      const pm = t.match(/^([^)]*)\)\s*(.*)$/);
      if (!pm) {
        // 可能是模式单独一行，下一行才是命令；尝试把它当作模式
        fail(line, t, '无法解析 case 分支');
      }
      const patterns = pm[1].split('|').map(function (x) { return x.trim().replace(/^["']|["']$/g, ''); });
      const inlineBody = pm[2].trim();
      i++;
      const nodes = [];
      if (inlineBody) nodes.push({ kind: 'simple', text: inlineBody, line: line });
      // 继续读取直到下一个模式或 esac；以“ )”结尾判断模式
      while (i < tokens.length) {
        let nt = tokens[i].text.trim();
        if (!nt) { i++; continue; }
        if (/^esac\b/.test(nt)) break;
        nt = nt.replace(/;;\s*$/, '').trim();
        if (nt && /^[^)]*\)/.test(nt) && /\d|^[A-Za-z_*?"'.]/.test(nt) === false) break;
        if (/^[^)]*\)\s*/.test(nt) && !/^fastboot\b/.test(nt) && !/^adb\b/.test(nt) && !/^echo\b/.test(nt) && !/^exit\b/.test(nt) && !/^if\b/.test(nt) && !/^for\b/.test(nt)) {
          // 疑似下一个模式（含 ) ）：若之前的分支没有可见命令，可能是下一个 pattern
          if (/\)\s*$/.test(nt) || /\)\s+\S/.test(nt)) break;
        }
        if (/^;;/.test(nt)) break;
        nodes.push({ kind: 'simple', text: tokens[i].text.trim(), line: tokens[i].line });
        i++;
      }
      items.push({ patterns: patterns, nodes: nodes });
    }
    return { node: { kind: 'case', wordRaw: wordRaw, items: items, line: line }, next: i };
  }

  /* ---------- 求值与执行 ---------- */

  async function expandCollection(listText, line) {
    const expanded = expandText(listText || '', line).trim();
    if (!expanded) fail(line, listText, 'for 列表为空');
    // 尝试路径通配符
    if (/\*|\?/.test(expanded)) {
      const items = [];
      const rawItems = tokenize(expanded);
      for (const rawItem of rawItems) {
        if (/\*|\?/.test(rawItem)) {
          const norm = normPath(rawItem, line);
          const slash = norm.lastIndexOf('/');
          const dir = slash >= 0 ? norm.slice(0, slash) : romDir;
          const pat = slash >= 0 ? norm.slice(slash + 1) : norm;
          let files = [];
          if (typeof fileApi.glob === 'function') {
            try { files = await fileApi.glob(pat, dir || romDir); } catch (e) { files = []; }
          }
          files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
          if (!files.length) fail(line, listText, '通配符「' + rawItem + '」没有匹配到文件');
          files.sort();
          for (const f of files) items.push(f);
        } else {
          items.push(normPath(rawItem, line));
        }
      }
      return items;
    }
    return tokenize(expanded).map(function (x) { return x; });
  }

  async function evalCondition(condRaw, line) {
    // 支持单个 [ ] 或 [[ ]] 以及 ! 取反
    let cond = expandText(condRaw, line, { allowUnknown: true }).trim();
    if (/^!\s+/.test(cond)) {
      return !(await evalTest(cond.replace(/^!\s+/, ''), line));
    }
    return await evalTest(cond, line);
  }

  async function* executeNodes(nodes) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i]);
      if (sig && sig.control) return sig;
    }
    return null;
  }

  async function* executeNode(node) {
    if (node.kind === 'if') {
      for (const br of node.branches) {
        const ok = await evalCondition(br.cond, node.line);
        if (ok) {
          const sig = yield* executeNodes(br.nodes);
          if (sig) return sig;
          return null;
        }
      }
      if (node.elseNodes) {
        const sig = yield* executeNodes(node.elseNodes);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.listText, node.line);
      for (const it of items) {
        vars[node.varName.toUpperCase()] = it;
        const sig = yield* executeNodes(node.nodes);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'case') {
      const word = expandText(node.wordRaw, node.line, { allowUnknown: true }).trim().replace(/^["']|["']$/g, '');
      if (word === '' && /^\$/.test(node.wordRaw.trim())) {
        // 未知变量：无法决定分支
        fail(node.line, node.wordRaw, 'case 的值无法静态确定');
      }
      for (const item of node.items) {
        let matched = false;
        for (const pat of item.patterns) {
          if (pat === '*') { matched = true; break; }
          const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
          if (re.test(word)) { matched = true; break; }
        }
        if (matched) {
          const sig = yield* executeNodes(item.nodes);
          if (sig) return sig;
          return null;
        }
      }
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimple(node.text, node.line);
    }
    return null;
  }

  async function* executeSimple(rawText, line) {
    let text = rawText.trim();
    if (!text) return null;
    // 跳过无副作用结构
    if (/^[{}()]$/.test(text)) return null;
    // 变量赋值（可能 & 连接多条）
    const chainParts = splitChain(text);
    if (chainParts.length > 1) {
      let lastSuccess = true;
      for (let ci = 0; ci < chainParts.length; ci++) {
        const part = chainParts[ci];
        if (!part.text) continue;
        const op = part.op;
        if (ci > 0) {
          if (op === '&&' && !lastSuccess) continue;
          if (op === '||' && lastSuccess) continue;
        }
        const r = yield* executeSegment(part.text, line);
        if (r && r.control) return r;
        lastSuccess = r ? r.success : true;
      }
      return null;
    }
    return yield* executeSegment(text, line);
  }

  async function* executeSegment(text, line) {
    let s = text.trim();
    if (!s) return { success: true };

    // 赋值
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(s)) {
      assignVar(s, line);
      return { success: true };
    }
    if (/^(export|local|declare|typeset|readonly)\b/.test(s)) {
      const parts = s.split(/\s+/);
      for (let i = 1; i < parts.length; i++) assignVar(parts[i], line);
      return { success: true };
    }

    // 独立测试命令 [ ... ]
    if (/^\[\s/.test(s) || /^\[\[/.test(s)) {
      const ok = await evalCondition(s, line);
      return { success: ok };
    }
    if (s === 'true' || s === ':') return { success: true };
    if (s === 'false') return { success: false };

    // exit / return
    let em = s.match(/^exit(?:\s+(\d+))?$/);
    if (em) return { control: 'exit', code: Number(em[1] || 0) };
    if (/^return\b/.test(s)) return { control: 'return' };

    // 函数调用（简单情况下）
    const firstWord = tokenize(s)[0] || '';
    if (functions.has(firstWord)) {
      const args = tokenize(s).slice(1).map(function (a) { return expandText(a, line, { allowUnknown: true }); });
      localArgsStack.push(args);
      const sig = yield* executeNodes(functions.get(firstWord));
      localArgsStack.pop();
      if (sig && sig.control === 'return') return { success: true };
      if (sig) return sig;
      return { success: true };
    }

    // 未定义变量作为命令 → 报错
    if (/^\$(?:\{|[A-Za-z_])/.test(s) && !/^\$\*|^\$@|^\$[1-9]/.test(s)) {
      fail(line, s, '命令由无法静态求值的变量构成');
    }

    // 管道：处理每段；刷写命令段照常解析，过滤段忽略
    const pipes = splitPipes(s);
    if (pipes.length > 1) {
      for (const seg of pipes) {
        const r = yield* executeSegment(seg, line);
        if (r && r.control) return r;
      }
      return { success: true };
    }

    // 去掉重定向
    const clean = stripRedirections(s);
    if (!clean) return { success: true };

    // 展开变量前，先解析命令名
    let expanded;
    try {
      expanded = expandText(clean, line);
    } catch (e) {
      // 允许对输出重定向类命令宽容？不，按要求报错
      throw e;
    }
    const tokens2 = tokenize(expanded);
    if (!tokens2.length) return { success: true };
    const bin = binOf(tokens2[0]);

    if (bin === 'echo' || bin === 'printf' || bin === 'cat' || bin === 'grep' || bin === 'sed' ||
        bin === 'awk' || bin === 'cut' || bin === 'head' || bin === 'tail' || bin === 'tr' ||
        bin === 'find' || bin === 'test' || bin === 'cd' || bin === 'pwd' || bin === 'mkdir' ||
        bin === 'rm' || bin === 'cp' || bin === 'mv' || bin === 'chmod' || bin === 'set' ||
        bin === 'shift' || bin === 'trap' || bin === 'umask' || bin === 'sync' || bin === 'ls' ||
        bin === 'dirname' || bin === 'basename' || bin === 'readlink' || bin === 'realpath' ||
        bin === 'getprop' || bin === 'stat' || bin === 'read' || bin === 'command' ||
        bin === 'local' || bin === 'export' || bin === 'declare' || bin === 'unset' ||
        bin === 'exit' && false || bin === 'sleep' && false) {
      return { success: true };
    }

    if (bin === 'sleep') {
      const ms = (Number(tokens2[1]) || 0) * 1000;
      if (ms > 0) {
        const last = steps.length ? steps[steps.length - 1] : null;
        if (!(last && last.type === 'reboot' && isSwitchTarget(last.target))) {
          const st = { type: 'wait', ms: ms, risk: 'LOW' };
          steps.push(st);
          yield { type: 'step', step: st };
        }
      }
      return { success: true };
    }

    if (bin === 'unzip' || bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr') {
      if (bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr') {
        fail(line, s, '宿主执行器不支持 ' + bin + ' 解压（仅支持 zip/tar/gz）');
      }
      const args = tokens2.slice(1);
      let archive = '';
      let outDir = '';
      for (let i = 0; i < args.length; i++) {
        if (args[i] === '-d' && i + 1 < args.length) { outDir = args[++i]; continue; }
        if (args[i].charAt(0) === '-') continue;
        if (!archive) archive = args[i];
      }
      if (!archive) fail(line, s, 'unzip 缺少压缩包');
      const st = {
        type: 'decompress', format: 'zip',
        inputFile: normPath(archive, line),
        outputDir: outDir ? normPath(outDir, line) : normPath(archive, line).replace(/\.[^.\/]+$/, ''),
        risk: 'MEDIUM'
      };
      steps.push(st);
      yield { type: 'step', step: st };
      return { success: true };
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = makeStep(tokens2, line, clean);
      if (!st) return { success: true };
      // 通配符镜像展开
      if (st.type === 'flash' && /\*|\?/.test(st.file || '')) {
        const norm = st.file;
        const slash = norm.lastIndexOf('/');
        const dir = slash >= 0 ? norm.slice(0, slash) : romDir;
        const pat = slash >= 0 ? norm.slice(slash + 1) : norm;
        let files = [];
        if (typeof fileApi.glob === 'function') {
          try { files = await fileApi.glob(pat, dir || romDir); } catch (e) { files = []; }
        }
        files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
        if (!files.length) fail(line, s, '通配符「' + st.file + '」没有匹配到文件');
        files.sort();
        const seen = new Set();
        for (const f of files) {
          const key = f.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          let partName = st.partition;
          if (/\*|\?/.test(partName)) {
            partName = f.substring(f.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
          }
          const st2 = Object.assign({}, st, { partition: partName, file: f, imagePath: f });
          st2.raw = 'fastboot' + (st.prefixParams ? ' ' + st.prefixParams : '') +
            ' flash ' + partName + ' ' + f + (st.params ? ' ' + st.params : '');
          steps.push(st2);
          yield { type: 'step', step: st2 };
        }
        return { success: true };
      }
      steps.push(st);
      yield { type: 'step', step: st };
      return { success: true };
    }

    // 其它命令：静态未知的命令如果是普通 shell 工具则忽略；
    // 但形似刷写工具/脚本调用却无法解析时按契约报错。
    if (/^(fastboot|adb)/i.test(bin)) fail(line, s, '无法解析的 fastboot/adb 命令');

    // 脚本/可执行调用（例如 ./flash.sh、tools/bin）若涉及刷写无法判断 → 报错
    if (/^\.\//.test(tokens2[0]) || /\.(sh|bat|cmd|exe)$/i.test(tokens2[0])) {
      fail(line, s, '不支持外部脚本/可执行调用');
    }
    // 其余 shell 命令忽略
    return { success: true };
  }

  /* ---------- 顶层执行（带函数调用支持） ---------- */

  const top = parseList(0, null);
  const topNodes = top.nodes;

  let pc = 0;
  while (pc < topNodes.length) {
    const node = topNodes[pc];
    const sig = yield* executeNode(node);
    if (sig) {
      if (sig.control === 'exit') break;
      if (sig.control === 'return') { pc++; continue; }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['sh_for_if_defined_dollar_sub_pipe_dirname'] = parse;
  })();

  /* ---- sh_if_backtick_pipe_dirname.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 SH 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const SH_KEYWORDS = new Set([
    'if', 'then', 'elif', 'else', 'fi', 'for', 'do', 'done', 'case', 'in', 'esac',
    'while', 'until', 'function', 'select', 'time', '{', '}', '!'
  ]);

  const steps = [];
  const vars = Object.create(null);
  const functions = new Map();
  const localArgsStack = [];
  let execCounter = 0;

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  /* ---------- 预处理：续行 + 去注释 + 分号/逻辑运算切分 ---------- */

  function logicalLines() {
    const raw = source.split(/\r?\n/);
    const out = [];
    let cur = '';
    let curLine = 1;
    for (let i = 0; i < raw.length; i++) {
      let t = raw[i];
      if (!cur) curLine = i + 1;
      if (/\\\s*$/.test(t) && !/\\\\\s*$/.test(t)) {
        cur += t.replace(/\\\s*$/, ' ');
        continue;
      }
      cur += t;
      // 去行内注释（引号外）
      cur = stripComment(cur);
      if (cur.trim()) out.push({ text: cur, line: curLine });
      cur = '';
    }
    if (cur.trim()) out.push({ text: cur, line: curLine });
    return out;
  }

  function stripComment(line) {
    let q = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === q) q = null;
        else if (c === '\\' && q === '"') i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '#') {
        if (i === 0 || /\s/.test(line[i - 1])) return line.slice(0, i);
      }
    }
    return line;
  }

  function splitStatements(lineText) {
    const out = [];
    let cur = '';
    let q = null;
    let depth = 0;
    const s = String(lineText || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        cur += c;
        if (c === q) q = null;
        else if (c === '\\' && q === '"' && i + 1 < s.length) { cur += s[++i]; }
        continue;
      }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '\\' && i + 1 < s.length) { cur += c + s[++i]; continue; }
      if (c === '$' && s[i + 1] === '(') { depth++; cur += '$( '; i++; continue; }
      if (c === '(' && depth > 0) { depth++; cur += c; continue; }
      if (c === ')' && depth > 0) { depth--; cur += c; continue; }
      if (c === ';' && depth === 0) {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  const rawLogical = logicalLines();
  const tokens = [];
  for (const ll of rawLogical) {
    const parts = splitStatements(ll.text);
    for (const p of parts) {
      // 展开 then/else/do 后接命令的内联写法
      const m = p.match(/^(then|else|do)\s+(.+)$/);
      if (m && !/^(then|else|do)$/.test(p)) {
        tokens.push({ text: m[1], line: ll.line });
        tokens.push({ text: m[2], line: ll.line });
      } else {
        tokens.push({ text: p, line: ll.line });
      }
    }
  }

  /* ---------- 变量展开 ---------- */

  function isPlaceholderVar(name) {
    return name === '*' || name === '@' || /^[1-9]$/.test(name);
  }

  function commandSubstToValue(inner) {
    const t = String(inner || '').trim();
    if (/^dirname\s+("?\$0"?|"\$0"|'\$0')$/.test(t)) return romDir;
    if (/^cd\s+.*dirname\s+.*&&\s*pwd\b/i.test(t)) return romDir;
    if (/^pwd$/.test(t)) return romDir;
    if (/^readlink\s+-f\s+.*\$0/.test(t)) return scriptPath;
    if (/^realpath\s+.*\$0/.test(t)) return scriptPath;
    const dm = t.match(/^dirname\s+(.+)$/);
    if (dm) {
      let pArg = tokenize(dm[1].trim())[0] || '';
      pArg = pArg.replace(/^["']|["']$/g, '');
      if (!pArg) return romDir;
      if (pArg === '$0' || pArg === scriptPath) return romDir;
      if (pArg.charAt(0) === '/') return pArg.replace(/\/[^\/]*$/, '') || '/';
      return romDir;
    }
    return null; // unknown command substitution
  }

  function expandText(text, line, opts) {
    opts = opts || {};
    let s = String(text == null ? '' : text);
    // $(dirname "$0") / $(cd "$(dirname "$0")" && pwd) 等
    let guard = 0;
    while (guard++ < 50) {
      const start = s.indexOf('$(');
      if (start < 0) break;
      let depth = 0;
      let end = -1;
      for (let i = start + 1; i < s.length; i++) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')') {
          depth--;
          if (depth === 0) { end = i; break; }
        }
      }
      if (end < 0) break;
      const innerRaw = s.slice(start + 2, end);
      // 先展开内部变量/嵌套替换，再解析命令替换
      let inner = innerRaw;
      if (/\$[A-Za-z_{*(@0-9]/.test(innerRaw) || innerRaw.indexOf('$(') >= 0) {
        inner = expandText(innerRaw, line, { allowUnknown: true });
      }
      let val = commandSubstToValue(inner);
      if (val === null) {
        const bm = inner.trim().match(/^basename\s+(.+?)(?:\s+(\.?[A-Za-z0-9_]+))?$/);
        if (bm) {
          const parts = tokenize(bm[1].trim());
          const file = parts.length ? parts[0] : '';
          const suf = parts.length > 1 ? parts[1] : (bm[2] || '');
          let base = file.replace(/\/$/, '').split('/').pop() || '';
          if (suf && base.length >= suf.length && base.slice(-suf.length) === suf) base = base.slice(0, -suf.length);
          val = base;
        }
      }
      // 嵌套 $(dirname "$0")
      if (val === null && /\$\(dirname\b/.test(inner)) {
        const nested = expandText(inner, line, opts);
        val = commandSubstToValue(nested);
      }
      if (val === null) {
        if (opts.allowUnknown) val = '';
        else fail(line, text, '无法静态求值的命令替换 $(...)');
      }
      s = s.slice(0, start) + val + s.slice(end + 1);
    }
    // 反引号：仅支持 dirname $0 与 pwd
    const btRe = /`([^`]*)`/g;
    s = s.replace(btRe, function (m, inner) {
      const val = commandSubstToValue(inner);
      if (val !== null) return val;
      if (opts.allowUnknown) return '';
      fail(line, text, '无法静态求值的反引号命令替换');
      return m;
    });

    // 变量展开
    s = s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, function (m, name) {
      return varValue(name, m, line, opts, text);
    });
    s = s.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, function (m, name) {
      return varValue(name, m, line, opts, text);
    });
    s = s.replace(/\$(\*|@|[1-9])/g, function (m, name) {
      const local = localArgsStack.length ? localArgsStack[localArgsStack.length - 1] : null;
      if (local) {
        if (name === '*' || name === '@') return local.join(' ');
        const idx = Number(name) - 1;
        if (idx >= 0 && idx < local.length) return local[idx];
      }
      return m;
    });
    if (opts.allowUnknown) {
      s = s.replace(/\$\?/g, '0');
      s = s.replace(/\$\$/g, '0');
    }
    return s;
  }

  function varValue(name, raw, line, opts, orig) {
    if (isPlaceholderVar(name)) return raw;
    if (name === '0') return scriptPath;
    if (name === '#' || name === '?') return opts.allowUnknown ? '0' : '0';
    if (name === 'ANDROID_PRODUCT_OUT') return romDir;
    const up = name.toUpperCase();
    if (Object.prototype.hasOwnProperty.call(vars, up)) {
      const v = vars[up];
      return v === null ? (opts.allowUnknown ? '' : fail(line, orig, '变量 ' + name + ' 无法静态求值')) : v;
    }
    if (opts.allowUnknown) return '';
    fail(line, orig, '变量 ' + name + ' 未定义且无法静态求值');
    return raw;
  }

  function expandPath(text, line) {
    let s = expandText(text, line);
    s = s.trim();
    if (s.length >= 2 && ((s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') ||
        (s.charAt(0) === "'" && s.charAt(s.length - 1) === "'"))) s = s.slice(1, -1);
    return s;
  }

  function normPath(p, line) {
    p = String(p == null ? '' : p).replace(/\\/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        if (c === q) { q = null; continue; }
        if (c === '\\' && q === '"' && i + 1 < s.length) { cur += s[++i]; continue; }
        cur += c;
        continue;
      }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '\\' && i + 1 < s.length) { cur += s[++i]; continue; }
      if (/\s/.test(c)) { if (cur) { out.push(cur); cur = ''; } continue; }
      cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function splitChain(s) {
    const parts = [];
    let cur = '';
    let q = null;
    let op = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { cur += c; if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < s.length) cur += s[++i]; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '&' && s[i + 1] === '&') { parts.push({ text: cur.trim(), op: op }); cur = ''; op = '&&'; i++; continue; }
      if (c === '|' && s[i + 1] === '|') { parts.push({ text: cur.trim(), op: op }); cur = ''; op = '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) parts.push({ text: cur.trim(), op: op });
    if (!parts.length) return [];
    // op 表示该段与上一段的连接符：第一段 op=null，后续段取其前连接符
    return parts;
  }

  function splitPipes(s) {
    const out = [];
    let cur = '';
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { cur += c; if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < s.length) cur += s[++i]; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function stripRedirections(s) {
    let out = '';
    let q = null;
    const str = String(s || '');
    for (let i = 0; i < str.length; i++) {
      const c = str[i];
      if (q) { out += c; if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; out += c; continue; }
      if (c === '<' || c === '>') {
        // 跳过前面的 fd 数字（如 2>）
        if (/[0-9]$/.test(out)) out = out.replace(/[0-9]$/, '');
        i++;
        if (i < str.length && (str[i] === '>' || str[i] === '&')) i++;
        while (i < str.length && /\s/.test(str[i]) === false && str[i] !== '<' && str[i] !== '>') {
          // 处理 >&2 这类
          if (str[i] === '&') { i++; while (i < str.length && /[0-9-]/.test(str[i])) i++; break; }
          i++;
        }
        continue;
      }
      out += c;
    }
    return out.trim();
  }

  /* ---------- 环境变量赋值 ---------- */

  function assignVar(raw, line) {
    let s = String(raw).trim();
    if (/^export\s+/i.test(s)) s = s.replace(/^export\s+/i, '').trim();
    if (/^local\s+/i.test(s)) s = s.replace(/^local\s+/i, '').trim();
    const m = s.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) return null;
    const name = m[1].toUpperCase();
    let val = m[2].trim();
    // 去掉两端引号后再展开
    if ((val.charAt(0) === '"' && val.charAt(val.length - 1) === '"') ||
        (val.charAt(0) === "'" && val.charAt(val.length - 1) === "'")) val = val.slice(1, -1);
    let expanded;
    try {
      expanded = expandText(val, line, { allowUnknown: true });
      if (/\$\(|`/.test(expanded)) expanded = '';
    } catch (e) {
      expanded = '';
    }
    // 若赋值使用了无法静态求值的命令替换/变量，标记为未知（null）
    if (/^(unknown)$/.test(expanded)) expanded = null;
    vars[name] = expanded;
    return name;
  }

  /* ---------- 条件求值 ---------- */

  async function evalTest(text, line) {
    let s = String(text || '').trim();
    if (/^\[\s*\[?/.test(s)) s = s.replace(/^\[\s*\[?/, '').replace(/\]\s*\]?\s*$/, '').trim();
    let neg = false;
    if (/^!\s+/.test(s)) { neg = true; s = s.replace(/^!\s+/, ''); }
    let res;
    // 文件测试：-e/-f/-d/-L/-s
    let m = s.match(/^-([efdLs])\s+(.+)$/);
    if (m) {
      const op = m[1];
      const rawPath = m[2].trim();
      const p = normalizeTestPath(rawPath, line);
      let ex = false;
      if (typeof fileApi.exists === 'function') {
        try { ex = !!(await fileApi.exists(p)); } catch (e) { ex = false; }
      } else ex = true;
      if (op === 'e' || op === 'f') res = ex;
      else if (op === 'd') res = ex;
      else res = ex;
    } else if ((m = s.match(/^-z\s+(.+)$/))) {
      const v = testValue(m[1], line);
      res = v === '';
    } else if ((m = s.match(/^-n\s+(.+)$/))) {
      const v = testValue(m[1], line);
      res = v !== '';
    } else if ((m = s.match(/^(.+?)\s+(=|==|!=)\s+(.+)$/))) {
      const a = testValue(m[1], line);
      const b = testValue(m[3], line);
      res = m[2] === '!=' ? a !== b : a === b;
    } else if ((m = s.match(/^(.+?)\s+(-eq|-ne|-gt|-ge|-lt|-le)\s+(.+)$/))) {
      const a = Number(testValue(m[1], line));
      const b = Number(testValue(m[3], line));
      const op = m[2];
      if (isNaN(a) || isNaN(b)) {
        if (op === '-eq') res = false;
        else if (op === '-ne') res = false;
        else res = false;
      } else {
        res = op === '-eq' ? a === b : op === '-ne' ? a !== b : op === '-gt' ? a > b :
          op === '-ge' ? a >= b : op === '-lt' ? a < b : a <= b;
      }
    } else if (/^\S+$/.test(s)) {
      // [ "$VAR" ] 非空判断或命令名
      const v = testValue(s, line);
      res = v !== '' && v !== 'false';
    } else {
      fail(line, text, '无法静态求值的测试条件');
    }
    return neg ? !res : res;
  }

  function normalizeTestPath(t, line) {
    let p = expandText(t, line, { allowUnknown: true }).trim();
    if ((p.charAt(0) === '"' && p.charAt(p.length - 1) === '"') ||
        (p.charAt(0) === "'" && p.charAt(p.length - 1) === "'")) p = p.slice(1, -1);
    if (!p) return p;
    return normPath(p, line);
  }

  function testValue(t, line) {
    let p = expandText(t, line, { allowUnknown: true }).trim();
    if ((p.charAt(0) === '"' && p.charAt(p.length - 1) === '"') ||
        (p.charAt(0) === "'" && p.charAt(p.length - 1) === "'")) p = p.slice(1, -1);
    return p;
  }

  /* ---------- 命令 → Step ---------- */

  function binOf(tok) {
    return String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
  }

  function riskOf(partition) {
    const p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function isPlaceholder(t) {
    return /^(\$\*|\$@|\$[1-9]|%\*|%[1-9])$/.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash' && /(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
    }
  }

  function makeStep(tokens, line, rawCmd) {
    let toks = tokens.slice();
    const bin = binOf(toks[0]);
    let rest = toks.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (bin === 'adb') {
      if (!action) return null;
      if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
          action === 'start-server' || action === 'kill-server') return null;
      if (action === 'reboot') {
        const target = actionTokens.join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return {
        type: 'raw', command: cmd, raw: 'adb ' + cmd, adapter: 'adb', safe: false, risk: 'MEDIUM',
        placeholder: placeholders.join(' ') || undefined
      };
    }

    if (!action) {
      if (flags.indexOf('-w') >= 0) return { type: 'raw', command: '-w', raw: 'fastboot -w', safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined };
      return null;
    }

    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
      if (!slot) slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot --set-active=' + slot };
    }
    if (action === 'set-active' || action === '--set-active') {
      const slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }

    rejectUnsupported(action, flags, line, rawCmd);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawCmd, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const st = {
        type: 'flash', partition: partition, file: file, imagePath: file,
        safe: false, risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholders.length) st.placeholder = placeholders.join(' ');
      st.raw = 'fastboot' + (placeholders.length ? ' ' + placeholders.join(' ') : '') +
        (prefix ? ' ' + prefix : '') + ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawCmd, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawCmd, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      const slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return {
        type: 'raw', command: cmd, raw: 'fastboot ' + cmd, safe: true, risk: 'HIGH',
        placeholder: placeholders.join(' ') || undefined
      };
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      return {
        type: 'raw',
        command: action + (args.length ? ':' + args.join(':') : ''),
        raw: 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''),
        safe: false, risk: 'MEDIUM',
        placeholder: placeholders.join(' ') || undefined
      };
    }
    if (action === 'continue' || action === 'shutdown') {
      return { type: 'raw', command: action, raw: 'fastboot ' + action, safe: false, risk: 'LOW' };
    }
    if (action === '-w') {
      return { type: 'raw', command: '-w', raw: 'fastboot -w', safe: true, risk: 'HIGH' };
    }
    fail(line, rawCmd, '不支持的 fastboot 命令「' + action + '」');
  }

  /* ---------- 语句解析（同步 AST） ---------- */

  function parseList(start, stopFn) {
    const nodes = [];
    let i = start;
    while (i < tokens.length) {
      const raw = tokens[i].text.trim();
      const line = tokens[i].line;
      if (!raw) { i++; continue; }
      if (stopFn && stopFn(raw)) return { nodes: nodes, next: i, stop: raw, line: line };

      // 函数定义：name() { ... } / function name { ... }
      let fm = raw.match(/^(?:function\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*\)\s*\{?\s*$/);
      if (!fm) fm = raw.match(/^function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{?\s*$/);
      if (fm) {
        let j = i + 1;
        if (/\{\s*$/.test(raw) === false && raw.indexOf('{') < 0) {
          // 花括号可能在下一个 token
          if (j < tokens.length && tokens[j].text.trim() === '{') j++;
        }
        const r = parseList(j, function (t) { return /^\}/.test(t); });
        functions.set(fm[1], r.nodes);
        i = r.stop !== null ? r.next + 1 : r.next;
        continue;
      }
      if (/^function\s+/.test(raw)) fail(line, raw, '无法解析函数定义');

      if (/^if(?:\s|$)/.test(raw)) {
        const res = parseIf(i);
        nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^for(?:\s|$)/.test(raw)) {
        const res = parseFor(i);
        if (res.node) nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^case(?:\s|$)/.test(raw)) {
        const res = parseCase(i);
        nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^(while|until)\b/.test(raw)) {
        fail(line, raw, '不支持的运行期循环结构');
      }
      if (/^(if|then|elif|else|fi|for|do|done|case|esac|in)\b/.test(raw) || raw === '}' || raw === '{') {
        fail(line, raw, '无法匹配的控制结构');
      }
      nodes.push({ kind: 'simple', text: raw, line: line });
      i++;
    }
    return { nodes: nodes, next: i, stop: null, line: 0 };
  }

  function parseIf(start) {
    const line = tokens[start].line;
    let cond = tokens[start].text.trim().replace(/^if\s*/, '').replace(/\bthen\s*$/, '').trim();
    let i = start + 1;
    function skipThen(idx) {
      if (idx < tokens.length && /^then\b/.test(tokens[idx].text.trim())) return idx + 1;
      return idx;
    }
    const branches = [];
    let bodyStart = skipThen(i);
    const r1 = parseList(bodyStart, function (t) { return /^(elif|else|fi)\b/.test(t); });
    branches.push({ cond: cond, nodes: r1.nodes });
    i = r1.stop !== null ? r1.next : r1.next;
    let elseNodes = null;
    while (i < tokens.length) {
      const stop = tokens[i].text.trim();
      if (/^elif\b/.test(stop)) {
        const c = stop.replace(/^elif\s*/, '').replace(/\bthen\s*$/, '').trim();
        const bs = skipThen(i + 1);
        const rr = parseList(bs, function (t) { return /^(elif|else|fi)\b/.test(t); });
        branches.push({ cond: c, nodes: rr.nodes });
        i = rr.next;
        continue;
      }
      if (/^else\b/.test(stop)) {
        let bs = i + 1;
        if (/^else\s+\S/.test(stop)) {
          // 已在 token 化阶段拆开，这里不应出现
        }
        if (bs < tokens.length && /^then\b/.test(tokens[bs].text.trim())) bs++;
        const rr = parseList(bs, function (t) { return /^fi\b/.test(t); });
        elseNodes = rr.nodes;
        i = rr.next;
        continue;
      }
      if (/^fi\b/.test(stop)) {
        i++;
        return { node: { kind: 'if', branches: branches, elseNodes: elseNodes, line: line }, next: i };
      }
      break;
    }
    // 没有 fi：按文件尾处理，报错
    fail(line, tokens[start].text, 'if 缺少 fi');
  }

  function parseFor(start) {
    const line = tokens[start].line;
    const raw = tokens[start].text.trim();
    let m = raw.match(/^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s*(.*)$/);
    if (!m) {
      if (/^for\s+\(\(/.test(raw)) fail(line, raw, '不支持的 C 风格 for 循环');
      fail(line, raw, '无法解析 for 语句');
    }
    let varName = m[1];
    let listText = m[2].trim();
    if (/;?\s*do\s*$/.test(listText)) listText = listText.replace(/;?\s*do\s*$/, '').trim();
    let i = start + 1;
    // 下一个 token 可能是 do 或 "do <body>"
    if (i < tokens.length && /^do\b/.test(tokens[i].text.trim())) {
      i++;
    }
    const r = parseList(i, function (t) { return /^done\b/.test(t); });
    i = r.stop !== null ? r.next + 1 : r.next;
    return { node: { kind: 'for', varName: varName, listText: listText, nodes: r.nodes, line: line }, next: i };
  }

  function parseCase(start) {
    const line = tokens[start].line;
    const raw = tokens[start].text.trim();
    const m = raw.match(/^case\s+(.+?)\s+in\b/);
    if (!m) fail(line, raw, '无法解析 case 语句');
    const wordRaw = m[1];
    const items = [];
    let i = start + 1;
    while (i < tokens.length) {
      let t = tokens[i].text.trim();
      if (!t) { i++; continue; }
      if (/^esac\b/.test(t)) { i++; break; }
      // 去掉可能的 ";;"
      t = t.replace(/^;;\s*/, '').replace(/;;$/, '').trim();
      if (!t) { i++; continue; }
      const pm = t.match(/^([^)]*)\)\s*(.*)$/);
      if (!pm) {
        // 可能是模式单独一行，下一行才是命令；尝试把它当作模式
        fail(line, t, '无法解析 case 分支');
      }
      const patterns = pm[1].split('|').map(function (x) { return x.trim().replace(/^["']|["']$/g, ''); });
      const inlineBody = pm[2].trim();
      i++;
      const nodes = [];
      if (inlineBody) nodes.push({ kind: 'simple', text: inlineBody, line: line });
      // 继续读取直到下一个模式或 esac；以“ )”结尾判断模式
      while (i < tokens.length) {
        let nt = tokens[i].text.trim();
        if (!nt) { i++; continue; }
        if (/^esac\b/.test(nt)) break;
        nt = nt.replace(/;;\s*$/, '').trim();
        if (nt && /^[^)]*\)/.test(nt) && /\d|^[A-Za-z_*?"'.]/.test(nt) === false) break;
        if (/^[^)]*\)\s*/.test(nt) && !/^fastboot\b/.test(nt) && !/^adb\b/.test(nt) && !/^echo\b/.test(nt) && !/^exit\b/.test(nt) && !/^if\b/.test(nt) && !/^for\b/.test(nt)) {
          // 疑似下一个模式（含 ) ）：若之前的分支没有可见命令，可能是下一个 pattern
          if (/\)\s*$/.test(nt) || /\)\s+\S/.test(nt)) break;
        }
        if (/^;;/.test(nt)) break;
        nodes.push({ kind: 'simple', text: tokens[i].text.trim(), line: tokens[i].line });
        i++;
      }
      items.push({ patterns: patterns, nodes: nodes });
    }
    return { node: { kind: 'case', wordRaw: wordRaw, items: items, line: line }, next: i };
  }

  /* ---------- 求值与执行 ---------- */

  async function expandCollection(listText, line) {
    const expanded = expandText(listText || '', line).trim();
    if (!expanded) fail(line, listText, 'for 列表为空');
    // 尝试路径通配符
    if (/\*|\?/.test(expanded)) {
      const items = [];
      const rawItems = tokenize(expanded);
      for (const rawItem of rawItems) {
        if (/\*|\?/.test(rawItem)) {
          const norm = normPath(rawItem, line);
          const slash = norm.lastIndexOf('/');
          const dir = slash >= 0 ? norm.slice(0, slash) : romDir;
          const pat = slash >= 0 ? norm.slice(slash + 1) : norm;
          let files = [];
          if (typeof fileApi.glob === 'function') {
            try { files = await fileApi.glob(pat, dir || romDir); } catch (e) { files = []; }
          }
          files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
          if (!files.length) fail(line, listText, '通配符「' + rawItem + '」没有匹配到文件');
          files.sort();
          for (const f of files) items.push(f);
        } else {
          items.push(normPath(rawItem, line));
        }
      }
      return items;
    }
    return tokenize(expanded).map(function (x) { return x; });
  }

  async function evalCondition(condRaw, line) {
    // 支持单个 [ ] 或 [[ ]] 以及 ! 取反
    let cond = expandText(condRaw, line, { allowUnknown: true }).trim();
    if (/^!\s+/.test(cond)) {
      return !(await evalTest(cond.replace(/^!\s+/, ''), line));
    }
    return await evalTest(cond, line);
  }

  async function* executeNodes(nodes) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i]);
      if (sig && sig.control) return sig;
    }
    return null;
  }

  async function* executeNode(node) {
    if (node.kind === 'if') {
      for (const br of node.branches) {
        const ok = await evalCondition(br.cond, node.line);
        if (ok) {
          const sig = yield* executeNodes(br.nodes);
          if (sig) return sig;
          return null;
        }
      }
      if (node.elseNodes) {
        const sig = yield* executeNodes(node.elseNodes);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.listText, node.line);
      for (const it of items) {
        vars[node.varName.toUpperCase()] = it;
        const sig = yield* executeNodes(node.nodes);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'case') {
      const word = expandText(node.wordRaw, node.line, { allowUnknown: true }).trim().replace(/^["']|["']$/g, '');
      if (word === '' && /^\$/.test(node.wordRaw.trim())) {
        // 未知变量：无法决定分支
        fail(node.line, node.wordRaw, 'case 的值无法静态确定');
      }
      for (const item of node.items) {
        let matched = false;
        for (const pat of item.patterns) {
          if (pat === '*') { matched = true; break; }
          const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
          if (re.test(word)) { matched = true; break; }
        }
        if (matched) {
          const sig = yield* executeNodes(item.nodes);
          if (sig) return sig;
          return null;
        }
      }
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimple(node.text, node.line);
    }
    return null;
  }

  async function* executeSimple(rawText, line) {
    let text = rawText.trim();
    if (!text) return null;
    // 跳过无副作用结构
    if (/^[{}()]$/.test(text)) return null;
    // 变量赋值（可能 & 连接多条）
    const chainParts = splitChain(text);
    if (chainParts.length > 1) {
      let lastSuccess = true;
      for (let ci = 0; ci < chainParts.length; ci++) {
        const part = chainParts[ci];
        if (!part.text) continue;
        const op = part.op;
        if (ci > 0) {
          if (op === '&&' && !lastSuccess) continue;
          if (op === '||' && lastSuccess) continue;
        }
        const r = yield* executeSegment(part.text, line);
        if (r && r.control) return r;
        lastSuccess = r ? r.success : true;
      }
      return null;
    }
    return yield* executeSegment(text, line);
  }

  async function* executeSegment(text, line) {
    let s = text.trim();
    if (!s) return { success: true };

    // 赋值
    if (/^(?:export\s+|local\s+)?[A-Za-z_][A-Za-z0-9_]*=/.test(s)) {
      assignVar(s, line);
      return { success: true };
    }
    if (/^(export|local|declare|typeset|readonly)\b/.test(s)) {
      const parts = s.split(/\s+/);
      for (let i = 1; i < parts.length; i++) assignVar(parts[i], line);
      return { success: true };
    }

    // 独立测试命令 [ ... ]
    if (/^\[\s/.test(s) || /^\[\[/.test(s)) {
      const ok = await evalCondition(s, line);
      return { success: ok };
    }
    if (s === 'true' || s === ':') return { success: true };
    if (s === 'false') return { success: false };

    // exit / return
    let em = s.match(/^exit(?:\s+(\d+))?$/);
    if (em) return { control: 'exit', code: Number(em[1] || 0) };
    if (/^return\b/.test(s)) return { control: 'return' };

    // 函数调用（简单情况下）
    const firstWord = tokenize(s)[0] || '';
    if (functions.has(firstWord)) {
      const args = tokenize(s).slice(1);
      localArgsStack.push(args);
      const sig = yield* executeNodes(functions.get(firstWord));
      localArgsStack.pop();
      if (sig && sig.control === 'return') return { success: true };
      if (sig) return sig;
      return { success: true };
    }

    // 未定义变量作为命令 → 报错
    if (/^\$(?:\{|[A-Za-z_])/.test(s) && !/^\$\*|^\$@|^\$[1-9]/.test(s)) {
      fail(line, s, '命令由无法静态求值的变量构成');
    }

    // 管道：处理每段；刷写命令段照常解析，过滤段忽略
    const pipes = splitPipes(s);
    if (pipes.length > 1) {
      for (const seg of pipes) {
        const r = yield* executeSegment(seg, line);
        if (r && r.control) return r;
      }
      return { success: true };
    }

    // 去掉重定向
    const clean = stripRedirections(s);
    if (!clean) return { success: true };

    // 展开变量前，先解析命令名
    let expanded;
    try {
      expanded = expandText(clean, line);
    } catch (e) {
      // 允许对输出重定向类命令宽容？不，按要求报错
      throw e;
    }
    const tokens2 = tokenize(expanded);
    if (!tokens2.length) return { success: true };
    const bin = binOf(tokens2[0]);

    if (bin === 'echo' || bin === 'printf' || bin === 'cat' || bin === 'grep' || bin === 'sed' ||
        bin === 'awk' || bin === 'cut' || bin === 'head' || bin === 'tail' || bin === 'tr' ||
        bin === 'find' || bin === 'test' || bin === 'cd' || bin === 'pwd' || bin === 'mkdir' ||
        bin === 'rm' || bin === 'cp' || bin === 'mv' || bin === 'chmod' || bin === 'set' ||
        bin === 'shift' || bin === 'trap' || bin === 'umask' || bin === 'sync' || bin === 'ls' ||
        bin === 'dirname' || bin === 'basename' || bin === 'readlink' || bin === 'realpath' ||
        bin === 'getprop' || bin === 'stat' || bin === 'sleep' && false) {
      return { success: true };
    }

    if (bin === 'sleep') {
      const ms = (Number(tokens2[1]) || 0) * 1000;
      if (ms > 0) {
        const last = steps.length ? steps[steps.length - 1] : null;
        if (!(last && last.type === 'reboot' && isSwitchTarget(last.target))) {
          const st = { type: 'wait', ms: ms, risk: 'LOW' };
          steps.push(st);
          yield { type: 'step', step: st };
        }
      }
      return { success: true };
    }

    if (bin === 'unzip' || bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr') {
      if (bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr') {
        fail(line, s, '宿主执行器不支持 ' + bin + ' 解压（仅支持 zip/tar/gz）');
      }
      const args = tokens2.slice(1);
      let archive = '';
      let outDir = '';
      for (let i = 0; i < args.length; i++) {
        if (args[i] === '-d' && i + 1 < args.length) { outDir = args[++i]; continue; }
        if (args[i].charAt(0) === '-') continue;
        if (!archive) archive = args[i];
      }
      if (!archive) fail(line, s, 'unzip 缺少压缩包');
      const st = {
        type: 'decompress', format: 'zip',
        inputFile: normPath(archive, line),
        outputDir: outDir ? normPath(outDir, line) : normPath(archive, line).replace(/\.[^.\/]+$/, ''),
        risk: 'MEDIUM'
      };
      steps.push(st);
      yield { type: 'step', step: st };
      return { success: true };
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = makeStep(tokens2, line, clean);
      if (!st) return { success: true };
      // 通配符镜像展开
      if (st.type === 'flash' && /\*|\?/.test(st.file || '')) {
        const norm = st.file;
        const slash = norm.lastIndexOf('/');
        const dir = slash >= 0 ? norm.slice(0, slash) : romDir;
        const pat = slash >= 0 ? norm.slice(slash + 1) : norm;
        let files = [];
        if (typeof fileApi.glob === 'function') {
          try { files = await fileApi.glob(pat, dir || romDir); } catch (e) { files = []; }
        }
        files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
        if (!files.length) fail(line, s, '通配符「' + st.file + '」没有匹配到文件');
        files.sort();
        const seen = new Set();
        for (const f of files) {
          const key = f.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          let partName = st.partition;
          if (/\*|\?/.test(partName)) {
            partName = f.substring(f.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
          }
          const st2 = Object.assign({}, st, { partition: partName, file: f, imagePath: f });
          st2.raw = 'fastboot' + (st.prefixParams ? ' ' + st.prefixParams : '') +
            ' flash ' + partName + ' ' + f + (st.params ? ' ' + st.params : '');
          steps.push(st2);
          yield { type: 'step', step: st2 };
        }
        return { success: true };
      }
      steps.push(st);
      yield { type: 'step', step: st };
      return { success: true };
    }

    // 其它命令：静态未知的命令如果是普通 shell 工具则忽略；
    // 但形似刷写工具/脚本调用却无法解析时按契约报错。
    if (/^(fastboot|adb)/i.test(bin)) fail(line, s, '无法解析的 fastboot/adb 命令');

    // 脚本/可执行调用（例如 ./flash.sh、tools/bin）若涉及刷写无法判断 → 报错
    if (/^\.\//.test(tokens2[0]) || /\.(sh|bat|cmd|exe)$/i.test(tokens2[0])) {
      fail(line, s, '不支持外部脚本/可执行调用');
    }
    // 其余 shell 命令忽略
    return { success: true };
  }

  /* ---------- 顶层执行（带函数调用支持） ---------- */

  const top = parseList(0, null);
  const topNodes = top.nodes;

  let pc = 0;
  while (pc < topNodes.length) {
    const node = topNodes[pc];
    const sig = yield* executeNode(node);
    if (sig) {
      if (sig.control === 'exit') break;
      if (sig.control === 'return') { pc++; continue; }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['sh_if_backtick_pipe_dirname'] = parse;
  })();

  /* ---- sh_if_defined_dollar_sub_pipe_dirname.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 SH 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const SH_KEYWORDS = new Set([
    'if', 'then', 'elif', 'else', 'fi', 'for', 'do', 'done', 'case', 'in', 'esac',
    'while', 'until', 'function', 'select', 'time', '{', '}', '!'
  ]);

  const steps = [];
  const vars = Object.create(null);
  const functions = new Map();
  const localArgsStack = [];
  let execCounter = 0;

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  /* ---------- 预处理：续行 + 去注释 + 分号/逻辑运算切分 ---------- */

  function logicalLines() {
    const raw = source.split(/\r?\n/);
    const out = [];
    let cur = '';
    let curLine = 1;
    for (let i = 0; i < raw.length; i++) {
      let t = raw[i];
      if (!cur) curLine = i + 1;
      if (/\\\s*$/.test(t) && !/\\\\\s*$/.test(t)) {
        cur += t.replace(/\\\s*$/, ' ');
        continue;
      }
      cur += t;
      // 去行内注释（引号外）
      cur = stripComment(cur);
      if (cur.trim()) out.push({ text: cur, line: curLine });
      cur = '';
    }
    if (cur.trim()) out.push({ text: cur, line: curLine });
    return out;
  }

  function stripComment(line) {
    let q = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === q) q = null;
        else if (c === '\\' && q === '"') i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '#') {
        if (i === 0 || /\s/.test(line[i - 1])) return line.slice(0, i);
      }
    }
    return line;
  }

  function splitStatements(lineText) {
    const out = [];
    let cur = '';
    let q = null;
    let depth = 0;
    const s = String(lineText || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        cur += c;
        if (c === q) q = null;
        else if (c === '\\' && q === '"' && i + 1 < s.length) { cur += s[++i]; }
        continue;
      }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '\\' && i + 1 < s.length) { cur += c + s[++i]; continue; }
      if (c === '$' && s[i + 1] === '(') { depth++; cur += '$( '; i++; continue; }
      if (c === '(' && depth > 0) { depth++; cur += c; continue; }
      if (c === ')' && depth > 0) { depth--; cur += c; continue; }
      if (c === ';' && depth === 0) {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  const rawLogical = logicalLines();
  const tokens = [];
  for (const ll of rawLogical) {
    const parts = splitStatements(ll.text);
    for (const p of parts) {
      // 展开 then/else/do 后接命令的内联写法
      const m = p.match(/^(then|else|do)\s+(.+)$/);
      if (m && !/^(then|else|do)$/.test(p)) {
        tokens.push({ text: m[1], line: ll.line });
        tokens.push({ text: m[2], line: ll.line });
      } else {
        tokens.push({ text: p, line: ll.line });
      }
    }
  }

  /* ---------- 变量展开 ---------- */

  function isPlaceholderVar(name) {
    return name === '*' || name === '@' || /^[1-9]$/.test(name);
  }

  function commandSubstToValue(inner) {
    const t = String(inner || '').trim();
    if (/^dirname\s+("?\$0"?|"\$0"|'\$0')$/.test(t)) return romDir;
    if (/^cd\s+.*dirname\s+.*&&\s*pwd\b/i.test(t)) return romDir;
    if (/^pwd$/.test(t)) return romDir;
    if (/^readlink\s+-f\s+.*\$0/.test(t)) return scriptPath;
    if (/^realpath\s+.*\$0/.test(t)) return scriptPath;
    const dm = t.match(/^dirname\s+(.+)$/);
    if (dm) {
      let pArg = tokenize(dm[1].trim())[0] || '';
      pArg = pArg.replace(/^["']|["']$/g, '');
      if (!pArg) return romDir;
      if (pArg === '$0' || pArg === scriptPath) return romDir;
      if (pArg.charAt(0) === '/') return pArg.replace(/\/[^\/]*$/, '') || '/';
      return romDir;
    }
    return null; // unknown command substitution
  }

  function expandText(text, line, opts) {
    opts = opts || {};
    let s = String(text == null ? '' : text);
    // $(dirname "$0") / $(cd "$(dirname "$0")" && pwd) 等
    let guard = 0;
    while (guard++ < 50) {
      const start = s.indexOf('$(');
      if (start < 0) break;
      let depth = 0;
      let end = -1;
      for (let i = start + 1; i < s.length; i++) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')') {
          depth--;
          if (depth === 0) { end = i; break; }
        }
      }
      if (end < 0) break;
      const innerRaw = s.slice(start + 2, end);
      // 先展开内部变量/嵌套替换，再解析命令替换
      let inner = innerRaw;
      if (/\$[A-Za-z_{*(@0-9]/.test(innerRaw) || innerRaw.indexOf('$(') >= 0) {
        inner = expandText(innerRaw, line, { allowUnknown: true });
      }
      let val = commandSubstToValue(inner);
      if (val === null) {
        const bm = inner.trim().match(/^basename\s+(.+?)(?:\s+(\.?[A-Za-z0-9_]+))?$/);
        if (bm) {
          const parts = tokenize(bm[1].trim());
          const file = parts.length ? parts[0] : '';
          const suf = parts.length > 1 ? parts[1] : (bm[2] || '');
          let base = file.replace(/\/$/, '').split('/').pop() || '';
          if (suf && base.length >= suf.length && base.slice(-suf.length) === suf) base = base.slice(0, -suf.length);
          val = base;
        }
      }
      // 嵌套 $(dirname "$0")
      if (val === null && /\$\(dirname\b/.test(inner)) {
        const nested = expandText(inner, line, opts);
        val = commandSubstToValue(nested);
      }
      if (val === null) {
        if (opts.allowUnknown) val = '';
        else fail(line, text, '无法静态求值的命令替换 $(...)');
      }
      s = s.slice(0, start) + val + s.slice(end + 1);
    }
    // 反引号：仅支持 dirname $0 与 pwd
    const btRe = /`([^`]*)`/g;
    s = s.replace(btRe, function (m, inner) {
      const val = commandSubstToValue(inner);
      if (val !== null) return val;
      if (opts.allowUnknown) return '';
      fail(line, text, '无法静态求值的反引号命令替换');
      return m;
    });

    // 变量展开
    s = s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, function (m, name) {
      return varValue(name, m, line, opts, text);
    });
    s = s.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, function (m, name) {
      return varValue(name, m, line, opts, text);
    });
    s = s.replace(/\$(\*|@|[1-9])/g, function (m, name) {
      const local = localArgsStack.length ? localArgsStack[localArgsStack.length - 1] : null;
      if (local) {
        if (name === '*' || name === '@') return local.join(' ');
        const idx = Number(name) - 1;
        if (idx >= 0 && idx < local.length) return local[idx];
      }
      return m;
    });
    if (opts.allowUnknown) {
      s = s.replace(/\$\?/g, '0');
      s = s.replace(/\$\$/g, '0');
    }
    return s;
  }

  function varValue(name, raw, line, opts, orig) {
    if (isPlaceholderVar(name)) return raw;
    if (name === '0') return scriptPath;
    if (name === '#' || name === '?') return opts.allowUnknown ? '0' : '0';
    if (name === 'ANDROID_PRODUCT_OUT') return romDir;
    const up = name.toUpperCase();
    if (Object.prototype.hasOwnProperty.call(vars, up)) {
      const v = vars[up];
      return v === null ? (opts.allowUnknown ? '' : fail(line, orig, '变量 ' + name + ' 无法静态求值')) : v;
    }
    if (opts.allowUnknown) return '';
    fail(line, orig, '变量 ' + name + ' 未定义且无法静态求值');
    return raw;
  }

  function expandPath(text, line) {
    let s = expandText(text, line);
    s = s.trim();
    if (s.length >= 2 && ((s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') ||
        (s.charAt(0) === "'" && s.charAt(s.length - 1) === "'"))) s = s.slice(1, -1);
    return s;
  }

  function normPath(p, line) {
    p = String(p == null ? '' : p).replace(/\\/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        if (c === q) { q = null; continue; }
        if (c === '\\' && q === '"' && i + 1 < s.length) { cur += s[++i]; continue; }
        cur += c;
        continue;
      }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '\\' && i + 1 < s.length) { cur += s[++i]; continue; }
      if (/\s/.test(c)) { if (cur) { out.push(cur); cur = ''; } continue; }
      cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function splitChain(s) {
    const parts = [];
    let cur = '';
    let q = null;
    let op = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { cur += c; if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < s.length) cur += s[++i]; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '&' && s[i + 1] === '&') { parts.push({ text: cur.trim(), op: op }); cur = ''; op = '&&'; i++; continue; }
      if (c === '|' && s[i + 1] === '|') { parts.push({ text: cur.trim(), op: op }); cur = ''; op = '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) parts.push({ text: cur.trim(), op: op });
    if (!parts.length) return [];
    // op 表示该段与上一段的连接符：第一段 op=null，后续段取其前连接符
    return parts;
  }

  function splitPipes(s) {
    const out = [];
    let cur = '';
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { cur += c; if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < s.length) cur += s[++i]; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function stripRedirections(s) {
    let out = '';
    let q = null;
    const str = String(s || '');
    for (let i = 0; i < str.length; i++) {
      const c = str[i];
      if (q) { out += c; if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; out += c; continue; }
      if (c === '<' || c === '>') {
        // 跳过前面的 fd 数字（如 2>）
        if (/[0-9]$/.test(out)) out = out.replace(/[0-9]$/, '');
        i++;
        if (i < str.length && (str[i] === '>' || str[i] === '&')) i++;
        while (i < str.length && /\s/.test(str[i]) === false && str[i] !== '<' && str[i] !== '>') {
          // 处理 >&2 这类
          if (str[i] === '&') { i++; while (i < str.length && /[0-9-]/.test(str[i])) i++; break; }
          i++;
        }
        continue;
      }
      out += c;
    }
    return out.trim();
  }

  /* ---------- 环境变量赋值 ---------- */

  function assignVar(raw, line) {
    let s = String(raw).trim();
    if (/^export\s+/i.test(s)) s = s.replace(/^export\s+/i, '').trim();
    if (/^local\s+/i.test(s)) s = s.replace(/^local\s+/i, '').trim();
    const m = s.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) return null;
    const name = m[1].toUpperCase();
    let val = m[2].trim();
    // 去掉两端引号后再展开
    if ((val.charAt(0) === '"' && val.charAt(val.length - 1) === '"') ||
        (val.charAt(0) === "'" && val.charAt(val.length - 1) === "'")) val = val.slice(1, -1);
    let expanded;
    try {
      expanded = expandText(val, line, { allowUnknown: true });
      if (/\$\(|`/.test(expanded)) expanded = '';
    } catch (e) {
      expanded = '';
    }
    // 若赋值使用了无法静态求值的命令替换/变量，标记为未知（null）
    if (/^(unknown)$/.test(expanded)) expanded = null;
    vars[name] = expanded;
    return name;
  }

  /* ---------- 条件求值 ---------- */

  async function evalTest(text, line) {
    let s = String(text || '').trim();
    if (/^\[\s*\[?/.test(s)) s = s.replace(/^\[\s*\[?/, '').replace(/\]\s*\]?\s*$/, '').trim();
    let neg = false;
    if (/^!\s+/.test(s)) { neg = true; s = s.replace(/^!\s+/, ''); }
    let res;
    // 文件测试：-e/-f/-d/-L/-s
    let m = s.match(/^-([efdLs])\s+(.+)$/);
    if (m) {
      const op = m[1];
      const rawPath = m[2].trim();
      const p = normalizeTestPath(rawPath, line);
      let ex = false;
      if (typeof fileApi.exists === 'function') {
        try { ex = !!(await fileApi.exists(p)); } catch (e) { ex = false; }
      } else ex = true;
      if (op === 'e' || op === 'f') res = ex;
      else if (op === 'd') res = ex;
      else res = ex;
    } else if ((m = s.match(/^-z\s+(.+)$/))) {
      const v = testValue(m[1], line);
      res = v === '';
    } else if ((m = s.match(/^-n\s+(.+)$/))) {
      const v = testValue(m[1], line);
      res = v !== '';
    } else if ((m = s.match(/^(.+?)\s+(=|==|!=)\s+(.+)$/))) {
      const a = testValue(m[1], line);
      const b = testValue(m[3], line);
      res = m[2] === '!=' ? a !== b : a === b;
    } else if ((m = s.match(/^(.+?)\s+(-eq|-ne|-gt|-ge|-lt|-le)\s+(.+)$/))) {
      const a = Number(testValue(m[1], line));
      const b = Number(testValue(m[3], line));
      const op = m[2];
      if (isNaN(a) || isNaN(b)) {
        if (op === '-eq') res = false;
        else if (op === '-ne') res = false;
        else res = false;
      } else {
        res = op === '-eq' ? a === b : op === '-ne' ? a !== b : op === '-gt' ? a > b :
          op === '-ge' ? a >= b : op === '-lt' ? a < b : a <= b;
      }
    } else if (/^\S+$/.test(s)) {
      // [ "$VAR" ] 非空判断或命令名
      const v = testValue(s, line);
      res = v !== '' && v !== 'false';
    } else {
      fail(line, text, '无法静态求值的测试条件');
    }
    return neg ? !res : res;
  }

  function normalizeTestPath(t, line) {
    let p = expandText(t, line, { allowUnknown: true }).trim();
    if ((p.charAt(0) === '"' && p.charAt(p.length - 1) === '"') ||
        (p.charAt(0) === "'" && p.charAt(p.length - 1) === "'")) p = p.slice(1, -1);
    if (!p) return p;
    return normPath(p, line);
  }

  function testValue(t, line) {
    let p = expandText(t, line, { allowUnknown: true }).trim();
    if ((p.charAt(0) === '"' && p.charAt(p.length - 1) === '"') ||
        (p.charAt(0) === "'" && p.charAt(p.length - 1) === "'")) p = p.slice(1, -1);
    return p;
  }

  /* ---------- 命令 → Step ---------- */

  function binOf(tok) {
    return String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
  }

  function riskOf(partition) {
    const p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function isPlaceholder(t) {
    return /^(\$\*|\$@|\$[1-9]|%\*|%[1-9])$/.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash' && /(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
    }
  }

  function makeStep(tokens, line, rawCmd) {
    let toks = tokens.slice();
    const bin = binOf(toks[0]);
    let rest = toks.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (bin === 'adb') {
      if (!action) return null;
      if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
          action === 'start-server' || action === 'kill-server') return null;
      if (action === 'reboot') {
        const target = actionTokens.join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return {
        type: 'raw', command: cmd, raw: 'adb ' + cmd, adapter: 'adb', safe: false, risk: 'MEDIUM',
        placeholder: placeholders.join(' ') || undefined
      };
    }

    if (!action) {
      if (flags.indexOf('-w') >= 0) return { type: 'raw', command: '-w', raw: 'fastboot -w', safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined };
      return null;
    }

    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
      if (!slot) slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot --set-active=' + slot };
    }
    if (action === 'set-active' || action === '--set-active') {
      const slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }

    rejectUnsupported(action, flags, line, rawCmd);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawCmd, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const st = {
        type: 'flash', partition: partition, file: file, imagePath: file,
        safe: false, risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholders.length) st.placeholder = placeholders.join(' ');
      st.raw = 'fastboot' + (placeholders.length ? ' ' + placeholders.join(' ') : '') +
        (prefix ? ' ' + prefix : '') + ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawCmd, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawCmd, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      const slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return {
        type: 'raw', command: cmd, raw: 'fastboot ' + cmd, safe: true, risk: 'HIGH',
        placeholder: placeholders.join(' ') || undefined
      };
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      return {
        type: 'raw',
        command: action + (args.length ? ':' + args.join(':') : ''),
        raw: 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''),
        safe: false, risk: 'MEDIUM',
        placeholder: placeholders.join(' ') || undefined
      };
    }
    if (action === 'continue' || action === 'shutdown') {
      return { type: 'raw', command: action, raw: 'fastboot ' + action, safe: false, risk: 'LOW' };
    }
    if (action === '-w') {
      return { type: 'raw', command: '-w', raw: 'fastboot -w', safe: true, risk: 'HIGH' };
    }
    fail(line, rawCmd, '不支持的 fastboot 命令「' + action + '」');
  }

  /* ---------- 语句解析（同步 AST） ---------- */

  function parseList(start, stopFn) {
    const nodes = [];
    let i = start;
    while (i < tokens.length) {
      const raw = tokens[i].text.trim();
      const line = tokens[i].line;
      if (!raw) { i++; continue; }
      if (stopFn && stopFn(raw)) return { nodes: nodes, next: i, stop: raw, line: line };

      // 函数定义：name() { ... } / function name { ... }
      let fm = raw.match(/^(?:function\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*\)\s*\{?\s*$/);
      if (!fm) fm = raw.match(/^function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{?\s*$/);
      if (fm) {
        let j = i + 1;
        if (/\{\s*$/.test(raw) === false && raw.indexOf('{') < 0) {
          // 花括号可能在下一个 token
          if (j < tokens.length && tokens[j].text.trim() === '{') j++;
        }
        const r = parseList(j, function (t) { return /^\}/.test(t); });
        functions.set(fm[1], r.nodes);
        i = r.stop !== null ? r.next + 1 : r.next;
        continue;
      }
      if (/^function\s+/.test(raw)) fail(line, raw, '无法解析函数定义');

      if (/^if(?:\s|$)/.test(raw)) {
        const res = parseIf(i);
        nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^for(?:\s|$)/.test(raw)) {
        const res = parseFor(i);
        if (res.node) nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^case(?:\s|$)/.test(raw)) {
        const res = parseCase(i);
        nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^(while|until)\b/.test(raw)) {
        fail(line, raw, '不支持的运行期循环结构');
      }
      if (/^(if|then|elif|else|fi|for|do|done|case|esac|in)\b/.test(raw) || raw === '}' || raw === '{') {
        fail(line, raw, '无法匹配的控制结构');
      }
      nodes.push({ kind: 'simple', text: raw, line: line });
      i++;
    }
    return { nodes: nodes, next: i, stop: null, line: 0 };
  }

  function parseIf(start) {
    const line = tokens[start].line;
    let cond = tokens[start].text.trim().replace(/^if\s*/, '').replace(/\bthen\s*$/, '').trim();
    let i = start + 1;
    function skipThen(idx) {
      if (idx < tokens.length && /^then\b/.test(tokens[idx].text.trim())) return idx + 1;
      return idx;
    }
    const branches = [];
    let bodyStart = skipThen(i);
    const r1 = parseList(bodyStart, function (t) { return /^(elif|else|fi)\b/.test(t); });
    branches.push({ cond: cond, nodes: r1.nodes });
    i = r1.stop !== null ? r1.next : r1.next;
    let elseNodes = null;
    while (i < tokens.length) {
      const stop = tokens[i].text.trim();
      if (/^elif\b/.test(stop)) {
        const c = stop.replace(/^elif\s*/, '').replace(/\bthen\s*$/, '').trim();
        const bs = skipThen(i + 1);
        const rr = parseList(bs, function (t) { return /^(elif|else|fi)\b/.test(t); });
        branches.push({ cond: c, nodes: rr.nodes });
        i = rr.next;
        continue;
      }
      if (/^else\b/.test(stop)) {
        let bs = i + 1;
        if (/^else\s+\S/.test(stop)) {
          // 已在 token 化阶段拆开，这里不应出现
        }
        if (bs < tokens.length && /^then\b/.test(tokens[bs].text.trim())) bs++;
        const rr = parseList(bs, function (t) { return /^fi\b/.test(t); });
        elseNodes = rr.nodes;
        i = rr.next;
        continue;
      }
      if (/^fi\b/.test(stop)) {
        i++;
        return { node: { kind: 'if', branches: branches, elseNodes: elseNodes, line: line }, next: i };
      }
      break;
    }
    // 没有 fi：按文件尾处理，报错
    fail(line, tokens[start].text, 'if 缺少 fi');
  }

  function parseFor(start) {
    const line = tokens[start].line;
    const raw = tokens[start].text.trim();
    let m = raw.match(/^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s*(.*)$/);
    if (!m) {
      if (/^for\s+\(\(/.test(raw)) fail(line, raw, '不支持的 C 风格 for 循环');
      fail(line, raw, '无法解析 for 语句');
    }
    let varName = m[1];
    let listText = m[2].trim();
    if (/;?\s*do\s*$/.test(listText)) listText = listText.replace(/;?\s*do\s*$/, '').trim();
    let i = start + 1;
    // 下一个 token 可能是 do 或 "do <body>"
    if (i < tokens.length && /^do\b/.test(tokens[i].text.trim())) {
      i++;
    }
    const r = parseList(i, function (t) { return /^done\b/.test(t); });
    i = r.stop !== null ? r.next + 1 : r.next;
    return { node: { kind: 'for', varName: varName, listText: listText, nodes: r.nodes, line: line }, next: i };
  }

  function parseCase(start) {
    const line = tokens[start].line;
    const raw = tokens[start].text.trim();
    const m = raw.match(/^case\s+(.+?)\s+in\b/);
    if (!m) fail(line, raw, '无法解析 case 语句');
    const wordRaw = m[1];
    const items = [];
    let i = start + 1;
    while (i < tokens.length) {
      let t = tokens[i].text.trim();
      if (!t) { i++; continue; }
      if (/^esac\b/.test(t)) { i++; break; }
      // 去掉可能的 ";;"
      t = t.replace(/^;;\s*/, '').replace(/;;$/, '').trim();
      if (!t) { i++; continue; }
      const pm = t.match(/^([^)]*)\)\s*(.*)$/);
      if (!pm) {
        // 可能是模式单独一行，下一行才是命令；尝试把它当作模式
        fail(line, t, '无法解析 case 分支');
      }
      const patterns = pm[1].split('|').map(function (x) { return x.trim().replace(/^["']|["']$/g, ''); });
      const inlineBody = pm[2].trim();
      i++;
      const nodes = [];
      if (inlineBody) nodes.push({ kind: 'simple', text: inlineBody, line: line });
      // 继续读取直到下一个模式或 esac；以“ )”结尾判断模式
      while (i < tokens.length) {
        let nt = tokens[i].text.trim();
        if (!nt) { i++; continue; }
        if (/^esac\b/.test(nt)) break;
        nt = nt.replace(/;;\s*$/, '').trim();
        if (nt && /^[^)]*\)/.test(nt) && /\d|^[A-Za-z_*?"'.]/.test(nt) === false) break;
        if (/^[^)]*\)\s*/.test(nt) && !/^fastboot\b/.test(nt) && !/^adb\b/.test(nt) && !/^echo\b/.test(nt) && !/^exit\b/.test(nt) && !/^if\b/.test(nt) && !/^for\b/.test(nt)) {
          // 疑似下一个模式（含 ) ）：若之前的分支没有可见命令，可能是下一个 pattern
          if (/\)\s*$/.test(nt) || /\)\s+\S/.test(nt)) break;
        }
        if (/^;;/.test(nt)) break;
        nodes.push({ kind: 'simple', text: tokens[i].text.trim(), line: tokens[i].line });
        i++;
      }
      items.push({ patterns: patterns, nodes: nodes });
    }
    return { node: { kind: 'case', wordRaw: wordRaw, items: items, line: line }, next: i };
  }

  /* ---------- 求值与执行 ---------- */

  async function expandCollection(listText, line) {
    const expanded = expandText(listText || '', line).trim();
    if (!expanded) fail(line, listText, 'for 列表为空');
    // 尝试路径通配符
    if (/\*|\?/.test(expanded)) {
      const items = [];
      const rawItems = tokenize(expanded);
      for (const rawItem of rawItems) {
        if (/\*|\?/.test(rawItem)) {
          const norm = normPath(rawItem, line);
          const slash = norm.lastIndexOf('/');
          const dir = slash >= 0 ? norm.slice(0, slash) : romDir;
          const pat = slash >= 0 ? norm.slice(slash + 1) : norm;
          let files = [];
          if (typeof fileApi.glob === 'function') {
            try { files = await fileApi.glob(pat, dir || romDir); } catch (e) { files = []; }
          }
          files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
          if (!files.length) fail(line, listText, '通配符「' + rawItem + '」没有匹配到文件');
          files.sort();
          for (const f of files) items.push(f);
        } else {
          items.push(normPath(rawItem, line));
        }
      }
      return items;
    }
    return tokenize(expanded).map(function (x) { return x; });
  }

  async function evalCondition(condRaw, line) {
    // 支持单个 [ ] 或 [[ ]] 以及 ! 取反
    let cond = expandText(condRaw, line, { allowUnknown: true }).trim();
    if (/^!\s+/.test(cond)) {
      return !(await evalTest(cond.replace(/^!\s+/, ''), line));
    }
    return await evalTest(cond, line);
  }

  async function* executeNodes(nodes) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i]);
      if (sig && sig.control) return sig;
    }
    return null;
  }

  async function* executeNode(node) {
    if (node.kind === 'if') {
      for (const br of node.branches) {
        const ok = await evalCondition(br.cond, node.line);
        if (ok) {
          const sig = yield* executeNodes(br.nodes);
          if (sig) return sig;
          return null;
        }
      }
      if (node.elseNodes) {
        const sig = yield* executeNodes(node.elseNodes);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.listText, node.line);
      for (const it of items) {
        vars[node.varName.toUpperCase()] = it;
        const sig = yield* executeNodes(node.nodes);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'case') {
      const word = expandText(node.wordRaw, node.line, { allowUnknown: true }).trim().replace(/^["']|["']$/g, '');
      if (word === '' && /^\$/.test(node.wordRaw.trim())) {
        // 未知变量：无法决定分支
        fail(node.line, node.wordRaw, 'case 的值无法静态确定');
      }
      for (const item of node.items) {
        let matched = false;
        for (const pat of item.patterns) {
          if (pat === '*') { matched = true; break; }
          const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
          if (re.test(word)) { matched = true; break; }
        }
        if (matched) {
          const sig = yield* executeNodes(item.nodes);
          if (sig) return sig;
          return null;
        }
      }
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimple(node.text, node.line);
    }
    return null;
  }

  async function* executeSimple(rawText, line) {
    let text = rawText.trim();
    if (!text) return null;
    // 跳过无副作用结构
    if (/^[{}()]$/.test(text)) return null;
    // 变量赋值（可能 & 连接多条）
    const chainParts = splitChain(text);
    if (chainParts.length > 1) {
      let lastSuccess = true;
      for (let ci = 0; ci < chainParts.length; ci++) {
        const part = chainParts[ci];
        if (!part.text) continue;
        const op = part.op;
        if (ci > 0) {
          if (op === '&&' && !lastSuccess) continue;
          if (op === '||' && lastSuccess) continue;
        }
        const r = yield* executeSegment(part.text, line);
        if (r && r.control) return r;
        lastSuccess = r ? r.success : true;
      }
      return null;
    }
    return yield* executeSegment(text, line);
  }

  async function* executeSegment(text, line) {
    let s = text.trim();
    if (!s) return { success: true };

    // 赋值
    if (/^(?:export\s+|local\s+)?[A-Za-z_][A-Za-z0-9_]*=/.test(s)) {
      assignVar(s, line);
      return { success: true };
    }
    if (/^(export|local|declare|typeset|readonly)\b/.test(s)) {
      const parts = s.split(/\s+/);
      for (let i = 1; i < parts.length; i++) assignVar(parts[i], line);
      return { success: true };
    }

    // 独立测试命令 [ ... ]
    if (/^\[\s/.test(s) || /^\[\[/.test(s)) {
      const ok = await evalCondition(s, line);
      return { success: ok };
    }
    if (s === 'true' || s === ':') return { success: true };
    if (s === 'false') return { success: false };

    // exit / return
    let em = s.match(/^exit(?:\s+(\d+))?$/);
    if (em) return { control: 'exit', code: Number(em[1] || 0) };
    if (/^return\b/.test(s)) return { control: 'return' };

    // 函数调用（简单情况下）
    const firstWord = tokenize(s)[0] || '';
    if (functions.has(firstWord)) {
      const args = tokenize(s).slice(1);
      localArgsStack.push(args);
      const sig = yield* executeNodes(functions.get(firstWord));
      localArgsStack.pop();
      if (sig && sig.control === 'return') return { success: true };
      if (sig) return sig;
      return { success: true };
    }

    // 未定义变量作为命令 → 报错
    if (/^\$(?:\{|[A-Za-z_])/.test(s) && !/^\$\*|^\$@|^\$[1-9]/.test(s)) {
      fail(line, s, '命令由无法静态求值的变量构成');
    }

    // 管道：处理每段；刷写命令段照常解析，过滤段忽略
    const pipes = splitPipes(s);
    if (pipes.length > 1) {
      for (const seg of pipes) {
        const r = yield* executeSegment(seg, line);
        if (r && r.control) return r;
      }
      return { success: true };
    }

    // 去掉重定向
    const clean = stripRedirections(s);
    if (!clean) return { success: true };

    // 展开变量前，先解析命令名
    let expanded;
    try {
      expanded = expandText(clean, line);
    } catch (e) {
      // 允许对输出重定向类命令宽容？不，按要求报错
      throw e;
    }
    const tokens2 = tokenize(expanded);
    if (!tokens2.length) return { success: true };
    const bin = binOf(tokens2[0]);

    if (bin === 'echo' || bin === 'printf' || bin === 'cat' || bin === 'grep' || bin === 'sed' ||
        bin === 'awk' || bin === 'cut' || bin === 'head' || bin === 'tail' || bin === 'tr' ||
        bin === 'find' || bin === 'test' || bin === 'cd' || bin === 'pwd' || bin === 'mkdir' ||
        bin === 'rm' || bin === 'cp' || bin === 'mv' || bin === 'chmod' || bin === 'set' ||
        bin === 'shift' || bin === 'trap' || bin === 'umask' || bin === 'sync' || bin === 'ls' ||
        bin === 'dirname' || bin === 'basename' || bin === 'readlink' || bin === 'realpath' ||
        bin === 'getprop' || bin === 'stat' || bin === 'sleep' && false) {
      return { success: true };
    }

    if (bin === 'sleep') {
      const ms = (Number(tokens2[1]) || 0) * 1000;
      if (ms > 0) {
        const last = steps.length ? steps[steps.length - 1] : null;
        if (!(last && last.type === 'reboot' && isSwitchTarget(last.target))) {
          const st = { type: 'wait', ms: ms, risk: 'LOW' };
          steps.push(st);
          yield { type: 'step', step: st };
        }
      }
      return { success: true };
    }

    if (bin === 'unzip' || bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr') {
      if (bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr') {
        fail(line, s, '宿主执行器不支持 ' + bin + ' 解压（仅支持 zip/tar/gz）');
      }
      const args = tokens2.slice(1);
      let archive = '';
      let outDir = '';
      for (let i = 0; i < args.length; i++) {
        if (args[i] === '-d' && i + 1 < args.length) { outDir = args[++i]; continue; }
        if (args[i].charAt(0) === '-') continue;
        if (!archive) archive = args[i];
      }
      if (!archive) fail(line, s, 'unzip 缺少压缩包');
      const st = {
        type: 'decompress', format: 'zip',
        inputFile: normPath(archive, line),
        outputDir: outDir ? normPath(outDir, line) : normPath(archive, line).replace(/\.[^.\/]+$/, ''),
        risk: 'MEDIUM'
      };
      steps.push(st);
      yield { type: 'step', step: st };
      return { success: true };
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = makeStep(tokens2, line, clean);
      if (!st) return { success: true };
      // 通配符镜像展开
      if (st.type === 'flash' && /\*|\?/.test(st.file || '')) {
        const norm = st.file;
        const slash = norm.lastIndexOf('/');
        const dir = slash >= 0 ? norm.slice(0, slash) : romDir;
        const pat = slash >= 0 ? norm.slice(slash + 1) : norm;
        let files = [];
        if (typeof fileApi.glob === 'function') {
          try { files = await fileApi.glob(pat, dir || romDir); } catch (e) { files = []; }
        }
        files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
        if (!files.length) fail(line, s, '通配符「' + st.file + '」没有匹配到文件');
        files.sort();
        const seen = new Set();
        for (const f of files) {
          const key = f.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          let partName = st.partition;
          if (/\*|\?/.test(partName)) {
            partName = f.substring(f.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
          }
          const st2 = Object.assign({}, st, { partition: partName, file: f, imagePath: f });
          st2.raw = 'fastboot' + (st.prefixParams ? ' ' + st.prefixParams : '') +
            ' flash ' + partName + ' ' + f + (st.params ? ' ' + st.params : '');
          steps.push(st2);
          yield { type: 'step', step: st2 };
        }
        return { success: true };
      }
      steps.push(st);
      yield { type: 'step', step: st };
      return { success: true };
    }

    // 其它命令：静态未知的命令如果是普通 shell 工具则忽略；
    // 但形似刷写工具/脚本调用却无法解析时按契约报错。
    if (/^(fastboot|adb)/i.test(bin)) fail(line, s, '无法解析的 fastboot/adb 命令');

    // 脚本/可执行调用（例如 ./flash.sh、tools/bin）若涉及刷写无法判断 → 报错
    if (/^\.\//.test(tokens2[0]) || /\.(sh|bat|cmd|exe)$/i.test(tokens2[0])) {
      fail(line, s, '不支持外部脚本/可执行调用');
    }
    // 其余 shell 命令忽略
    return { success: true };
  }

  /* ---------- 顶层执行（带函数调用支持） ---------- */

  const top = parseList(0, null);
  const topNodes = top.nodes;

  let pc = 0;
  while (pc < topNodes.length) {
    const node = topNodes[pc];
    const sig = yield* executeNode(node);
    if (sig) {
      if (sig.control === 'exit') break;
      if (sig.control === 'return') { pc++; continue; }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['sh_if_defined_dollar_sub_pipe_dirname'] = parse;
  })();

  /* ---- sh_if_dollar_sub_pipe_dirname.js ---- */
  (function () {
/*
 * 天树刷机 · 通用 SH 解析器
 * 单文件、纯 JS；静态解析，不执行任何命令、不访问设备/网络。
 *
 * 用法：复制为插件算出的 <特征键>.js 安装。
 * 无法静态解析时抛错：通用解析器：第 N 行无法静态解析：<原行>（原因）
 */
async function* parse(content, ctx) {
  ctx = ctx || {};
  const fileApi = ctx.fileApi || {};
  const romDir = String(ctx.romDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const scriptPath = String(ctx.scriptPath || '').replace(/\\/g, '/');
  const source = String(content || '').replace(/^\uFEFF/, '');

  const SH_KEYWORDS = new Set([
    'if', 'then', 'elif', 'else', 'fi', 'for', 'do', 'done', 'case', 'in', 'esac',
    'while', 'until', 'function', 'select', 'time', '{', '}', '!'
  ]);

  const steps = [];
  const vars = Object.create(null);
  const functions = new Map();
  const localArgsStack = [];
  let execCounter = 0;

  function fail(line, raw, reason) {
    throw new Error('通用解析器：第 ' + line + ' 行无法静态解析：' + String(raw == null ? '' : raw).trim() + '（' + reason + '）');
  }

  /* ---------- 预处理：续行 + 去注释 + 分号/逻辑运算切分 ---------- */

  function logicalLines() {
    const raw = source.split(/\r?\n/);
    const out = [];
    let cur = '';
    let curLine = 1;
    for (let i = 0; i < raw.length; i++) {
      let t = raw[i];
      if (!cur) curLine = i + 1;
      if (/\\\s*$/.test(t) && !/\\\\\s*$/.test(t)) {
        cur += t.replace(/\\\s*$/, ' ');
        continue;
      }
      cur += t;
      // 去行内注释（引号外）
      cur = stripComment(cur);
      if (cur.trim()) out.push({ text: cur, line: curLine });
      cur = '';
    }
    if (cur.trim()) out.push({ text: cur, line: curLine });
    return out;
  }

  function stripComment(line) {
    let q = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === q) q = null;
        else if (c === '\\' && q === '"') i++;
        continue;
      }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '#') {
        if (i === 0 || /\s/.test(line[i - 1])) return line.slice(0, i);
      }
    }
    return line;
  }

  function splitStatements(lineText) {
    const out = [];
    let cur = '';
    let q = null;
    let depth = 0;
    const s = String(lineText || '');
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        cur += c;
        if (c === q) q = null;
        else if (c === '\\' && q === '"' && i + 1 < s.length) { cur += s[++i]; }
        continue;
      }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '\\' && i + 1 < s.length) { cur += c + s[++i]; continue; }
      if (c === '$' && s[i + 1] === '(') { depth++; cur += '$( '; i++; continue; }
      if (c === '(' && depth > 0) { depth++; cur += c; continue; }
      if (c === ')' && depth > 0) { depth--; cur += c; continue; }
      if (c === ';' && depth === 0) {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  const rawLogical = logicalLines();
  const tokens = [];
  for (const ll of rawLogical) {
    const parts = splitStatements(ll.text);
    for (const p of parts) {
      // 展开 then/else/do 后接命令的内联写法
      const m = p.match(/^(then|else|do)\s+(.+)$/);
      if (m && !/^(then|else|do)$/.test(p)) {
        tokens.push({ text: m[1], line: ll.line });
        tokens.push({ text: m[2], line: ll.line });
      } else {
        tokens.push({ text: p, line: ll.line });
      }
    }
  }

  /* ---------- 变量展开 ---------- */

  function isPlaceholderVar(name) {
    return name === '*' || name === '@' || /^[1-9]$/.test(name);
  }

  function commandSubstToValue(inner) {
    const t = String(inner || '').trim();
    if (/^dirname\s+("?\$0"?|"\$0"|'\$0')$/.test(t)) return romDir;
    if (/^cd\s+.*dirname\s+.*&&\s*pwd\b/i.test(t)) return romDir;
    if (/^pwd$/.test(t)) return romDir;
    if (/^readlink\s+-f\s+.*\$0/.test(t)) return scriptPath;
    if (/^realpath\s+.*\$0/.test(t)) return scriptPath;
    const dm = t.match(/^dirname\s+(.+)$/);
    if (dm) {
      let pArg = tokenize(dm[1].trim())[0] || '';
      pArg = pArg.replace(/^["']|["']$/g, '');
      if (!pArg) return romDir;
      if (pArg === '$0' || pArg === scriptPath) return romDir;
      if (pArg.charAt(0) === '/') return pArg.replace(/\/[^\/]*$/, '') || '/';
      return romDir;
    }
    return null; // unknown command substitution
  }

  function expandText(text, line, opts) {
    opts = opts || {};
    let s = String(text == null ? '' : text);
    // $(dirname "$0") / $(cd "$(dirname "$0")" && pwd) 等
    let guard = 0;
    while (guard++ < 50) {
      const start = s.indexOf('$(');
      if (start < 0) break;
      let depth = 0;
      let end = -1;
      for (let i = start + 1; i < s.length; i++) {
        if (s[i] === '(') depth++;
        else if (s[i] === ')') {
          depth--;
          if (depth === 0) { end = i; break; }
        }
      }
      if (end < 0) break;
      const innerRaw = s.slice(start + 2, end);
      // 先展开内部变量/嵌套替换，再解析命令替换
      let inner = innerRaw;
      if (/\$[A-Za-z_{*(@0-9]/.test(innerRaw) || innerRaw.indexOf('$(') >= 0) {
        inner = expandText(innerRaw, line, { allowUnknown: true });
      }
      let val = commandSubstToValue(inner);
      if (val === null) {
        const bm = inner.trim().match(/^basename\s+(.+?)(?:\s+(\.?[A-Za-z0-9_]+))?$/);
        if (bm) {
          const parts = tokenize(bm[1].trim());
          const file = parts.length ? parts[0] : '';
          const suf = parts.length > 1 ? parts[1] : (bm[2] || '');
          let base = file.replace(/\/$/, '').split('/').pop() || '';
          if (suf && base.length >= suf.length && base.slice(-suf.length) === suf) base = base.slice(0, -suf.length);
          val = base;
        }
      }
      // 嵌套 $(dirname "$0")
      if (val === null && /\$\(dirname\b/.test(inner)) {
        const nested = expandText(inner, line, opts);
        val = commandSubstToValue(nested);
      }
      if (val === null) {
        if (opts.allowUnknown) val = '';
        else fail(line, text, '无法静态求值的命令替换 $(...)');
      }
      s = s.slice(0, start) + val + s.slice(end + 1);
    }
    // 反引号：仅支持 dirname $0 与 pwd
    const btRe = /`([^`]*)`/g;
    s = s.replace(btRe, function (m, inner) {
      const val = commandSubstToValue(inner);
      if (val !== null) return val;
      if (opts.allowUnknown) return '';
      fail(line, text, '无法静态求值的反引号命令替换');
      return m;
    });

    // 变量展开
    s = s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, function (m, name) {
      return varValue(name, m, line, opts, text);
    });
    s = s.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, function (m, name) {
      return varValue(name, m, line, opts, text);
    });
    s = s.replace(/\$(\*|@|[1-9])/g, function (m, name) {
      const local = localArgsStack.length ? localArgsStack[localArgsStack.length - 1] : null;
      if (local) {
        if (name === '*' || name === '@') return local.join(' ');
        const idx = Number(name) - 1;
        if (idx >= 0 && idx < local.length) return local[idx];
      }
      return m;
    });
    if (opts.allowUnknown) {
      s = s.replace(/\$\?/g, '0');
      s = s.replace(/\$\$/g, '0');
    }
    return s;
  }

  function varValue(name, raw, line, opts, orig) {
    if (isPlaceholderVar(name)) return raw;
    if (name === '0') return scriptPath;
    if (name === '#' || name === '?') return opts.allowUnknown ? '0' : '0';
    if (name === 'ANDROID_PRODUCT_OUT') return romDir;
    const up = name.toUpperCase();
    if (Object.prototype.hasOwnProperty.call(vars, up)) {
      const v = vars[up];
      return v === null ? (opts.allowUnknown ? '' : fail(line, orig, '变量 ' + name + ' 无法静态求值')) : v;
    }
    if (opts.allowUnknown) return '';
    fail(line, orig, '变量 ' + name + ' 未定义且无法静态求值');
    return raw;
  }

  function expandPath(text, line) {
    let s = expandText(text, line);
    s = s.trim();
    if (s.length >= 2 && ((s.charAt(0) === '"' && s.charAt(s.length - 1) === '"') ||
        (s.charAt(0) === "'" && s.charAt(s.length - 1) === "'"))) s = s.slice(1, -1);
    return s;
  }

  function normPath(p, line) {
    p = String(p == null ? '' : p).replace(/\\/g, '/');
    if (!p) return p;
    if (/^[A-Za-z]:\//.test(p)) fail(line || 0, p, 'Windows 绝对路径无法映射到 Android');
    if (p.charAt(0) === '/') return p;
    if (p === '.') return romDir || '.';
    const base = romDir ? romDir.replace(/\/+$/, '') : '';
    return (base ? base + '/' : '') + p.replace(/^\.\//, '');
  }

  function tokenize(s) {
    const out = [];
    let cur = '';
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) {
        if (c === q) { q = null; continue; }
        if (c === '\\' && q === '"' && i + 1 < s.length) { cur += s[++i]; continue; }
        cur += c;
        continue;
      }
      if (c === '"' || c === "'") { q = c; continue; }
      if (c === '\\' && i + 1 < s.length) { cur += s[++i]; continue; }
      if (/\s/.test(c)) { if (cur) { out.push(cur); cur = ''; } continue; }
      cur += c;
    }
    if (cur) out.push(cur);
    return out;
  }

  function splitChain(s) {
    const parts = [];
    let cur = '';
    let q = null;
    let op = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { cur += c; if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < s.length) cur += s[++i]; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '&' && s[i + 1] === '&') { parts.push({ text: cur.trim(), op: op }); cur = ''; op = '&&'; i++; continue; }
      if (c === '|' && s[i + 1] === '|') { parts.push({ text: cur.trim(), op: op }); cur = ''; op = '||'; i++; continue; }
      cur += c;
    }
    if (cur.trim()) parts.push({ text: cur.trim(), op: op });
    if (!parts.length) return [];
    // op 表示该段与上一段的连接符：第一段 op=null，后续段取其前连接符
    return parts;
  }

  function splitPipes(s) {
    const out = [];
    let cur = '';
    let q = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (q) { cur += c; if (c === q) q = null; else if (c === '\\' && q === '"' && i + 1 < s.length) cur += s[++i]; continue; }
      if (c === '"' || c === "'") { q = c; cur += c; continue; }
      if (c === '|' && s[i + 1] !== '|' && s[i - 1] !== '|') {
        if (cur.trim()) out.push(cur.trim());
        cur = '';
        continue;
      }
      cur += c;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function stripRedirections(s) {
    let out = '';
    let q = null;
    const str = String(s || '');
    for (let i = 0; i < str.length; i++) {
      const c = str[i];
      if (q) { out += c; if (c === q) q = null; continue; }
      if (c === '"' || c === "'") { q = c; out += c; continue; }
      if (c === '<' || c === '>') {
        // 跳过前面的 fd 数字（如 2>）
        if (/[0-9]$/.test(out)) out = out.replace(/[0-9]$/, '');
        i++;
        if (i < str.length && (str[i] === '>' || str[i] === '&')) i++;
        while (i < str.length && /\s/.test(str[i]) === false && str[i] !== '<' && str[i] !== '>') {
          // 处理 >&2 这类
          if (str[i] === '&') { i++; while (i < str.length && /[0-9-]/.test(str[i])) i++; break; }
          i++;
        }
        continue;
      }
      out += c;
    }
    return out.trim();
  }

  /* ---------- 环境变量赋值 ---------- */

  function assignVar(raw, line) {
    let s = String(raw).trim();
    if (/^export\s+/i.test(s)) s = s.replace(/^export\s+/i, '').trim();
    if (/^local\s+/i.test(s)) s = s.replace(/^local\s+/i, '').trim();
    const m = s.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!m) return null;
    const name = m[1].toUpperCase();
    let val = m[2].trim();
    // 去掉两端引号后再展开
    if ((val.charAt(0) === '"' && val.charAt(val.length - 1) === '"') ||
        (val.charAt(0) === "'" && val.charAt(val.length - 1) === "'")) val = val.slice(1, -1);
    let expanded;
    try {
      expanded = expandText(val, line, { allowUnknown: true });
      if (/\$\(|`/.test(expanded)) expanded = '';
    } catch (e) {
      expanded = '';
    }
    // 若赋值使用了无法静态求值的命令替换/变量，标记为未知（null）
    if (/^(unknown)$/.test(expanded)) expanded = null;
    vars[name] = expanded;
    return name;
  }

  /* ---------- 条件求值 ---------- */

  async function evalTest(text, line) {
    let s = String(text || '').trim();
    if (/^\[\s*\[?/.test(s)) s = s.replace(/^\[\s*\[?/, '').replace(/\]\s*\]?\s*$/, '').trim();
    let neg = false;
    if (/^!\s+/.test(s)) { neg = true; s = s.replace(/^!\s+/, ''); }
    let res;
    // 文件测试：-e/-f/-d/-L/-s
    let m = s.match(/^-([efdLs])\s+(.+)$/);
    if (m) {
      const op = m[1];
      const rawPath = m[2].trim();
      const p = normalizeTestPath(rawPath, line);
      let ex = false;
      if (typeof fileApi.exists === 'function') {
        try { ex = !!(await fileApi.exists(p)); } catch (e) { ex = false; }
      } else ex = true;
      if (op === 'e' || op === 'f') res = ex;
      else if (op === 'd') res = ex;
      else res = ex;
    } else if ((m = s.match(/^-z\s+(.+)$/))) {
      const v = testValue(m[1], line);
      res = v === '';
    } else if ((m = s.match(/^-n\s+(.+)$/))) {
      const v = testValue(m[1], line);
      res = v !== '';
    } else if ((m = s.match(/^(.+?)\s+(=|==|!=)\s+(.+)$/))) {
      const a = testValue(m[1], line);
      const b = testValue(m[3], line);
      res = m[2] === '!=' ? a !== b : a === b;
    } else if ((m = s.match(/^(.+?)\s+(-eq|-ne|-gt|-ge|-lt|-le)\s+(.+)$/))) {
      const a = Number(testValue(m[1], line));
      const b = Number(testValue(m[3], line));
      const op = m[2];
      if (isNaN(a) || isNaN(b)) {
        if (op === '-eq') res = false;
        else if (op === '-ne') res = false;
        else res = false;
      } else {
        res = op === '-eq' ? a === b : op === '-ne' ? a !== b : op === '-gt' ? a > b :
          op === '-ge' ? a >= b : op === '-lt' ? a < b : a <= b;
      }
    } else if (/^\S+$/.test(s)) {
      // [ "$VAR" ] 非空判断或命令名
      const v = testValue(s, line);
      res = v !== '' && v !== 'false';
    } else {
      fail(line, text, '无法静态求值的测试条件');
    }
    return neg ? !res : res;
  }

  function normalizeTestPath(t, line) {
    let p = expandText(t, line, { allowUnknown: true }).trim();
    if ((p.charAt(0) === '"' && p.charAt(p.length - 1) === '"') ||
        (p.charAt(0) === "'" && p.charAt(p.length - 1) === "'")) p = p.slice(1, -1);
    if (!p) return p;
    return normPath(p, line);
  }

  function testValue(t, line) {
    let p = expandText(t, line, { allowUnknown: true }).trim();
    if ((p.charAt(0) === '"' && p.charAt(p.length - 1) === '"') ||
        (p.charAt(0) === "'" && p.charAt(p.length - 1) === "'")) p = p.slice(1, -1);
    return p;
  }

  /* ---------- 命令 → Step ---------- */

  function binOf(tok) {
    return String(tok || '').replace(/\\/g, '/').split('/').pop().replace(/\.(exe|bat|cmd)$/i, '').toLowerCase();
  }

  function riskOf(partition) {
    const p = String(partition || '').toLowerCase().replace(/_(a|b)$/, '');
    if (/^(xbl|xbl_config|abl|bootloader|preloader_raw|preloader|modem|tz|hyp|devcfg|keymaster|cmnlib|cmnlib64|aop|qupfw|uefisecapp)$/.test(p)) return 'CRITICAL';
    return 'MEDIUM';
  }

  function isSwitchTarget(t) {
    return /^(fastboot|fastbootd|bootloader)$/i.test(String(t || ''));
  }

  function isPlaceholder(t) {
    return /^(\$\*|\$@|\$[1-9]|%\*|%[1-9])$/.test(String(t || ''));
  }

  function parsePrefix(tokens) {
    const flags = [];
    const VALUE_LONG = {
      '--base': 1, '--cmdline': 1, '--dtb': 1, '--ramdisk': 1,
      '--kernel-offset': 1, '--ramdisk-offset': 1, '--tags-offset': 1,
      '--page-size': 1, '--fs-options': 1, '--slot': 1, '--set-active': 1
    };
    const VALUE_SHORT = { '-s': 1, '-S': 1, '-b': 1, '-c': 1, '-p': 1, '-i': 1, '-n': 1, '-u': 1, '-l': 1 };
    let i = 0;
    while (i < tokens.length) {
      const t = String(tokens[i]);
      if (!t || t.charAt(0) !== '-') break;
      if (/^--set-active(=|$)/i.test(t) || /^-set-active(=|$)/i.test(t)) break;
      if (t === '-w' || t === '-a' || t === '--force' || t === '--skip-reboot' ||
          t === '--disable-verity' || t === '--disable-verification' || t === '--unbuffered') {
        flags.push(t); i++; continue;
      }
      if (t.indexOf('--') === 0) {
        const eq = t.indexOf('=');
        if (eq >= 0) { flags.push(t); i++; continue; }
        if (Object.prototype.hasOwnProperty.call(VALUE_LONG, t)) {
          flags.push(t); i++;
          if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
          continue;
        }
        flags.push(t); i++; continue;
      }
      if (Object.prototype.hasOwnProperty.call(VALUE_SHORT, t)) {
        flags.push(t); i++;
        if (i < tokens.length && String(tokens[i]).charAt(0) !== '-') { flags.push(String(tokens[i])); i++; }
        continue;
      }
      flags.push(t); i++;
    }
    return { flags, rest: tokens.slice(i) };
  }

  function rejectUnsupported(action, flags, line, raw) {
    if (action === 'flashall' || action === 'update' || action === 'flash:raw' || action === 'flashraw') {
      fail(line, raw, '宿主 fastboot.exec 不支持命令「' + action + '」');
    }
    const joined = flags.join(' ');
    if (/(?:^|\s)--slot(=|\s+)other(?:\s|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 --slot=other');
    }
    if (action === 'flash' && /(?:^|\s)(-b|-c|--dtb|--ramdisk)(?:\s|=|$)/i.test(joined)) {
      fail(line, raw, '宿主 fastboot.exec 不支持 boot 重打包参数（-b/-c/--dtb/--ramdisk）');
    }
  }

  function makeStep(tokens, line, rawCmd) {
    let toks = tokens.slice();
    const bin = binOf(toks[0]);
    let rest = toks.slice(1);
    const placeholders = [];
    while (rest.length && isPlaceholder(rest[0])) placeholders.push(rest.shift());
    const parsed = parsePrefix(rest);
    const flags = parsed.flags;
    rest = parsed.rest;
    let action = (rest[0] || '').toLowerCase();
    let actionTokens = rest.slice(1);

    if (bin === 'adb') {
      if (!action) return null;
      if (action === 'devices' || action === 'wait-for-device' || action === 'get-state' ||
          action === 'start-server' || action === 'kill-server') return null;
      if (action === 'reboot') {
        const target = actionTokens.join(' ') || 'system';
        return { type: 'reboot', target: target, risk: 'LOW', raw: 'adb reboot' + (target !== 'system' ? ' ' + target : '') };
      }
      const cmd = rest.join(' ');
      return {
        type: 'raw', command: cmd, raw: 'adb ' + cmd, adapter: 'adb', safe: false, risk: 'MEDIUM',
        placeholder: placeholders.join(' ') || undefined
      };
    }

    if (!action) {
      if (flags.indexOf('-w') >= 0) return { type: 'raw', command: '-w', raw: 'fastboot -w', safe: true, risk: 'HIGH', placeholder: placeholders.join(' ') || undefined };
      return null;
    }

    if (/^--set-active(=|$)/i.test(action)) {
      let slot = '';
      const eq = action.indexOf('=');
      if (eq >= 0) slot = action.slice(eq + 1);
      action = 'set_active';
      actionTokens = eq >= 0 ? rest.slice(1) : rest.slice(1);
      if (!slot) slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot --set-active=' + slot };
    }
    if (action === 'set-active' || action === '--set-active') {
      const slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }

    rejectUnsupported(action, flags, line, rawCmd);

    if (action === 'getvar' || action === 'devices' || action === 'getvar:all') return null;

    if (action === 'flash') {
      const partition = actionTokens[0] || '';
      const img = actionTokens[1] || '';
      if (!partition || !img) fail(line, rawCmd, 'flash 缺少分区或镜像路径');
      const extra = actionTokens.slice(2).join(' ');
      const file = normPath(img, line);
      const prefix = flags.length ? flags.join(' ') : '';
      const st = {
        type: 'flash', partition: partition, file: file, imagePath: file,
        safe: false, risk: riskOf(partition)
      };
      if (prefix) st.prefixParams = prefix;
      if (extra) st.params = extra;
      if (placeholders.length) st.placeholder = placeholders.join(' ');
      st.raw = 'fastboot' + (placeholders.length ? ' ' + placeholders.join(' ') : '') +
        (prefix ? ' ' + prefix : '') + ' flash ' + partition + ' ' + file + (extra ? ' ' + extra : '');
      return st;
    }
    if (action === 'erase') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawCmd, 'erase 缺少分区');
      return { type: 'erase', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot erase ' + partition };
    }
    if (action === 'format') {
      const partition = actionTokens[0] || '';
      if (!partition) fail(line, rawCmd, 'format 缺少分区');
      return { type: 'format', partition: partition, safe: true, risk: 'HIGH', raw: 'fastboot format ' + partition };
    }
    if (action === 'reboot' || action === 'reboot-bootloader' || action === 'reboot-fastboot') {
      let target = 'system';
      if (action === 'reboot') target = actionTokens.join(' ') || 'system';
      else if (action === 'reboot-fastboot') target = 'fastboot';
      else target = 'bootloader';
      return { type: 'reboot', target: target, risk: 'LOW', raw: 'fastboot reboot' + (target !== 'system' ? ' ' + target : '') };
    }
    if (action === 'set_active') {
      const slot = actionTokens[0] || '';
      if (!slot) fail(line, rawCmd, 'set_active 缺少槽位');
      return { type: 'set_active', slot: slot, safe: true, risk: 'MEDIUM', raw: 'fastboot set_active ' + slot };
    }
    if (action === 'oem' || action === 'flashing') {
      const cmd = action + (actionTokens.length ? ' ' + actionTokens.join(' ') : '');
      return {
        type: 'raw', command: cmd, raw: 'fastboot ' + cmd, safe: true, risk: 'HIGH',
        placeholder: placeholders.join(' ') || undefined
      };
    }
    if (action === 'delete-logical-partition' || action === 'create-logical-partition' ||
        action === 'resize-logical-partition' || action === 'update-super' || action === 'snapshot-update') {
      const args = actionTokens.filter(function (x) { return x !== ''; });
      return {
        type: 'raw',
        command: action + (args.length ? ':' + args.join(':') : ''),
        raw: 'fastboot ' + action + (args.length ? ' ' + args.join(' ') : ''),
        safe: false, risk: 'MEDIUM',
        placeholder: placeholders.join(' ') || undefined
      };
    }
    if (action === 'continue' || action === 'shutdown') {
      return { type: 'raw', command: action, raw: 'fastboot ' + action, safe: false, risk: 'LOW' };
    }
    if (action === '-w') {
      return { type: 'raw', command: '-w', raw: 'fastboot -w', safe: true, risk: 'HIGH' };
    }
    fail(line, rawCmd, '不支持的 fastboot 命令「' + action + '」');
  }

  /* ---------- 语句解析（同步 AST） ---------- */

  function parseList(start, stopFn) {
    const nodes = [];
    let i = start;
    while (i < tokens.length) {
      const raw = tokens[i].text.trim();
      const line = tokens[i].line;
      if (!raw) { i++; continue; }
      if (stopFn && stopFn(raw)) return { nodes: nodes, next: i, stop: raw, line: line };

      // 函数定义：name() { ... } / function name { ... }
      let fm = raw.match(/^(?:function\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*\)\s*\{?\s*$/);
      if (!fm) fm = raw.match(/^function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{?\s*$/);
      if (fm) {
        let j = i + 1;
        if (/\{\s*$/.test(raw) === false && raw.indexOf('{') < 0) {
          // 花括号可能在下一个 token
          if (j < tokens.length && tokens[j].text.trim() === '{') j++;
        }
        const r = parseList(j, function (t) { return /^\}/.test(t); });
        functions.set(fm[1], r.nodes);
        i = r.stop !== null ? r.next + 1 : r.next;
        continue;
      }
      if (/^function\s+/.test(raw)) fail(line, raw, '无法解析函数定义');

      if (/^if(?:\s|$)/.test(raw)) {
        const res = parseIf(i);
        nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^for(?:\s|$)/.test(raw)) {
        const res = parseFor(i);
        if (res.node) nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^case(?:\s|$)/.test(raw)) {
        const res = parseCase(i);
        nodes.push(res.node);
        i = res.next;
        continue;
      }
      if (/^(while|until)\b/.test(raw)) {
        fail(line, raw, '不支持的运行期循环结构');
      }
      if (/^(if|then|elif|else|fi|for|do|done|case|esac|in)\b/.test(raw) || raw === '}' || raw === '{') {
        fail(line, raw, '无法匹配的控制结构');
      }
      nodes.push({ kind: 'simple', text: raw, line: line });
      i++;
    }
    return { nodes: nodes, next: i, stop: null, line: 0 };
  }

  function parseIf(start) {
    const line = tokens[start].line;
    let cond = tokens[start].text.trim().replace(/^if\s*/, '').replace(/\bthen\s*$/, '').trim();
    let i = start + 1;
    function skipThen(idx) {
      if (idx < tokens.length && /^then\b/.test(tokens[idx].text.trim())) return idx + 1;
      return idx;
    }
    const branches = [];
    let bodyStart = skipThen(i);
    const r1 = parseList(bodyStart, function (t) { return /^(elif|else|fi)\b/.test(t); });
    branches.push({ cond: cond, nodes: r1.nodes });
    i = r1.stop !== null ? r1.next : r1.next;
    let elseNodes = null;
    while (i < tokens.length) {
      const stop = tokens[i].text.trim();
      if (/^elif\b/.test(stop)) {
        const c = stop.replace(/^elif\s*/, '').replace(/\bthen\s*$/, '').trim();
        const bs = skipThen(i + 1);
        const rr = parseList(bs, function (t) { return /^(elif|else|fi)\b/.test(t); });
        branches.push({ cond: c, nodes: rr.nodes });
        i = rr.next;
        continue;
      }
      if (/^else\b/.test(stop)) {
        let bs = i + 1;
        if (/^else\s+\S/.test(stop)) {
          // 已在 token 化阶段拆开，这里不应出现
        }
        if (bs < tokens.length && /^then\b/.test(tokens[bs].text.trim())) bs++;
        const rr = parseList(bs, function (t) { return /^fi\b/.test(t); });
        elseNodes = rr.nodes;
        i = rr.next;
        continue;
      }
      if (/^fi\b/.test(stop)) {
        i++;
        return { node: { kind: 'if', branches: branches, elseNodes: elseNodes, line: line }, next: i };
      }
      break;
    }
    // 没有 fi：按文件尾处理，报错
    fail(line, tokens[start].text, 'if 缺少 fi');
  }

  function parseFor(start) {
    const line = tokens[start].line;
    const raw = tokens[start].text.trim();
    let m = raw.match(/^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\s*(.*)$/);
    if (!m) {
      if (/^for\s+\(\(/.test(raw)) fail(line, raw, '不支持的 C 风格 for 循环');
      fail(line, raw, '无法解析 for 语句');
    }
    let varName = m[1];
    let listText = m[2].trim();
    if (/;?\s*do\s*$/.test(listText)) listText = listText.replace(/;?\s*do\s*$/, '').trim();
    let i = start + 1;
    // 下一个 token 可能是 do 或 "do <body>"
    if (i < tokens.length && /^do\b/.test(tokens[i].text.trim())) {
      i++;
    }
    const r = parseList(i, function (t) { return /^done\b/.test(t); });
    i = r.stop !== null ? r.next + 1 : r.next;
    return { node: { kind: 'for', varName: varName, listText: listText, nodes: r.nodes, line: line }, next: i };
  }

  function parseCase(start) {
    const line = tokens[start].line;
    const raw = tokens[start].text.trim();
    const m = raw.match(/^case\s+(.+?)\s+in\b/);
    if (!m) fail(line, raw, '无法解析 case 语句');
    const wordRaw = m[1];
    const items = [];
    let i = start + 1;
    while (i < tokens.length) {
      let t = tokens[i].text.trim();
      if (!t) { i++; continue; }
      if (/^esac\b/.test(t)) { i++; break; }
      // 去掉可能的 ";;"
      t = t.replace(/^;;\s*/, '').replace(/;;$/, '').trim();
      if (!t) { i++; continue; }
      const pm = t.match(/^([^)]*)\)\s*(.*)$/);
      if (!pm) {
        // 可能是模式单独一行，下一行才是命令；尝试把它当作模式
        fail(line, t, '无法解析 case 分支');
      }
      const patterns = pm[1].split('|').map(function (x) { return x.trim().replace(/^["']|["']$/g, ''); });
      const inlineBody = pm[2].trim();
      i++;
      const nodes = [];
      if (inlineBody) nodes.push({ kind: 'simple', text: inlineBody, line: line });
      // 继续读取直到下一个模式或 esac；以“ )”结尾判断模式
      while (i < tokens.length) {
        let nt = tokens[i].text.trim();
        if (!nt) { i++; continue; }
        if (/^esac\b/.test(nt)) break;
        nt = nt.replace(/;;\s*$/, '').trim();
        if (nt && /^[^)]*\)/.test(nt) && /\d|^[A-Za-z_*?"'.]/.test(nt) === false) break;
        if (/^[^)]*\)\s*/.test(nt) && !/^fastboot\b/.test(nt) && !/^adb\b/.test(nt) && !/^echo\b/.test(nt) && !/^exit\b/.test(nt) && !/^if\b/.test(nt) && !/^for\b/.test(nt)) {
          // 疑似下一个模式（含 ) ）：若之前的分支没有可见命令，可能是下一个 pattern
          if (/\)\s*$/.test(nt) || /\)\s+\S/.test(nt)) break;
        }
        if (/^;;/.test(nt)) break;
        nodes.push({ kind: 'simple', text: tokens[i].text.trim(), line: tokens[i].line });
        i++;
      }
      items.push({ patterns: patterns, nodes: nodes });
    }
    return { node: { kind: 'case', wordRaw: wordRaw, items: items, line: line }, next: i };
  }

  /* ---------- 求值与执行 ---------- */

  async function expandCollection(listText, line) {
    const expanded = expandText(listText || '', line).trim();
    if (!expanded) fail(line, listText, 'for 列表为空');
    // 尝试路径通配符
    if (/\*|\?/.test(expanded)) {
      const items = [];
      const rawItems = tokenize(expanded);
      for (const rawItem of rawItems) {
        if (/\*|\?/.test(rawItem)) {
          const norm = normPath(rawItem, line);
          const slash = norm.lastIndexOf('/');
          const dir = slash >= 0 ? norm.slice(0, slash) : romDir;
          const pat = slash >= 0 ? norm.slice(slash + 1) : norm;
          let files = [];
          if (typeof fileApi.glob === 'function') {
            try { files = await fileApi.glob(pat, dir || romDir); } catch (e) { files = []; }
          }
          files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
          if (!files.length) fail(line, listText, '通配符「' + rawItem + '」没有匹配到文件');
          files.sort();
          for (const f of files) items.push(f);
        } else {
          items.push(normPath(rawItem, line));
        }
      }
      return items;
    }
    return tokenize(expanded).map(function (x) { return x; });
  }

  async function evalCondition(condRaw, line) {
    // 支持单个 [ ] 或 [[ ]] 以及 ! 取反
    let cond = expandText(condRaw, line, { allowUnknown: true }).trim();
    if (/^!\s+/.test(cond)) {
      return !(await evalTest(cond.replace(/^!\s+/, ''), line));
    }
    return await evalTest(cond, line);
  }

  async function* executeNodes(nodes) {
    for (let i = 0; i < nodes.length; i++) {
      execCounter++;
      if (execCounter > 200000) fail(nodes[i].line, '', '执行步数超过上限，脚本可能存在死循环');
      const sig = yield* executeNode(nodes[i]);
      if (sig && sig.control) return sig;
    }
    return null;
  }

  async function* executeNode(node) {
    if (node.kind === 'if') {
      for (const br of node.branches) {
        const ok = await evalCondition(br.cond, node.line);
        if (ok) {
          const sig = yield* executeNodes(br.nodes);
          if (sig) return sig;
          return null;
        }
      }
      if (node.elseNodes) {
        const sig = yield* executeNodes(node.elseNodes);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'for') {
      const items = await expandCollection(node.listText, node.line);
      for (const it of items) {
        vars[node.varName.toUpperCase()] = it;
        const sig = yield* executeNodes(node.nodes);
        if (sig) return sig;
      }
      return null;
    }
    if (node.kind === 'case') {
      const word = expandText(node.wordRaw, node.line, { allowUnknown: true }).trim().replace(/^["']|["']$/g, '');
      if (word === '' && /^\$/.test(node.wordRaw.trim())) {
        // 未知变量：无法决定分支
        fail(node.line, node.wordRaw, 'case 的值无法静态确定');
      }
      for (const item of node.items) {
        let matched = false;
        for (const pat of item.patterns) {
          if (pat === '*') { matched = true; break; }
          const re = new RegExp('^' + pat.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
          if (re.test(word)) { matched = true; break; }
        }
        if (matched) {
          const sig = yield* executeNodes(item.nodes);
          if (sig) return sig;
          return null;
        }
      }
      return null;
    }
    if (node.kind === 'simple') {
      return yield* executeSimple(node.text, node.line);
    }
    return null;
  }

  async function* executeSimple(rawText, line) {
    let text = rawText.trim();
    if (!text) return null;
    // 跳过无副作用结构
    if (/^[{}()]$/.test(text)) return null;
    // 变量赋值（可能 & 连接多条）
    const chainParts = splitChain(text);
    if (chainParts.length > 1) {
      let lastSuccess = true;
      for (let ci = 0; ci < chainParts.length; ci++) {
        const part = chainParts[ci];
        if (!part.text) continue;
        const op = part.op;
        if (ci > 0) {
          if (op === '&&' && !lastSuccess) continue;
          if (op === '||' && lastSuccess) continue;
        }
        const r = yield* executeSegment(part.text, line);
        if (r && r.control) return r;
        lastSuccess = r ? r.success : true;
      }
      return null;
    }
    return yield* executeSegment(text, line);
  }

  async function* executeSegment(text, line) {
    let s = text.trim();
    if (!s) return { success: true };

    // 赋值
    if (/^(?:export\s+|local\s+)?[A-Za-z_][A-Za-z0-9_]*=/.test(s)) {
      assignVar(s, line);
      return { success: true };
    }
    if (/^(export|local|declare|typeset|readonly)\b/.test(s)) {
      const parts = s.split(/\s+/);
      for (let i = 1; i < parts.length; i++) assignVar(parts[i], line);
      return { success: true };
    }

    // 独立测试命令 [ ... ]
    if (/^\[\s/.test(s) || /^\[\[/.test(s)) {
      const ok = await evalCondition(s, line);
      return { success: ok };
    }
    if (s === 'true' || s === ':') return { success: true };
    if (s === 'false') return { success: false };

    // exit / return
    let em = s.match(/^exit(?:\s+(\d+))?$/);
    if (em) return { control: 'exit', code: Number(em[1] || 0) };
    if (/^return\b/.test(s)) return { control: 'return' };

    // 函数调用（简单情况下）
    const firstWord = tokenize(s)[0] || '';
    if (functions.has(firstWord)) {
      const args = tokenize(s).slice(1);
      localArgsStack.push(args);
      const sig = yield* executeNodes(functions.get(firstWord));
      localArgsStack.pop();
      if (sig && sig.control === 'return') return { success: true };
      if (sig) return sig;
      return { success: true };
    }

    // 未定义变量作为命令 → 报错
    if (/^\$(?:\{|[A-Za-z_])/.test(s) && !/^\$\*|^\$@|^\$[1-9]/.test(s)) {
      fail(line, s, '命令由无法静态求值的变量构成');
    }

    // 管道：处理每段；刷写命令段照常解析，过滤段忽略
    const pipes = splitPipes(s);
    if (pipes.length > 1) {
      for (const seg of pipes) {
        const r = yield* executeSegment(seg, line);
        if (r && r.control) return r;
      }
      return { success: true };
    }

    // 去掉重定向
    const clean = stripRedirections(s);
    if (!clean) return { success: true };

    // 展开变量前，先解析命令名
    let expanded;
    try {
      expanded = expandText(clean, line);
    } catch (e) {
      // 允许对输出重定向类命令宽容？不，按要求报错
      throw e;
    }
    const tokens2 = tokenize(expanded);
    if (!tokens2.length) return { success: true };
    const bin = binOf(tokens2[0]);

    if (bin === 'echo' || bin === 'printf' || bin === 'cat' || bin === 'grep' || bin === 'sed' ||
        bin === 'awk' || bin === 'cut' || bin === 'head' || bin === 'tail' || bin === 'tr' ||
        bin === 'find' || bin === 'test' || bin === 'cd' || bin === 'pwd' || bin === 'mkdir' ||
        bin === 'rm' || bin === 'cp' || bin === 'mv' || bin === 'chmod' || bin === 'set' ||
        bin === 'shift' || bin === 'trap' || bin === 'umask' || bin === 'sync' || bin === 'ls' ||
        bin === 'dirname' || bin === 'basename' || bin === 'readlink' || bin === 'realpath' ||
        bin === 'getprop' || bin === 'stat' || bin === 'sleep' && false) {
      return { success: true };
    }

    if (bin === 'sleep') {
      const ms = (Number(tokens2[1]) || 0) * 1000;
      if (ms > 0) {
        const last = steps.length ? steps[steps.length - 1] : null;
        if (!(last && last.type === 'reboot' && isSwitchTarget(last.target))) {
          const st = { type: 'wait', ms: ms, risk: 'LOW' };
          steps.push(st);
          yield { type: 'step', step: st };
        }
      }
      return { success: true };
    }

    if (bin === 'unzip' || bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr') {
      if (bin === 'zstd' || bin === '7z' || bin === '7za' || bin === '7zr') {
        fail(line, s, '宿主执行器不支持 ' + bin + ' 解压（仅支持 zip/tar/gz）');
      }
      const args = tokens2.slice(1);
      let archive = '';
      let outDir = '';
      for (let i = 0; i < args.length; i++) {
        if (args[i] === '-d' && i + 1 < args.length) { outDir = args[++i]; continue; }
        if (args[i].charAt(0) === '-') continue;
        if (!archive) archive = args[i];
      }
      if (!archive) fail(line, s, 'unzip 缺少压缩包');
      const st = {
        type: 'decompress', format: 'zip',
        inputFile: normPath(archive, line),
        outputDir: outDir ? normPath(outDir, line) : normPath(archive, line).replace(/\.[^.\/]+$/, ''),
        risk: 'MEDIUM'
      };
      steps.push(st);
      yield { type: 'step', step: st };
      return { success: true };
    }

    if (bin === 'fastboot' || bin === 'adb') {
      const st = makeStep(tokens2, line, clean);
      if (!st) return { success: true };
      // 通配符镜像展开
      if (st.type === 'flash' && /\*|\?/.test(st.file || '')) {
        const norm = st.file;
        const slash = norm.lastIndexOf('/');
        const dir = slash >= 0 ? norm.slice(0, slash) : romDir;
        const pat = slash >= 0 ? norm.slice(slash + 1) : norm;
        let files = [];
        if (typeof fileApi.glob === 'function') {
          try { files = await fileApi.glob(pat, dir || romDir); } catch (e) { files = []; }
        }
        files = (files || []).map(function (f) { return String(f).replace(/\\/g, '/'); });
        if (!files.length) fail(line, s, '通配符「' + st.file + '」没有匹配到文件');
        files.sort();
        const seen = new Set();
        for (const f of files) {
          const key = f.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          let partName = st.partition;
          if (/\*|\?/.test(partName)) {
            partName = f.substring(f.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
          }
          const st2 = Object.assign({}, st, { partition: partName, file: f, imagePath: f });
          st2.raw = 'fastboot' + (st.prefixParams ? ' ' + st.prefixParams : '') +
            ' flash ' + partName + ' ' + f + (st.params ? ' ' + st.params : '');
          steps.push(st2);
          yield { type: 'step', step: st2 };
        }
        return { success: true };
      }
      steps.push(st);
      yield { type: 'step', step: st };
      return { success: true };
    }

    // 其它命令：静态未知的命令如果是普通 shell 工具则忽略；
    // 但形似刷写工具/脚本调用却无法解析时按契约报错。
    if (/^(fastboot|adb)/i.test(bin)) fail(line, s, '无法解析的 fastboot/adb 命令');

    // 脚本/可执行调用（例如 ./flash.sh、tools/bin）若涉及刷写无法判断 → 报错
    if (/^\.\//.test(tokens2[0]) || /\.(sh|bat|cmd|exe)$/i.test(tokens2[0])) {
      fail(line, s, '不支持外部脚本/可执行调用');
    }
    // 其余 shell 命令忽略
    return { success: true };
  }

  /* ---------- 顶层执行（带函数调用支持） ---------- */

  const top = parseList(0, null);
  const topNodes = top.nodes;

  let pc = 0;
  while (pc < topNodes.length) {
    const node = topNodes[pc];
    const sig = yield* executeNode(node);
    if (sig) {
      if (sig.control === 'exit') break;
      if (sig.control === 'return') { pc++; continue; }
    }
    pc++;
  }

  if (!steps.length) {
    fail(1, '', '未识别到任何 fastboot/adb 刷写命令');
  }
  return { steps: steps };
}
  root.SkyParserImpls['sh_if_dollar_sub_pipe_dirname'] = parse;
  })();

})(typeof window !== 'undefined' ? window : globalThis);
