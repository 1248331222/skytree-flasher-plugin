# 天树刷机插件

本仓库保存天树刷机插件的更新元数据、安装包和展开的插件源码。

- `update.json`：更新信息（版本、versionCode、sha256、下载地址）。
- `tianshu-flash-plugin.zip`：插件安装包。
- `index.html`、`js/`、`styles.css` 等：插件源码（与安装包内一致）。
- `docs/parser-guide.md`：解析器开发指南（插件内置文本见 `js/core/guide.js`，两者内容一致）。

插件「关于 → 插件更新」通过宿主自更新 API 读取 `update.json`，下载并校验压缩包后安装。
