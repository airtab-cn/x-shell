mod files;
mod local;
mod remote;
mod vnc;

pub use files::{LocalTransfer, RemoteDirectory};

use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::{mpsc, oneshot, watch, Notify};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

type Result<T> = std::result::Result<T, String>;
pub type Output = Arc<dyn Fn(Vec<u8>) -> bool + Send + Sync>;
pub type Events = Arc<dyn Fn(Event) -> bool + Send + Sync>;
pub type InputObserver = Arc<dyn Fn(&str) + Send + Sync>;

const OUTPUT_LIMIT: usize = 256 * 1024;
const INPUT_CHUNK_BYTES: usize = 16 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum InputDelivery {
    Written,
    NotSent,
    Unconfirmed,
}

struct InputChunk {
    bytes: Vec<u8>,
    reported: Option<oneshot::Sender<InputDelivery>>,
    user: bool,
    started: bool,
}

impl InputChunk {
    fn untracked(bytes: Vec<u8>) -> Self {
        Self {
            bytes,
            reported: None,
            user: false,
            started: false,
        }
    }

    fn begin(&mut self, entry: &Entry) -> bool {
        if self
            .reported
            .as_ref()
            .is_some_and(oneshot::Sender::is_closed)
        {
            return false;
        }
        self.started = true;
        if let Some(observe) = entry.observe_input.as_ref().filter(|_| self.user) {
            if let Ok(text) = std::str::from_utf8(&self.bytes) {
                observe(text);
            }
        }
        true
    }

    fn written(&mut self) {
        if let Some(reported) = self.reported.take() {
            let _ = reported.send(InputDelivery::Written);
        }
    }
}

impl Drop for InputChunk {
    fn drop(&mut self) {
        if let Some(reported) = self.reported.take() {
            let delivery = if self.started {
                InputDelivery::Unconfirmed
            } else {
                InputDelivery::NotSent
            };
            let _ = reported.send(delivery);
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Size {
    pub cols: u16,
    pub rows: u16,
}

impl Size {
    pub fn new(cols: u16, rows: u16) -> Self {
        Self {
            cols: cols.clamp(2, 1000),
            rows: rows.clamp(2, 1000),
        }
    }
}

pub enum Target {
    Local,
    Ssh(SshTarget),
    Sftp(SshTarget),
    Vnc { host: String, port: u16 },
}

pub struct SshTarget {
    pub host: String,
    pub port: u16,
    pub user: String,
    pub auth: Auth,
    pub keep_alive: bool,
    pub previous: Option<HostKey>,
}

pub enum Auth {
    Password(String),
    Key { path: PathBuf, passphrase: String },
}

#[derive(Clone, Serialize, Deserialize)]
pub struct HostKey {
    pub host: String,
    pub port: u16,
    pub fingerprint: String,
    pub algorithm: String,
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Event {
    State {
        state: &'static str,
        message: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        generation: Option<u32>,
    },
    Trust {
        challenge: String,
        candidate: HostKey,
        previous: Option<HostKey>,
    },
    Transfer {
        name: String,
        sent: u64,
        total: u64,
        status: &'static str,
        message: Option<String>,
    },
    #[serde(rename = "logError")]
    LogError {
        message: String,
    },
    #[serde(rename = "inputUnconfirmed")]
    InputUnconfirmed,
    ShellResumed,
}

struct TrustRequest {
    id: String,
    candidate: HostKey,
    reply: oneshot::Sender<bool>,
}

struct Entry {
    cancelled: CancellationToken,
    input: Mutex<(u32, mpsc::Sender<InputChunk>)>,
    binary_input: bool,
    size: watch::Sender<Size>,
    pending: Mutex<usize>,
    drained: Notify,
    trust: Mutex<Option<TrustRequest>>,
    remote: Mutex<Option<Arc<remote::Connection>>>,
    file_scope: Mutex<Arc<files::Scope>>,
    transfer: Mutex<Option<CancellationToken>>,
    output: Output,
    event: Events,
    observe_input: Option<InputObserver>,
}

#[derive(Clone, Default)]
pub struct Sessions(Arc<Mutex<HashMap<String, Arc<Entry>>>>);

impl Sessions {
    pub fn start(
        &self,
        id: String,
        target: Target,
        size: Size,
        output: Output,
        event: Events,
    ) -> Result<()> {
        self.start_observed(id, target, size, output, event, None)
    }

    pub fn start_observed(
        &self,
        id: String,
        target: Target,
        size: Size,
        output: Output,
        event: Events,
        observe_input: Option<InputObserver>,
    ) -> Result<()> {
        if id.is_empty()
            || id.len() > 80
            || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
        {
            return Err("无效的终端会话".into());
        }
        let (input, read) = mpsc::channel(16);
        let binary_input = matches!(target, Target::Vnc { .. });
        let (size, resize) = watch::channel(size);
        let entry = Arc::new(Entry {
            cancelled: CancellationToken::new(),
            input: Mutex::new((0, input)),
            binary_input,
            size,
            pending: Mutex::new(0),
            drained: Notify::new(),
            trust: Mutex::new(None),
            remote: Mutex::new(None),
            file_scope: Default::default(),
            transfer: Mutex::new(None),
            output,
            event,
            observe_input,
        });
        let mut entries = self.0.lock().unwrap();
        if entries.contains_key(&id) {
            return Err("终端会话已经存在".into());
        }
        entries.insert(id.clone(), entry.clone());
        drop(entries);
        let owner = self.clone();
        tokio::spawn(async move {
            entry.state("connecting", None);
            let result = match target {
                Target::Local => local::run(entry.clone(), read, resize).await,
                Target::Ssh(target) => {
                    drop(read);
                    remote::run(entry.clone(), target, resize).await
                }
                Target::Sftp(target) => remote::run_files(entry.clone(), target).await,
                Target::Vnc { host, port } => vnc::run(entry.clone(), host, port, read).await,
            };
            entry.cancelled.cancel();
            entry.file_scope.lock().unwrap().cancelled.cancel();
            entry.remote.lock().unwrap().take();
            let mut entries = owner.0.lock().unwrap();
            if entries
                .get(&id)
                .is_some_and(|current| Arc::ptr_eq(current, &entry))
            {
                entries.remove(&id);
                drop(entries);
                match result {
                    Ok(message) => entry.state("closed", Some(message)),
                    Err(error) => entry.state("error", Some(error)),
                }
            }
        });
        Ok(())
    }

    pub fn close(&self, id: &str) {
        if let Some(entry) = self.0.lock().unwrap().remove(id) {
            entry.cancelled.cancel();
        }
    }

    pub fn close_all(&self) {
        for entry in self.0.lock().unwrap().drain().map(|(_, entry)| entry) {
            entry.cancelled.cancel();
        }
    }

    pub fn has_active(&self) -> bool {
        !self.0.lock().unwrap().is_empty()
    }

    fn find(&self, id: &str) -> Option<Arc<Entry>> {
        self.0.lock().unwrap().get(id).cloned()
    }

    fn require(&self, id: &str) -> Result<Arc<Entry>> {
        self.find(id).ok_or_else(|| "SSH 会话未连接".into())
    }

    pub fn input(&self, inputs: Vec<(String, String)>) -> Result<()> {
        self.input_with_source(
            inputs
                .into_iter()
                .map(|(id, data)| (id, data, true, None))
                .collect(),
        )
    }

    pub fn input_with_source(
        &self,
        inputs: Vec<(String, String, bool, Option<u32>)>,
    ) -> Result<()> {
        if inputs
            .iter()
            .any(|(_, data, _, _)| data.len() > 1024 * 1024)
        {
            return Err("终端输入过长或同步目标过多".into());
        }
        let mut queued = Vec::with_capacity(inputs.len());
        for (id, data, user, generation) in inputs {
            if let Some(entry) = self.find(&id).filter(|entry| !entry.binary_input) {
                let sender = {
                    let input = entry.input.lock().unwrap();
                    if generation.is_some_and(|expected| expected != input.0) {
                        continue;
                    }
                    input.1.clone()
                };
                match sender.try_reserve_owned() {
                    Ok(permit) => queued.push((permit, data, user, entry)),
                    Err(mpsc::error::TrySendError::Closed(_)) => (),
                    Err(mpsc::error::TrySendError::Full(_)) => {
                        return Err("终端输入队列已满，本次输入未发送".into())
                    }
                }
            }
        }
        for (permit, data, user, entry) in queued {
            if let Some(observe) = entry.observe_input.as_ref().filter(|_| user) {
                observe(&data);
            }
            permit.send(InputChunk::untracked(data.into_bytes()));
        }
        Ok(())
    }

    /// Resolve only when the terminal writer has consumed this chunk.
    pub async fn write_input(
        &self,
        id: &str,
        data: String,
        user: bool,
        generation: u32,
    ) -> InputDelivery {
        if data.is_empty() || data.len() > INPUT_CHUNK_BYTES {
            return InputDelivery::NotSent;
        }
        let Some(entry) = self.find(id).filter(|entry| !entry.binary_input) else {
            return InputDelivery::NotSent;
        };
        let sender = {
            let input = entry.input.lock().unwrap();
            if input.0 != generation {
                return InputDelivery::NotSent;
            }
            input.1.clone()
        };
        let permit = tokio::select! {
            _ = entry.cancelled.cancelled() => return InputDelivery::NotSent,
            result = tokio::time::timeout(Duration::from_secs(3), sender.reserve_owned()) => {
                let Ok(Ok(permit)) = result else { return InputDelivery::NotSent; };
                permit
            }
        };
        let (reported, completion) = oneshot::channel();
        permit.send(InputChunk {
            bytes: data.into_bytes(),
            reported: Some(reported),
            user,
            started: false,
        });
        completion.await.unwrap_or(InputDelivery::Unconfirmed)
    }

    pub fn vnc_input(&self, id: &str, data: &[u8]) -> Result<()> {
        if data.len() > 64 * 1024 {
            return Err("VNC 输入过长".into());
        }
        let entry = self
            .find(id)
            .filter(|entry| entry.binary_input)
            .ok_or("VNC 连接已关闭")?;
        let input = entry.input.lock().unwrap();
        input
            .1
            .try_send(InputChunk::untracked(data.to_vec()))
            .map_err(|failure| match failure {
                mpsc::error::TrySendError::Closed(_) => "VNC 连接已关闭".into(),
                mpsc::error::TrySendError::Full(_) => "VNC 输入队列已满".into(),
            })
    }

    pub fn resize(&self, id: &str, size: Size) {
        if let Some(entry) = self.find(id) {
            entry.size.send_if_modified(|current| {
                if *current == size {
                    false
                } else {
                    *current = size;
                    true
                }
            });
        }
    }

    pub fn ack(&self, id: &str, size: usize) {
        if let Some(entry) = self.find(id) {
            let mut pending = entry.pending.lock().unwrap();
            *pending = pending.saturating_sub(size);
            entry.drained.notify_one();
        }
    }

    pub fn trust<F>(&self, id: &str, challenge: &str, decision: &str, save: F) -> Result<()>
    where
        F: FnOnce(&HostKey) -> Result<()>,
    {
        let Some(entry) = self.find(id) else {
            return Ok(());
        };
        let mut trust = entry.trust.lock().unwrap();
        if trust.as_ref().is_none_or(|request| request.id != challenge) {
            return Ok(());
        }
        let request = trust.take().unwrap();
        drop(trust);
        let result = match decision {
            "save" => save(&request.candidate).map(|_| true),
            "once" => Ok(true),
            _ => Ok(false),
        };
        let _ = request.reply.send(matches!(result, Ok(true)));
        result.map(|_| ())
    }
}

impl Entry {
    fn state(&self, state: &'static str, message: Option<String>) {
        (self.event)(Event::State {
            state,
            message,
            generation: None,
        });
    }

    async fn send_output(&self, data: &[u8]) -> Result<()> {
        for part in data.chunks(32 * 1024) {
            loop {
                let changed = self.drained.notified();
                {
                    let mut pending = self.pending.lock().unwrap();
                    if *pending + part.len() <= OUTPUT_LIMIT {
                        *pending += part.len();
                        break;
                    }
                }
                tokio::select! {
                    _ = self.cancelled.cancelled() => return Ok(()),
                    _ = changed => (),
                }
            }
            if self.cancelled.is_cancelled() {
                return Ok(());
            }
            if !(self.output)(part.to_vec()) {
                self.cancelled.cancel();
                return Err("终端输出通道已关闭".into());
            }
        }
        Ok(())
    }

    async fn check_host(&self, candidate: HostKey, previous: Option<HostKey>) -> bool {
        if previous
            .as_ref()
            .is_some_and(|key| key.fingerprint == candidate.fingerprint)
        {
            return true;
        }
        let challenge = Uuid::new_v4().to_string();
        if previous.is_some() {
            (self.event)(Event::Trust {
                challenge,
                candidate,
                previous,
            });
            return false;
        }
        let (reply, decision) = oneshot::channel();
        *self.trust.lock().unwrap() = Some(TrustRequest {
            id: challenge.clone(),
            candidate: candidate.clone(),
            reply,
        });
        if !(self.event)(Event::Trust {
            challenge,
            candidate,
            previous: None,
        }) {
            return false;
        }
        tokio::select! {
            _ = self.cancelled.cancelled() => false,
            approved = tokio::time::timeout(std::time::Duration::from_secs(60), decision) => matches!(approved, Ok(Ok(true))),
        }
    }
}

pub(crate) fn error(value: impl std::fmt::Display) -> String {
    value.to_string()
}
