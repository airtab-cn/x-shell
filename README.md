# x-shell

适用于 macOS 和 Windows 的本地桌面终端。支持本地 Shell、SSH、SFTP、VNC、分屏输入同步和会话专属快捷命令。

## 启动开发版

安装 Node.js 20 或更新版本和 Rust stable。macOS 需要 Xcode Command Line Tools。Windows 需要 Visual Studio 的 C++ 桌面开发工具、Microsoft Edge WebView2 Runtime 和 OpenSSL 源码构建所需的 Perl。

从项目目录运行：

```sh
npm ci
npm run dev
```

`npm run check` 检查 TypeScript。开发入口构建静态界面并直接运行 Rust 桌面程序。平时运行只有桌面程序、系统 WebView 和打开的本地 Shell。首次构建需要编译 Rust、SQLCipher 和 OpenSSL 依赖。

## 架构

- React 和 xterm 负责桌面工作区、终端显示、快捷命令和分屏交互。Tauri 2 使用 macOS 的 WKWebView 和 Windows 的 WebView2。
- `crates/connection` 独立管理会话生命周期、原生 PTY、russh SSH 连接及 SFTP。终端输出使用二进制通道和每会话限流。
- `src-tauri` 提供桌面命令、系统文件对话框、剪贴板及加密数据存储。

## 工作区

- 单击左侧会话来选中，双击或按回车新开一条 SSH 连接。同一会话可以同时开多个标签，右键可以编辑或删除已保存的会话。
- macOS 用 `⌘ + T`，Windows 用 `Ctrl + T` 打开新建连接。SSH 打开终端，SFTP 打开独立文件标签，VNC 打开远程桌面。SSH 和 SFTP 可以复用已保存的 SSH 会话。
- 新建连接提供主机、端口、用户名和密码。SSH 和 SFTP 也可复用保存的密码或私钥。VNC 凭据由服务器的认证方式决定。
- VNC 默认端口为 5900。服务器可能使用未加密的传输，请在受信任的网络使用。远程桌面由 [noVNC 1.7.0（MPL 2.0）](https://github.com/novnc/noVNC/tree/v1.7.0) 渲染。

- 每个 Shell 的快捷命令固定在窗格底部。点击别名填入命令，右键可编辑或删除，按回车执行。可在设置的「终端」页调整 `rm` 快捷命令的二次确认。
- 使用顶部的分屏按钮选定布局和第二个 Shell。同步开关作用于当前标签页的活动窗格。
- 右键会话标签可复制连接，或关闭当前、左侧、右侧或所有会话。标签和分屏窗格关闭前都需确认。
- 终端默认保留 2,000 行回看记录。可在「设置 → 终端」选择 500、1,000、2,000 或 4,000 行。
- SSH 窗格标题栏中的文件图标打开 SFTP。「设置 → 外观」的窗口背景滑块在无图片时从纯黑调到纯白，有图片时控制图片透明度。选择新图片后从 0% 透明度开始。
- 「设置 → 外观」可通过取色或输入 HEX 色值自定义主题色，重置后恢复品牌红色 `#FF2534`。
- 「设置 → 快捷键」支持录入组合键、检查冲突和恢复默认。已信任的主机指纹用于核验 SSH 或 SFTP 服务器身份。
- 「设置 → 终端」可分别调整默认输出和手动输入回显的文字颜色。「设置 → 关键词高亮」可设置颜色和关键词，不区分大小写。

## 本地数据

会话、快捷命令、主机信任记录、设置和选择保存的凭据保存在 SQLCipher 数据库中。新版使用当前系统用户的本地密钥文件 `x-shell.key`，启动无需解锁钥匙串。密钥和数据库都属于本机工作区，跨电脑迁移请使用带独立密码的会话备份。私钥保留在用户选择的位置。背景图片转换为 JPEG 后保存在同一数据目录的 `background.jpg`，更换时覆盖，移除时删除。

- macOS 使用 `~/Library/Application Support/local.xshell.desktop/data/x-shell.db`。
- Windows 使用 `%APPDATA%\local.xshell.desktop\data\x-shell.db`。

使用 `npm run dev -- --user-data-dir=/absolute/path` 可以设置独立的数据目录。升级时，应用尝试在后台读取系统凭据库中的旧密钥。如果需要交互授权，旧数据库和旧密钥会保留，应用使用同一目录下独立的 `x-shell-local.db` 和 `x-shell-local.key` 启动，可添加会话或导入加密备份。

新版使用独立的数据库。旧版的数据库和密钥文件仍保存在原来的 `x-shell/data` 目录，如需迁移应同时保留这两个文件。

## 在电脑之间迁移 SSH 会话

在旧电脑打开「设置 → 会话迁移 → 导出会话」，设置至少 12 个字符的导出密码，并保存 `.xshell` 文件。在新电脑打开同一页面，选择「导入会话」，选中备份文件，输入该密码后开始导入。macOS 和 Windows 使用相同的备份格式。

备份包含账号密码类型的 SSH 会话配置和已保存的 SSH 登录密码。原来未保存密码的会话仍在连接时输入密码。导入会保留已有会话，同一份备份可重复导入。新电脑首次连接时仍需核对主机指纹。
