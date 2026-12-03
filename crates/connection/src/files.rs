use crate::{error, Entry, Event, Result, Sessions};
use russh_sftp::{client::SftpSession, protocol::OpenFlags};
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Serialize)]
pub struct RemoteDirectory {
    pub path: String,
    pub items: Vec<RemoteItem>,
}

#[derive(Serialize)]
pub struct RemoteItem {
    name: String,
    directory: bool,
    size: u64,
}

pub enum LocalTransfer {
    Upload { local: PathBuf, directory: String },
    Download { remote: String, local: PathBuf },
}

#[derive(Default)]
pub(crate) struct Scope {
    pub cancelled: CancellationToken,
    client: tokio::sync::Mutex<Option<Arc<SftpSession>>>,
}

fn valid_path(path: &str) -> Result<()> {
    if path.is_empty() || path.len() > 8192 || path.contains('\0') {
        Err("远程路径无效".into())
    } else {
        Ok(())
    }
}

fn remote_child(directory: &str, name: &str) -> String {
    format!("{}/{}", directory.trim_end_matches('/'), name)
}

impl Sessions {
    pub async fn list(&self, id: &str, path: String) -> Result<RemoteDirectory> {
        valid_path(&path)?;
        let entry = self.require(id)?;
        let scope = entry.file_scope.lock().unwrap().clone();
        tokio::select! {
            _ = scope.cancelled.cancelled() => Err("文件面板已关闭".into()),
            result = async {
                let sftp = scope.files(&entry).await?;
                let path = sftp.canonicalize(path).await.map_err(error)?;
                let mut items: Vec<_> = sftp.read_dir(&path).await.map_err(error)?
                    .filter_map(|file| {
                        let name = file.file_name();
                        if name == "." || name == ".." || name.contains('/') { return None; }
                        let attrs = file.metadata();
                        Some(RemoteItem { name, directory: attrs.is_dir(), size: attrs.size.unwrap_or(0) })
                    }).collect();
                items.sort_by(|a, b| b.directory.cmp(&a.directory).then(a.name.cmp(&b.name)));
                Ok(RemoteDirectory { path, items })
            } => result,
        }
    }

    pub async fn transfer(&self, id: &str, transfer: LocalTransfer) -> Result<()> {
        let entry = self.require(id)?;
        let scope = entry.file_scope.lock().unwrap().clone();
        let token = scope.cancelled.child_token();
        {
            let mut active = entry.transfer.lock().unwrap();
            if active.is_some() {
                return Err("此会话已有进行中的传输".into());
            }
            *active = Some(token.clone());
        }
        let result = transfer_file(&entry, &scope, &token, transfer).await;
        entry.transfer.lock().unwrap().take();
        result
    }

    pub fn cancel_transfer(&self, id: &str) {
        if let Some(entry) = self.find(id) {
            if let Some(token) = entry.transfer.lock().unwrap().as_ref() {
                token.cancel();
            }
        }
    }

    pub fn close_files(&self, id: &str) {
        if let Some(entry) = self.find(id) {
            let mut scope = entry.file_scope.lock().unwrap();
            scope.cancelled.cancel();
            *scope = Arc::default();
        }
    }
}

impl Scope {
    pub(crate) async fn files(&self, entry: &Entry) -> Result<Arc<SftpSession>> {
        let mut cache = self.client.lock().await;
        if let Some(sftp) = cache.as_ref() {
            return Ok(sftp.clone());
        }
        let connection = entry
            .remote
            .lock()
            .unwrap()
            .clone()
            .ok_or("SSH 会话未连接")?;
        let open = async {
            let mut channel = connection.channel_open_session().await.map_err(error)?;
            channel
                .request_subsystem(true, "sftp")
                .await
                .map_err(error)?;
            loop {
                match channel.wait().await {
                    Some(russh::ChannelMsg::Success) => break,
                    Some(
                        russh::ChannelMsg::Failure
                        | russh::ChannelMsg::Close
                        | russh::ChannelMsg::Eof,
                    )
                    | None => {
                        let _ = channel.close().await;
                        return Err("服务器不允许使用 SFTP".to_string());
                    }
                    _ => (),
                }
            }
            SftpSession::new(channel.into_stream()).await.map_err(error)
        };
        let sftp = Arc::new(
            tokio::time::timeout(Duration::from_secs(15), open)
                .await
                .map_err(|_| "SFTP 子系统响应超时".to_string())??,
        );
        *cache = Some(sftp.clone());
        Ok(sftp)
    }
}

struct Progress<'a> {
    entry: &'a Entry,
    name: String,
    sent: u64,
    total: u64,
}

impl Progress<'_> {
    fn publish(&self, status: &'static str, message: Option<String>) {
        (self.entry.event)(Event::Transfer {
            name: self.name.clone(),
            sent: self.sent,
            total: self.total,
            status,
            message,
        });
    }
}

async fn copy<R: AsyncRead + Unpin, W: AsyncWrite + Unpin>(
    mut reader: R,
    mut writer: W,
    progress: &mut Progress<'_>,
) -> Result<()> {
    let mut buffer = vec![0u8; 64 * 1024];
    let mut last = Instant::now();
    loop {
        let count = reader.read(&mut buffer).await.map_err(error)?;
        if count == 0 {
            break;
        }
        writer.write_all(&buffer[..count]).await.map_err(error)?;
        progress.sent += count as u64;
        if last.elapsed() >= Duration::from_millis(100) {
            progress.publish("running", None);
            last = Instant::now();
        }
    }
    writer.shutdown().await.map_err(error)
}

async fn transfer_file(
    entry: &Entry,
    scope: &Scope,
    token: &CancellationToken,
    transfer: LocalTransfer,
) -> Result<()> {
    let sftp = tokio::select! {
        _ = token.cancelled() => return Ok(()),
        result = scope.files(entry) => result?,
    };
    match transfer {
        LocalTransfer::Upload { local, directory } => {
            valid_path(&directory)?;
            let name = local
                .file_name()
                .and_then(|name| name.to_str())
                .ok_or("文件名无效")?
                .to_string();
            if name.contains('/') {
                return Err("文件名无效".into());
            }
            let target = remote_child(&directory, &name);
            if sftp.try_exists(&target).await.map_err(error)? {
                return Err("目标目录已有同名文件".into());
            }
            let source = tokio::fs::File::open(&local).await.map_err(error)?;
            let total = source.metadata().await.map_err(error)?.len();
            let partial = remote_child(&directory, &format!(".x-shell-{}.part", Uuid::new_v4()));
            let writer = sftp
                .open_with_flags(
                    &partial,
                    OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
                )
                .await
                .map_err(error)?;
            let mut progress = Progress {
                entry,
                name,
                sent: 0,
                total,
            };
            progress.publish("running", None);
            let result = tokio::select! {
                _ = token.cancelled() => None,
                result = copy(source, writer, &mut progress) => Some(result),
            };
            match result {
                None => {
                    let _ = sftp.remove_file(&partial).await;
                    progress.publish("cancelled", None);
                }
                Some(Ok(())) if !token.is_cancelled() => {
                    match sftp.rename(&partial, &target).await.map_err(error) {
                        Ok(()) => progress.publish("done", None),
                        Err(failure) => {
                            let _ = sftp.remove_file(&partial).await;
                            progress.publish("error", Some(failure));
                        }
                    }
                }
                Some(Err(failure)) => {
                    let _ = sftp.remove_file(&partial).await;
                    progress.publish("error", Some(failure));
                }
                Some(Ok(())) => {
                    let _ = sftp.remove_file(&partial).await;
                    progress.publish("cancelled", None);
                }
            }
        }
        LocalTransfer::Download { remote, local } => {
            valid_path(&remote)?;
            let attrs = sftp.metadata(&remote).await.map_err(error)?;
            if !attrs.is_regular() {
                return Err("请选择普通文件".into());
            }
            let name = remote.rsplit('/').next().unwrap_or("下载").to_string();
            let source = sftp.open(remote).await.map_err(error)?;
            let partial = local.with_file_name(format!(".x-shell-{}.part", Uuid::new_v4()));
            let writer = tokio::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&partial)
                .await
                .map_err(error)?;
            let mut progress = Progress {
                entry,
                name,
                sent: 0,
                total: attrs.size.unwrap_or(0),
            };
            progress.publish("running", None);
            let result = tokio::select! {
                _ = token.cancelled() => None,
                result = copy(source, writer, &mut progress) => Some(result),
            };
            match result {
                Some(Ok(())) if !token.is_cancelled() => {
                    match tokio::fs::rename(&partial, &local).await.map_err(error) {
                        Ok(()) => progress.publish("done", None),
                        Err(failure) => {
                            let _ = tokio::fs::remove_file(&partial).await;
                            progress.publish("error", Some(failure));
                        }
                    }
                }
                Some(Err(failure)) => {
                    let _ = tokio::fs::remove_file(&partial).await;
                    progress.publish("error", Some(failure));
                }
                _ => {
                    let _ = tokio::fs::remove_file(&partial).await;
                    progress.publish("cancelled", None);
                }
            }
        }
    }
    Ok(())
}
