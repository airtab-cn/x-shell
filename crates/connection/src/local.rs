use crate::{error, Entry, InputChunk, Result, Size};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use std::{
    io::{self, Read, Write},
    sync::{Arc, Mutex},
};
use tokio::{
    runtime::Handle,
    sync::{mpsc, watch},
};

fn pty_size(size: Size) -> PtySize {
    PtySize {
        cols: size.cols,
        rows: size.rows,
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn shell() -> CommandBuilder {
    let mut command = if cfg!(windows) {
        let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        let mut command = CommandBuilder::new(
            std::path::PathBuf::from(root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe"),
        );
        command.arg("-NoLogo");
        command
    } else {
        let path = std::env::var_os("SHELL")
            .filter(|path| std::path::Path::new(path).is_absolute())
            .unwrap_or_else(|| "/bin/zsh".into());
        let mut command = CommandBuilder::new(path);
        command.arg("-l");
        command
    };
    if let Some(home) = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }) {
        command.cwd(home);
    }
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
    command
}

pub async fn run(
    entry: Arc<Entry>,
    mut input: mpsc::Receiver<InputChunk>,
    mut size: watch::Receiver<Size>,
) -> Result<String> {
    let initial = *size.borrow_and_update();
    let (master, mut reader, mut writer, mut child) =
        tokio::task::spawn_blocking(move || -> Result<_> {
            let pair = native_pty_system()
                .openpty(pty_size(initial))
                .map_err(error)?;
            let reader = pair.master.try_clone_reader().map_err(error)?;
            let writer = pair.master.take_writer().map_err(error)?;
            let child = pair.slave.spawn_command(shell()).map_err(error)?;
            Ok((pair.master, reader, writer, child))
        })
        .await
        .map_err(error)??;
    let master = Arc::new(Mutex::new(master));
    let output_entry = entry.clone();
    let runtime = Handle::current();
    let mut output = tokio::task::spawn_blocking(move || -> Result<()> {
        let mut buffer = [0u8; 16384];
        while !output_entry.cancelled.is_cancelled() {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(size) => runtime.block_on(output_entry.send_output(&buffer[..size]))?,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error)
                    if error.raw_os_error() == Some(5)
                        || error.kind() == io::ErrorKind::BrokenPipe =>
                {
                    break
                }
                Err(failure) => return Err(error(failure)),
            }
        }
        Ok(())
    });
    let drive_entry = entry.clone();
    let mut drive = tokio::task::spawn_blocking(move || -> Result<()> {
        let runtime = Handle::current();
        while let Some(mut chunk) = runtime.block_on(async {
            tokio::select! {
                _ = drive_entry.cancelled.cancelled() => None,
                data = input.recv() => data,
            }
        }) {
            if chunk.begin(&drive_entry) {
                writer.write_all(&chunk.bytes).map_err(error)?;
                chunk.written();
            }
        }
        Ok(())
    });
    entry.state("ready", None);
    let result = loop {
        tokio::select! {
            _ = entry.cancelled.cancelled() => break Ok(()),
            result = &mut output => break result.map_err(error).and_then(|result| result),
            result = &mut drive => break result.map_err(error).and_then(|result| result),
            changed = size.changed() => {
                if changed.is_err() { break Ok(()); }
                let dimensions = pty_size(*size.borrow_and_update());
                let _ = master.lock().unwrap().resize(dimensions);
            }
        }
    };
    entry.cancelled.cancel();
    tokio::task::spawn_blocking(move || {
        if child.try_wait().ok().flatten().is_none() {
            let _ = child.kill();
        }
        drop(master);
        let _ = child.wait();
    })
    .await
    .map_err(error)?;
    result.map(|_| "本地 Shell 已退出".into())
}
