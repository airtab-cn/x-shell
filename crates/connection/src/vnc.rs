use crate::{error, Entry, InputChunk, Result};
use std::{sync::Arc, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
    sync::mpsc,
};

pub async fn run(
    entry: Arc<Entry>,
    host: String,
    port: u16,
    mut input: mpsc::Receiver<InputChunk>,
) -> Result<String> {
    let stream = tokio::select! {
        _ = entry.cancelled.cancelled() => return Ok("VNC 连接已关闭".into()),
        stream = tokio::time::timeout(Duration::from_secs(15), TcpStream::connect((host.as_str(), port))) =>
            stream.map_err(|_| "VNC 连接超时".to_string())?.map_err(error)?,
    };
    stream.set_nodelay(true).map_err(error)?;
    let (mut reader, mut writer) = stream.into_split();
    entry.state("ready", None);

    let read = async {
        let mut buffer = [0u8; 32 * 1024];
        loop {
            let count = reader.read(&mut buffer).await.map_err(error)?;
            if count == 0 {
                return Ok(());
            }
            entry.send_output(&buffer[..count]).await?;
        }
    };
    let write = async {
        while let Some(data) = input.recv().await {
            writer.write_all(&data.bytes).await.map_err(error)?;
        }
        Ok(())
    };
    tokio::select! {
        _ = entry.cancelled.cancelled() => Ok(()),
        result = read => result,
        result = write => result,
    }
    .map(|_| "VNC 连接已关闭".into())
}
