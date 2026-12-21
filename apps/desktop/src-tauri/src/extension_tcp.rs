//! Plain TCP sockets for trusted extensions (`api.network.connectTcp`).
//!
//! Protocols such as PostgreSQL and MySQL start with a cleartext negotiation
//! and may then ask for TLS. The extension speaks the protocol; the host owns
//! the bytes. Hosts come from the same `permissions.net.hosts` declaration as
//! `extension_net_connect` (`host:port`, `*:port`, or `*:*`), and TLS is
//! verified against the Mozilla root set with the opened host as the name.
//!
//! Reads are on-demand commands (not a pushed channel) so the connection can
//! be upgraded to TLS in place. A read waits in short slices and re-checks the
//! closed flag, so `close` can cancel a pending read without owning the stream
//! lock.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use base64::{engine::general_purpose::STANDARD, Engine};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::Mutex;
use tokio_rustls::client::TlsStream;
use tokio_rustls::TlsConnector;

use crate::errors::AppError;
use crate::extension_net::{check_net_host, client_config, read_manifest, server_name};

/// Bound on opening the TCP connection.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
/// How long one read waits before re-checking the closed flag.
const READ_SLICE: Duration = Duration::from_millis(250);
/// Most raw TCP connections one extension may hold at once.
const MAX_CONNECTIONS_PER_EXTENSION: usize = 8;

enum RawStream {
    Plain(TcpStream),
    Tls(Box<TlsStream<TcpStream>>),
}

impl RawStream {
    async fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match self {
            RawStream::Plain(stream) => stream.read(buf).await,
            RawStream::Tls(stream) => stream.read(buf).await,
        }
    }

    async fn write_all(&mut self, buf: &[u8]) -> std::io::Result<()> {
        match self {
            RawStream::Plain(stream) => stream.write_all(buf).await,
            RawStream::Tls(stream) => stream.write_all(buf).await,
        }
    }

    async fn flush(&mut self) -> std::io::Result<()> {
        match self {
            RawStream::Plain(stream) => stream.flush().await,
            RawStream::Tls(stream) => stream.flush().await,
        }
    }
}

struct RawConnection {
    extension_id: String,
    host: String,
    closed: AtomicBool,
    reading: AtomicBool,
    stream: Mutex<Option<RawStream>>,
}

/// Open raw connections, by id. Managed by Tauri.
#[derive(Default)]
pub struct TcpConnections {
    next_id: AtomicU64,
    open: Mutex<HashMap<u64, Arc<RawConnection>>>,
}

impl TcpConnections {
    fn next_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::Relaxed) + 1
    }
}

/// Reset the one-read-at-a-time flag on every exit path.
struct ReadingGuard<'a>(&'a AtomicBool);

impl Drop for ReadingGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

enum ReadStep {
    Data(usize),
    Timeout,
    Closed,
    Failed(String),
}

#[tauri::command]
pub async fn extension_net_tcp_connect(
    app: tauri::AppHandle,
    state: tauri::State<'_, TcpConnections>,
    extension_id: String,
    host: String,
    port: u16,
) -> Result<u64, AppError> {
    let manifest = read_manifest(&app, &extension_id)?;
    check_net_host(&manifest, &host, port)?;
    {
        let open = state.open.lock().await;
        let held = open
            .values()
            .filter(|connection| connection.extension_id == extension_id)
            .count();
        if held >= MAX_CONNECTIONS_PER_EXTENSION {
            return Err(format!(
                "net:connectTcp denied: {extension_id} already holds {held} connections"
            )
            .into());
        }
    }

    let stream = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((host.as_str(), port)))
        .await
        .map_err(|_| format!("net:connectTcp to {host}:{port} timed out"))?
        .map_err(|e| format!("net:connectTcp to {host}:{port} failed: {e}"))?;

    let id = state.next_id();
    let connection = Arc::new(RawConnection {
        extension_id,
        host,
        closed: AtomicBool::new(false),
        reading: AtomicBool::new(false),
        stream: Mutex::new(Some(RawStream::Plain(stream))),
    });
    state.open.lock().await.insert(id, connection);
    Ok(id)
}

#[tauri::command]
pub async fn extension_net_tcp_read(
    state: tauri::State<'_, TcpConnections>,
    extension_id: String,
    id: u64,
) -> Result<Option<String>, AppError> {
    let connection = owned(&state, &extension_id, id).await?;
    if connection
        .reading
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err("net: a read is already pending".into());
    }
    let _reading = ReadingGuard(&connection.reading);
    let mut buf = vec![0u8; 16 * 1024];

    loop {
        if connection.closed.load(Ordering::Acquire) {
            return Ok(None);
        }
        let step = {
            let mut guard = connection.stream.lock().await;
            match guard.as_mut() {
                None => ReadStep::Closed,
                Some(stream) => {
                    match tokio::time::timeout(READ_SLICE, stream.read(&mut buf)).await {
                        Err(_) => ReadStep::Timeout,
                        Ok(Ok(0)) => ReadStep::Closed,
                        Ok(Ok(n)) => ReadStep::Data(n),
                        Ok(Err(e)) => ReadStep::Failed(e.to_string()),
                    }
                }
            }
        };

        match step {
            ReadStep::Data(n) => return Ok(Some(STANDARD.encode(&buf[..n]))),
            ReadStep::Timeout => continue,
            ReadStep::Closed => {
                connection.closed.store(true, Ordering::Release);
                forget(&state, id, &connection).await;
                return Ok(None);
            }
            ReadStep::Failed(error) => {
                connection.closed.store(true, Ordering::Release);
                forget(&state, id, &connection).await;
                return Err(format!("net:read failed: {error}").into());
            }
        }
    }
}

#[tauri::command]
pub async fn extension_net_tcp_write(
    state: tauri::State<'_, TcpConnections>,
    extension_id: String,
    id: u64,
    data: String,
) -> Result<(), AppError> {
    let connection = owned(&state, &extension_id, id).await?;
    if connection.closed.load(Ordering::Acquire) {
        return Err("net: connection is closed".into());
    }
    let bytes = STANDARD
        .decode(data)
        .map_err(|e| format!("net:write: data is not base64: {e}"))?;

    let outcome = {
        let mut guard = connection.stream.lock().await;
        match guard.as_mut() {
            None => Err("connection is closed".to_string()),
            Some(stream) => match stream.write_all(&bytes).await {
                Err(e) => Err(e.to_string()),
                Ok(()) => stream.flush().await.map_err(|e| e.to_string()),
            },
        }
    };
    if let Err(error) = outcome {
        connection.closed.store(true, Ordering::Release);
        forget(&state, id, &connection).await;
        return Err(format!("net:write failed: {error}").into());
    }
    Ok(())
}

#[tauri::command]
pub async fn extension_net_tcp_start_tls(
    state: tauri::State<'_, TcpConnections>,
    extension_id: String,
    id: u64,
) -> Result<(), AppError> {
    let connection = owned(&state, &extension_id, id).await?;
    if connection.closed.load(Ordering::Acquire) {
        return Err("net:startTls: connection is closed".into());
    }

    let tcp = {
        let mut guard = connection.stream.lock().await;
        match guard.take() {
            Some(RawStream::Plain(tcp)) => tcp,
            Some(stream) => {
                *guard = Some(stream);
                return Err("net:startTls: connection is already TLS".into());
            }
            None => return Err("net:startTls: connection is closed".into()),
        }
    };

    let name = match server_name(&connection.host) {
        Ok(name) => name,
        Err(error) => {
            connection.closed.store(true, Ordering::Release);
            forget(&state, id, &connection).await;
            return Err(error.into());
        }
    };

    match TlsConnector::from(Arc::new(client_config()))
        .connect(name, tcp)
        .await
    {
        Ok(tls) => {
            let mut guard = connection.stream.lock().await;
            if connection.closed.load(Ordering::Acquire) {
                return Err("net:startTls: connection was closed".into());
            }
            *guard = Some(RawStream::Tls(Box::new(tls)));
            Ok(())
        }
        Err(error) => {
            connection.closed.store(true, Ordering::Release);
            forget(&state, id, &connection).await;
            Err(format!("net:startTls: TLS with {} failed: {error}", connection.host).into())
        }
    }
}

#[tauri::command]
pub async fn extension_net_tcp_close(
    state: tauri::State<'_, TcpConnections>,
    extension_id: String,
    id: u64,
) -> Result<(), AppError> {
    let removed = {
        let mut open = state.open.lock().await;
        match open.get(&id) {
            Some(connection) if connection.extension_id == extension_id => open.remove(&id),
            _ => None,
        }
    };
    if let Some(connection) = removed {
        connection.closed.store(true, Ordering::Release);
        // Dropping the stream may wait for an in-flight read slice. Do it off
        // the command so close itself returns promptly.
        tokio::spawn(async move {
            let mut guard = connection.stream.lock().await;
            *guard = None;
        });
    }
    Ok(())
}

async fn owned(
    state: &TcpConnections,
    extension_id: &str,
    id: u64,
) -> Result<Arc<RawConnection>, AppError> {
    let open = state.open.lock().await;
    match open.get(&id) {
        Some(connection) if connection.extension_id == extension_id => Ok(Arc::clone(connection)),
        _ => Err(format!("net: no open connection {id} for {extension_id}").into()),
    }
}

async fn forget(state: &TcpConnections, id: u64, connection: &Arc<RawConnection>) {
    let mut open = state.open.lock().await;
    if matches!(open.get(&id), Some(current) if Arc::ptr_eq(current, connection)) {
        open.remove(&id);
    }
}
