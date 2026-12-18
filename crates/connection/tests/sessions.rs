use std::{sync::Arc, time::Duration};
use tokio::{sync::mpsc, time::timeout};
use x_shell_connection::{Event, InputDelivery, Sessions, Size, Target};

async fn event(rx: &mut mpsc::UnboundedReceiver<Event>) -> Event {
    timeout(Duration::from_secs(12), rx.recv())
        .await
        .unwrap()
        .unwrap()
}

fn start(
    sessions: &Sessions,
    id: &str,
    target: Target,
) -> (
    mpsc::UnboundedReceiver<Event>,
    mpsc::UnboundedReceiver<Vec<u8>>,
) {
    let (result, events) = mpsc::unbounded_channel();
    let (display, output) = mpsc::unbounded_channel();
    let owner = sessions.clone();
    let output_id = id.to_owned();
    sessions
        .start(
            id.into(),
            target,
            Size::new(80, 24),
            Arc::new(move |data| {
                owner.ack(&output_id, data.len());
                display.send(data).is_ok()
            }),
            Arc::new(move |event| result.send(event).is_ok()),
        )
        .unwrap();
    (events, output)
}

async fn ready(events: &mut mpsc::UnboundedReceiver<Event>) {
    loop {
        match event(events).await {
            Event::State { state: "ready", .. } => break,
            Event::State {
                state: "error" | "closed",
                message,
                ..
            } => panic!("{message:?}"),
            _ => {}
        }
    }
}

async fn seen(output: &mut mpsc::UnboundedReceiver<Vec<u8>>, expected: &str) {
    let mut data = Vec::new();
    timeout(Duration::from_secs(12), async {
        loop {
            data.extend(
                output
                    .recv()
                    .await
                    .expect("terminal closed before expected output"),
            );
            if data
                .windows(expected.len())
                .any(|part| part == expected.as_bytes())
            {
                break;
            }
        }
    })
    .await
    .expect("expected terminal output not received");
}

#[tokio::test]
async fn four_local_ptys_accept_independent_and_synchronized_input() {
    let sessions = Sessions::default();
    let mut panes: Vec<_> = (0..4)
        .map(|i| {
            let id = format!("local-{i}");
            let (events, output) = start(&sessions, &id, Target::Local);
            (id, events, output)
        })
        .collect();
    for (id, events, _) in &mut panes {
        ready(events).await;
        let i = id.chars().last().unwrap();
        let command = if cfg!(windows) {
            format!("Write-Output ('pty-result-' + '{i}')\r")
        } else {
            format!("printf 'pty-result-%s\\n' '{i}'\r")
        };
        assert_eq!(
            sessions.write_input(id, command, true, 0).await,
            InputDelivery::Written
        );
    }
    for (id, _, output) in &mut panes {
        seen(
            output,
            &format!("pty-result-{}", id.chars().last().unwrap()),
        )
        .await;
    }
    let command = if cfg!(windows) {
        "Write-Output ('sync-' + 'result')\r"
    } else {
        "printf 'sync-%s\\n' 'result'\r"
    };
    sessions
        .input(
            panes
                .iter()
                .map(|(id, _, _)| (id.clone(), command.into()))
                .collect(),
        )
        .unwrap();
    for (id, _, output) in &mut panes {
        seen(output, "sync-result").await;
        sessions.close(id);
    }
}

#[tokio::test]
async fn vnc_connection_preserves_binary_data_in_both_directions() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let port = listener.local_addr().unwrap().port();
    let server = tokio::spawn(async move {
        let (mut socket, _) = listener.accept().await.unwrap();
        socket.write_all(&[0, 255, 128, 1]).await.unwrap();
        let mut keys = [0u8; 5];
        socket.read_exact(&mut keys).await.unwrap();
        assert_eq!(keys, [5, 128, 0, 255, 42]);
    });
    let sessions = Sessions::default();
    let (mut events, mut output) = start(
        &sessions,
        "vnc",
        Target::Vnc {
            host: "127.0.0.1".into(),
            port,
        },
    );
    ready(&mut events).await;
    let mut bytes = Vec::new();
    timeout(Duration::from_secs(5), async {
        while bytes.len() < 4 {
            bytes.extend(output.recv().await.unwrap());
        }
    })
    .await
    .unwrap();
    assert_eq!(bytes, [0, 255, 128, 1]);
    sessions.vnc_input("vnc", &[5, 128, 0, 255, 42]).unwrap();
    timeout(Duration::from_secs(5), server)
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(
        event(&mut events).await,
        Event::State {
            state: "closed",
            ..
        }
    ));
}

#[cfg(target_os = "macos")]
mod ssh {
    use super::*;
    use russh::{
        keys::{Algorithm, PrivateKey},
        server, Channel, ChannelId, Pty,
    };
    use std::{
        collections::HashMap,
        path::PathBuf,
        process::Stdio,
        sync::atomic::{AtomicBool, Ordering},
    };
    use x_shell_connection::{Auth, HostKey, LocalTransfer, SshTarget};

    struct Server {
        remote: PathBuf,
        files_only: bool,
        channels: HashMap<ChannelId, Channel<server::Msg>>,
    }

    impl server::Handler for Server {
        type Error = russh::Error;

        async fn auth_password(
            &mut self,
            user: &str,
            password: &str,
        ) -> Result<server::Auth, Self::Error> {
            Ok(
                if (user == "local-test" || user == "files-only") && password == "example" {
                    self.files_only = user == "files-only";
                    server::Auth::Accept
                } else {
                    server::Auth::reject()
                },
            )
        }

        async fn channel_open_session(
            &mut self,
            channel: Channel<server::Msg>,
            reply: server::ChannelOpenHandle,
            _: &mut server::Session,
        ) -> Result<(), Self::Error> {
            self.channels.insert(channel.id(), channel);
            reply.accept().await;
            Ok(())
        }

        async fn pty_request(
            &mut self,
            channel: ChannelId,
            _: &str,
            _: u32,
            _: u32,
            _: u32,
            _: u32,
            _: &[(Pty, u32)],
            session: &mut server::Session,
        ) -> Result<(), Self::Error> {
            if self.files_only {
                session.channel_failure(channel)
            } else {
                session.channel_success(channel)
            }
        }

        async fn shell_request(
            &mut self,
            channel: ChannelId,
            session: &mut server::Session,
        ) -> Result<(), Self::Error> {
            if self.files_only {
                session.channel_failure(channel)
            } else {
                session.channel_success(channel)
            }
        }

        async fn data(
            &mut self,
            channel: ChannelId,
            data: &[u8],
            session: &mut server::Session,
        ) -> Result<(), Self::Error> {
            if data == b"exit\r" {
                session.close(channel)?;
            } else if self.channels.contains_key(&channel) {
                session.data(channel, data.to_vec())?;
            }
            Ok(())
        }

        async fn subsystem_request(
            &mut self,
            id: ChannelId,
            name: &str,
            session: &mut server::Session,
        ) -> Result<(), Self::Error> {
            if name != "sftp" {
                return session.channel_failure(id);
            }
            let channel = self.channels.remove(&id).unwrap();
            let (socket, child_socket) = std::os::unix::net::UnixStream::pair()?;
            socket.set_nonblocking(true)?;
            let mut socket = tokio::net::UnixStream::from_std(socket)?;
            let input: std::os::fd::OwnedFd = child_socket.try_clone()?.into();
            let output: std::os::fd::OwnedFd = child_socket.into();
            let mut child = std::process::Command::new("/usr/libexec/sftp-server")
                .current_dir(&self.remote)
                .stdin(Stdio::from(input))
                .stdout(Stdio::from(output))
                .spawn()?;
            session.channel_success(id)?;
            tokio::spawn(async move {
                let _ =
                    tokio::io::copy_bidirectional(&mut channel.into_stream(), &mut socket).await;
                let _ = child.kill();
                let _ = tokio::task::spawn_blocking(move || child.wait()).await;
            });
            Ok(())
        }
    }

    #[tokio::test]
    async fn ssh_reconnects_after_network_loss_without_replaying_input_or_reopening_an_exited_shell(
    ) {
        reconnects_after_silent_network_loss(false).await;
    }

    #[tokio::test]
    async fn ssh_keepalive_detects_idle_network_loss_without_input() {
        reconnects_after_silent_network_loss(true).await;
    }

    async fn reconnects_after_silent_network_loss(keep_alive: bool) {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let cfg = Arc::new(server::Config {
            keys: vec![key],
            ..Default::default()
        });
        let unavailable = Arc::new(AtomicBool::new(false));
        let admission = unavailable.clone();
        let (streams, mut sockets) = mpsc::unbounded_channel();
        let (attempted, mut failed) = mpsc::unbounded_channel();
        let server = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                if admission.load(Ordering::Relaxed) {
                    let _ = attempted.send(());
                    continue;
                }
                let (mut relay, backend) = tokio::io::duplex(64 * 1024);
                let (pause, paused) = tokio::sync::oneshot::channel();
                let proxy = tokio::spawn(async move {
                    let mut stream = stream;
                    tokio::select! {
                        biased;
                        Ok(()) = paused => std::future::pending::<()>().await,
                        _ = tokio::io::copy_bidirectional(&mut stream, &mut relay) => (),
                    }
                });
                let _ = streams.send((pause, proxy));
                let cfg = cfg.clone();
                let handler = Server {
                    remote: PathBuf::new(),
                    files_only: false,
                    channels: HashMap::new(),
                };
                tokio::spawn(async move {
                    if let Ok(session) = server::run_stream(cfg, backend, handler).await {
                        let _ = session.await;
                    }
                });
            }
        });
        let sessions = Sessions::default();
        let (mut events, mut output) = start(
            &sessions,
            "roaming",
            Target::Ssh(SshTarget {
                host: "127.0.0.1".into(),
                port,
                user: "local-test".into(),
                auth: Auth::Password("example".into()),
                keep_alive,
                previous: None,
            }),
        );
        assert!(matches!(
            event(&mut events).await,
            Event::State {
                state: "connecting",
                ..
            }
        ));
        let Event::Trust { challenge, .. } = event(&mut events).await else {
            panic!("expected a host key challenge");
        };
        sessions
            .trust("roaming", &challenge, "once", |_| unreachable!())
            .unwrap();
        assert!(matches!(
            event(&mut events).await,
            Event::State {
                state: "ready",
                generation: Some(1),
                ..
            }
        ));
        let (pause, old_proxy) = sockets.recv().await.unwrap();
        if !keep_alive {
            tokio::time::sleep(Duration::from_millis(3200)).await;
            sessions
                .input(vec![("roaming".into(), "before-outage".into())])
                .unwrap();
            seen(&mut output, "before-outage").await;
        }
        unavailable.store(true, Ordering::Relaxed);
        pause.send(()).unwrap();
        if !keep_alive {
            let (mut local_events, mut local_output) =
                start(&sessions, "independent", Target::Local);
            ready(&mut local_events).await;
            let (remote, ()) = tokio::join!(
                sessions.write_input("roaming", "\r".into(), true, 1),
                async {
                    assert_eq!(
                        timeout(
                            Duration::from_secs(2),
                            sessions.write_input(
                                "independent",
                                "printf 'independent-%s\\n' 'ok'\r".into(),
                                true,
                                0
                            )
                        )
                        .await
                        .unwrap(),
                        InputDelivery::Written
                    );
                    seen(&mut local_output, "independent-ok").await;
                    sessions.close("independent");
                }
            );
            assert!(matches!(
                remote,
                InputDelivery::Written | InputDelivery::NotSent
            ));
        }
        let deadline = Duration::from_secs(if keep_alive { 18 } else { 7 });
        timeout(deadline, async {
            loop {
                match events.recv().await.unwrap() {
                    Event::InputUnconfirmed => (),
                    Event::State {
                        state: "reconnecting",
                        ..
                    } => break,
                    _ => panic!("expected reconnect or unconfirmed input"),
                }
            }
        })
        .await
        .expect("SSH should detect a silent transport before TCP closes");
        sessions
            .input_with_source(vec![(
                "roaming".into(),
                "outage-input".into(),
                true,
                Some(1),
            )])
            .unwrap();
        timeout(Duration::from_secs(5), failed.recv())
            .await
            .unwrap()
            .unwrap();
        unavailable.store(false, Ordering::Relaxed);
        assert!(matches!(event(&mut events).await, Event::ShellResumed));
        assert!(matches!(
            event(&mut events).await,
            Event::State {
                state: "ready",
                generation: Some(2),
                ..
            }
        ));
        assert_eq!(
            sessions
                .write_input("roaming", "stale-input".into(), true, 1)
                .await,
            InputDelivery::NotSent
        );
        assert_eq!(
            sessions
                .write_input("roaming", "new-input".into(), true, 2)
                .await,
            InputDelivery::Written
        );
        let data = timeout(Duration::from_secs(5), output.recv())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(data, b"new-input");
        sessions
            .input_with_source(vec![("roaming".into(), "exit\r".into(), true, Some(2))])
            .unwrap();
        assert!(matches!(
            event(&mut events).await,
            Event::State {
                state: "closed",
                ..
            }
        ));
        assert!(timeout(Duration::from_millis(1200), sockets.recv())
            .await
            .unwrap()
            .is_some());
        assert!(timeout(Duration::from_millis(1200), sockets.recv())
            .await
            .is_err());
        old_proxy.abort();
        server.abort();
    }

    #[tokio::test]
    async fn ssh_requires_host_trust_and_runs_shell_and_sftp() {
        let folder =
            std::env::temp_dir().join(format!("x-shell-ssh-test-{}", uuid::Uuid::new_v4()));
        let remote = folder.join("remote");
        std::fs::create_dir_all(&remote).unwrap();
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
            .await
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let cfg = Arc::new(server::Config {
            keys: vec![key],
            ..Default::default()
        });
        let server_folder = remote.clone();
        let server = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                let handler = Server {
                    remote: server_folder.clone(),
                    files_only: false,
                    channels: HashMap::new(),
                };
                let cfg = cfg.clone();
                tokio::spawn(async move {
                    if let Ok(session) = server::run_stream(cfg, stream, handler).await {
                        let _ = session.await;
                    }
                });
            }
        });

        let target = |previous| {
            Target::Ssh(SshTarget {
                host: "127.0.0.1".into(),
                port,
                user: "local-test".into(),
                auth: Auth::Password("example".into()),
                keep_alive: true,
                previous,
            })
        };
        let sessions = Sessions::default();
        let (mut events, mut output) = start(&sessions, "remote", target(None));
        let _ = event(&mut events).await;
        let Event::Trust {
            challenge,
            candidate,
            previous: None,
        } = event(&mut events).await
        else {
            panic!("expected first connection to request trust");
        };
        let mut fingerprint = None;
        sessions
            .trust("remote", &challenge, "save", |key| {
                fingerprint = Some(key.fingerprint.clone());
                Ok(())
            })
            .unwrap();
        assert_eq!(fingerprint.as_deref(), Some(candidate.fingerprint.as_str()));
        ready(&mut events).await;
        sessions
            .input(vec![("remote".into(), "test-shell\r".into())])
            .unwrap();
        seen(&mut output, "test-shell").await;

        let payload = vec![0x42; 128 * 1024];
        let source = folder.join("sample");
        std::fs::write(&source, &payload).unwrap();
        let directory = sessions.list("remote", ".".into()).await.unwrap();
        assert_eq!(
            std::fs::canonicalize(&remote).unwrap(),
            PathBuf::from(&directory.path)
        );
        sessions
            .transfer(
                "remote",
                LocalTransfer::Upload {
                    local: source,
                    directory: directory.path.clone(),
                },
            )
            .await
            .unwrap();
        assert_eq!(std::fs::read(remote.join("sample")).unwrap(), payload);
        sessions.close_files("remote");
        let destination = folder.join("download");
        sessions
            .transfer(
                "remote",
                LocalTransfer::Download {
                    remote: format!("{}/sample", directory.path),
                    local: destination.clone(),
                },
            )
            .await
            .unwrap();
        assert_eq!(std::fs::read(destination).unwrap(), payload);

        let files_only = Target::Sftp(SshTarget {
            host: "127.0.0.1".into(),
            port,
            user: "files-only".into(),
            auth: Auth::Password("example".into()),
            keep_alive: true,
            previous: Some(candidate.clone()),
        });
        let (mut files_events, _output) = start(&sessions, "files-only", files_only);
        ready(&mut files_events).await;
        assert_eq!(
            sessions.list("files-only", ".".into()).await.unwrap().path,
            directory.path
        );
        let transferred = folder.join("files-only-download");
        sessions
            .transfer(
                "files-only",
                LocalTransfer::Download {
                    remote: format!("{}/sample", directory.path),
                    local: transferred.clone(),
                },
            )
            .await
            .unwrap();
        assert_eq!(std::fs::read(transferred).unwrap(), payload);
        sessions.close("files-only");

        let mismatched = HostKey {
            fingerprint: "SHA256:unexpected".into(),
            ..candidate.clone()
        };
        let (mut rejected, _output) = start(&sessions, "changed", target(Some(mismatched)));
        let _ = event(&mut rejected).await;
        assert!(matches!(
            event(&mut rejected).await,
            Event::Trust {
                previous: Some(_),
                ..
            }
        ));
        assert!(matches!(
            event(&mut rejected).await,
            Event::State { state: "error", .. }
        ));
        let (mut trusted, _output) = start(&sessions, "trusted", target(Some(candidate)));
        ready(&mut trusted).await;
        sessions.close_all();
        server.abort();
        std::fs::remove_dir_all(folder).unwrap();
    }
}
