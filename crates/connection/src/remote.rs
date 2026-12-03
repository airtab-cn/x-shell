use crate::{error, Auth, Entry, HostKey, Result, Size, SshTarget};
use russh::{
    client,
    keys::{HashAlg, PrivateKeyWithHashAlg},
    ChannelMsg, Disconnect,
};
use std::{sync::Arc, time::Duration};
use tokio::sync::{mpsc, watch};
use tokio_util::sync::CancellationToken;

pub(crate) type Connection = client::Handle<Verifier>;

pub(crate) struct Verifier {
    entry: Arc<Entry>,
    host: String,
    port: u16,
    previous: Option<HostKey>,
    disconnected: CancellationToken,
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
        Ok(self
            .entry
            .check_host(candidate, self.previous.clone())
            .await)
    }

    async fn disconnected(
        &mut self,
        reason: client::DisconnectReason<Self::Error>,
    ) -> std::result::Result<(), Self::Error> {
        self.disconnected.cancel();
        match reason {
            client::DisconnectReason::Error(error) => Err(error),
            client::DisconnectReason::ReceivedDisconnect(_) => Ok(()),
        }
    }
}

async fn connect(
    entry: Arc<Entry>,
    target: SshTarget,
    disconnected: CancellationToken,
) -> Result<Connection> {
    let config = client::Config {
        window_size: 256 * 1024,
        maximum_packet_size: 32 * 1024,
        channel_buffer_size: 16,
        keepalive_interval: target.keep_alive.then_some(Duration::from_secs(15)),
        keepalive_max: 3,
        ..Default::default()
    };
    let handler = Verifier {
        entry,
        host: target.host.clone(),
        port: target.port,
        previous: target.previous,
        disconnected,
    };
    let mut handle = client::connect(
        Arc::new(config),
        (target.host.as_str(), target.port),
        handler,
    )
    .await
    .map_err(error)?;
    let accepted = match target.auth {
        Auth::Password(secret) => handle
            .authenticate_password(target.user, secret)
            .await
            .map_err(error)?,
        Auth::Key { path, passphrase } => {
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
            .map_err(error)??;
            let hash = if private_key.algorithm().is_rsa() {
                handle
                    .best_supported_rsa_hash()
                    .await
                    .map_err(error)?
                    .flatten()
            } else {
                None
            };
            handle
                .authenticate_publickey(
                    target.user,
                    PrivateKeyWithHashAlg::new(Arc::new(private_key), hash),
                )
                .await
                .map_err(error)?
        }
    };
    if !accepted.success() {
        return Err("SSH 认证失败，请核对认证信息".into());
    }
    Ok(handle)
}

pub async fn run(
    entry: Arc<Entry>,
    target: SshTarget,
    mut input: mpsc::Receiver<Vec<u8>>,
    mut size: watch::Receiver<Size>,
) -> Result<String> {
    let joined = tokio::select! {
        _ = entry.cancelled.cancelled() => return Ok("SSH 连接已结束".into()),
        value = tokio::time::timeout(Duration::from_secs(75), connect(entry.clone(), target, CancellationToken::new())) => value
    };
    let handle = Arc::new(joined.map_err(|_| "SSH 连接超时".to_string())??);
    let open_shell = async {
        let mut channel = handle.channel_open_session().await.map_err(error)?;
        let initial = *size.borrow_and_update();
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
            .await
            .map_err(error)?;
        channel.request_shell(true).await.map_err(error)?;
        let mut replies = 0;
        while replies < 2 {
            match channel.wait().await {
                Some(ChannelMsg::Success) => replies += 1,
                Some(ChannelMsg::Failure) | Some(ChannelMsg::Close | ChannelMsg::Eof) | None => {
                    return Err("服务器拒绝请求远程 Shell".to_string());
                }
                Some(ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. }) => {
                    entry.send_output(&data).await?
                }
                _ => (),
            }
        }
        Ok(channel)
    };
    let channel = tokio::select! {
        _ = entry.cancelled.cancelled() => return Ok("SSH 连接已结束".into()),
        result = tokio::time::timeout(Duration::from_secs(15), open_shell) =>
            result.map_err(|_| "等待远程 Shell 超时".to_string())??,
    };
    let (mut reader, writer) = channel.split();
    *entry.remote.lock().unwrap() = Some(handle.clone());
    entry.state("ready", None);

    let read = async {
        while let Some(message) = reader.wait().await {
            match message {
                ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => {
                    entry.send_output(&data).await?
                }
                ChannelMsg::Close | ChannelMsg::Eof => break,
                _ => (),
            }
        }
        Ok(())
    };
    let write = async {
        loop {
            tokio::select! {
                data = input.recv() => {
                    let Some(data) = data else { return Ok(()); };
                    writer.data_bytes(data).await.map_err(error)?;
                }
                value = size.changed() => {
                    if value.is_err() { return Ok(()); }
                    let size = *size.borrow_and_update();
                    writer.window_change(size.cols.into(), size.rows.into(), 0, 0).await.map_err(error)?;
                }
            }
        }
    };
    let result = tokio::select! {
        _ = entry.cancelled.cancelled() => Ok(()),
        result = read => result,
        result = write => result,
    };
    entry.remote.lock().unwrap().take();
    let _ = tokio::time::timeout(
        Duration::from_secs(1),
        handle.disconnect(Disconnect::ByApplication, "", "en"),
    )
    .await;
    result.map(|_| "SSH 连接已结束".into())
}

pub async fn run_files(entry: Arc<Entry>, target: SshTarget) -> Result<String> {
    let disconnected = CancellationToken::new();
    let connection = tokio::select! {
        _ = entry.cancelled.cancelled() => return Ok("SFTP 连接已关闭".into()),
        result = tokio::time::timeout(Duration::from_secs(75), connect(entry.clone(), target, disconnected.clone())) =>
            Arc::new(result.map_err(|_| "SFTP 连接超时".to_string())??),
    };
    *entry.remote.lock().unwrap() = Some(connection.clone());
    let scope = entry.file_scope.lock().unwrap().clone();
    let status = tokio::select! {
        _ = entry.cancelled.cancelled() => Ok(()),
        _ = disconnected.cancelled() => Err("服务器关闭了 SSH 连接".into()),
        result = scope.files(&entry) => {
            match result {
                Ok(_) => {
                    entry.state("ready", None);
                    tokio::select! {
                        _ = entry.cancelled.cancelled() => (),
                        _ = disconnected.cancelled() => (),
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
