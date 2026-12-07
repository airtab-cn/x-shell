use chrono::{DateTime, Local};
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
    Start(Arc<Recorder>, DateTime<Local>),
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
        let recorder = Arc::new(Recorder {
            id,
            name: safe_name(name),
            directory,
            events,
            sender: self.sender.clone(),
            failed: AtomicBool::new(false),
        });
        if self
            .sender
            .try_send(Message::Start(recorder.clone(), Local::now()))
            .is_err()
        {
            recorder.fail("无法启动会话日志记录");
        }
        recorder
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
            Ok(Message::Start(log, started)) => {
                match Transcript::open(&log.directory, &log.name, started) {
                    Ok(transcript) => {
                        sessions.insert(log.id.clone(), (Arc::downgrade(&log), transcript));
                    }
                    Err(_) => log.fail("无法写入会话日志，已停止记录"),
                }
            }
            Ok(Message::Data(log, input, stamp, bytes)) => {
                if log.failed.load(Ordering::Relaxed) {
                    continue;
                }
                if let Some((_, transcript)) = sessions.get_mut(&log.id) {
                    if transcript.write(input, stamp.into(), &bytes).is_err() {
                        log.fail("无法写入会话日志，已停止记录");
                        sessions.remove(&log.id);
                    }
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
    file: BufWriter<File>,
    input: Line,
    output: Line,
}

impl Transcript {
    fn open(directory: &Path, name: &str, started: DateTime<Local>) -> io::Result<Self> {
        fs::create_dir_all(directory)?;
        let base = format!("{name}-{}", started.format("%Y-%m-%d_%H-%M-%S-%3f"));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut path = directory.join(format!("{base}.txt"));
        let mut suffix = 2;
        let file = loop {
            match options.open(&path) {
                Ok(file) => break file,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    path.set_file_name(format!("{base}-{suffix}.txt"));
                    suffix += 1;
                }
                Err(error) => return Err(error),
            }
        };
        Ok(Self {
            file: BufWriter::new(file),
            input: Line::default(),
            output: Line::default(),
        })
    }

    fn append(
        file: &mut BufWriter<File>,
        line: &mut Line,
        direction: &str,
        stamp: DateTime<Local>,
    ) -> io::Result<()> {
        let stamp = line.stamp.take().unwrap_or(stamp);
        let text = String::from_utf8_lossy(&line.bytes);
        let record = format!(
            "[{}] [{direction}] {text}\n",
            stamp.format("%Y-%m-%d %H:%M:%S")
        );
        file.write_all(record.as_bytes())?;
        line.bytes.clear();
        Ok(())
    }

    fn write(&mut self, input: bool, stamp: DateTime<Local>, bytes: &[u8]) -> io::Result<()> {
        let (line, direction) = if input {
            (&mut self.input, "IN")
        } else {
            (&mut self.output, "OUT")
        };
        for &byte in bytes {
            let complete = line.accept(byte, input);
            if !line.bytes.is_empty() && line.stamp.is_none() {
                line.stamp = Some(stamp);
            }
            // Finish oversized lines on a UTF-8 code point boundary.
            if complete || (line.bytes.len() >= MAX_LINE && bytes_utf8_end(&line.bytes)) {
                Self::append(&mut self.file, line, direction, stamp)?;
            }
        }
        self.file.flush()
    }

    fn finish(&mut self) -> io::Result<()> {
        let mut lines = [(&mut self.input, "IN"), (&mut self.output, "OUT")];
        lines.sort_by_key(|(line, _)| line.stamp);
        for (line, direction) in lines {
            if let Some(stamp) = line.stamp.filter(|_| !line.bytes.is_empty()) {
                Self::append(&mut self.file, line, direction, stamp)?;
            }
        }
        self.file.flush()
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
    fn separates_same_name_logs_and_keeps_each_session_across_midnight() {
        let directory = std::env::temp_dir().join(format!("x-shell-log-{}", uuid::Uuid::new_v4()));
        let name = safe_name("应用/API");
        let before = local_stamp(3, 23, 59);
        let after = local_stamp(4, 0, 0);
        let mut log = Transcript::open(&directory, &name, before).unwrap();
        let mut second = Transcript::open(&directory, &name, before).unwrap();
        log.write(false, before, b"\x1b[31mred\x1b[0m\r").unwrap();
        log.write(false, before, "\n中".as_bytes()).unwrap();
        log.write(false, before, "文".as_bytes()).unwrap();
        log.write(true, before, "printf 文".as_bytes()).unwrap();
        log.write(true, before, "\u{7f}ok\r".as_bytes()).unwrap();
        log.write(false, after, "继续\nnew day\n".as_bytes())
            .unwrap();
        log.finish().unwrap();
        drop(log);

        second.write(true, after, b"again\r").unwrap();
        second.write(false, after, b"prompt").unwrap();
        second.finish().unwrap();
        drop(second);
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 2);
        assert_eq!(fs::read_to_string(directory.join("应用_API-2026-12-03_23-59-00-000.txt")).unwrap(),
            "[2026-12-03 23:59:00] [OUT] red\n[2026-12-03 23:59:00] [IN] printf ok\n[2026-12-03 23:59:00] [OUT] 中文继续\n[2026-12-04 00:00:00] [OUT] new day\n");
        assert_eq!(
            fs::read_to_string(directory.join("应用_API-2026-12-03_23-59-00-000-2.txt")).unwrap(),
            "[2026-12-04 00:00:00] [IN] again\n[2026-12-04 00:00:00] [OUT] prompt\n"
        );
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn creates_log_when_opening_a_session_without_terminal_output() {
        let directory = std::env::temp_dir().join(format!("x-shell-log-{}", uuid::Uuid::new_v4()));
        let mut writer = LogWriter::start().unwrap();
        let recorder = writer.record(
            "session".into(),
            "server",
            directory.clone(),
            Arc::new(|_| false),
        );
        drop(recorder);
        writer.shutdown();

        let files: Vec<_> = fs::read_dir(&directory).unwrap().flatten().collect();
        assert_eq!(files.len(), 1);
        assert!(files[0]
            .file_name()
            .to_string_lossy()
            .starts_with("server-"));
        assert_eq!(files[0].metadata().unwrap().len(), 0);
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
