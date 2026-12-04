use chrono::{DateTime, Local, NaiveDate};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{self, BufWriter, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc, Weak,
    },
    thread,
    time::{Duration, SystemTime},
};
use x_shell_connection::{Event, Events};

const MAX_LINE: usize = 64 * 1024;

enum Message {
    Data(Arc<Recorder>, bool, SystemTime, Vec<u8>),
    Finish(String),
    Stop,
}

pub struct LogWriter {
    sender: mpsc::SyncSender<Message>,
    worker: Option<thread::JoinHandle<()>>,
}

impl LogWriter {
    pub fn start() -> io::Result<Self> {
        let (sender, receiver) = mpsc::sync_channel(64);
        let worker = thread::Builder::new()
            .name("session-logs".into())
            .spawn(move || write_logs(receiver))?;
        Ok(Self {
            sender,
            worker: Some(worker),
        })
    }

    pub fn record(
        &self,
        id: String,
        name: &str,
        directory: PathBuf,
        events: Events,
    ) -> Arc<Recorder> {
        Arc::new(Recorder {
            id,
            name: safe_name(name),
            directory,
            events,
            sender: self.sender.clone(),
            failed: AtomicBool::new(false),
        })
    }

    pub fn shutdown(&mut self) {
        if let Some(worker) = self.worker.take() {
            let _ = self.sender.send(Message::Stop);
            let _ = worker.join();
        }
    }
}

impl Drop for LogWriter {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub struct Recorder {
    id: String,
    name: String,
    directory: PathBuf,
    sender: mpsc::SyncSender<Message>,
    events: Events,
    failed: AtomicBool,
}

impl Recorder {
    pub fn push(self: &Arc<Self>, input: bool, bytes: &[u8]) {
        if self.failed.load(Ordering::Relaxed) {
            return;
        }
        for chunk in bytes.chunks(32 * 1024) {
            if self
                .sender
                .try_send(Message::Data(
                    self.clone(),
                    input,
                    SystemTime::now(),
                    chunk.to_vec(),
                ))
                .is_err()
            {
                self.fail("会话日志写入积压，已停止记录");
                break;
            }
        }
    }

    fn fail(&self, message: &str) {
        if !self.failed.swap(true, Ordering::Relaxed) {
            (self.events)(Event::LogError {
                message: message.into(),
            });
        }
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        let _ = self.sender.try_send(Message::Finish(self.id.clone()));
    }
}

fn write_logs(receiver: mpsc::Receiver<Message>) {
    let mut sessions = HashMap::<String, (Weak<Recorder>, Transcript)>::new();
    loop {
        let message = if sessions.is_empty() {
            receiver
                .recv()
                .map_err(|_| mpsc::RecvTimeoutError::Disconnected)
        } else {
            receiver.recv_timeout(Duration::from_secs(1))
        };
        match message {
            Ok(Message::Data(log, input, stamp, bytes)) => {
                if log.failed.load(Ordering::Relaxed) {
                    continue;
                }
                let (_, transcript) = sessions.entry(log.id.clone()).or_insert_with(|| {
                    (
                        Arc::downgrade(&log),
                        Transcript::new(log.directory.clone(), log.name.clone()),
                    )
                });
                if transcript.write(input, stamp.into(), &bytes).is_err() {
                    log.fail("无法写入会话日志，已停止记录");
                    sessions.remove(&log.id);
                }
            }
            Ok(Message::Finish(id)) => {
                if let Some((_, mut transcript)) = sessions.remove(&id) {
                    let _ = transcript.finish();
                }
            }
            Err(mpsc::RecvTimeoutError::Timeout) => sessions.retain(|_, (log, transcript)| {
                if log.strong_count() > 0 {
                    return true;
                }
                let _ = transcript.finish();
                false
            }),
            Ok(Message::Stop) | Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    for (log, mut transcript) in sessions.into_values() {
        if transcript.finish().is_err() {
            if let Some(log) = log.upgrade() {
                log.fail("无法写入会话日志，已停止记录");
            }
        }
    }
}

fn safe_name(name: &str) -> String {
    let name: String = name
        .chars()
        .take(55)
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let name = name.trim_matches(['.', ' ']);
    let base = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    if name.is_empty() {
        return "session".into();
    }
    if matches!(base.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|prefix| base.starts_with(prefix))
    {
        return format!("_{name}");
    }
    name.into()
}

#[derive(Default)]
enum Escape {
    #[default]
    None,
    Start,
    Csi,
    String,
    StringEnd,
    Intermediate,
}

#[derive(Default)]
struct Line {
    bytes: Vec<u8>,
    stamp: Option<DateTime<Local>>,
    escape: Escape,
    carriage_return: bool,
}

impl Line {
    fn accept(&mut self, byte: u8, input: bool) -> bool {
        self.escape = match (&self.escape, byte) {
            (Escape::None, 0x1b) => Escape::Start,
            (Escape::Start, b'[') => Escape::Csi,
            (Escape::Start, b']' | b'P' | b'^' | b'_' | b'X') => Escape::String,
            (Escape::Start | Escape::Intermediate, 0x20..=0x2f) => Escape::Intermediate,
            (Escape::Csi, 0x20..=0x3f) => Escape::Csi,
            (Escape::String, 0x1b) => Escape::StringEnd,
            (Escape::String | Escape::StringEnd, 0x07) | (Escape::StringEnd, b'\\') => Escape::None,
            (Escape::String | Escape::StringEnd, _) => Escape::String,
            (Escape::None, _) => {
                let lf_after_cr = self.carriage_return && byte == b'\n';
                self.carriage_return = byte == b'\r';
                match byte {
                    b'\r' | b'\n' => return !lf_after_cr,
                    0x08 | 0x7f if input => {
                        while self.bytes.pop().is_some_and(|c| c & 0xc0 == 0x80) {}
                        if self.bytes.is_empty() {
                            self.stamp = None;
                        }
                    }
                    b'\t' | 0x20..=0x7e | 0x80..=0xff => self.bytes.push(byte),
                    _ => {}
                }
                return false;
            }
            _ => Escape::None,
        };
        false
    }
}

struct Transcript {
    directory: PathBuf,
    name: String,
    file: Option<(NaiveDate, BufWriter<File>)>,
    input: Line,
    output: Line,
}

impl Transcript {
    fn new(directory: PathBuf, name: String) -> Self {
        Self {
            directory,
            name,
            file: None,
            input: Line::default(),
            output: Line::default(),
        }
    }

    fn append(
        directory: &Path,
        name: &str,
        file: &mut Option<(NaiveDate, BufWriter<File>)>,
        line: &mut Line,
        direction: &str,
        stamp: DateTime<Local>,
    ) -> io::Result<()> {
        let stamp = line.stamp.take().unwrap_or(stamp);
        let day = stamp.date_naive();
        if file.as_ref().is_none_or(|(open, _)| *open != day) {
            if let Some((_, open)) = file {
                open.flush()?;
            }
            fs::create_dir_all(directory)?;
            let path = directory.join(format!("{name}-{day}.txt"));
            if fs::symlink_metadata(&path).is_ok_and(|meta| !meta.is_file()) {
                return Err(io::Error::other("Log path is not a regular file"));
            }
            let mut options = OpenOptions::new();
            options.create(true).append(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            *file = Some((day, BufWriter::new(options.open(path)?)));
        }
        let text = String::from_utf8_lossy(&line.bytes);
        let record = format!(
            "[{}] [{direction}] {text}\n",
            stamp.format("%Y-%m-%d %H:%M:%S")
        );
        file.as_mut().unwrap().1.write_all(record.as_bytes())?;
        line.bytes.clear();
        Ok(())
    }

    fn write(&mut self, input: bool, stamp: DateTime<Local>, bytes: &[u8]) -> io::Result<()> {
        let (line, direction) = if input {
            (&mut self.input, "IN")
        } else {
            (&mut self.output, "OUT")
        };
        if line
            .stamp
            .is_some_and(|start| start.date_naive() != stamp.date_naive())
        {
            Self::append(
                &self.directory,
                &self.name,
                &mut self.file,
                line,
                direction,
                stamp,
            )?;
        }
        for &byte in bytes {
            let complete = line.accept(byte, input);
            if !line.bytes.is_empty() && line.stamp.is_none() {
                line.stamp = Some(stamp);
            }
            // Finish oversized lines on a UTF-8 code point boundary.
            if complete || (line.bytes.len() >= MAX_LINE && bytes_utf8_end(&line.bytes)) {
                Self::append(
                    &self.directory,
                    &self.name,
                    &mut self.file,
                    line,
                    direction,
                    stamp,
                )?;
            }
        }
        if let Some((_, file)) = &mut self.file {
            file.flush()?;
        }
        Ok(())
    }

    fn finish(&mut self) -> io::Result<()> {
        let mut lines = [(&mut self.input, "IN"), (&mut self.output, "OUT")];
        lines.sort_by_key(|(line, _)| line.stamp);
        for (line, direction) in lines {
            if let Some(stamp) = line.stamp.filter(|_| !line.bytes.is_empty()) {
                Self::append(
                    &self.directory,
                    &self.name,
                    &mut self.file,
                    line,
                    direction,
                    stamp,
                )?;
            }
        }
        if let Some((_, file)) = &mut self.file {
            file.flush()?;
        }
        Ok(())
    }
}

fn bytes_utf8_end(bytes: &[u8]) -> bool {
    let tail = &bytes[bytes.len().saturating_sub(4)..];
    let start = tail
        .iter()
        .rposition(|byte| byte & 0xc0 != 0x80)
        .unwrap_or(tail.len());
    std::str::from_utf8(&tail[start..]).map_or_else(|err| err.error_len().is_some(), |_| true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn local_stamp(day: u32, hour: u32, minute: u32) -> DateTime<Local> {
        Local
            .with_ymd_and_hms(2026, 12, day, hour, minute, 0)
            .single()
            .unwrap()
    }

    #[test]
    fn appends_to_same_session_day_and_rotates_at_local_midnight() {
        let directory = std::env::temp_dir().join(format!("x-shell-log-{}", uuid::Uuid::new_v4()));
        let name = safe_name("应用/API");
        let before = local_stamp(3, 23, 59);
        let after = local_stamp(4, 0, 0);
        let mut log = Transcript::new(directory.clone(), name.clone());
        log.write(false, before, b"\x1b[31mred\x1b[0m\r").unwrap();
        log.write(false, before, "\n中".as_bytes()).unwrap();
        log.write(false, before, "文".as_bytes()).unwrap();
        log.write(true, before, "printf 文".as_bytes()).unwrap();
        log.write(true, before, "\u{7f}ok\r".as_bytes()).unwrap();
        log.write(false, after, b"new day\n").unwrap();
        log.finish().unwrap();
        drop(log);

        let mut reopened = Transcript::new(directory.clone(), name);
        reopened.write(true, after, b"again\r").unwrap();
        reopened.write(false, after, b"prompt").unwrap();
        reopened.finish().unwrap();
        assert_eq!(fs::read_to_string(directory.join("应用_API-2026-12-03.txt")).unwrap(),
            "[2026-12-03 23:59:00] [OUT] red\n[2026-12-03 23:59:00] [IN] printf ok\n[2026-12-03 23:59:00] [OUT] 中文\n");
        assert_eq!(fs::read_to_string(directory.join("应用_API-2026-12-04.txt")).unwrap(),
            "[2026-12-04 00:00:00] [OUT] new day\n[2026-12-04 00:00:00] [IN] again\n[2026-12-04 00:00:00] [OUT] prompt\n");
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn rejects_paths_and_buffers_terminal_sequences_across_writes() {
        assert_eq!(safe_name("../logs:SSH"), "_logs_SSH");
        assert_eq!(safe_name("CON.txt"), "_CON.txt");
        let mut line = Line::default();
        for byte in b"\x1b]52;secr".iter().chain(b"et\x1b\\logs") {
            line.accept(*byte, false);
        }
        assert_eq!(line.bytes, b"logs");
        assert!(!bytes_utf8_end(&[0xc3]));
        assert!(bytes_utf8_end("汉".as_bytes()));
    }
}
