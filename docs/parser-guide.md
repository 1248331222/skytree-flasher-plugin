# 天树刷机 · 解析器开发指南

本指南写给**给天树刷机写解析器的 AI / 开发者**。读完本指南 + 拿到一个脚本 + 拿到特征键名，你就能产出一个可直接安装的解析器 `.js` 文件。

> 解析器运行在 Dioxamine 插件 WebView（纯 JS，无 Node、无文件系统直接访问）。不要用 `require`、`import`、`fs`、`process` 等 Node API。

---

## 1. 解析器命名（特征键）

- 解析器文件名 **必须** 是 **特征键** + `.js`：`bat_nested_for_if_percent_indirect.js`。
- 特征键由插件内置的 **特征分类组合器** 根据**脚本内容语法特征**组合得出，常见类别与变体：

| 脚本 | 类别 | 变体 |
| --- | --- | --- |
| BAT | loop | `for` / `for_f` / `nested_for` |
| BAT | condition | `if` |
| BAT | branch | `goto` / `call` / `interactive` |
| BAT | variable | `percent` / `delayed` |
| BAT | tool_ref | `direct` / `indirect` / `prefixed` |
| BAT | decompress | `zstd` / `p7zip` / `unzip` |
| SH | loop | `for` / `cfor` / `while` |
| SH | condition | `if` / `case` |
| SH | function_def | `defined` |
| SH | expansion | `dollar_sub` / `backtick` / `dollar_brace` |
| SH | structure | `pipe` / `redirect` |
| SH | path_util | `dirname` |
| SH | decompress | `zstd` / `p7zip` / `unzip` |

- 特征键 = `脚本类型` + 按类别顺序命中的**非 none** 变体：`bat_for_if_percent`、`sh_if_dollar_sub_pipe_dirname`。
- 插件已内置 22 个特征键解析器（由通用 BAT/SH 解析器派生）。**匹配不到对应特征键的解析器时不兜底**，会提示「未匹配到解析器 `<特征键>`，请安装或开发 `<特征键>.js`」，并允许复制 AI 提示词。
- 特征键是算出来的：不要自己起名字，用插件给出的特征键。

## 1.1 宿主版本与职责边界

- 目标宿主：**必须**是 Dioxamine 增强版 **v0.0.7+**（包名 `io.github.rhythmcache.dioxamine.enhanced`，versionCode 10007）；插件 `plugin.json` 的 `minAppVersionCode` 为 10007。不同宿主版本支持的 fastboot 能力不同，解析器要按目标宿主版本处理（见下）。
- 解析器只负责把脚本翻译成 `Step[]`。**参数执行**（`--disable-verity` / `--disable-verification` 改写 vbmeta、`-S` 分块、`--slot` 换槽位、`-w`、`--force` 等）**由宿主的 `fastboot.exec(argv)` 完成**，解析器不要自己改镜像或算分块。
- 宿主版本差异：
  - v0.0.36 起：`--slot=other` / `--set-active=other` 已支持（需设备返回 `current-slot` 与 `slot-count`）；新增刷前检查（见下）。
  - v0.0.37 起：`exec` 支持 `flashall [directory]` / `update <zip>`（`android-info.txt` 校验、AOSP `images` 表、主/副槽、`super_empty.img` 动态分区与 `update-super`/resize、fastbootd 自动重连）、`flash:raw`、boot 重打包（`boot KERNEL [RAMDISK [SECOND]]`、`bootFile` 的 `-b/-c/--dtb/--ramdisk` 等，header v0-v4）和 `format[:fs[:size]]`（真正调用 `mke2fs` / `make_f2fs`，仅支持 ext4/f2fs，缺失生成器或类型不支持报 `FORMAT_UNSUPPORTED`）；`flash <partition>` 省略文件名复用设备上已 stage 的镜像，裸 `boot` 启动已 stage 镜像，`fetch <partition> <destPath>` 输出文件改为必填。新增错误码 `ANDROID_INFO_MISMATCH`、`ZIP_INVALID`、`BOOT_IMAGE_INVALID`、`FORMAT_UNSUPPORTED`。
  - v0.0.36 及更早宿主：上述 v0.0.37 的命令/参数会报 `UNSUPPORTED_ARG`（v0.0.36 的 `format` 会降级为 `erase` 并给出警告）。
- 解析器遇到宿主不支持的脚本要：按已支持的命令拆成 `erase`/`flash`/`reboot` 等步骤，或直接放弃解析并说明原因，**不要把参数原样塞进步骤指望生效**。目标宿主是 v0.0.37+ 时，可以直接生成对应命令的 `raw` 步骤（`raw` 字段写完整命令）。
- 宿主 v0.0.36 起 `fastboot.exec` 的刷前检查与行为（解析器不要绕过，按需在脚本里保留对应命令即可）：
  - 刷前会查询 `partition-type` / `partition-size` / `is-logical`：分区不存在报 `PARTITION_NOT_FOUND`；逻辑分区不在 fastbootd 时刷写报 `FASTBOOTD_REQUIRED`（脚本需先 `fastboot reboot fastboot` 进入 fastbootd）；镜像大于分区且未加 `--force` 报 `IMAGE_TOO_LARGE`。v0.0.37 起逻辑分区不做 `partition-size` 比较，`--force` 同时跳过大小检查与 fastbootd 门控。
  - `-w` 等价于依次执行 `erase userdata`、`erase cache`、`erase metadata`（`flashall`/`update` 的 `-w` 还包含 `update-super:wipe`），**不要再单独追加 `fastboot erase metadata`**。
  - `format[:fs[:size]]`：v0.0.37 起按 AOSP 真正格式化（调用 `mke2fs` / `make_f2fs` 生成镜像后刷入）；v0.0.36 会降级为 `erase` 并给出警告。
  - 不传 `--slot` 时，`has-slot=yes` 的分区会按设备当前槽位自动补后缀；脚本里已写 `_a`/`_b`/`_ab` 的分区名保持原样。

## 2. 解析器接口

```javascript
// 推荐写法
export async function* parse(content, ctx) {
  yield { type: 'step', step: { type: 'flash', partition: 'boot', file: ctx.romDir + '/boot.img' } };
}

// 或（返回步骤数组 / 带 steps 的对象 / Promise 均可）
export async function parse(content, ctx) {
  return { steps: [ /* ... */ ] };
}

// 也支持 CommonJS
module.exports = { parse: async function (content, ctx) { return { steps: [] }; } };
```

- `content`：脚本文本（string）
- `ctx`：上下文对象
  - `ctx.romDir`：脚本所在目录绝对路径
  - `ctx.scriptPath`：脚本文件绝对路径
  - `ctx.extraArgs`：**保留字段，通常为空**。参数输入框在解析完成后才出现，用户填写的参数通过占位符替换注入步骤字段，不要依赖它接收输入。
  - `ctx.fileApi`：文件系统 API
    - `fileApi.glob(pattern, baseDir) -> Promise<string[]>`（返回匹配文件的绝对路径）
    - `fileApi.exists(path) -> Promise<boolean>`
    - `fileApi.read(path) -> Promise<string>`
    - `fileApi.list(path) -> Promise<entry[]>`

### 交互式

需要用户选择的脚本（如 `set /p` 抉择）：

```javascript
const choice = yield { type: 'choice', prompt: '请选择刷写方式', options: ['刷 boot_a', '刷 boot_b'] };
// choice 是用户选择的 0 基索引
if (choice === 0) { yield { type: 'step', step: { type: 'flash', partition: 'boot_a', file: '...' } }; }
```

## 3. 步骤对象（Step）

```javascript
{
  type: 'flash',              // flash | erase | reboot | set_active | format | raw | wait | wait_reconnect | confirm | decompress
  partition: 'boot',          // flash/erase/format 用
  file: '/sdcard/rom/images/boot.img', // flash 用：镜像绝对路径
  prefixParams: '--disable-verity --disable-verification', // 可选：放在 flash 之前
  slot: 'a',                  // set_active 用
  target: 'bootloader',       // reboot 用：system / recovery / bootloader / fastboot
  command: 'getvar:all',      // raw 用
  ms: 1500,                   // wait 用
  label: '刷写 boot',         // 展示名（可选）
  safe: false,                // 危险步骤标记（仅作风险提示，执行前不再弹窗）
  raw: 'fastboot flash boot /sdcard/rom/boot.img', // 可选：必须是可以直接执行的完整命令（raw 步骤会优先用它）
  placeholder: '%*',          // 可选：占位符，输入参数后合并进 prefixParams / raw
  params: '--skip-reboot'            // 可选：放在 flash 命令「之后」的附加参数
}
```

**字段语义（与执行器一致，务必照此写）**：

| 字段 | 位置 / 含义 |
| --- | --- |
| `prefixParams` | 放在 fastboot **动作之前**：`fastboot <prefixParams> flash <分区> <文件>`；例 `--disable-verity --disable-verification`、`-S 64M`、`--slot=a` |
| `params` | 放在 **flash 命令之后**：`fastboot flash <分区> <文件> <params>` |
| `raw`（`raw` 步骤） | **必须是可直接执行的完整命令**（如 `fastboot delete-logical-partition x`）；执行器优先取 `raw`，没有才用 `command` |
| `command`（`raw` 步骤） | 也可写 wire 形式（如 `delete-logical-partition:x`）或 CLI 文本 |
| `adapter: 'adb'`（`raw` 步骤） | 表示该步骤走 `adb.shellExec`，不走 fastboot |
| `placeholder` | 可选占位符（`%*`、`%1`、`$*` 等）；输入参数后替换，并合并进 `prefixParams`（flash/erase/format）或 `raw`（raw 步骤）；替换完成后该字段会被移除，空输入时为空的前缀/附加参数等字段也会被省略 |

**步骤必填字段**：`flash` 必须 `partition` + `file`（绝对路径）；`erase`/`format` 必须 `partition`；`set_active` 必须 `slot`（或 `partition`）；`reboot` 的 `target` 默认 `system`。`safe: true` 现在只作为风险标记保留，**执行前不再弹窗确认**；`erase`/`format`/`set_active`/`oem`/`flashing` 仍建议设 true 供展示/日志使用。

**自动行为与其它步骤**：

- `reboot` 到 `bootloader` / `fastboot` 后，`SkySteps.prepare` 会自动插入 `wait_reconnect`；解析器**不要自己生成**。
- `decompress`：`inputFile` 必填，`format` 目前支持 `zip` / `zstd` / `7z`（`zstd`/`7z` 还需宿主 `archive.detect` 支持）；输出位置用 `outputDir` 或 `outputFile`。
- `wait`：`ms` 毫秒；`confirm`：`label` / `message`，执行时自动通过、不再弹窗。
- **`flash_check` 默认删除**：线刷页步骤列表中，`raw` / `command` 含 `flash_check` 的步骤（如 `fastboot oem flash_check %ROM_HWC%`）解析后默认标记为已删除、执行时跳过；用户可在步骤列表点「还原」恢复执行。
- **空输入默认不输出占位符**：所有文本字段（`partition`/`file`/`imagePath`/`slot`/`target`/`command`/`raw`/`label`/`prefixParams`/`params`/`placeholder`，以及 `decompress` 的 `inputFile`/`outputDir`/`outputFile`/`format`）都会参与替换；替换后为空的 `prefixParams`/`params`/`placeholder` 等字段会被省略，步骤列表和执行命令中不出现 `%*`、`%1`、`$*` 等占位符。

> 宿主 v0.0.7 起，执行器通过 `fastboot.exec(argv)` 执行步骤，`prefixParams`（放在 flash 之前）与 `params`（放在 flash 之后）中的参数（`--disable-verity`、`--disable-verification`、`-S 64M`、`--slot` 等）会被宿主按 AOSP fastboot 语义处理。解析器不需要自己改写镜像或计算分块。

### 关键要求

1. **真实绝对路径**：`flash` 步骤的 `file` 必须是绝对路径，用 `ctx.romDir` 拼好，或用 `fileApi.glob()` 展开通配符得到真实文件路径。步骤列表拿到就能刷，不再二次找文件。
2. **通配符展开**：`for %%f in (*.img)` / `flash boot *.img` 必须展开成多个步骤。
3. **条件判断**：`if exist` / `if [ -e ... ]` 要按实际分支展开为确定步骤。
4. **占位符保留**：`%*`、`%1`-`%9`、`$@`、`$1`-`$9` 不要自行替换。`flash`/`erase`/`format` 建议放在 `placeholder` 或 `prefixParams`，`raw` 步骤放在 `placeholder` 或 `raw`；前端输入参数后会实时替换，并把 `placeholder` 合并进 `prefixParams`（flash/erase/format）或 `raw`（raw 步骤），随后移除 `placeholder` 字段；输入为空时步骤里不残留任何占位符内容。**仅把 `%*` 写在 flash 步骤的 `raw` 里不会进入执行参数**。
5. **不降级**：解析不出就返回空步骤 + 在 `label`/提示里说明，不要猜。
6. **只解析，不执行**：解析器绝不能调用任何设备/网络 API。
7. **参数放对位置**：命令动作之前的 flag 放 `prefixParams`，flash 之后的放 `params`；不要自己改写镜像（verity）、算分块（`-S`）或换槽位（`--slot`），这些由宿主 `exec` 处理。
8. **raw 必须可执行**：`raw` 步骤的 `raw` 字段不能写省略形式（如 `fastboot flash boot ...`），否则执行器会照原样执行失败。

## 4. 风险等级

| 分区 / 操作 | 风险 |
| --- | --- |
| `erase` / `format` / `-w` / `oem` / `flashing` | `HIGH` |
| `flash` 普通分区（boot、system、super…） | `MEDIUM` |
| `xbl` / `xbl_config` / `abl` / `bootloader` / `preloader_raw` / `modem` / `tz` / `hyp` / `devcfg` | `CRITICAL` |
| `reboot` | `LOW` |

`erase`、`format`、`set_active`、`oem`、`flashing` 建议设 `safe: true` 作为风险标记（执行器不再因此弹窗）。`-w`（清数据）写成 `{ type: 'raw', command: '-w' }`，应设 `safe: true`、`risk: 'HIGH'`。

## 5. 完整示例：最小 BAT 直刷解析器

```javascript
// bat_direct.js
export async function parse(content, ctx) {
  const steps = [];
  const lines = String(content).split(/\r?\n/);
  for (let line of lines) {
    line = line.trim();
    if (!line || line.startsWith('::') || /^REM\b/i.test(line)) continue;
    const m = line.match(/^fastboot\s+flash\s+(\S+)\s+(\S+)/i);
    if (m) {
      let file = m[2].replace(/\\/g, '/');
      if (file[0] !== '/') file = (ctx.romDir || '').replace(/\/+$/, '') + '/' + file;
      if (/\*|\?/.test(file)) {
        const slash = file.lastIndexOf('/');
        const dir = file.substring(0, slash);
        const pat = file.substring(slash + 1);
        const files = await ctx.fileApi.glob(pat, dir);
        for (const f of files) steps.push({ type: 'flash', partition: m[1], file: f, safe: false, risk: 'MEDIUM' });
      } else {
        steps.push({ type: 'flash', partition: m[1], file, safe: false, risk: 'MEDIUM' });
      }
      continue;
    }
    // 带前缀参数的 flash（--disable-verity / -S 64M / --slot=a）
    const fm = line.match(/^fastboot\s+((?:--?\S+\s+(?!flash\b)\S+\s*|--(?:disable-verity|disable-verification)\s+)*)flash\s+(\S+)\s+(\S+)/i);
    if (fm) {
      let p = fm[3].replace(/\\/g, '/');
      if (p[0] !== '/') p = (ctx.romDir || '').replace(/\/+$/, '') + '/' + p;
      steps.push({ type: 'flash', partition: fm[2], file: p, prefixParams: (fm[1] || '').trim() || undefined, safe: false, risk: 'MEDIUM' });
      continue;
    }
    const r = line.match(/^fastboot\s+reboot(?:\s+(\S+))?/i);
    if (r) steps.push({ type: 'reboot', target: r[1] || 'system', risk: 'LOW' });
  }
  return { steps };
}
```

> 上面只是演示；实际按脚本格式实现更完整的解析。重点是把 flag 放进 `prefixParams`（或 `params`），**不要自己处理 verity/分块**。

## 5.1 脚本与镜像路径

插件用**真实路径**读取脚本（插件内文件浏览器选择，不复制到沙盒）。解析器拿到的：

- `ctx.scriptPath` = 脚本真实绝对路径（如 `/sdcard/rom/flash_all.bat`）
- `ctx.romDir` = 脚本所在真实目录（如 `/sdcard/rom`）

**镜像地址一律以 `ctx.romDir` 为基准**：脚本里写 `boot.img` → `/sdcard/rom/boot.img`；写 `images\boot.img` → `/sdcard/rom/images/boot.img`；写 `%~dp0images\boot.img` / `$(dirname $0)/images/boot.img` 同样解析到同一目录。**不要用插件沙盒目录。**

## 6. 安装与调试

- 把解析器保存为 `<特征键>.js`，在「线刷页 → 解析器管理」中**文件安装**或**直链安装**。
- 外部解析器保存在应用沙盒 `parsers/` 目录，直接加载执行（**默认信任**）。
- 同一特征键下，外部解析器覆盖内置解析器；卸载外部解析器后恢复内置。
- 当前插件内置 22 个特征键解析器（来自 `解析器/*.js` 打包成 `js/parsers/builtin.js`）；未匹配到的特征键不做兜底。
- 安装后回到线刷页重新点「解析」。

## 7. 给 AI 的提示词模板

```text
你是「天树刷机」插件（Dioxamine WebView JS 环境）的解析器开发者。
请严格照以下《解析器开发指南》编写一个解析器：

【待开发解析器名（特征键）】<特征键>
【目标脚本内容】
<脚本完整文本或关键片段>

要求：
1. 解析器文件名必须为 <特征键>.js，导出 parse(content, ctx)；
2. 通配符用 ctx.fileApi.glob() 展开为真实绝对路径；
3. 相对路径用 ctx.romDir 拼接；占位符（%*、$@ 等）保留不自行替换；
4. 输出步骤对象格式严格按指南的 Step 模型（type/partition/file/prefixParams/target/...）；
5. 仅返回 .js 文件完整代码，不要解释。

《解析器开发指南》全文：
<此处自动附上本指南内容>
```
