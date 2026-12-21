# x-shell

[简体中文](README.zh-CN.md) · [Download x-shell](https://github.com/airtab-cn/x-shell/releases/latest) · [Report an issue](https://github.com/airtab-cn/x-shell/issues)

x-shell is a desktop terminal for macOS and Windows. It brings local shells, SSH, SFTP, and VNC into one tabbed workspace. A Rust connection core manages sessions while Tauri uses the operating system’s WebView for the interface.

## Screenshots

![x-shell workspace with grouped sessions, two SSH panes, synchronized input, and quick commands](docs/screenshots/workspace.en.png)

Screenshots from x-shell on macOS with sample sessions. Select either image below to view it at full size.

| New connection | Settings |
| --- | --- |
| [![New connection dialog with SSH, SFTP, VNC, and searchable session groups](docs/screenshots/new-connection.en.png)](docs/screenshots/new-connection.en.png) | [![Appearance settings with language, theme, accent color, and background controls](docs/screenshots/settings.en.png)](docs/screenshots/settings.en.png) |

## Install

| Platform | Installer | Installation |
| --- | --- | --- |
| macOS, Apple Silicon and Intel | [Universal DMG](https://github.com/airtab-cn/x-shell/releases/download/v1.1.4/x-shell_1.1.4_universal.dmg) | Open the DMG, move x-shell to Applications, and launch the installed app. |
| Windows x64 | [NSIS installer](https://github.com/airtab-cn/x-shell/releases/download/v1.1.4/x-shell_1.1.4_x64-setup.exe) | Run the installer, follow the prompts, and launch x-shell from the Start menu. The interface uses Microsoft Edge WebView2. |

Use the [release checksums](https://github.com/airtab-cn/x-shell/releases/download/v1.1.4/SHA256SUMS) to verify the installer. The macOS app uses an ad hoc signature and has no Apple notarization. The Windows installer has no Authenticode signature. Gatekeeper and SmartScreen may display a prompt. In-app updates use a separate signature that x-shell verifies before installation.

## Workspace

| Feature | How it works |
| --- | --- |
| Local terminal | Open the OS user’s default shell on macOS or PowerShell on Windows. Terminal tabs provide text search, clipboard actions, scrollback, and separate input and output colors. |
| Saved sessions | Create SSH, SFTP, or VNC profiles with host, port, and authentication settings. Search the sidebar, collapse groups or the sidebar itself, and use a single click to select or a double click to connect. A profile can belong to multiple groups and can be opened in several independent tabs. |
| Session groups | Search and select groups as tags. If the entered name is new, press Enter to add it to the form. Saving the profile creates the new groups and assigns the profile. With no group selected, the profile appears at the root. |
| SSH and SFTP | Use passwords or private keys for SSH. Review the server fingerprint on first connection. After a network interruption, SSH terminals retry the connection and open a new remote shell in the same pane. Open SFTP in its own tab or from an SSH pane to browse remote directories, upload and download files, see progress, and cancel a transfer. |
| VNC | Connect to a remote desktop in its own tab. The default port is 5900 and the server determines the required credentials. For a server that does not encrypt VNC traffic, use a trusted network or a VPN. |
| Split view | Arrange open sessions into a grid, including disconnected sessions. Choose up to four sessions per row in side-by-side view or per column in stacked view. The app remembers the last layout and the count for each direction. Two panes can still be resized by dragging the divider. |
| Synchronized input | Turn on **Sync input** in split view to send keystrokes and pasted content to all connected local and SSH terminals in the view. Synchronization starts off. |
| Quick commands | The lightning icon at the bottom of each shell precedes its command aliases. Saved SSH profiles provide their own commands. Select an alias to insert the command, then press Enter to run it. Right-click an alias to edit or delete it. The terminal settings control the confirmation for shortcut commands beginning with `rm`. |
| Tab actions | Right-click a tab to duplicate the session or close the current tab, tabs to its left or right, or all tabs. Destructive session and group actions ask for confirmation. |
| Appearance and language | Choose light, dark, or system theme, customize the accent color, and use a local background image. With an image selected, the slider controls background transparency. Without an image, it adjusts the background from black to white. The app includes 32 interface languages. Remote shell output and typed commands keep their original text. |
| Terminal preferences | Set fonts, cursor style, input and output text colors, and scrollback. Highlight keywords regardless of case, with defaults for `success`, `error`, and `warning`. Shortcuts are customizable in Settings. |

Hold the left mouse button and drag a group header or session to reorder it. Drop a session on another group header to move it there, or next to a session to choose its position. For a session in several groups, the move changes the source membership and preserves the others. To move it to the root, first remove its other memberships. x-shell saves manual positions across restarts. In **Settings → Session ordering**, select a rule to reapply sorting. By default, groups are ordered from oldest to newest and sessions by name from A to Z.

Open a new connection with **⌘T** on macOS or **Ctrl+T** on Windows. Open a local terminal with **⌘⇧T** or **Ctrl+Shift+T**.

The main window’s close button minimizes the window by default and keeps sessions running. To change it, open **Settings → Appearance → Close button action** and select **Quit app**. If a session is connected or connecting, x-shell asks you to confirm before quitting.

Double-click a word in the terminal to select it. Underscores and hyphens stay inside the selection. For example, double-clicking `gateway` in `service=api_gateway-v2,status=success` selects `api_gateway-v2`. Other punctuation and symbols still mark word boundaries.

Under **Settings → Terminal → Mouse**, you can enable copying the selection with a left-button double-click or pasting from the clipboard with a right-click. Both are off by default.

## Terminal input and fonts

The light theme uses black text by default. Input and output color preferences are independent. The terminal adjusts low-contrast text for readability without changing the saved color preferences. Green online dots breathe in the session list and tab bar, and stay still when the system requests reduced motion.

Local and SSH terminals send input in order through independent queues. x-shell waits for the local PTY write or the SSH send layer to accept each chunk before sending the next one. A stalled write pauses the affected session. In split view, input notices identify the affected pane. If delivery is unconfirmed, check the terminal before entering the command again. Reconnecting discards pending input from the old SSH connection. The same tab keeps its output history and appends a reconnect marker followed by the new shell prompt.

In **Settings → Terminal → Font**, **System terminal font** uses SF Mono on macOS and Cascadia Mono on Windows, with Consolas as the Windows fallback. You can also choose a font from the installed monospaced families. Font changes apply to open terminals and the settings preview.

Right-click a tab and choose **Close tabs to the right** or **Close other tabs** to select which sessions to close. **Close other tabs** keeps the tab you right-clicked. Confirm the selection to close the affected sessions.

## JSON formatter

Copy a JSON value and click the braces button next to **Copy selection** in a local or SSH terminal. The panel on the right opens with the formatted result. Drag the divider to adjust the width. Use **Original** to inspect the clipboard text and **Copy JSON** to copy the formatted result. Formatting runs locally and preserves long numbers and the original field order.

When JSON is missing closing quotes or brackets at the end, x-shell tries to complete it and marks inserted characters in amber. Review those characters before using the result. If the input requires guessing a value, the panel keeps the original and shows an error.

## SSH session logs

Enable **Record session log** when creating or editing an SSH session. Logging is off by default. Each new terminal opened from a logging-enabled profile creates a separate `session-name-YYYY-MM-DD_HH-mm-ss-SSS.txt` file using its local start time. If two files would have the same name, x-shell adds a numeric suffix. The terminal keeps writing to that file after midnight and during automatic reconnection in the same pane. Each line starts with a timestamp and an `IN` or `OUT` marker.

Open **Settings → Terminal → Session logs** to choose a directory or reset it to the `logs` subdirectory of the application’s data directory. Changes to the session’s logging option or directory take effect on the next connection. Logs are plain text and can include sensitive text typed into or printed by the remote shell. Login credentials entered in the connection dialog are handled separately.

## Data and session migration

x-shell stores profiles, saved login credentials, groups, quick commands, trusted host fingerprints, and preferences in a local SQLCipher database. Fresh workspaces generate a local key file and open without a startup password. On macOS the application creates that key file with owner-only permissions. Keep the database and its local key together when backing up a workspace. Private SSH key files stay in their original locations.

| Platform | Default data directory |
| --- | --- |
| macOS | `~/Library/Application Support/local.xshell.desktop/data` |
| Windows | `%APPDATA%\local.xshell.desktop\data` |

The default database and key files are `x-shell.db` and `x-shell.key`. When an older database depends on a credential-store key that is unavailable without user interaction, x-shell preserves that database and opens a separate local workspace. An imported background image is copied into the data directory as `background.jpg`. Changing the image replaces the stored copy.

To move password-based SSH profiles between computers, open **Settings → Session migration → Export** and save the encrypted `.xshell` file with a password of at least 12 characters. On the new computer, choose **Import**, select the file, and enter that password. The backup uses AES-256-GCM with a key derived using PBKDF2-HMAC-SHA256. It includes password-based SSH profiles and their saved passwords. A profile whose password was never saved still prompts for it when connecting. Review host fingerprints again on the new computer. Backups are interoperable between macOS and Windows.

## Architecture

```mermaid
flowchart TD
    UI["React and TypeScript workspace"] -->|Tauri IPC| Desktop["Rust desktop host"]
    UI --> Terminal["xterm.js terminal"]
    UI --> Viewer["noVNC viewer"]
    Desktop --> Core["Independent Rust connection crate"]
    Desktop --> Storage["Local SQLCipher workspace"]
    Desktop --> Updater["Signed updater"]
    Core --> PTY["Local PTY"]
    Core --> Remote["russh SSH and SFTP"]
    Core --> VNC["VNC transport"]
    Updater --> Releases["GitHub Releases"]
```

| Layer | Responsibility |
| --- | --- |
| [src/renderer](src/renderer) | React renders the workspace and settings. xterm.js renders shell sessions and noVNC renders remote desktops. Terminal and VNC code load on demand. |
| [src-tauri](src-tauri) | The Tauri 2 host uses WKWebView on macOS and WebView2 on Windows. It connects the interface to native file dialogs, clipboard operations, encrypted storage, and the updater. |
| [crates/connection](crates/connection) | An independent Rust crate handles the connection lifecycle, local PTYs, SSH authentication and host verification, SFTP transfers, and VNC byte transport. |
| [Release workflow](.github/workflows/release.yml) | Builds platform installers and signs update payloads. It publishes the installers, signatures, SHA-256 checksums, and platform manifest together. |

A single desktop window hosts the tabbed workspace. Background tabs retain their connections and scrollback, while only the selected tab is visible. Native terminal output travels through a binary channel with bounded per-session buffering and acknowledgments. The default scrollback is 2,000 lines and can be set to 500, 1,000, 2,000, or 4,000.

## Memory measurements

Measured using the v1.0.0 release build on an Apple M4 with 32 GB of RAM and macOS 15.6. Sessions were idle local PTYs showing a shell prompt, with the default 2,000-line scrollback and no background image. Each figure is the median of three samples after the scenario settled.

| Scenario in one application window | Active terminal sessions | Physical footprint (MiB) | RSS (MiB) |
| --- | ---: | ---: | ---: |
| Startup with no open session | 0 | 84.4 | 177.8 |
| One tab | 1 | 167.8 | 209.3 |
| Four tabs, one terminal per tab | 4 | 179.4 | 238.3 |
| Two split tabs, two terminals per tab | 4 | 180.0 | 241.6 |
| Sixteen tabs, one terminal per tab | 16 | 230.0 | 320.5 |
| Eight split tabs, two terminals per tab | 16 | 228.2 | 341.5 |

Values sum the app, its shell processes, and the WebKit WebContent, GPU, and Networking processes started for the run. Physical footprint is taken from `vmmap -summary`. RSS is read with `ps` and can count shared memory in more than one process. The split measurements use the earlier layout with two terminals per tab, before v1.0.6 introduced the multi-session grid. No Windows, SSH traffic, SFTP transfer, or VNC memory measurements are included in this table.

## In-app updates

Version 1.1.4 improves terminal text contrast when switching themes and moves the green online indicators to the session list and tab bar. [v1.1.4 release notes](https://github.com/airtab-cn/x-shell/releases/tag/v1.1.4)

x-shell checks GitHub Releases after opening the workspace. When an update is available, the download indicator appears by the version number. In **Settings → Software update**, use **Check for updates** again at any time before installation to refresh the available version. **Download and install** upgrades directly to the version shown, displays progress, and verifies the publisher’s signature. Open sessions prompt for confirmation because the app restarts to complete the update.

Use **View release notes** on the same page to open the [latest release notes](https://github.com/airtab-cn/x-shell/releases/latest) in your browser. Version 1.0.2 adds this shortcut and fixes terminal last-line clipping and double-click selection around punctuation.

The signed download is the application archive on macOS and the NSIS installer on Windows. A macOS test upgraded an isolated build to v1.0.0, verified a successful restart, and confirmed that a tampered package was rejected. The Windows updater payload was built and signature-verified. Interactive Windows updating was not tested in that run.

## Develop and contribute

Use Node.js 20 or newer and a stable Rust toolchain. Install Xcode Command Line Tools on macOS. On Windows, install Visual Studio’s Desktop development with C++ workload, Microsoft Edge WebView2, and native Perl such as Strawberry Perl for the vendored OpenSSL build.

```sh
git clone https://github.com/airtab-cn/x-shell.git
cd x-shell
npm ci
npm run dev
```

`npm run check` checks TypeScript. Run `cargo test --locked --workspace` for the Rust tests. Use `npm run dev -- --user-data-dir=/absolute/path` to isolate the desktop workspace from your usual data.

For a local installer, use `npm run tauri -- build --bundles app,dmg -- --locked` on macOS or `npm run tauri -- build --bundles nsis -- --locked` on Windows. For a macOS universal build, install both Apple Rust targets and pass `--target universal-apple-darwin`.

Create a branch from the latest `main` and open a pull request targeting `main`. Include reproduction steps for bug fixes and the OS and app version for platform-specific changes. Pull requests require review by the repository code owner.

For maintainers, push a release tag matching the package version from the approved `main` commit. Release builds use the `release-signing` GitHub environment, which accepts version tags from the authorized release account. The workflow publishes after it has the macOS and Windows artifacts, their update signatures, and the manifest.

## License

The [x-shell Software License](LICENSE) sets out three grants for software supplied under its terms.

- **Free personal use.** Individuals may use, modify, and build x-shell privately for noncommercial purposes.
- **Paid business use.** Businesses need a paid license for internal use, including work on a personal device.
- **Paid commercial redistribution.** Selling original packages or modified builds, bundling them for sale, and white-label distribution require a separate written license and payment.

The agreement can apply to copies of v1.0.0 issued under its terms. Prior Apache 2.0 grants and third-party licenses, including the bundled [noVNC viewer's license](https://github.com/novnc/noVNC), continue to apply to their corresponding material. Contact the [project maintainer](https://github.com/airtab-cn) for commercial licensing.
