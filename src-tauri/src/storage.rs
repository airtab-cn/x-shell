use rusqlite::{params, Connection, OptionalExtension};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs, io,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;
use x_shell_connection::HostKey;
use zeroize::Zeroizing;

pub type Result<T> = std::result::Result<T, String>;

#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AuthMode {
    Password,
    Key,
}

#[derive(Clone, Copy, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    #[default]
    Ssh,
    Sftp,
    Vnc,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub id: String,
    #[serde(default)]
    pub protocol: Protocol,
    pub name: String,
    #[serde(default)]
    group: String,
    #[serde(default)]
    groups: Option<Vec<String>>,
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: AuthMode,
    pub key_path: String,
    pub keep_alive: bool,
    #[serde(default)]
    pub log_enabled: bool,
    #[serde(default)]
    has_secret: bool,
}

impl Profile {
    fn memberships(&self) -> &[String] {
        self.groups.as_deref().unwrap_or_else(|| {
            if self.group.is_empty() {
                &[]
            } else {
                std::slice::from_ref(&self.group)
            }
        })
    }

    fn set_groups(&mut self, groups: Vec<String>) {
        self.group = groups.first().cloned().unwrap_or_default();
        self.groups = Some(groups);
    }

    fn from_config(config: &str) -> Result<Self> {
        let mut profile: Self = decode(config)?;
        if profile.groups.is_none() {
            profile.set_groups(profile.memberships().to_vec());
        }
        Ok(profile)
    }

    pub fn validate(mut self) -> Result<Self> {
        self.name = clean(self.name, 100)?;
        let mut groups = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for name in self.memberships() {
            let name = name.trim();
            if name.is_empty() {
                continue;
            }
            if name.chars().count() > 100 || name.chars().any(char::is_control) {
                return Err("请输入有效的分组名称".into());
            }
            if seen.insert(name) {
                groups.push(name.to_owned());
            }
        }
        self.set_groups(groups);
        self.host = clean(self.host, 253)?.to_ascii_lowercase();
        self.user = clean(self.user, 100)?;
        self.key_path = clean(self.key_path, 4096)?;
        if !valid_id(&self.id)
            || self.name.is_empty()
            || self.host.is_empty()
            || !self
                .host
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._:%-".contains(&b))
            || (self.protocol != Protocol::Vnc && self.user.is_empty())
            || self.user.chars().any(char::is_control)
            || (self.protocol == Protocol::Vnc && self.auth != AuthMode::Password)
            || self.port == 0
            || (matches!(self.auth, AuthMode::Key) && self.key_path.is_empty())
            || self.key_path.contains('\0')
        {
            return Err("请填写有效的主机、端口、用户名和认证信息".into());
        }
        self.has_secret = false;
        self.log_enabled &= self.protocol == Protocol::Ssh;
        Ok(self)
    }
}

#[derive(Deserialize)]
pub struct ProfileDraft {
    #[serde(flatten)]
    profile: Profile,
    secret: String,
    remember: bool,
}

#[derive(Deserialize, Serialize)]
pub struct QuickCommand {
    id: String,
    scope: String,
    alias: String,
    group: String,
    command: String,
}

#[derive(Deserialize, Serialize)]
struct HighlightRule {
    keyword: String,
    color: String,
}

fn valid_color(color: &str) -> bool {
    color.len() == 7
        && color.starts_with('#')
        && color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
}

fn parse_highlights(value: &Value) -> Option<Vec<HighlightRule>> {
    let rules = value.as_array().filter(|rules| rules.len() <= 32)?;
    let mut highlights: Vec<HighlightRule> = Vec::with_capacity(rules.len());
    for rule in rules {
        let keyword = rule["keyword"].as_str()?.trim();
        let color = rule["color"].as_str().filter(|color| valid_color(color))?;
        let folded = keyword.to_lowercase();
        if keyword.is_empty()
            || keyword.chars().count() > 40
            || keyword.chars().any(char::is_control)
            || highlights
                .iter()
                .any(|rule| rule.keyword.to_lowercase() == folded)
        {
            return None;
        }
        highlights.push(HighlightRule {
            keyword: keyword.into(),
            color: color.to_ascii_lowercase(),
        });
    }
    Some(highlights)
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WindowCloseAction {
    #[default]
    Minimize,
    Quit,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum SidebarSort {
    CreatedAsc,
    CreatedDesc,
    NameAsc,
    NameDesc,
}

#[derive(Default, Deserialize, Serialize)]
struct SidebarOrder {
    groups: Vec<String>,
    sessions: BTreeMap<String, Vec<String>>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SidebarMove {
    Groups {
        order: Vec<String>,
    },
    Session {
        id: String,
        from: String,
        to: String,
        order: Vec<String>,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SidebarMoveResult {
    sidebar_order: SidebarOrder,
    profile: Option<Profile>,
}

#[derive(Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    group_sort: SidebarSort,
    session_sort: SidebarSort,
    sidebar_order: SidebarOrder,
    pub log_directory: Option<PathBuf>,
    pub window_close_action: WindowCloseAction,
    split_direction: String,
    split_side_count: u8,
    split_stack_count: u8,
    language: String,
    theme: String,
    accent_color: String,
    font: String,
    font_size: u16,
    cursor: String,
    scrollback: u16,
    confirm_rm: bool,
    double_click_copy: bool,
    right_click_paste: bool,
    collapsed: bool,
    background_shade: u16,
    window_transparency: u16,
    shortcuts: BTreeMap<String, String>,
    output_color: Option<String>,
    input_color: Option<String>,
    highlights: Vec<HighlightRule>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            group_sort: SidebarSort::CreatedAsc,
            session_sort: SidebarSort::NameAsc,
            sidebar_order: SidebarOrder::default(),
            log_directory: None,
            window_close_action: WindowCloseAction::default(),
            split_direction: "side".into(),
            split_side_count: 2,
            split_stack_count: 2,
            language: "zh-Hans".into(),
            theme: "dark".into(),
            accent_color: "#ff2534".into(),
            font: "Menlo, Consolas, monospace".into(),
            font_size: 13,
            cursor: "block".into(),
            scrollback: 2000,
            confirm_rm: true,
            double_click_copy: false,
            right_click_paste: false,
            collapsed: false,
            background_shade: 0,
            window_transparency: 0,
            shortcuts: BTreeMap::new(),
            output_color: None,
            input_color: None,
            highlights: [
                ("success", "#42be78"),
                ("error", "#ff5661"),
                ("warning", "#eb9b48"),
            ]
            .into_iter()
            .map(|(keyword, color)| HighlightRule {
                keyword: keyword.into(),
                color: color.into(),
            })
            .collect(),
        }
    }
}

impl Settings {
    pub fn language(&self) -> &str {
        &self.language
    }

    #[cfg(target_os = "windows")]
    pub fn window_theme(&self) -> Option<tauri::Theme> {
        match self.theme.as_str() {
            "dark" => Some(tauri::Theme::Dark),
            "light" => Some(tauri::Theme::Light),
            _ => None,
        }
    }

    fn patch(&mut self, patch: Value) {
        if let Ok(sort) = SidebarSort::deserialize(&patch["groupSort"]) {
            self.group_sort = sort;
            self.sidebar_order.groups.clear();
        }
        if let Ok(sort) = SidebarSort::deserialize(&patch["sessionSort"]) {
            self.session_sort = sort;
            self.sidebar_order.sessions.clear();
        }
        if let Ok(action) = WindowCloseAction::deserialize(&patch["windowCloseAction"]) {
            self.window_close_action = action;
        }
        if let Some(direction @ ("side" | "stack")) = patch["splitDirection"].as_str() {
            self.split_direction = direction.into();
        }
        for (key, count) in [
            ("splitSideCount", &mut self.split_side_count),
            ("splitStackCount", &mut self.split_stack_count),
        ] {
            if let Some(value @ 1..=4) = patch[key].as_u64() {
                *count = value as u8;
            }
        }
        if let Some(value) = patch.get("logDirectory") {
            if value.is_null() {
                self.log_directory = None;
            } else if let Some(path) = value
                .as_str()
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
            {
                self.log_directory = Some(path);
            }
        }
        if let Some(language) = patch["language"].as_str() {
            const LANGUAGES: &str = include_str!("../../src/shared/languages.json");
            if serde_json::from_str::<Value>(LANGUAGES)
                .ok()
                .is_some_and(|supported| supported.get(language).is_some())
            {
                self.language = language.to_owned();
            }
        }
        if let Some(theme @ ("dark" | "light" | "system")) = patch["theme"].as_str() {
            self.theme = theme.into();
        }
        if let Some(color) = patch["accentColor"]
            .as_str()
            .filter(|value| valid_color(value))
        {
            self.accent_color = color.to_ascii_lowercase();
        }
        if let Some(cursor @ ("block" | "underline" | "bar")) = patch["cursor"].as_str() {
            self.cursor = cursor.into();
        }
        if let Some(value @ 10..=28) = patch["fontSize"].as_u64() {
            self.font_size = value as u16;
        }
        if let Some(value @ (500 | 1000 | 2000 | 4000)) = patch["scrollback"].as_u64() {
            self.scrollback = value as u16;
        }
        if let Some(value @ 0..=100) = patch["backgroundShade"].as_u64() {
            self.background_shade = value as u16;
        }
        if let Some(value @ 0..=100) = patch["windowTransparency"].as_u64() {
            self.window_transparency = value as u16;
        }
        if let Some(shortcuts) = patch["shortcuts"].as_object() {
            let bindings = shortcuts
                .iter()
                .map(|(action, value)| {
                    let binding = value.as_str()?;
                    (matches!(
                        action.as_str(),
                        "newConnection"
                            | "quickConnect"
                            | "localTerminal"
                            | "find"
                            | "copy"
                            | "paste"
                    ) && valid_shortcut(binding))
                    .then(|| (action.clone(), binding.to_owned()))
                })
                .collect::<Option<BTreeMap<_, _>>>();
            if let Some(bindings) = bindings {
                self.shortcuts = bindings;
            }
        }
        for (key, color) in [
            ("outputColor", &mut self.output_color),
            ("inputColor", &mut self.input_color),
        ] {
            match patch.get(key) {
                Some(Value::Null) => *color = None,
                Some(Value::String(value)) if valid_color(value) => {
                    *color = Some(value.to_ascii_lowercase())
                }
                _ => {}
            }
        }
        if let Some(highlights) = parse_highlights(&patch["highlights"]) {
            self.highlights = highlights;
        }
        if let Some(font) = patch["font"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 120)
        {
            self.font = font.into();
        }
        if let Some(value) = patch["confirmRm"].as_bool() {
            self.confirm_rm = value;
        }
        if let Some(value) = patch["doubleClickCopy"].as_bool() {
            self.double_click_copy = value;
        }
        if let Some(value) = patch["rightClickPaste"].as_bool() {
            self.right_click_paste = value;
        }
        if let Some(value) = patch["collapsed"].as_bool() {
            self.collapsed = value;
        }
    }
}

#[derive(Serialize)]
pub struct Background {
    name: String,
    revision: String,
}

#[derive(Serialize)]
pub struct Snapshot {
    profiles: Vec<Profile>,
    groups: Vec<String>,
    commands: Vec<QuickCommand>,
    settings: Settings,
    background: Option<Background>,
    persistent: bool,
    #[serde(rename = "legacyLocked")]
    legacy_locked: bool,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PasswordSession {
    id: String,
    name: String,
    group: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) groups: Option<Vec<String>>,
    host: String,
    port: u16,
    user: String,
    keep_alive: bool,
    password: String,
}

impl Drop for PasswordSession {
    fn drop(&mut self) {
        use zeroize::Zeroize;
        self.password.zeroize();
    }
}

#[derive(Serialize)]
pub struct ImportedSessions {
    profiles: Vec<Profile>,
    skipped: usize,
}

pub struct Store {
    db: Connection,
    revision: String,
    persistent: bool,
    legacy_locked: bool,
    background_path: Option<PathBuf>,
}

const BACKGROUND_FILE: &str = "background.jpg";

fn valid_shortcut(binding: &str) -> bool {
    let Some((modifiers, code)) = binding.rsplit_once('+') else {
        return false;
    };
    let mut choices = ["Ctrl", "Alt", "Shift", "Meta"].into_iter();
    let mut command_modifier = false;
    for modifier in modifiers.split('+') {
        if !choices.any(|choice| choice == modifier) {
            return false;
        }
        command_modifier |= modifier != "Shift";
    }
    command_modifier
        && (matches!(
            code.as_bytes(),
            [b'K', b'e', b'y', b'A'..=b'Z'] | [b'D', b'i', b'g', b'i', b't', b'0'..=b'9']
        ) || code
            .strip_prefix('F')
            .and_then(|suffix| suffix.parse::<u8>().ok())
            .is_some_and(|number| (1..=24).contains(&number))
            || matches!(
                code,
                "Space"
                    | "Enter"
                    | "ArrowUp"
                    | "ArrowDown"
                    | "ArrowLeft"
                    | "ArrowRight"
                    | "Backspace"
                    | "Delete"
                    | "Home"
                    | "End"
                    | "PageUp"
                    | "PageDown"
                    | "Insert"
                    | "Minus"
                    | "Equal"
                    | "BracketLeft"
                    | "BracketRight"
                    | "Backslash"
                    | "Semicolon"
                    | "Quote"
                    | "Comma"
                    | "Period"
                    | "Slash"
                    | "Backquote"
            ))
}

pub fn error(value: impl std::fmt::Display) -> String {
    value.to_string()
}

fn clean(value: String, max: usize) -> Result<String> {
    if value.chars().count() > max {
        return Err("字段长度不符合要求".into());
    }
    Ok(value.trim().into())
}

fn register_group(db: &Connection, name: &str) -> Result<bool> {
    db.execute(
        "INSERT OR IGNORE INTO session_groups (name) SELECT ?1 WHERE ?1 <> ''",
        [name],
    )
    .map(|count| count != 0)
    .map_err(error)
}

pub fn clean_secret(secret: String) -> Result<String> {
    if secret.len() > 4096 {
        return Err("认证信息长度不符合要求".into());
    }
    Ok(secret)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn decode<T: DeserializeOwned>(value: &str) -> Result<T> {
    serde_json::from_str(value).map_err(error)
}

fn encode(value: &impl Serialize) -> Result<String> {
    serde_json::to_string(value).map_err(error)
}

fn remove_background_file(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(()),
        result => result.map_err(error),
    }
}

fn write_private_file(path: &Path, pending: &Path, bytes: &[u8]) -> Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(pending).map_err(error)?;
    let ready = file.write_all(bytes).and_then(|_| file.sync_all());
    drop(file);
    let result = ready.and_then(|_| fs::rename(pending, path));
    if result.is_err() {
        let _ = fs::remove_file(pending);
    }
    result.map_err(error)
}

fn write_background_file(path: &Path, bytes: &[u8]) -> Result<()> {
    write_private_file(path, &path.with_extension("jpg.part"), bytes)
}

fn legacy_key(folder: &Path) -> Option<Zeroizing<String>> {
    #[cfg(target_os = "macos")]
    let _silent =
        security_framework::os::macos::keychain::SecKeychain::disable_user_interaction().ok()?;
    let entry = keyring::Entry::new("local.xshell.desktop", &folder.to_string_lossy()).ok()?;
    entry.get_password().ok().map(Zeroizing::new)
}

fn save_local_key(path: &Path, secret: &str) -> Result<()> {
    let pending = path.with_extension("key.part");
    remove_background_file(&pending)?;
    write_private_file(path, &pending, secret.as_bytes())
}

fn open_local_database(database: &Path) -> Result<Store> {
    let path = database.with_extension("key");
    let secret = if path.try_exists().map_err(error)? {
        Zeroizing::new(fs::read_to_string(&path).map_err(error)?)
    } else {
        if database.try_exists().map_err(error)? {
            return Err("数据库密钥缺失，原有数据库已保留。".into());
        }
        let mut bytes = Zeroizing::new([0u8; 32]);
        getrandom::fill(bytes.as_mut()).map_err(error)?;
        let secret = Zeroizing::new(
            bytes
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>(),
        );
        save_local_key(&path, &secret)?;
        secret
    };
    Store::initialize(Connection::open(database).map_err(error)?, Some(&secret))
}

impl Store {
    pub fn open(folder: &Path) -> Result<Self> {
        std::fs::create_dir_all(folder).map_err(error)?;
        let database = folder.join("x-shell.db");
        let key = database.with_extension("key");
        let local = folder.join("x-shell-local.db");
        if local.try_exists().map_err(error)?
            || local.with_extension("key").try_exists().map_err(error)?
        {
            let mut store = open_local_database(&local)?;
            store.legacy_locked = true;
            return store.use_background_file(folder);
        }
        if key.try_exists().map_err(error)? || !database.try_exists().map_err(error)? {
            return open_local_database(&database)?.use_background_file(folder);
        }
        if let Some(secret) = legacy_key(folder) {
            if let Ok(store) =
                Self::initialize(Connection::open(&database).map_err(error)?, Some(&secret))
            {
                save_local_key(&key, &secret)?;
                return store.use_background_file(folder);
            }
        }
        let mut store = open_local_database(&local)?;
        store.legacy_locked = true;
        store.use_background_file(folder)
    }

    fn initialize(db: Connection, key: Option<&str>) -> Result<Self> {
        db.busy_timeout(Duration::from_secs(4)).map_err(error)?;
        if let Some(key) = key {
            if key.len() != 64 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("无法读取数据库密钥".into());
            }
            db.execute_batch(&format!("PRAGMA key = \"x'{key}'\";"))
                .map_err(error)?;
            let cipher = db
                .query_row("PRAGMA cipher_version", [], |row| row.get::<_, String>(0))
                .map_err(error)?;
            if cipher.is_empty() {
                return Err("SQLite 加密模块不可用".into());
            }
            db.execute_batch("PRAGMA journal_mode = WAL;")
                .map_err(error)?;
        }
        db.execute_batch("
            PRAGMA temp_store = MEMORY;
            CREATE TABLE IF NOT EXISTS profiles (id TEXT PRIMARY KEY, config TEXT NOT NULL, secret TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS session_groups (name TEXT PRIMARY KEY NOT NULL);
            INSERT OR IGNORE INTO session_groups (name)
              SELECT member.value FROM profiles, json_each(
                CASE WHEN json_type(config, '$.groups') = 'array' THEN json_extract(config, '$.groups')
                     ELSE json_array(json_extract(config, '$.group')) END
              ) AS member
              WHERE member.type = 'text' AND member.value <> '' ORDER BY profiles.rowid, member.key;
            CREATE TABLE IF NOT EXISTS commands (id TEXT PRIMARY KEY, scope TEXT NOT NULL, config TEXT NOT NULL);
            CREATE INDEX IF NOT EXISTS commands_scope ON commands(scope);
            CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id=1), config TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS trusted_hosts (
              host TEXT NOT NULL, port INTEGER NOT NULL, fingerprint TEXT NOT NULL, algorithm TEXT NOT NULL,
              PRIMARY KEY(host, port)
            );
            CREATE TABLE IF NOT EXISTS background (id INTEGER PRIMARY KEY CHECK (id=1), name TEXT NOT NULL, image BLOB NOT NULL);
        ").map_err(error)?;
        Ok(Self {
            db,
            persistent: key.is_some(),
            legacy_locked: false,
            revision: Uuid::new_v4().to_string(),
            background_path: None,
        })
    }

    fn use_background_file(mut self, folder: &Path) -> Result<Self> {
        let path = folder.join(BACKGROUND_FILE);
        remove_background_file(&path.with_extension("jpg.part"))?;
        // Preserve images from versions that stored them in the encrypted database.
        let old_image: Option<Vec<u8>> = self
            .db
            .query_row("SELECT image FROM background WHERE id=1", [], |row| {
                row.get(0)
            })
            .optional()
            .map_err(error)?;
        if let Some(bytes) = old_image {
            if !path.try_exists().map_err(error)? {
                write_background_file(&path, &bytes)?;
            }
            self.db
                .execute("DELETE FROM background WHERE id=1", [])
                .map_err(error)?;
        }
        self.background_path = Some(path);
        Ok(self)
    }

    pub fn snapshot(&self) -> Result<Snapshot> {
        let mut profiles = self
            .db
            .prepare("SELECT config, secret != '' FROM profiles ORDER BY rowid")
            .map_err(error)?;
        let profiles = profiles
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?))
            })
            .map_err(error)?
            .map(|row| {
                let (config, has_secret) = row.map_err(error)?;
                let mut profile = Profile::from_config(&config)?;
                profile.has_secret = has_secret;
                Ok(profile)
            })
            .collect::<Result<_>>()?;
        let mut groups = self
            .db
            .prepare("SELECT name FROM session_groups ORDER BY rowid")
            .map_err(error)?;
        let groups = groups
            .query_map([], |row| row.get(0))
            .map_err(error)?
            .collect::<rusqlite::Result<_>>()
            .map_err(error)?;
        let mut commands = self
            .db
            .prepare("SELECT config FROM commands ORDER BY rowid")
            .map_err(error)?;
        let commands = commands
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(error)?
            .map(|row| decode(&row.map_err(error)?))
            .collect::<Result<_>>()?;
        Ok(Snapshot {
            profiles,
            groups,
            commands,
            settings: self.settings(None)?,
            background: self.background()?,
            persistent: self.persistent,
            legacy_locked: self.legacy_locked,
        })
    }

    pub fn create_group(&self, name: &str) -> Result<String> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 100 || name.chars().any(char::is_control) {
            return Err("请输入有效的分组名称".into());
        }
        if !register_group(&self.db, name)? {
            return Err("此分组已存在".into());
        }
        Ok(name.to_owned())
    }

    pub fn delete_group(&mut self, name: &str) -> Result<()> {
        let mut settings = self.settings(None)?;
        let tx = self.db.transaction().map_err(error)?;
        let affected = {
            let mut query = tx
                .prepare(
                    "SELECT config FROM profiles WHERE json_extract(config, '$.group')=?1
                    OR EXISTS(SELECT 1 FROM json_each(config, '$.groups') WHERE value=?1)",
                )
                .map_err(error)?;
            let rows = query
                .query_map([name], |row| row.get::<_, String>(0))
                .map_err(error)?;
            rows.map(|row| Profile::from_config(&row.map_err(error)?))
                .collect::<Result<Vec<_>>>()?
        };
        for mut profile in affected {
            let remaining = profile
                .memberships()
                .iter()
                .filter(|group| *group != name)
                .cloned()
                .collect();
            profile.set_groups(remaining);
            tx.execute(
                "UPDATE profiles SET config=?1 WHERE id=?2",
                params![encode(&profile)?, profile.id],
            )
            .map_err(error)?;
        }
        tx.execute("DELETE FROM session_groups WHERE name=?1", [name])
            .map_err(error)?;
        settings.sidebar_order.groups.retain(|group| group != name);
        settings.sidebar_order.sessions.remove(name);
        Self::write_settings(&tx, &settings)?;
        tx.commit().map_err(error)
    }

    pub fn move_sidebar(&mut self, movement: SidebarMove) -> Result<SidebarMoveResult> {
        let mut settings = self.settings(None)?;
        let mut changed_profile = None;
        match movement {
            SidebarMove::Groups { order } => settings.sidebar_order.groups = order,
            SidebarMove::Session {
                id,
                from,
                to,
                order,
            } => {
                let (mut profile, secret) = self.profile(&id)?.ok_or("找不到该服务器会话")?;
                let mut groups = profile.memberships().to_vec();
                let source_matches = if from.is_empty() {
                    groups.is_empty()
                } else {
                    groups.contains(&from)
                };
                if !source_matches {
                    return Err("会话分组已更改，请重试".into());
                }
                if from != to {
                    groups.retain(|group| group != &from);
                    if to.is_empty() {
                        if !groups.is_empty() {
                            return Err("请先移除其他分组，再将此会话移到根目录。".into());
                        }
                    } else {
                        let exists = self
                            .db
                            .query_row(
                                "SELECT EXISTS(SELECT 1 FROM session_groups WHERE name=?1)",
                                [&to],
                                |row| row.get::<_, bool>(0),
                            )
                            .map_err(error)?;
                        if !exists {
                            return Err("会话分组已更改，请重试".into());
                        }
                        if !groups.contains(&to) {
                            groups.push(to.clone());
                        }
                    }
                    if let Some(source) = settings.sidebar_order.sessions.get_mut(&from) {
                        source.retain(|key| key != &id);
                    }
                    profile.set_groups(groups);
                    changed_profile = Some((profile, !secret.is_empty()));
                }
                settings.sidebar_order.sessions.insert(to, order);
            }
        }
        let tx = self.db.transaction().map_err(error)?;
        if let Some((profile, _)) = &changed_profile {
            tx.execute(
                "UPDATE profiles SET config=?1 WHERE id=?2",
                params![encode(profile)?, profile.id],
            )
            .map_err(error)?;
        }
        Self::write_settings(&tx, &settings)?;
        tx.commit().map_err(error)?;
        Ok(SidebarMoveResult {
            sidebar_order: settings.sidebar_order,
            profile: changed_profile.map(|(mut profile, has_secret)| {
                profile.has_secret = has_secret;
                profile
            }),
        })
    }

    pub fn profile(&self, id: &str) -> Result<Option<(Profile, String)>> {
        let row = self
            .db
            .query_row(
                "SELECT config, secret FROM profiles WHERE id=?1",
                [id],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(error)?;
        row.map(|(config, secret)| Ok((Profile::from_config(&config)?, secret)))
            .transpose()
    }

    pub fn password_sessions(&self) -> Result<Vec<PasswordSession>> {
        let mut query = self
            .db
            .prepare("SELECT config, secret FROM profiles WHERE json_extract(config, '$.auth')='password'
                AND coalesce(json_extract(config, '$.protocol'), 'ssh')='ssh' ORDER BY rowid")
            .map_err(error)?;
        let rows = query
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(error)?;
        rows.map(|row| {
            let (config, password) = row.map_err(error)?;
            let profile = Profile::from_config(&config)?;
            let groups = (profile.memberships().len() > 1).then(|| profile.memberships().to_vec());
            Ok(PasswordSession {
                id: profile.id,
                name: profile.name,
                group: profile.group,
                groups,
                host: profile.host,
                port: profile.port,
                user: profile.user,
                keep_alive: profile.keep_alive,
                password,
            })
        })
        .collect()
    }

    pub fn check_import_available(&self) -> Result<()> {
        if self.persistent {
            Ok(())
        } else {
            Err("当前是临时工作区。请恢复系统凭据访问后再导入，以便保存会话。".into())
        }
    }

    pub fn import_password_sessions(
        &mut self,
        sessions: Vec<PasswordSession>,
    ) -> Result<ImportedSessions> {
        self.check_import_available()?;
        let tx = self.db.transaction().map_err(error)?;
        let mut profiles = Vec::new();
        let mut skipped = 0;
        for session in sessions {
            if session.id == "local" {
                return Err("备份中的 SSH 会话标识无效。".into());
            }
            let mut profile = Profile {
                id: session.id.clone(),
                protocol: Protocol::Ssh,
                name: session.name.clone(),
                group: session.group.clone(),
                groups: session.groups.clone(),
                host: session.host.clone(),
                port: session.port,
                user: session.user.clone(),
                keep_alive: session.keep_alive,
                log_enabled: false,
                auth: AuthMode::Password,
                key_path: String::new(),
                has_secret: false,
            }
            .validate()?;
            if session.password.len() > 4096 {
                return Err("备份中的 SSH 密码长度不符合要求".into());
            }
            let inserted = tx
                .execute(
                    "INSERT INTO profiles VALUES (?1, ?2, ?3) ON CONFLICT(id) DO NOTHING",
                    params![profile.id, encode(&profile)?, session.password],
                )
                .map_err(error)?;
            if inserted == 0 {
                skipped += 1;
            } else {
                for group in profile.memberships() {
                    register_group(&tx, group)?;
                }
                profile.has_secret = !session.password.is_empty();
                profiles.push(profile);
            }
        }
        tx.commit().map_err(error)?;
        Ok(ImportedSessions { profiles, skipped })
    }

    pub fn save_profile(
        &mut self,
        draft: ProfileDraft,
        commands: Vec<QuickCommand>,
    ) -> Result<Profile> {
        let mut profile = draft.profile.validate()?;
        let mut secret = clean_secret(draft.secret)?;
        if !draft.remember {
            secret.clear();
        } else if secret.is_empty() {
            if let Some((previous, stored)) = self.profile(&profile.id)? {
                if previous.protocol == profile.protocol
                    && previous.host == profile.host
                    && previous.port == profile.port
                    && previous.user == profile.user
                    && previous.key_path == profile.key_path
                    && previous.auth == profile.auth
                {
                    secret = stored;
                }
            }
        }
        let tx = self.db.transaction().map_err(error)?;
        tx.execute(
            "INSERT INTO profiles VALUES (?1, ?2, ?3)
            ON CONFLICT(id) DO UPDATE SET config=excluded.config, secret=excluded.secret",
            params![profile.id, encode(&profile)?, secret],
        )
        .map_err(error)?;
        for group in profile.memberships() {
            register_group(&tx, group)?;
        }
        for mut command in commands {
            command.scope.clone_from(&profile.id);
            Self::write_command(&tx, command)?;
        }
        tx.commit().map_err(error)?;
        profile.has_secret = !secret.is_empty();
        Ok(profile)
    }

    pub fn delete_profile(&mut self, id: &str) -> Result<()> {
        let tx = self.db.transaction().map_err(error)?;
        tx.execute("DELETE FROM commands WHERE scope=?1", [id])
            .map_err(error)?;
        tx.execute("DELETE FROM profiles WHERE id=?1", [id])
            .map_err(error)?;
        tx.commit().map_err(error)
    }

    fn write_command(db: &Connection, mut command: QuickCommand) -> Result<QuickCommand> {
        command.alias = clean(command.alias, 80)?;
        command.group = clean(command.group, 80)?;
        command.command = clean(command.command, 8192)?;
        if !valid_id(&command.id)
            || command.alias.is_empty()
            || command.command.is_empty()
            || command.command.chars().any(char::is_control)
            || (command.scope != "local"
                && !db
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM profiles WHERE id=?1)",
                        [&command.scope],
                        |row| row.get::<_, bool>(0),
                    )
                    .map_err(error)?)
        {
            return Err("请输入别名及一条有效的 Shell 命令".into());
        }
        let changed = db
            .execute(
                "INSERT INTO commands VALUES (?1, ?2, ?3)
            ON CONFLICT(id) DO UPDATE SET config=excluded.config WHERE scope=excluded.scope",
                params![command.id, command.scope, encode(&command)?],
            )
            .map_err(error)?;
        if changed == 0 {
            return Err("快捷命令所属会话已改变".into());
        }
        Ok(command)
    }

    pub fn save_command(&self, command: QuickCommand) -> Result<QuickCommand> {
        Self::write_command(&self.db, command)
    }

    pub fn delete_command(&self, id: &str) -> Result<()> {
        self.db
            .execute("DELETE FROM commands WHERE id=?1", [id])
            .map_err(error)?;
        Ok(())
    }

    pub fn settings(&self, patch: Option<Value>) -> Result<Settings> {
        let row = self
            .db
            .query_row("SELECT config FROM settings WHERE id=1", [], |row| {
                row.get::<_, String>(0)
            })
            .optional()
            .map_err(error)?;
        let mut settings: Settings = row.map(|s| decode(&s)).transpose()?.unwrap_or_default();
        if let Some(patch) = patch {
            settings.patch(patch);
            Self::write_settings(&self.db, &settings)?;
        }
        Ok(settings)
    }

    fn write_settings(db: &Connection, settings: &Settings) -> Result<()> {
        db.execute("INSERT INTO settings VALUES (1, ?1) ON CONFLICT(id) DO UPDATE SET config=excluded.config",
            [encode(settings)?]).map_err(error)?;
        Ok(())
    }

    fn host(row: &rusqlite::Row<'_>) -> rusqlite::Result<HostKey> {
        Ok(HostKey {
            host: row.get(0)?,
            port: row.get(1)?,
            fingerprint: row.get(2)?,
            algorithm: row.get(3)?,
        })
    }

    pub fn trusted(&self, host: &str, port: u16) -> Result<Option<HostKey>> {
        self.db
            .query_row(
                "SELECT * FROM trusted_hosts WHERE host=?1 AND port=?2",
                params![host, port],
                Self::host,
            )
            .optional()
            .map_err(error)
    }

    pub fn trusted_hosts(&self) -> Result<Vec<HostKey>> {
        let mut query = self
            .db
            .prepare("SELECT * FROM trusted_hosts ORDER BY host, port")
            .map_err(error)?;
        let rows = query.query_map([], Self::host).map_err(error)?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(error)
    }

    pub fn trust(&self, key: &HostKey) -> Result<()> {
        self.db
            .execute(
                "INSERT INTO trusted_hosts VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(host, port) DO NOTHING",
                params![key.host, key.port, key.fingerprint, key.algorithm],
            )
            .map_err(error)?;
        if self
            .trusted(&key.host, key.port)?
            .is_none_or(|stored| stored.fingerprint != key.fingerprint)
        {
            return Err("已保存的主机指纹与本次连接不一致".into());
        }
        Ok(())
    }

    pub fn forget_host(&self, host: &str, port: u16) -> Result<()> {
        self.db
            .execute(
                "DELETE FROM trusted_hosts WHERE host=?1 AND port=?2",
                params![host, port],
            )
            .map_err(error)?;
        Ok(())
    }

    pub fn background(&self) -> Result<Option<Background>> {
        if let Some(path) = &self.background_path {
            return Ok(path.is_file().then(|| Background {
                name: BACKGROUND_FILE.into(),
                revision: self.revision.clone(),
            }));
        }
        self.db
            .query_row("SELECT name FROM background WHERE id=1", [], |row| {
                Ok(Background {
                    name: row.get(0)?,
                    revision: self.revision.clone(),
                })
            })
            .optional()
            .map_err(error)
    }

    pub fn background_image(&self, revision: &str) -> Result<Vec<u8>> {
        if revision != self.revision {
            return Err("背景图片已更改".into());
        }
        if let Some(path) = &self.background_path {
            return fs::read(path).map_err(error);
        }
        self.db
            .query_row("SELECT image FROM background WHERE id=1", [], |row| {
                row.get(0)
            })
            .map_err(error)
    }

    pub fn set_background(
        &mut self,
        image: Option<(String, Vec<u8>)>,
    ) -> Result<Option<Background>> {
        if let Some(path) = &self.background_path {
            match image {
                Some((_, bytes)) => write_background_file(path, &bytes)?,
                None => remove_background_file(path)?,
            }
        } else if let Some((name, bytes)) = image {
            self.db
                .execute(
                    "INSERT INTO background VALUES (1, ?1, ?2) ON CONFLICT(id)
                DO UPDATE SET name=excluded.name, image=excluded.image",
                    params![name, bytes],
                )
                .map_err(error)?;
        } else {
            self.db
                .execute("DELETE FROM background WHERE id=1", [])
                .map_err(error)?;
        }
        self.revision = Uuid::new_v4().to_string();
        self.background()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sidebar_moves_preserve_memberships_and_reapplying_rules_clears_manual_order() {
        let folder = std::env::temp_dir().join(format!("x-shell-sidebar-{}", Uuid::new_v4()));
        let mut store = Store::open(&folder).unwrap();
        let before = store.snapshot().unwrap().settings;
        assert!(matches!(before.group_sort, SidebarSort::CreatedAsc));
        assert!(matches!(before.session_sort, SidebarSort::NameAsc));
        store.create_group("B").unwrap();
        let draft = decode(r#"{"id":"example","name":"Server","groups":["A","C"],"host":"localhost","port":22,
            "user":"tester","auth":"password","keyPath":"","keepAlive":true,"secret":"saved-password","remember":true}"#).unwrap();
        store.save_profile(draft, vec![]).unwrap();
        store
            .move_sidebar(SidebarMove::Groups {
                order: vec!["C".into(), "A".into(), "B".into()],
            })
            .unwrap();
        let movement = |from: &str, to: &str| SidebarMove::Session {
            id: "example".into(),
            from: from.into(),
            to: to.into(),
            order: vec!["example".into()],
        };
        let moved = store
            .move_sidebar(movement("A", "B"))
            .unwrap()
            .profile
            .unwrap();
        assert_eq!(moved.memberships(), ["C", "B"]);
        assert!(moved.has_secret);
        assert!(store.move_sidebar(movement("A", "C")).is_err());
        assert!(store.move_sidebar(movement("B", "")).is_err());
        assert!(store.move_sidebar(movement("B", "Missing")).is_err());
        drop(store);

        let mut store = Store::open(&folder).unwrap();
        let snapshot = store.snapshot().unwrap();
        assert_eq!(snapshot.groups, ["B", "A", "C"]);
        assert_eq!(snapshot.settings.sidebar_order.groups, ["C", "A", "B"]);
        assert_eq!(snapshot.settings.sidebar_order.sessions["B"], ["example"]);
        let (profile, password) = store.profile("example").unwrap().unwrap();
        assert_eq!(profile.memberships(), ["C", "B"]);
        assert_eq!(password, "saved-password");
        let applied = store
            .settings(Some(serde_json::json!({"groupSort":"createdAsc"})))
            .unwrap();
        assert!(applied.sidebar_order.groups.is_empty());
        assert_eq!(applied.sidebar_order.sessions["B"], ["example"]);
        let applied = store
            .settings(Some(serde_json::json!({"sessionSort":"nameAsc"})))
            .unwrap();
        assert!(applied.sidebar_order.sessions.is_empty());
        store.move_sidebar(movement("B", "C")).unwrap();
        let root = store
            .move_sidebar(movement("C", ""))
            .unwrap()
            .profile
            .unwrap();
        assert!(root.memberships().is_empty());
        drop(store);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn deleting_a_group_preserves_profiles_and_only_ssh_passwords_are_exported() {
        let mut store = Store::initialize(Connection::open_in_memory().unwrap(), None).unwrap();
        for (id, protocol) in [
            ("ssh", Protocol::Ssh),
            ("sftp", Protocol::Sftp),
            ("vnc", Protocol::Vnc),
        ] {
            let mut draft: ProfileDraft = decode(r#"{
                "id":"old","name":"Test session","group":"Lab","host":"localhost","port":22,
                "user":"tester","auth":"password","keyPath":"","keepAlive":true,"secret":"stored","remember":true
            }"#).unwrap();
            assert!(draft.profile.protocol == Protocol::Ssh);
            draft.profile.id = id.into();
            draft.profile.protocol = protocol;
            if protocol == Protocol::Ssh {
                draft.profile.groups =
                    Some(vec!["Lab".into(), " Outside ".into(), "Outside".into()]);
            }
            if protocol == Protocol::Vnc {
                draft.profile.user.clear();
            }
            store.save_profile(draft, vec![]).unwrap();
        }
        let command =
            decode(r#"{"id":"cmd","scope":"ssh","alias":"Show","group":"","command":"pwd"}"#)
                .unwrap();
        store.save_command(command).unwrap();
        assert_eq!(
            store
                .password_sessions()
                .unwrap()
                .iter()
                .map(|session| session.id.as_str())
                .collect::<Vec<_>>(),
            ["ssh"]
        );

        store.delete_group("Lab").unwrap();
        let snapshot = store.snapshot().unwrap();
        assert_eq!(snapshot.groups, ["Outside"]);
        assert_eq!(snapshot.profiles.len(), 3);
        assert_eq!(snapshot.profiles[0].memberships(), ["Outside"]);
        assert!(snapshot.profiles[1..]
            .iter()
            .all(|profile| profile.memberships().is_empty()));
        assert_eq!(snapshot.commands.len(), 1);
        assert_eq!(store.profile("vnc").unwrap().unwrap().1, "stored");
        store.delete_group("Outside").unwrap();
        assert!(store
            .profile("ssh")
            .unwrap()
            .unwrap()
            .0
            .memberships()
            .is_empty());
    }

    #[test]
    fn groups_are_created_only_when_the_session_save_commits() {
        let mut store = Store::initialize(Connection::open_in_memory().unwrap(), None).unwrap();
        let profile = r#"{
            "id":"example","name":"Example","group":"Old group","groups":["Lab","New group"],
            "host":"localhost","port":22,"user":"tester","auth":"password","keyPath":"",
            "keepAlive":true,"secret":"","remember":false
        }"#;
        let invalid = decode(
            r#"{"id":"invalid","scope":"example","alias":"Empty command","group":"","command":""}"#,
        )
        .unwrap();
        assert!(store
            .save_profile(decode(profile).unwrap(), vec![invalid])
            .is_err());
        let snapshot = store.snapshot().unwrap();
        assert!(snapshot.groups.is_empty());
        assert!(snapshot.profiles.is_empty());
        store
            .save_profile(decode(profile).unwrap(), vec![])
            .unwrap();
        assert_eq!(store.snapshot().unwrap().groups, ["Lab", "New group"]);
        let mut root: ProfileDraft = decode(profile).unwrap();
        root.profile.groups = Some(vec![]);
        let saved = store.save_profile(root, vec![]).unwrap();
        assert!(saved.memberships().is_empty());
        assert!(saved.group.is_empty());
    }

    #[test]
    fn session_groups_survive_upgrade_and_empty_membership() {
        let folder = std::env::temp_dir().join(format!("x-shell-groups-test-{}", Uuid::new_v4()));
        let mut store = Store::open(&folder).unwrap();
        let legacy_profile = r#"{
            "id":"old","name":"Existing session","group":"Existing group","host":"localhost","port":22,
            "user":"tester","auth":"password","keyPath":"","keepAlive":true,"secret":"","remember":false
        }"#;
        store
            .save_profile(decode(legacy_profile).unwrap(), vec![])
            .unwrap();
        store.db.execute_batch("UPDATE profiles SET config=json_remove(config, '$.groups'); DROP TABLE session_groups").unwrap();
        drop(store);

        let mut store = Store::open(&folder).unwrap();
        assert_eq!(store.snapshot().unwrap().groups, ["Existing group"]);
        assert_eq!(store.create_group(" Empty group ").unwrap(), "Empty group");
        assert!(store.create_group("Empty group").is_err());
        assert!(store.create_group(" \t ").is_err());

        let mut draft: ProfileDraft = decode(legacy_profile).unwrap();
        draft.profile.id = "first".into();
        draft.profile.group = "Empty group".into();
        store.save_profile(draft, vec![]).unwrap();
        let mut draft: ProfileDraft = decode(legacy_profile).unwrap();
        draft.profile.id = "second".into();
        draft.profile.group = "Empty group".into();
        store.save_profile(draft, vec![]).unwrap();
        assert_eq!(
            store
                .snapshot()
                .unwrap()
                .profiles
                .iter()
                .filter(|profile| profile.group == "Empty group")
                .count(),
            2
        );
        for id in ["old", "first", "second"] {
            store.delete_profile(id).unwrap();
        }
        drop(store);
        let store = Store::open(&folder).unwrap();
        assert_eq!(
            store.snapshot().unwrap().groups,
            ["Existing group", "Empty group"]
        );
        assert!(store.snapshot().unwrap().profiles.is_empty());
        drop(store);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn local_workspace_preserves_legacy_database_when_its_key_is_unavailable() {
        let folder = std::env::temp_dir().join(format!("x-shell-legacy-test-{}", Uuid::new_v4()));
        fs::create_dir(&folder).unwrap();
        let legacy = folder.join("x-shell.db");
        let key = "4b".repeat(32);
        let store = Store::initialize(Connection::open(&legacy).unwrap(), Some(&key)).unwrap();
        store
            .settings(Some(serde_json::json!({"backgroundShade":40})))
            .unwrap();
        drop(store);
        let bytes = fs::read(&legacy).unwrap();
        let store = Store::open(&folder).unwrap();
        assert!(store.snapshot().unwrap().legacy_locked);
        assert_eq!(store.settings(None).unwrap().background_shade, 0);
        store
            .settings(Some(serde_json::json!({"backgroundShade":75})))
            .unwrap();
        drop(store);
        assert_eq!(fs::read(&legacy).unwrap(), bytes);
        assert_eq!(
            Store::open(&folder)
                .unwrap()
                .settings(None)
                .unwrap()
                .background_shade,
            75
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(folder.join("x-shell-local.key"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn existing_appearance_uses_new_defaults_and_validates_color_changes() {
        let mut settings: Settings =
            decode(r#"{"backgroundBrightness":80,"backgroundOpacity":25}"#).unwrap();
        assert_eq!(settings.accent_color, "#ff2534");
        assert_eq!(settings.window_transparency, 0);
        assert_eq!(settings.background_shade, 0);
        assert_eq!(settings.highlights.len(), 3);
        assert_eq!(settings.input_color, settings.output_color);
        settings.patch(serde_json::json!({
            "windowTransparency": 40, "backgroundShade": 60, "accentColor": "#C0FFEE", "inputColor": "#AA5511", "outputColor": "#123456",
            "shortcuts": {"newConnection":"Alt+Shift+KeyN"},
            "highlights": [{"keyword": "  Ready  ", "color": "#4466AA"}]
        }));
        let mut settings: Settings = decode(&encode(&settings).unwrap()).unwrap();
        assert_eq!(settings.window_transparency, 40);
        assert_eq!(settings.background_shade, 60);
        assert_eq!(settings.shortcuts["newConnection"], "Alt+Shift+KeyN");
        assert_eq!(settings.accent_color, "#c0ffee");
        assert_eq!(settings.input_color.as_deref(), Some("#aa5511"));
        assert_eq!(settings.output_color.as_deref(), Some("#123456"));
        assert_eq!(settings.highlights[0].keyword, "Ready");
        assert_eq!(settings.highlights[0].color, "#4466aa");
        settings.patch(serde_json::json!({
            "accentColor": "invalid", "inputColor": "rgba(0, 0, 0, 1)", "outputColor": null, "shortcuts": {"newConnection":"KeyN"},
            "highlights": [{"keyword": "x", "color": "#000000"},{"keyword": "X", "color": "#000000"}]
        }));
        assert_eq!(settings.input_color.as_deref(), Some("#aa5511"));
        assert_eq!(settings.output_color, None);
        assert_eq!(settings.highlights[0].keyword, "Ready");
        assert_eq!(settings.accent_color, "#c0ffee");
        assert_eq!(settings.shortcuts["newConnection"], "Alt+Shift+KeyN");
        settings.patch(serde_json::json!({"accentColor":"#ff2534"}));
        assert_eq!(settings.accent_color, Settings::default().accent_color);
    }

    #[test]
    fn window_close_action_defaults_to_minimize_and_persists_valid_changes() {
        let mut settings: Settings = decode("{}").unwrap();
        assert_eq!(settings.window_close_action, WindowCloseAction::Minimize);
        settings.patch(serde_json::json!({"windowCloseAction": "quit"}));
        let mut settings: Settings = decode(&encode(&settings).unwrap()).unwrap();
        assert_eq!(settings.window_close_action, WindowCloseAction::Quit);
        settings.patch(serde_json::json!({"windowCloseAction": "invalid"}));
        assert_eq!(settings.window_close_action, WindowCloseAction::Quit);
        settings.patch(serde_json::json!({"windowCloseAction": "minimize"}));
        assert_eq!(settings.window_close_action, WindowCloseAction::Minimize);
    }

    #[test]
    fn split_preferences_remember_both_directions_and_reject_out_of_range_counts() {
        let mut settings: Settings = decode("{}").unwrap();
        assert_eq!(settings.split_direction, "side");
        assert_eq!(
            (settings.split_side_count, settings.split_stack_count),
            (2, 2)
        );
        settings.patch(serde_json::json!({"splitDirection": "stack", "splitSideCount": 4, "splitStackCount": 3}));
        let mut settings: Settings = decode(&encode(&settings).unwrap()).unwrap();
        settings.patch(
            serde_json::json!({"splitDirection": "bad", "splitSideCount": 0, "splitStackCount": 5}),
        );
        assert_eq!(settings.split_direction, "stack");
        assert_eq!(
            (settings.split_side_count, settings.split_stack_count),
            (4, 3)
        );
    }

    #[test]
    fn language_defaults_and_accepts_only_supported_codes() {
        let mut settings: Settings = decode(r#"{}"#).unwrap();
        assert_eq!(settings.language(), "zh-Hans");
        settings.patch(serde_json::json!({"language": "pt-PT"}));
        let mut restored: Settings = decode(&encode(&settings).unwrap()).unwrap();
        assert_eq!(restored.language(), "pt-PT");
        restored.patch(serde_json::json!({"language": "../unrecognized"}));
        assert_eq!(restored.language(), "pt-PT");
    }

    #[test]
    fn stored_profile_and_shortcuts_require_the_sqlcipher_key() {
        let path = std::env::temp_dir().join(format!("x-shell-test-{}", Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        let database = path.join("test.db");
        let key = "37".repeat(32);
        let mut store =
            Store::initialize(Connection::open(&database).unwrap(), Some(&key)).unwrap();
        let draft = decode(r#"{
            "id":"server","name":"Test host","group":"","host":"LOCALHOST","port":22,"user":"test",
            "auth":"password","keyPath":"","keepAlive":true,"secret":"sqlcipher-test-secret","remember":true
        }"#).unwrap();
        let shortcut = decode(
            r#"{"id":"shortcut","scope":"local","alias":"Show","group":"","command":"pwd"}"#,
        )
        .unwrap();
        assert!(
            store
                .save_profile(draft, vec![shortcut])
                .unwrap()
                .has_secret
        );
        let legacy: Settings = serde_json::from_str(r#"{"backgroundShade":34}"#).unwrap();
        assert!(!legacy.double_click_copy);
        assert!(!legacy.right_click_paste);
        store
            .settings(Some(serde_json::json!({
                "confirmRm": false, "backgroundShade": 34,
                "doubleClickCopy": true, "rightClickPaste": true
            })))
            .unwrap();
        let background = store
            .set_background(Some(("test.jpg".into(), vec![2, 4, 6])))
            .unwrap()
            .unwrap();
        assert_eq!(
            store.background_image(&background.revision).unwrap(),
            [2, 4, 6]
        );
        drop(store);

        let bytes = std::fs::read(&database).unwrap();
        assert!(!bytes.starts_with(b"SQLite format 3"));
        assert!(!bytes
            .windows(b"sqlcipher-test-secret".len())
            .any(|part| part == b"sqlcipher-test-secret"));
        assert!(
            Store::initialize(Connection::open(&database).unwrap(), Some(&"00".repeat(32)))
                .is_err()
        );

        let store = Store::initialize(Connection::open(&database).unwrap(), Some(&key)).unwrap();
        let snapshot = store.snapshot().unwrap();
        assert!(snapshot.persistent);
        assert_eq!(snapshot.profiles[0].host, "localhost");
        assert!(snapshot.profiles[0].has_secret);
        assert_eq!(snapshot.commands[0].scope, "server");
        assert!(!snapshot.settings.confirm_rm);
        assert!(snapshot.settings.double_click_copy);
        assert!(snapshot.settings.right_click_paste);
        assert_eq!(snapshot.settings.background_shade, 34);
        assert_eq!(snapshot.settings.window_transparency, 0);
        assert_eq!(
            store.profile("server").unwrap().unwrap().1,
            "sqlcipher-test-secret"
        );
        let settings = store
            .settings(Some(serde_json::json!({"rightClickPaste": false})))
            .unwrap();
        assert!(settings.double_click_copy);
        assert!(!settings.right_click_paste);
        drop(store);
        std::fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn background_file_survives_source_deletion_and_replacement() {
        let folder = std::env::temp_dir().join(format!("x-shell-background-{}", Uuid::new_v4()));
        fs::create_dir(&folder).unwrap();
        let database = folder.join("x-shell.db");
        let key = "38".repeat(32);
        let reopen =
            || Store::initialize(Connection::open(&database).unwrap(), Some(&key)).unwrap();
        let source = folder.join("original.png");
        image::RgbImage::from_pixel(2, 2, image::Rgb([255, 0, 0]))
            .save(&source)
            .unwrap();
        let old_image = crate::read_background(&source).unwrap();

        let mut store = reopen();
        store.set_background(Some(old_image.clone())).unwrap();
        drop(store);
        let mut store = reopen().use_background_file(&folder).unwrap();
        let path = folder.join(BACKGROUND_FILE);
        let old_revision = store.background().unwrap().unwrap().revision;
        fs::remove_file(&source).unwrap();
        assert_eq!(fs::read(&path).unwrap(), old_image.1);
        assert_eq!(store.background_image(&old_revision).unwrap(), old_image.1);
        assert!(reopen().background().unwrap().is_none());

        image::RgbImage::from_pixel(2, 2, image::Rgb([0, 0, 255]))
            .save(&source)
            .unwrap();
        let new_image = crate::read_background(&source).unwrap();
        store.set_background(Some(new_image.clone())).unwrap();
        fs::remove_file(&source).unwrap();
        assert_ne!(old_image.1, new_image.1);
        assert_eq!(fs::read(&path).unwrap(), new_image.1);
        assert!(!path.with_extension("jpg.part").exists());
        assert!(store.background_image(&old_revision).is_err());
        store
            .settings(Some(serde_json::json!({"windowTransparency": 100})))
            .unwrap();
        drop(store);

        let mut store = reopen().use_background_file(&folder).unwrap();
        let current = store.background().unwrap().unwrap();
        assert_eq!(
            store.background_image(&current.revision).unwrap(),
            new_image.1
        );
        assert_eq!(store.settings(None).unwrap().window_transparency, 100);
        assert!(store.set_background(None).unwrap().is_none());
        assert!(!path.exists());
        drop(store);
        assert!(reopen()
            .use_background_file(&folder)
            .unwrap()
            .background()
            .unwrap()
            .is_none());
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn encrypted_backup_moves_only_password_sessions_between_independent_databases() {
        use crate::session_backup;

        let folder = std::env::temp_dir().join(format!("x-shell-backup-{}", Uuid::new_v4()));
        std::fs::create_dir(&folder).unwrap();
        let source_db = folder.join("source.db");
        let target_db = folder.join("target.db");
        let source_key = "2a".repeat(32);
        let target_key = "6f".repeat(32);
        let mut source =
            Store::initialize(Connection::open(source_db).unwrap(), Some(&source_key)).unwrap();
        let draft = |id: &str, auth: AuthMode, remember| ProfileDraft {
            profile: Profile {
                protocol: Protocol::Ssh,
                id: id.into(),
                name: id.into(),
                group: "实验室".into(),
                groups: (id == "remembered").then(|| vec!["实验室".into(), "远程".into()]),
                host: format!("{id}.example.com"),
                port: 2222,
                user: "operator".into(),
                auth,
                key_path: "/test/key".into(),
                keep_alive: true,
                log_enabled: false,
                has_secret: false,
            },
            secret: "fake-test-login-password".into(),
            remember,
        };
        source
            .save_profile(draft("remembered", AuthMode::Password, true), vec![])
            .unwrap();
        source
            .save_profile(draft("ask-each-time", AuthMode::Password, false), vec![])
            .unwrap();
        source
            .save_profile(draft("private-key", AuthMode::Key, true), vec![])
            .unwrap();

        let file = folder.join("move.xshell");
        let another = folder.join("another.xshell");
        let password = "test transfer phrase";
        let sessions = source.password_sessions().unwrap();
        assert_eq!(sessions.len(), 2);
        let legacy_file = folder.join("one-group.xshell");
        session_backup::export(&legacy_file, password, &sessions[1..]).unwrap();
        assert!(std::fs::read(&legacy_file)
            .unwrap()
            .starts_with(b"XSHELL\x01"));
        let legacy = session_backup::import(&legacy_file, password).unwrap();
        assert_eq!(legacy[0].group, "实验室");
        assert!(legacy[0].groups.is_none());
        session_backup::export(&file, password, &sessions).unwrap();
        session_backup::export(&another, password, &sessions).unwrap();
        let bytes = std::fs::read(&file).unwrap();
        assert!(bytes.starts_with(b"XSHELL\x02"));
        assert_ne!(bytes, std::fs::read(&another).unwrap());
        for cleartext in ["remembered.example.com", "fake-test-login-password"] {
            assert!(!bytes
                .windows(cleartext.len())
                .any(|part| part == cleartext.as_bytes()));
        }

        let mut target =
            Store::initialize(Connection::open(&target_db).unwrap(), Some(&target_key)).unwrap();
        assert!(session_backup::import(&file, "wrong backup password").is_err());
        let mut damaged = bytes;
        *damaged.last_mut().unwrap() ^= 1;
        std::fs::write(&another, damaged).unwrap();
        assert!(session_backup::import(&another, password).is_err());
        let mut invalid = session_backup::import(&file, password).unwrap();
        invalid[1].port = 0;
        assert!(target.import_password_sessions(invalid).is_err());
        assert!(target.snapshot().unwrap().profiles.is_empty());

        let restored = target
            .import_password_sessions(session_backup::import(&file, password).unwrap())
            .unwrap();
        assert_eq!(restored.profiles.len(), 2);
        assert_eq!(restored.skipped, 0);
        assert!(restored.profiles[0].has_secret);
        assert!(!restored.profiles[1].has_secret);
        assert_eq!(restored.profiles[0].group, "实验室");
        assert_eq!(restored.profiles[0].memberships(), ["实验室", "远程"]);
        assert_eq!(restored.profiles[1].memberships(), ["实验室"]);
        assert_eq!(restored.profiles[0].port, 2222);
        assert!(restored.profiles[0].key_path.is_empty());
        assert_eq!(
            target.profile("remembered").unwrap().unwrap().1,
            "fake-test-login-password"
        );

        let mut existing = draft("remembered", AuthMode::Password, true);
        existing.secret = "target-local-password".into();
        target.save_profile(existing, vec![]).unwrap();
        let repeated = target
            .import_password_sessions(session_backup::import(&file, password).unwrap())
            .unwrap();
        assert!(repeated.profiles.is_empty());
        assert_eq!(repeated.skipped, 2);
        drop(target);

        let target =
            Store::initialize(Connection::open(&target_db).unwrap(), Some(&target_key)).unwrap();
        assert_eq!(
            target.profile("remembered").unwrap().unwrap().1,
            "target-local-password"
        );
        assert!(target
            .profile("ask-each-time")
            .unwrap()
            .unwrap()
            .1
            .is_empty());
        assert!(target.profile("private-key").unwrap().is_none());
        drop(target);
        drop(source);
        std::fs::remove_dir_all(folder).unwrap();
    }
}
