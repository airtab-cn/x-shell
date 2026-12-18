use crate::{error, Auth, Entry, Event, HostKey, InputChunk, Result, Size, SshTarget};
use russh::{
    client,
    keys::{HashAlg, PrivateKeyWithHashAlg},
    ChannelMsg, Disconnect,
};
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{mpsc, watch, Notify},
    time::Instant,
};

pub(crate) type Connection = client::Handle<Verifier>;
type KnownHost = Arc<Mutex<Option<HostKey>>>;
type Transport = watch::Receiver<Option<bool>>;

const SSH_CLOSED: &str = "SSH 连接已结束";
const RETRY_DELAYS: [u64; 6] = [1, 2, 4, 8, 15, 30];
const INPUT_PROBE_IDLE: Duration = Duration::from_secs(3);
const INPUT_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const INPUT_WRITE_TIMEOUT: Duration = Duration::from_secs(8);

struct ConnectFailure {
    message: String,
    retryable: bool,
}

impl ConnectFailure {
    fn fatal(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            retryable: false,
        }
    }

    fn timeout() -> Self {
        Self {
            message: "SSH 连接超时".into(),
            retryable: true,
        }
    }
}

fn network_error(failure: &russh::Error) -> bool {
    matches!(
        failure,
        russh::Error::IO(_)
            | russh::Error::Disconnect
            | russh::Error::HUP
            | russh::Error::ConnectionTimeout
            | russh::Error::KeepaliveTimeout
    )
}

impl From<russh::Error> for ConnectFailure {
    fn from(failure: russh::Error) -> Self {
        Self {
            retryable: network_error(&failure),
            message: error(failure),
        }
    }
}

pub(crate) struct Verifier {
    entry: Arc<Entry>,
    host: String,
    port: u16,
    known_host: KnownHost,
    disconnected: watch::Sender<Option<bool>>,
}

impl client::Handler for Verifier {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        key: &russh::keys::PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        let key = key.public_key();
        let candidate = HostKey {
            host: self.host.clone(),
            port: self.port,
            fingerprint: key.fingerprint(HashAlg::Sha256).to_string(),
            algorithm: key.algorithm().to_string(),
        };
        let previous = self.known_host.lock().unwrap().clone();
        let accepted = self.entry.check_host(candidate.clone(), previous).await;
        if accepted {
            *self.known_host.lock().unwrap() = Some(candidate);
        }
        Ok(accepted)
    }

    async fn disconnected(
        &mut self,
        reason: client::DisconnectReason<Self::Error>,
    ) -> std::result::Result<(), Self::Error> {
        let retryable =
            matches!(&reason, client::DisconnectReason::Error(error) if network_error(error));
        self.disconnected.send_replace(Some(retryable));
        match reason {
            client::DisconnectReason::Error(error) => Err(error),
            client::DisconnectReason::ReceivedDisconnect(_) => Ok(()),
        }
    }
}

async fn connect(
    entry: Arc<Entry>,
    target: &SshTarget,
    known_host: KnownHost,
    disconnected: watch::Sender<Option<bool>>,
    terminal: bool,
) -> std::result::Result<Connection, ConnectFailure> {
    let (keepalive_interval, keepalive_max) = if terminal { (5, 2) } else { (15, 3) };
    let config = client::Config {
        window_size: 256 * 1024,
        maximum_packet_size: 32 * 1024,
        channel_buffer_size: 16,
        keepalive_interval: target
            .keep_alive
            .then_some(Duration::from_secs(keepalive_interval)),
        keepalive_max,
        ..Default::default()
    };
    let handler = Verifier {
        entry,
        host: target.host.clone(),
        port: target.port,
        known_host,
        disconnected,
    };
    let mut handle = client::connect(
        Arc::new(config),
        (target.host.as_str(), target.port),
        handler,
    )
    .await?;
    let accepted = match &target.auth {
        Auth::Password(secret) => handle.authenticate_password(&target.user, secret).await?,
        Auth::Key { path, passphrase } => {
            let path = path.clone();
            let passphrase = passphrase.clone();
            let private_key = tokio::task::spawn_blocking(move || {
                russh::keys::load_secret_key(
                    path,
                    (!passphrase.is_empty()).then_some(passphrase.as_str()),
                )
                .map_err(|failure| match failure {
                    russh::keys::Error::KeyIsEncrypted
                    | russh::keys::Error::SshKey(russh::keys::ssh_key::Error::Crypto) => {
                        "SSH 私钥需要正确的口令".to_owned()
                    }
                    other => error(other),
                })
            })
            .await
            .map_err(|failure| ConnectFailure::fatal(error(failure)))?
            .map_err(ConnectFailure::fatal)?;
            let hash = if private_key.algorithm().is_rsa() {
                handle.best_supported_rsa_hash().await?.flatten()
            } else {
                None
            };
            handle
                .authenticate_publickey(
                    &target.user,
                    PrivateKeyWithHashAlg::new(Arc::new(private_key), hash),
                )
                .await?
        }
    };
    if !accepted.success() {
        return Err(ConnectFailure::fatal("SSH 认证失败，请核对认证信息"));
    }
    Ok(handle)
}

pub async fn run(
    entry: Arc<Entry>,
    mut target: SshTarget,
    mut size: watch::Receiver<Size>,
) -> Result<String> {
    let known_host = Arc::new(Mutex::new(target.previous.take()));
    let mut generation = 0u32;
    let mut attempt = 0;
    loop {
        if attempt > 0 {
            tokio::select! {
                _ = entry.cancelled.cancelled() => break,
                _ = tokio::time::sleep(Duration::from_secs(RETRY_DELAYS[attempt - 1])) => (),
            }
        }
        let (disconnected, transport) = watch::channel(None);
        let timeout = Duration::from_secs(if attempt == 0 { 75 } else { 10 });
        let connected = async {
            let handle = tokio::time::timeout(
                timeout,
                connect(
                    entry.clone(),
                    &target,
                    known_host.clone(),
                    disconnected,
                    true,
                ),
            )
            .await
            .map_err(|_| ConnectFailure::timeout())??;
            let handle = Arc::new(handle);
            let initial = *size.borrow_and_update();
            let channel = tokio::time::timeout(
                Duration::from_secs(15),
                open_shell(&entry, &handle, initial, attempt > 0),
            )
            .await
            .map_err(|_| ConnectFailure::timeout())??;
            Ok::<_, ConnectFailure>((handle, channel))
        };
        let connection = tokio::select! {
            _ = entry.cancelled.cancelled() => break,
            result = connected => result,
        };
        let (handle, channel) = match connection {
            Ok(connection) => connection,
            Err(failure) if attempt > 0 && failure.retryable && attempt < RETRY_DELAYS.len() => {
                attempt += 1;
                continue;
            }
            Err(failure) => return Err(failure.message),
        };
        generation = generation.wrapping_add(1);
        // Each transport owns its input queue. Delayed IPC from the old
        // connection carries its old generation and cannot reach the new shell.
        let (sender, receiver) = mpsc::channel(16);
        *entry.input.lock().unwrap() = (generation, sender);
        *entry.remote.lock().unwrap() = Some(handle.clone());
        (entry.event)(Event::State {
            state: "ready",
            message: None,
            generation: Some(generation),
        });

        let result = run_shell(&entry, &handle, channel, receiver, &mut size, transport).await;
        entry.remote.lock().unwrap().take();
        {
            let mut files = entry.file_scope.lock().unwrap();
            files.cancelled.cancel();
            *files = Arc::default();
        }
        let retry = result.as_ref().is_ok_and(|retry| *retry) && !entry.cancelled.is_cancelled();
        if retry {
            entry.state("reconnecting", None);
        }
        let _ = tokio::time::timeout(
            Duration::from_secs(1),
            handle.disconnect(Disconnect::ByApplication, "", "en"),
        )
        .await;
        result?;
        if !retry || entry.cancelled.is_cancelled() {
            break;
        }
        attempt = 1;
    }
    Ok(SSH_CLOSED.into())
}

async fn open_shell(
    entry: &Entry,
    handle: &Connection,
    initial: Size,
    mut resumed: bool,
) -> std::result::Result<russh::Channel<client::Msg>, ConnectFailure> {
    let mut channel = handle.channel_open_session().await?;
    channel
        .request_pty(
            true,
            "xterm-256color",
            initial.cols.into(),
            initial.rows.into(),
            0,
            0,
            &[],
        )
        .await?;
    channel.request_shell(true).await?;
    let mut replies = 0;
    while replies < 2 {
        match channel.wait().await {
            Some(ChannelMsg::Success) => replies += 1,
            Some(ChannelMsg::Failure | ChannelMsg::Close | ChannelMsg::Eof) => {
                return Err(ConnectFailure::fatal("服务器拒绝请求远程 Shell"));
            }
            None => return Err(russh::Error::Disconnect.into()),
            Some(ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. }) => {
                if std::mem::take(&mut resumed) {
                    (entry.event)(Event::ShellResumed);
                }
                entry
                    .send_output(&data)
                    .await
                    .map_err(ConnectFailure::fatal)?;
            }
            _ => (),
        }
    }
    if resumed {
        (entry.event)(Event::ShellResumed);
    }
    Ok(channel)
}

async fn run_shell(
    entry: &Entry,
    handle: &Connection,
    channel: russh::Channel<client::Msg>,
    mut input: mpsc::Receiver<InputChunk>,
    size: &mut watch::Receiver<Size>,
    mut transport: Transport,
) -> Result<bool> {
    let (mut reader, writer) = channel.split();
    let last_response = Mutex::new(Instant::now());
    let command_submitted = Notify::new();
    let lost = async {
        let _ = transport.changed().await;
        transport.borrow().unwrap_or(true)
    };
    tokio::pin!(lost);

    let read = async {
        while let Some(message) = reader.wait().await {
            *last_response.lock().unwrap() = Instant::now();
            match message {
                ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => {
                    entry.send_output(&data).await?
                }
                ChannelMsg::Close | ChannelMsg::Eof => return Ok::<_, String>(true),
                _ => (),
            }
        }
        Ok(false)
    };
    let write = async {
        loop {
            tokio::select! {
                data = input.recv() => {
                    let Some(mut chunk) = data else { return Ok(false); };
                    // A recently responsive connection can take input immediately. Probe an
                    // idle link before handing it new bytes, since TCP may still accept writes.
                    let idle = last_response.lock().unwrap().elapsed() >= INPUT_PROBE_IDLE;
                    if idle {
                        match tokio::time::timeout(INPUT_PROBE_TIMEOUT, handle.send_ping()).await {
                            Ok(result) => result.map_err(error)?,
                            Err(_) => return Ok(true),
                        }
                        *last_response.lock().unwrap() = Instant::now();
                    }
                    if !chunk.begin(entry) { continue; }
                    let submitted = matches!(chunk.bytes.as_slice(), b"\r" | b"\n");
                    let bytes = std::mem::take(&mut chunk.bytes);
                    match tokio::time::timeout(INPUT_WRITE_TIMEOUT, writer.data_bytes(bytes)).await {
                        Ok(result) => result.map_err(error)?,
                        Err(_) => return Ok(true),
                    }
                    chunk.written();
                    if submitted && !idle { command_submitted.notify_one(); }
                }
                value = size.changed() => {
                    if value.is_err() { return Ok(false); }
                    let size = *size.borrow_and_update();
                    writer.window_change(size.cols.into(), size.rows.into(), 0, 0).await.map_err(error)?;
                }
            }
        }
    };
    let probe_after_submit = async {
        loop {
            command_submitted.notified().await;
            match tokio::time::timeout(INPUT_PROBE_TIMEOUT, handle.send_ping()).await {
                Ok(Ok(())) => *last_response.lock().unwrap() = Instant::now(),
                Ok(Err(_)) | Err(_) => {
                    (entry.event)(Event::InputUnconfirmed);
                    return true;
                }
            }
        }
    };
    tokio::select! {
        biased;
        _ = entry.cancelled.cancelled() => Ok(false),
        result = read => {
            if result? {
                Ok(false)
            } else {
                Ok(lost.await)
            }
        }
        retry = &mut lost => Ok(retry),
        retry = probe_after_submit => Ok(retry),
        result = write => {
            match result {
                Ok(retry) => Ok(retry),
                Err(failure) => match tokio::time::timeout(Duration::from_millis(250), lost).await {
                    Ok(retry) => Ok(retry),
                    Err(_) => Err(failure),
                },
            }
        }
    }
}

pub async fn run_files(entry: Arc<Entry>, mut target: SshTarget) -> Result<String> {
    let known_host = Arc::new(Mutex::new(target.previous.take()));
    let (disconnected, mut transport) = watch::channel(None);
    let connection = tokio::select! {
        _ = entry.cancelled.cancelled() => return Ok("SFTP 连接已关闭".into()),
        result = tokio::time::timeout(Duration::from_secs(75), connect(entry.clone(), &target, known_host, disconnected, false)) =>
            Arc::new(result.map_err(|_| "SFTP 连接超时".to_string())?.map_err(|failure| failure.message)?),
    };
    *entry.remote.lock().unwrap() = Some(connection.clone());
    let scope = entry.file_scope.lock().unwrap().clone();
    let status = tokio::select! {
        _ = entry.cancelled.cancelled() => Ok(()),
        _ = transport.changed() => Err("服务器关闭了 SSH 连接".into()),
        result = scope.files(&entry) => {
            match result {
                Ok(_) => {
                    entry.state("ready", None);
                    tokio::select! {
                        _ = entry.cancelled.cancelled() => (),
                        _ = transport.changed() => (),
                    }
                    Ok(())
                }
                Err(error) => Err(error),
            }
        }
    };
    let _ = tokio::time::timeout(
        Duration::from_secs(1),
        connection.disconnect(Disconnect::ByApplication, "", "en"),
    )
    .await;
    status.map(|_| "SFTP 连接已关闭".into())
}
