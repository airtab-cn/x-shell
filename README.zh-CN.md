# x-shell

[English](README.md) · [下载安装](https://github.com/airtab-cn/x-shell/releases/latest) · [提交问题](https://github.com/airtab-cn/x-shell/issues)

x-shell 是适用于 macOS 和 Windows 的桌面终端，将本地 Shell、SSH、SFTP 和 VNC 集成在同一个多标签工作区。Rust 核心负责连接与会话，Tauri 使用操作系统的 WebView 绘制界面。

## 界面截图

![x-shell 主工作区，显示会话分组、SSH 双窗格、同步输入和快捷命令](docs/screenshots/workspace.zh-CN.png)

截图来自 macOS 上的 x-shell 工作区，使用演示会话。点击下方图片可查看原图。

| 新建连接 | 设置 |
| --- | --- |
| [![新建连接窗口，显示 SSH、SFTP、VNC 和可搜索的会话分组](docs/screenshots/new-connection.zh-CN.png)](docs/screenshots/new-connection.zh-CN.png) | [![外观设置，显示语言、主题、主题色和窗口背景选项](docs/screenshots/settings.zh-CN.png)](docs/screenshots/settings.zh-CN.png) |

## 安装

| 平台 | 安装包 | 安装方式 |
| --- | --- | --- |
| macOS，Apple Silicon 和 Intel | [通用 DMG](https://github.com/airtab-cn/x-shell/releases/download/v1.1.4/x-shell_1.1.4_universal.dmg) | 打开 DMG，将 x-shell 拖入「应用程序」，再启动已安装的应用。 |
| Windows x64 | [NSIS 安装程序](https://github.com/airtab-cn/x-shell/releases/download/v1.1.4/x-shell_1.1.4_x64-setup.exe) | 双击安装程序完成安装，从开始菜单启动。界面使用 Microsoft Edge WebView2。 |

可通过[发布页的校验值](https://github.com/airtab-cn/x-shell/releases/download/v1.1.4/SHA256SUMS)检查安装包。macOS 版采用临时签名，尚未进行 Apple 公证。Windows 安装包当前未使用 Authenticode 签名。系统可能显示 Gatekeeper 或 SmartScreen 提示。应用内更新使用独立签名，安装前由 x-shell 校验。

## 功能

| 功能 | 使用方式 |
| --- | --- |
| 本地终端 | macOS 使用用户默认 Shell，Windows 使用 PowerShell。终端支持查找、剪贴板操作、回看记录，以及独立设置输入和输出的颜色。 |
| 会话管理 | 保存 SSH、SFTP 或 VNC 的主机、端口和认证设置。侧栏支持搜索、折叠分组和收起窄栏。单击选择，双击连接。同一会话能分配到多个分组，也能重复打开为独立标签。 |
| 会话分组 | 输入内容搜索分组，并以标签形式选择多个分组。找不到时按回车暂存新分组，保存会话后自动创建和归类。未选分组时，会话显示在根目录。 |
| SSH 和 SFTP | SSH 支持密码和私钥认证。首次连接时可核对服务器指纹。网络中断后，SSH 终端会自动重试，并在原窗格打开新的远程 Shell。SFTP 可以在独立标签打开，也可从 SSH 窗格打开文件面板，浏览远程目录、上传和下载文件、查看进度及取消传输。 |
| VNC | 在独立标签中打开远程桌面，默认端口为 5900，所需凭据由服务器的认证方式决定。服务器使用明文 VNC 时，建议从可信网络或 VPN 连接。 |
| 终端分屏 | 把已打开的会话排列在一起，已断开的会话也会显示。左右分屏每行最多 4 个，上下分屏每列最多 4 个。应用记住上次的布局和两个方向各自的数量。只有两个窗格时仍可拖动分隔线调整比例。 |
| 同步输入 | 在分屏视图开启同步后，同一视图中已连接的本地终端和 SSH 会话会收到相同的键盘输入和粘贴内容。同步默认关闭。 |
| 快捷命令 | 每个 Shell 窗格底部以闪电图标开头，后面显示命令别名。已保存的 SSH 会话各自关联一组命令。点击别名把实际命令填入终端，按回车执行。右键可编辑或删除。以 `rm` 开头的快捷命令默认需要二次确认，可在「设置 → 终端」修改。 |
| 标签操作 | 右键标签可复制会话，或按实际情况关闭当前、左侧、右侧或全部会话。删除会话或分组、关闭连接前会要求确认。 |
| 外观与语言 | 支持深色、浅色、跟随系统、自定义主题色和背景图片。选中图片时，滑块调节窗口背景透明度。无图片时，滑块让背景从黑色过渡到白色。界面支持 32 种语言，服务器输出和手动输入的命令保留原文。 |
| 终端设置 | 可调整字体、光标、输入与输出颜色、回看行数和快捷键。可自定义不区分大小写的关键词高亮，默认规则包含 `success`、`error` 和 `warning`。 |

按住鼠标左键拖动分组或会话即可调整顺序。将会话拖到其他分组标题可移动到该组，拖到组内某一行附近可指定位置。同一会话属于多个分组时，移动只改变拖起的分组归属。移到根目录前，需要先移除其他分组归属。手动顺序会跨重启保存。在「设置 → 会话排序」选择规则可重新排序。默认分组按创建时间升序，组内会话按名称升序。

macOS 按 **⌘T**，Windows 按 **Ctrl+T** 打开新建连接。macOS 按 **⌘⇧T**，Windows 按 **Ctrl+Shift+T** 打开本地终端。

主窗口的叉默认最小化窗口，会话继续运行。可以在「设置 → 外观 → 关闭按钮行为」选择「退出应用」。有已连接或正在连接的会话时，确认后才会退出。

在终端中双击文字时，下划线和半角连字符会保留在所选词段中。例如双击 `service=api_gateway-v2,status=success` 里的 `gateway` 会选中 `api_gateway-v2`。其他标点和符号仍作为分隔符。

在「设置 → 终端 → 鼠标」可以开启「鼠标左键双击复制」或「鼠标右键自动粘贴」。两项默认关闭。

## 终端输入与字体

本地终端和 SSH 会话各自排队，按顺序发送输入。每段输入交给本地终端或 SSH 发送层后，应用才继续发下一段。写入卡住时，仅暂停对应会话。分屏同步时，提示显示在受影响的窗格里。收到「输入发送状态不明」后，请先核对终端，再决定是否重新输入。SSH 重连会丢弃旧连接中待发送的输入。同一标签会保留旧输出，并在末尾显示重连提示和新 Shell 的提示符。

浅色背景默认使用黑色文字，输入回显和输出颜色可分别设置。遇到对比度不足的文字时，终端会调整显示颜色，保存的颜色设置不变。左侧会话列表和顶部标签上的绿色在线指示灯会缓慢呼吸，系统开启「减少动态效果」时常亮。

在「设置 → 终端 → 字体」中，选择「系统终端字体」可在 macOS 使用 SF Mono，在 Windows 优先使用 Cascadia Mono，缺少时回退到 Consolas。也可选择本机已安装的等宽字体。切换后会立即更新已打开的终端和设置预览。

右键标签可选择「关闭右侧标签」或「关闭其他标签」。「关闭其他标签」保留你右键点中的标签。确认后才关闭选中的会话。

## JSON 格式化

复制一段纯 JSON 后，在本地终端或 SSH 会话中点击「复制选中内容」旁的花括号按钮。右侧会显示格式化结果，拖动中间的分隔线可以调整宽度。点击「原始」可对照剪贴板原文，点击「复制 JSON」可复制格式化结果。格式化在本机完成，保留长整数和原始字段顺序。

如果末尾缺少闭合引号、花括号或方括号，应用会尝试补齐，并用琥珀色标记新增字符。使用结果前可对照原文核对。需要猜测字段值时，面板会保留原文并显示错误。

## SSH 会话日志

新建或编辑 SSH 会话时，可勾选「记录会话日志」，默认关闭。启用后，每次打开终端连接都会按本机开始时间创建独立文件，命名为 `会话名称-YYYY-MM-DD_HH-mm-ss-SSS.txt`。文件名相同时会自动加数字后缀。跨午夜或在同一窗格内自动重连时，输入和输出继续写入原文件。每行以时间戳和 `IN` 或 `OUT` 开头。

在「设置 → 终端 → 会话日志」可以更改位置，默认使用应用数据目录下的 `logs`。会话的记录开关和保存目录从下次连接起生效。日志是纯文本，可能包含远程终端里的敏感输入或输出。连接窗口里的登录密码和私钥口令独立处理。

## 本地数据与迁移

会话、保存的登录凭据、分组、快捷命令、信任主机和设置都保存在本机 SQLCipher 数据库中。新工作区自动生成单独的本地密钥文件，启动时无需输入主密码。macOS 上新建的密钥文件只允许当前用户读写。完整备份工作区时，请同时保留数据库与对应密钥。外部 SSH 私钥仍保存在用户原来选择的位置。

| 平台 | 默认数据目录 |
| --- | --- |
| macOS | `~/Library/Application Support/local.xshell.desktop/data` |
| Windows | `%APPDATA%\local.xshell.desktop\data` |

默认数据库为 `x-shell.db`，密钥为 `x-shell.key`。若旧数据库的密钥保存在系统凭据库中且读取需要交互授权，应用会保留旧数据库并打开独立的本地工作区。选中的背景图会复制到数据目录，转换并保存为 `background.jpg`，更换图片会替换该文件。

跨设备迁移时，在旧电脑打开「设置 → 会话迁移 → 导出会话」，设置至少 12 个字符的密码并保存加密的 `.xshell` 文件。在新电脑选择「导入会话」，选中文件并输入同一个密码。备份使用 AES-256-GCM 加密，以 PBKDF2-HMAC-SHA256 派生密钥。迁移范围是账号密码类型的 SSH 会话和其中已保存的登录密码。未保存密码的会话在首次连接时仍会询问。首次连接还需重新核对主机指纹。macOS 和 Windows 使用同一备份格式。

## 架构

```mermaid
flowchart TD
    UI["React 和 TypeScript 工作区"] -->|Tauri IPC| Desktop["Rust 桌面宿主"]
    UI --> Terminal["xterm.js 终端"]
    UI --> Viewer["noVNC 远程桌面"]
    Desktop --> Core["独立 Rust 连接库"]
    Desktop --> Storage["本地 SQLCipher 工作区"]
    Desktop --> Updater["签名更新组件"]
    Core --> PTY["本地 PTY"]
    Core --> Remote["russh SSH 和 SFTP"]
    Core --> VNC["VNC 传输"]
    Updater --> Releases["GitHub Releases"]
```

| 层级 | 职责 |
| --- | --- |
| [src/renderer](src/renderer) | React 渲染工作区和设置，xterm.js 绘制终端，noVNC 渲染远程桌面。终端和 VNC 模块按需加载。 |
| [src-tauri](src-tauri) | Tauri 2 桌面宿主使用 macOS 的 WKWebView 和 Windows 的 WebView2，负责文件对话框、剪贴板、加密存储和应用更新。 |
| [crates/connection](crates/connection) | 独立的 Rust crate，处理会话生命周期、本地 PTY、SSH 认证与主机核验、SFTP 传输和 VNC 字节流。 |
| [发布工作流](.github/workflows/release.yml) | 构建平台安装包并签名，在同一版本发布安装包、更新签名、SHA-256 校验值和多平台更新清单。 |

一个应用窗口承载多个标签。后台标签保留连接和回看记录，当前标签负责显示。终端输出通过二进制通道传输，每条会话有独立的缓冲限制和确认机制。默认回看 2,000 行，可调整为 500、1,000、2,000 或 4,000 行。

## 内存实测

使用 v1.0.0 发布构建，在 Apple M4、32 GB 内存、macOS 15.6 上测试。数据来自空载工作区和空闲的本地 PTY，终端停留在提示符，回看设置为默认 2,000 行，未使用背景图。每个场景稳定后采样三次，表中列出中位数。

| 单应用窗口内的场景 | 终端会话数 | 物理内存占用（MiB） | RSS（MiB） |
| --- | ---: | ---: | ---: |
| 启动后未打开会话 | 0 | 84.4 | 177.8 |
| 1 个单终端标签 | 1 | 167.8 | 209.3 |
| 4 个单终端标签 | 4 | 179.4 | 238.3 |
| 2 个双窗格标签 | 4 | 180.0 | 241.6 |
| 16 个单终端标签 | 16 | 230.0 | 320.5 |
| 8 个双窗格标签 | 16 | 228.2 | 341.5 |

统计范围包括 x-shell 主进程、本地 Shell 子进程，以及本次应用启动对应的 WebKit WebContent、GPU 和 Networking 进程。物理内存取自 `vmmap -summary`，RSS 取自 `ps`，多个进程共用的内存页可能在 RSS 中重复计入。这些分屏数据记录于 v1.0.6 的多会话布局推出前，当时每个分屏标签显示两个终端。表格统计范围是 macOS 上的本地终端，Windows、持续 SSH 输出、SFTP 和 VNC 工作负载需要分别测量。

## 应用内更新

v1.1.4 修复了切换浅色主题后终端文字不清楚的问题，并将绿色在线指示灯集中到会话列表和顶部标签。[v1.1.4 发布说明](https://github.com/airtab-cn/x-shell/releases/tag/v1.1.4)

启动并加载工作区后，应用从 GitHub Releases 检查更新。有新版本时，版本号旁会显示下载图标。在「设置 → 软件更新」中，发现新版本后仍可点击「检查更新」刷新可用版本。点击「下载并安装」会直接升级到页面显示的版本，下载时会显示进度，安装前会校验发布者签名。如有打开的会话，安装前会确认，因为更新后应用会重启。

在同一页面点击「查看更新说明」，可在浏览器中打开 [GitHub 最新发布说明](https://github.com/airtab-cn/x-shell/releases/latest)。v1.0.2 新增了这个入口，并修复了终端末行遮挡和双击选词跨过标点的问题。

macOS 的更新制品是应用归档，Windows 的更新制品是 NSIS 安装程序。本次在隔离的 Mac 上验证了升级到 v1.0.0、更新后重启，以及篡改制品被拒绝。Windows 更新包已构建并校验签名，本次未在 Windows 桌面实测交互式升级。

## 开发与贡献

需要 Node.js 20 或更新版本及 Rust stable。macOS 需安装 Xcode Command Line Tools。Windows 需安装 Visual Studio 的「使用 C++ 的桌面开发」工作负载、Microsoft Edge WebView2 和 Strawberry Perl 等原生 Perl，以构建自带的 OpenSSL。

```sh
git clone https://github.com/airtab-cn/x-shell.git
cd x-shell
npm ci
npm run dev
```

运行 `npm run check` 检查 TypeScript，运行 `cargo test --locked --workspace` 执行 Rust 测试。开发时可通过 `npm run dev -- --user-data-dir=/absolute/path` 隔离测试数据。

本地安装包可通过 `npm run tauri -- build --bundles app,dmg -- --locked` 在 macOS 构建，或通过 `npm run tauri -- build --bundles nsis -- --locked` 在 Windows 构建。生成 macOS 通用包时需安装两种 Apple Rust 目标，并传入 `--target universal-apple-darwin`。

请从最新的 `main` 创建开发分支，完成后提交以 `main` 为目标的 Pull Request。修复问题时请提供复现步骤，涉及平台差异时附上系统与应用版本。合并需要仓库代码所有者审核。

维护者发布时，从已审核合并的 `main` 提交推送与软件版本号一致的发布标签。构建使用 GitHub 的 `release-signing` 环境，只允许授权发布账号创建的版本标签使用签名密钥。工作流收齐 macOS 和 Windows 安装包、更新签名及清单后发布。

## 许可证

按 [x-shell 软件许可协议](LICENSE)提供的软件适用以下授权。

- **个人非商业使用免费。** 自然人可为私人用途使用、修改及构建软件。
- **企业使用付费。** 企业内部使用须购买商业使用许可，使用个人设备开展企业工作也适用。
- **商业再分发单独付费。** 原样打包出售、修改后出售、捆绑销售或贴牌销售，均须另行取得书面授权并付费。

v1.0.0 可以按本协议另行发行。先前授予的 Apache 2.0 许可和 [noVNC](https://github.com/novnc/noVNC) 等第三方组件的许可继续适用于各自的材料。购买商业授权可联系[项目维护者](https://github.com/airtab-cn)。
