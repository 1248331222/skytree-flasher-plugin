# 天树刷机插件在线更新源

本仓库保存天树刷机插件的更新元数据和安装包。

- `update.json`：更新信息（版本、versionCode、sha256、下载地址）。
- `tianshu-flash-plugin.zip`：插件安装包。

插件「关于 → 插件更新」通过宿主自更新 API 读取 `update.json`，下载并校验压缩包后安装。
