#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod session_backup;
mod session_log;
mod storage;
mod terminal_fonts;

use rfd::{
    AsyncFileDialog, AsyncMessageDialog, MessageButtons, MessageDialog, MessageDialogResult,
    MessageLevel,
};
use serde::{Deserialize, Serialize};
use session_log::LogWriter;
use std::{
    fs::{File, OpenOptions},
    io::Cursor,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard,
    },
};
use storage::{
    clean_secret, error, AuthMode, Background, ImportedSessions, Profile, ProfileDraft, Protocol,
    QuickCommand, Result, Settings, SidebarMove, SidebarMoveResult, Snapshot, Store,
    WindowCloseAction,
};
use tauri::{
    ipc::{Channel, InvokeBody, Request, Response},
    AppHandle, Manager, State, WebviewWindow,
};
use uuid::Uuid;
use x_shell_connection::{
    Auth, Event, Events, HostKey, InputDelivery, InputObserver, LocalTransfer, RemoteDirectory,
    Sessions, Size, SshTarget, Target,
};
use zeroize::Zeroizing;

const GITHUB_URL: &str = "https://github.com/airtab-cn/x-shell";
const RELEASE_NOTES_URL: &str = "https://github.com/airtab-cn/x-shell/releases/latest";

struct Workspace {
    store: Mutex<Store>,
    sessions: Sessions,
    logs: Mutex<Option<LogWriter>>,
    default_log_directory: PathBuf,
    backup: Mutex<Option<(String, PathBuf)>>,
    exit_confirmation: AtomicBool,
    _lock: File,
}

impl Workspace {
    fn store(&self) -> MutexGuard<'_, Store> {
        self.store.lock().unwrap()
    }
}

fn dialog_text(window: &WebviewWindow, message: &str) -> String {
    let settings = window.state::<Workspace>().store().settings(None).ok();
    let translated = settings
        .filter(|settings| settings.language() != "zh-Hans")
        .and_then(|settings| {
            let assets = window.app_handle().asset_resolver();
            let lookup = |language| {
                let asset = assets.get(format!("locales/{language}.json"))?;
                let catalog: serde_json::Value = serde_json::from_slice(&asset.bytes).ok()?;
                catalog[message].as_str().map(str::to_owned)
            };
            lookup(settings.language()).or_else(|| lookup("en"))
        });
    translated.unwrap_or_else(|| message.to_owned())
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Connection {
    Local,
    Ssh(SshConnection),
    Sftp(SshConnection),
    Vnc { host: String, port: u16 },
}

#[derive(Deserialize)]
struct SshConnection {
    profile: Profile,
    #[serde(default)]
    temporary: bool,
    secret: Option<String>,
}

fn ssh_target(state: &Workspace, connection: SshConnection) -> Result<(SshTarget, Option<String>)> {
    let store = state.store();
    let (profile, previous_secret) = if connection.temporary {
        (connection.profile.validate()?, String::new())
    } else {
        store
            .profile(&connection.profile.id)?
            .ok_or("找不到该服务器会话")?
    };
    if profile.protocol == Protocol::Vnc {
        return Err("找不到该服务器会话".into());
    }
    let secret = connection
        .secret
        .map(clean_secret)
        .transpose()?
        .unwrap_or(previous_secret);
    let previous = store.trusted(&profile.host, profile.port)?;
    let auth = match profile.auth {
        AuthMode::Password => Auth::Password(secret),
        AuthMode::Key => Auth::Key {
            path: profile.key_path.into(),
            passphrase: secret,
        },
    };
    let log_name = profile.log_enabled.then_some(profile.name);
    Ok((
        SshTarget {
            host: profile.host,
            port: profile.port,
            user: profile.user,
            auth,
            keep_alive: profile.keep_alive,
            previous,
        },
        log_name,
    ))
}

#[tauri::command]
fn snapshot(state: State<'_, Workspace>) -> Result<Snapshot> {
    state.store().snapshot()
}

#[tauri::command]
fn titlebar_mode(window: WebviewWindow) -> Result<&'static str> {
    if window.is_fullscreen().map_err(error)? {
        Ok("fullscreen")
    } else if window.is_maximized().map_err(error)? {
        Ok("maximized")
    } else {
        Ok("normal")
    }
}

#[tauri::command]
async fn open_github(latest_release: Option<bool>) -> Result<()> {
    let url = if latest_release.unwrap_or(false) {
        RELEASE_NOTES_URL
    } else {
        GITHUB_URL
    };
    #[cfg(windows)]
    {
        use std::ptr::{null, null_mut};
        use windows_sys::Win32::UI::Shell::ShellExecuteW;

        let url: Vec<u16> = url.encode_utf16().chain([0]).collect();
        let result = unsafe { ShellExecuteW(null_mut(), null(), url.as_ptr(), null(), null(), 1) };
        if result as isize <= 32 {
            return Err("无法打开 GitHub".into());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        tauri::async_runtime::spawn_blocking(move || {
            let program = if cfg!(target_os = "macos") {
                "/usr/bin/open"
            } else {
                "xdg-open"
            };
            let status = std::process::Command::new(program)
                .arg(url)
                .status()
                .map_err(error)?;
            if status.success() {
                Ok(())
            } else {
                Err("无法打开 GitHub".into())
            }
        })
        .await
        .map_err(error)?
    }
}

#[tauri::command]
fn save_profile(
    state: State<'_, Workspace>,
    profile: ProfileDraft,
    commands: Option<Vec<QuickCommand>>,
) -> Result<Profile> {
    state
        .store()
        .save_profile(profile, commands.unwrap_or_default())
}

#[tauri::command]
fn create_group(state: State<'_, Workspace>, name: String) -> Result<String> {
    state.store().create_group(&name)
}

#[tauri::command]
fn delete_group(state: State<'_, Workspace>, name: String) -> Result<()> {
    state.store().delete_group(&name)
}

#[tauri::command]
fn move_sidebar(state: State<'_, Workspace>, movement: SidebarMove) -> Result<SidebarMoveResult> {
    state.store().move_sidebar(movement)
}

#[tauri::command]
fn vnc_password(state: State<'_, Workspace>, id: String) -> Result<Option<String>> {
    let (profile, password) = state.store().profile(&id)?.ok_or("找不到该服务器会话")?;
    if profile.protocol != Protocol::Vnc {
        return Err("找不到该服务器会话".into());
    }
    Ok((!password.is_empty()).then_some(password))
}

#[tauri::command]
fn delete_profile(state: State<'_, Workspace>, id: String) -> Result<()> {
    state.store().delete_profile(&id)
}

#[tauri::command]
async fn export_sessions(window: WebviewWindow, password: String) -> Result<Option<usize>> {
    let password = Zeroizing::new(password);
    session_backup::validate_export_password(&password)?;
    let file = AsyncFileDialog::new()
        .set_parent(&window)
        .set_title(dialog_text(&window, "导出 SSH 会话"))
        .add_filter(dialog_text(&window, "x-shell 会话备份"), &["xshell"])
        .set_file_name("x-shell-sessions.xshell")
        .save_file()
        .await;
    let Some(file) = file else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || {
        let sessions = window.state::<Workspace>().store().password_sessions()?;
        session_backup::export(file.path(), &password, &sessions)?;
        Ok(Some(sessions.len()))
    })
    .await
    .map_err(error)?
}

#[tauri::command]
async fn choose_session_backup(
    window: WebviewWindow,
    state: State<'_, Workspace>,
) -> Result<Option<SelectedBackup>> {
    let file = AsyncFileDialog::new()
        .set_parent(&window)
        .set_title(dialog_text(&window, "选择会话备份文件"))
        .add_filter(dialog_text(&window, "x-shell 会话备份"), &["xshell"])
        .pick_file()
        .await;
    let Some(file) = file else {
        return Ok(None);
    };
    let path = file.path().to_path_buf();
    let name = path
        .file_name()
        .ok_or("无效的备份文件")?
        .to_string_lossy()
        .into_owned();
    let id = Uuid::new_v4().to_string();
    *state.backup.lock().unwrap() = Some((id.clone(), path));
    Ok(Some(SelectedBackup { id, name }))
}

#[derive(Serialize)]
struct SelectedBackup {
    id: String,
    name: String,
}

#[tauri::command]
async fn import_sessions(
    window: WebviewWindow,
    id: String,
    password: String,
) -> Result<ImportedSessions> {
    let password = Zeroizing::new(password);
    session_backup::validate_password_length(&password)?;
    let workspace = window.state::<Workspace>();
    workspace.store().check_import_available()?;
    let path = workspace
        .backup
        .lock()
        .unwrap()
        .as_ref()
        .filter(|(selected, _)| selected == &id)
        .map(|(_, path)| path.clone())
        .ok_or("请先选择备份文件")?;
    tauri::async_runtime::spawn_blocking(move || {
        let sessions = session_backup::import(&path, &password)?;
        let workspace = window.state::<Workspace>();
        let result = workspace.store().import_password_sessions(sessions)?;
        let mut selected = workspace.backup.lock().unwrap();
        if selected.as_ref().is_some_and(|(current, _)| current == &id) {
            selected.take();
        }
        Ok(result)
    })
    .await
    .map_err(error)?
}

#[tauri::command]
async fn list_terminal_fonts(app: AppHandle) -> Result<Vec<String>> {
    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = send.send(terminal_fonts::installed());
    })
    .map_err(error)?;
    receive.await.map_err(error)
}

#[tauri::command]
fn save_command(state: State<'_, Workspace>, command: QuickCommand) -> Result<QuickCommand> {
    state.store().save_command(command)
}

#[tauri::command]
fn delete_command(state: State<'_, Workspace>, id: String) -> Result<()> {
    state.store().delete_command(&id)
}

#[tauri::command]
fn settings(
    window: WebviewWindow,
    state: State<'_, Workspace>,
    patch: serde_json::Value,
) -> Result<Settings> {
    let theme_changed = patch.get("theme").is_some();
    let settings = state.store().settings(Some(patch))?;
    if theme_changed {
        set_window_theme(&window, &settings);
    }
    Ok(settings)
}

fn set_window_theme(window: &WebviewWindow, settings: &Settings) {
    #[cfg(target_os = "windows")]
    {
        let _ = window.set_theme(settings.window_theme());
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (window, settings);
}

#[tauri::command]
async fn choose_key(window: WebviewWindow) -> Result<Option<String>> {
    Ok(AsyncFileDialog::new()
        .set_parent(&window)
        .set_title(dialog_text(&window, "选择 SSH 私钥"))
        .pick_file()
        .await
        .map(|file| file.path().to_string_lossy().into_owned()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionLogDirectory {
    path: String,
    custom: bool,
}

#[tauri::command]
async fn session_log_directory(
    window: WebviewWindow,
    state: State<'_, Workspace>,
    action: Option<String>,
) -> Result<SessionLogDirectory> {
    let current = state.store().settings(None)?;
    let path = current
        .log_directory
        .as_ref()
        .unwrap_or(&state.default_log_directory);
    let settings = match action.as_deref() {
        Some("choose") => match AsyncFileDialog::new()
            .set_parent(&window)
            .set_title(dialog_text(&window, "选择日志保存目录"))
            .set_directory(path)
            .pick_folder()
            .await
        {
            Some(folder) => {
                let path = folder.path().to_str().ok_or("无法读取日志保存目录")?;
                state
                    .store()
                    .settings(Some(serde_json::json!({ "logDirectory": path })))?
            }
            None => current,
        },
        Some("reset") => state
            .store()
            .settings(Some(serde_json::json!({ "logDirectory": null })))?,
        _ => current,
    };
    Ok(SessionLogDirectory {
        custom: settings.log_directory.is_some(),
        path: settings
            .log_directory
            .as_ref()
            .unwrap_or(&state.default_log_directory)
            .to_string_lossy()
            .into_owned(),
    })
}

fn read_background(path: &Path) -> Result<(String, Vec<u8>)> {
    if path.metadata().map_err(error)?.len() > 20 * 1024 * 1024 {
        return Err("请选择 20 MB 以内的图片".into());
    }
    let mut decoder = image::ImageReader::open(path)
        .map_err(error)?
        .with_guessed_format()
        .map_err(error)?;
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(96 * 1024 * 1024);
    decoder.limits(limits);
    let mut image = decoder
        .decode()
        .map_err(|_| "无法读取这张图片".to_string())?;
    if image.width().max(image.height()) > 1920 {
        image = image.thumbnail(1920, 1920);
    }
    let mut encoded = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(Cursor::new(&mut encoded), 85)
        .encode_image(&image::DynamicImage::ImageRgb8(image.into_rgb8()))
        .map_err(error)?;
    let name = path
        .file_name()
        .ok_or("图片文件名无效")?
        .to_string_lossy()
        .into_owned();
    Ok((name, encoded))
}

#[tauri::command]
async fn background(
    window: WebviewWindow,
    state: State<'_, Workspace>,
    action: String,
) -> Result<Option<Background>> {
    match action.as_str() {
        "remove" => state.store().set_background(None),
        "choose" => {
            let file = AsyncFileDialog::new()
                .set_parent(&window)
                .set_title(dialog_text(&window, "选择终端背景图片"))
                .add_filter(
                    dialog_text(&window, "图片"),
                    &["png", "jpg", "jpeg", "webp"],
                )
                .pick_file()
                .await;
            let Some(file) = file else {
                return state.store().background();
            };
            let image = tauri::async_runtime::spawn_blocking(move || read_background(file.path()))
                .await
                .map_err(error)??;
            let mut store = state.store();
            let background = store.set_background(Some(image))?;
            store.settings(Some(serde_json::json!({"windowTransparency": 0})))?;
            Ok(background)
        }
        _ => Err("无效的背景操作".into()),
    }
}

#[tauri::command]
fn background_image(state: State<'_, Workspace>, revision: String) -> Result<Response> {
    state.store().background_image(&revision).map(Response::new)
}

#[tauri::command]
fn trusted_hosts(state: State<'_, Workspace>) -> Result<Vec<HostKey>> {
    state.store().trusted_hosts()
}

#[tauri::command]
fn forget_host(state: State<'_, Workspace>, host: String, port: u16) -> Result<()> {
    state.store().forget_host(&host, port)
}

#[tauri::command]
async fn shell_open(
    state: State<'_, Workspace>,
    id: String,
    connection: Connection,
    cols: u16,
    rows: u16,
    output: Channel<Response>,
    events: Channel<Event>,
) -> Result<()> {
    let (target, log_name) = match connection {
        Connection::Local => (Target::Local, None),
        Connection::Ssh(config) => {
            let (target, log_name) = ssh_target(&state, config)?;
            (Target::Ssh(target), log_name)
        }
        Connection::Sftp(config) => (Target::Sftp(ssh_target(&state, config)?.0), None),
        Connection::Vnc { host, port } => {
            let host = host.trim();
            if host.is_empty()
                || host.len() > 253
                || port == 0
                || !host
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._:%-".contains(&c))
            {
                return Err("请输入有效的 VNC 主机和端口".into());
            }
            (
                Target::Vnc {
                    host: host.into(),
                    port,
                },
                None,
            )
        }
    };
    let terminal_output = output.clone();
    let events: Events = Arc::new(move |event| match event {
        // Keep the boundary between old and new shell bytes, outside the session log.
        Event::ShellResumed => terminal_output
            .send(Response::new(Vec::<u8>::new()))
            .is_ok(),
        event => events.send(event).is_ok(),
    });
    let recorder = if let Some(name) = log_name {
        let directory = state
            .store()
            .settings(None)?
            .log_directory
            .unwrap_or_else(|| state.default_log_directory.clone());
        let mut logger = state.logs.lock().unwrap();
        if logger.is_none() {
            *logger = LogWriter::start().ok();
        }
        match logger.as_ref() {
            Some(logger) => {
                Some(logger.record(Uuid::new_v4().to_string(), &name, directory, events.clone()))
            }
            None => {
                events(Event::LogError {
                    message: "无法启动会话日志记录".into(),
                });
                None
            }
        }
    } else {
        None
    };
    let observe_input = recorder
        .clone()
        .map(|log| Arc::new(move |text: &str| log.push(true, text.as_bytes())) as InputObserver);
    state.sessions.start_observed(
        id,
        target,
        Size::new(cols, rows),
        Arc::new(move |data| {
            if let Some(log) = &recorder {
                log.push(false, &data);
            }
            output.send(Response::new(data)).is_ok()
        }),
        events,
        observe_input,
    )
}

#[tauri::command]
fn shell_close(state: State<'_, Workspace>, id: String) {
    state.sessions.close(&id);
}

#[derive(Deserialize)]
struct Input {
    id: String,
    data: String,
    #[serde(default)]
    user: bool,
    generation: u32,
}

#[tauri::command]
async fn shell_input(state: State<'_, Workspace>, input: Input) -> Result<InputDelivery> {
    Ok(state
        .sessions
        .write_input(&input.id, input.data, input.user, input.generation)
        .await)
}

#[tauri::command]
fn vnc_write(window: WebviewWindow, request: Request<'_>) -> Result<()> {
    let id = request
        .headers()
        .get("x-session-id")
        .and_then(|value| value.to_str().ok())
        .ok_or("缺少 VNC 会话")?;
    let InvokeBody::Raw(data) = request.body() else {
        return Err("无效的 VNC 输入".into());
    };
    window.state::<Workspace>().sessions.vnc_input(id, data)
}

#[tauri::command]
fn shell_resize(state: State<'_, Workspace>, id: String, cols: u16, rows: u16) {
    state.sessions.resize(&id, Size::new(cols, rows));
}

#[tauri::command]
fn shell_ack(state: State<'_, Workspace>, id: String, size: usize) {
    state.sessions.ack(&id, size);
}

#[tauri::command]
fn shell_trust(
    state: State<'_, Workspace>,
    id: String,
    challenge: String,
    decision: String,
) -> Result<()> {
    state
        .sessions
        .trust(&id, &challenge, &decision, |host| state.store().trust(host))
}

#[tauri::command]
fn clipboard_copy(text: String) -> Result<()> {
    arboard::Clipboard::new()
        .map_err(error)?
        .set_text(text)
        .map_err(error)
}

#[tauri::command]
fn clipboard_paste() -> Result<String> {
    match arboard::Clipboard::new().map_err(error)?.get_text() {
        Err(arboard::Error::ContentNotAvailable) => Ok(String::new()),
        result => result.map_err(error),
    }
}

#[tauri::command]
async fn sftp_list(
    state: State<'_, Workspace>,
    id: String,
    path: String,
) -> Result<RemoteDirectory> {
    state.sessions.list(&id, path).await
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Direction {
    Upload,
    Download,
}

#[tauri::command]
async fn sftp_transfer(
    window: WebviewWindow,
    state: State<'_, Workspace>,
    id: String,
    direction: Direction,
    path: String,
) -> Result<()> {
    let dialog = AsyncFileDialog::new().set_parent(&window);
    let transfer = match direction {
        Direction::Upload => {
            let Some(file) = dialog
                .set_title(dialog_text(&window, "选择上传文件"))
                .pick_file()
                .await
            else {
                return Ok(());
            };
            LocalTransfer::Upload {
                local: file.path().to_path_buf(),
                directory: path,
            }
        }
        Direction::Download => {
            let name = path
                .rsplit('/')
                .next()
                .filter(|name| !name.is_empty())
                .ok_or("远程文件名无效")?;
            let name = name.replace(['\\', ':', '*', '?', '"', '<', '>', '|'], "_");
            let Some(file) = dialog
                .set_title(dialog_text(&window, "保存远程文件"))
                .set_file_name(name)
                .save_file()
                .await
            else {
                return Ok(());
            };
            LocalTransfer::Download {
                remote: path,
                local: file.path().to_path_buf(),
            }
        }
    };
    state.sessions.transfer(&id, transfer).await
}

#[tauri::command]
fn sftp_cancel(state: State<'_, Workspace>, id: String) {
    state.sessions.cancel_transfer(&id);
}

#[tauri::command]
fn sftp_close(state: State<'_, Workspace>, id: String) {
    state.sessions.close_files(&id);
}

fn open_workspace(path: &Path) -> Result<Workspace> {
    std::fs::create_dir_all(path).map_err(error)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path.join("workspace.lock"))
        .map_err(error)?;
    lock.try_lock()
        .map_err(|_| "此数据目录已有一个 x-shell 实例在运行".to_string())?;
    let store = Store::open(path)?;
    Ok(Workspace {
        store: Mutex::new(store),
        sessions: Sessions::default(),
        logs: Mutex::new(None),
        default_log_directory: path.join("logs"),
        backup: Mutex::new(None),
        exit_confirmation: AtomicBool::new(false),
        _lock: lock,
    })
}

fn handle_window_close(window: WebviewWindow, workspace: &Workspace) {
    if workspace.exit_confirmation.load(Ordering::Relaxed) {
        return;
    }
    let action = workspace
        .store()
        .settings(None)
        .map(|settings| settings.window_close_action)
        .unwrap_or_default();
    if action == WindowCloseAction::Minimize {
        if let Err(failure) = window.minimize() {
            eprintln!("x-shell: {failure}");
        }
    } else if !workspace.sessions.has_active() {
        window.app_handle().exit(0);
    } else if !workspace.exit_confirmation.swap(true, Ordering::Relaxed) {
        tauri::async_runtime::spawn(async move {
            let quit = dialog_text(&window, "退出应用");
            let answer = AsyncMessageDialog::new()
                .set_parent(&window)
                .set_level(MessageLevel::Warning)
                .set_title(&quit)
                .set_description(dialog_text(
                    &window,
                    "当前仍有活动会话。退出应用将断开这些会话。",
                ))
                .set_buttons(MessageButtons::OkCancelCustom(
                    quit.clone(),
                    dialog_text(&window, "取消"),
                ))
                .show()
                .await;
            if answer == MessageDialogResult::Ok || answer == MessageDialogResult::Custom(quit) {
                window.app_handle().exit(0);
            } else {
                window
                    .state::<Workspace>()
                    .exit_confirmation
                    .store(false, Ordering::Relaxed);
            }
        });
    }
}

fn main() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("initialize the desktop runtime");
    tauri::async_runtime::set(runtime.handle().clone());

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let custom = std::env::args_os().skip(1).find_map(|arg| {
                let path = PathBuf::from(arg.to_str()?.strip_prefix("--user-data-dir=")?);
                path.is_absolute().then_some(path)
            });
            let path = custom.unwrap_or(app.path().app_data_dir()?).join("data");
            let workspace = open_workspace(&path).map_err(std::io::Error::other)?;
            let settings = workspace
                .store()
                .settings(None)
                .map_err(std::io::Error::other)?;
            app.manage(workspace);
            if let Some(window) = app.get_webview_window("main") {
                set_window_theme(&window, &settings);
                window.show()?;
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            snapshot,
            titlebar_mode,
            open_github,
            save_profile,
            create_group,
            delete_group,
            move_sidebar,
            vnc_password,
            delete_profile,
            export_sessions,
            choose_session_backup,
            import_sessions,
            save_command,
            list_terminal_fonts,
            delete_command,
            settings,
            choose_key,
            session_log_directory,
            background,
            background_image,
            trusted_hosts,
            forget_host,
            shell_open,
            shell_close,
            shell_input,
            vnc_write,
            shell_resize,
            shell_ack,
            shell_trust,
            clipboard_copy,
            clipboard_paste,
            sftp_list,
            sftp_transfer,
            sftp_cancel,
            sftp_close
        ])
        .build(tauri::generate_context!());
    match app {
        Ok(app) => app.run(|handle, event| match event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::CloseRequested { api, .. },
                ..
            } if label == "main" => {
                if let (Some(window), Some(workspace)) = (
                    handle.get_webview_window("main"),
                    handle.try_state::<Workspace>(),
                ) {
                    api.prevent_close();
                    handle_window_close(window, &workspace);
                }
            }
            tauri::RunEvent::Exit => {
                if let Some(workspace) = handle.try_state::<Workspace>() {
                    workspace.sessions.close_all();
                    workspace.logs.lock().unwrap().take();
                }
            }
            _ => {}
        }),
        Err(failure) => {
            eprintln!("x-shell: {failure}");
            MessageDialog::new()
                .set_level(MessageLevel::Error)
                .set_title("x-shell 无法启动")
                .set_description(failure.to_string())
                .show();
        }
    }
    runtime.shutdown_background();
}
