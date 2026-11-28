//! A bounded liveness probe: authenticate and complete `system.handshake` as
//! the web UI does, over just enough of a WebSocket client to do it.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use warpforge_protocol::{DaemonEndpoint, PROTOCOL_VERSION};

const CONTINUATION: u8 = 0x0;
const TEXT: u8 = 0x1;
const CLOSE: u8 = 0x8;
const MASK: [u8; 4] = [0x77, 0x66, 0x70, 0x72];
const MAX_FRAME: u64 = 1 << 20;

/// What the daemon at an endpoint did with a handshake.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Probe {
    /// Nothing accepted the connection.
    NotListening,
    /// Accepted it, then failed or stayed silent until the deadline.
    Silent,
    Answered,
    Incompatible,
}

/// Probe the daemon at `endpoint`, connect included, within `timeout`.
/// @param endpoint the daemon `daemon.json` records
/// @param timeout the bound on the whole probe
/// @returns how far the handshake got
pub(super) fn probe(endpoint: &DaemonEndpoint, timeout: Duration) -> Probe {
    let deadline = Instant::now() + timeout;
    let Some(host) = endpoint.url.strip_prefix("ws://") else {
        return Probe::NotListening;
    };
    let Ok(addr) = host.parse::<SocketAddr>() else {
        return Probe::NotListening;
    };
    let Ok(stream) = TcpStream::connect_timeout(&addr, timeout) else {
        return Probe::NotListening;
    };
    let reader = Deadline {
        stream: &stream,
        deadline,
    };
    let answered = time_left(deadline)
        .and_then(|left| stream.set_write_timeout(Some(left)))
        .and_then(|()| handshake(reader, &stream, host, &endpoint.token, deadline));
    match answered {
        Ok(Some(true)) => Probe::Answered,
        Ok(Some(false)) => Probe::Incompatible,
        _ => Probe::Silent,
    }
}

fn time_left(deadline: Instant) -> io::Result<Duration> {
    let left = deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
        return Err(io::ErrorKind::TimedOut.into());
    }
    Ok(left)
}

/// A stream whose reads, however many a peer trickles out, end by `deadline`.
struct Deadline<S> {
    stream: S,
    deadline: Instant,
}

/// Lets the tests drive [`Deadline`] over a Unix socket pair.
trait SetReadTimeout {
    fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()>;
}

impl SetReadTimeout for &TcpStream {
    fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        TcpStream::set_read_timeout(self, timeout)
    }
}

impl<S: Read + SetReadTimeout> Read for Deadline<S> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.stream
            .set_read_timeout(Some(time_left(self.deadline)?))?;
        self.stream.read(buf)
    }
}

fn handshake(
    reader: impl Read,
    mut writer: impl Write,
    host: &str,
    token: &str,
    deadline: Instant,
) -> io::Result<Option<bool>> {
    let upgrade = format!(
        "GET / HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\
         Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
    );
    writer.write_all(upgrade.as_bytes())?;
    let mut reader = BufReader::new(reader);
    let mut line = String::new();
    reader.read_line(&mut line)?;
    if !line.starts_with("HTTP/1.1 101") {
        return Ok(None);
    }
    while line != "\r\n" {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            return Ok(None);
        }
    }

    let mut frames = Vec::new();
    if !token.is_empty() {
        frames.extend(text_frame(&json!({ "auth": token })));
    }
    frames.extend(text_frame(&json!({
        "id": 1,
        "method": "system.handshake",
        "params": {
            "client_version": env!("CARGO_PKG_VERSION"),
            "protocol_version": PROTOCOL_VERSION,
        },
    })));
    writer.write_all(&frames)?;

    let mut message = Vec::new();
    while Instant::now() < deadline {
        let frame = read_frame(&mut reader)?;
        match frame.opcode {
            CLOSE => return Ok(None),
            TEXT | CONTINUATION => message.extend(frame.payload),
            _ => continue,
        }
        if message.len() as u64 > MAX_FRAME {
            return Err(io::Error::other("oversized message"));
        }
        if !frame.fin {
            continue;
        }
        let reply: Value = serde_json::from_slice(&std::mem::take(&mut message))?;
        if reply["id"] == 1 {
            return Ok(reply.get("result").map(|result| {
                result["exactVersionMatch"].as_bool() != Some(false)
                    && result["protocolCompatible"].as_bool() != Some(false)
            }));
        }
    }
    Ok(None)
}

/// A final text frame, masked as RFC 6455 requires of a client.
fn text_frame(message: &Value) -> Vec<u8> {
    let payload = message.to_string().into_bytes();
    let mut frame = vec![0x80 | TEXT];
    match payload.len() {
        len @ 0..=125 => frame.push(0x80 | len as u8),
        len @ 126..=0xffff => {
            frame.push(0x80 | 126);
            frame.extend_from_slice(&(len as u16).to_be_bytes());
        }
        len => {
            frame.push(0x80 | 127);
            frame.extend_from_slice(&(len as u64).to_be_bytes());
        }
    }
    frame.extend_from_slice(&MASK);
    frame.extend(payload.iter().zip(MASK.iter().cycle()).map(|(b, k)| b ^ k));
    frame
}

struct Frame {
    fin: bool,
    opcode: u8,
    payload: Vec<u8>,
}

/// One server frame, unmasked if the server masked it.
fn read_frame(reader: &mut impl Read) -> io::Result<Frame> {
    let mut head = [0; 2];
    reader.read_exact(&mut head)?;
    let len = match head[1] & 0x7f {
        126 => {
            let mut len = [0; 2];
            reader.read_exact(&mut len)?;
            u64::from(u16::from_be_bytes(len))
        }
        127 => {
            let mut len = [0; 8];
            reader.read_exact(&mut len)?;
            u64::from_be_bytes(len)
        }
        len => u64::from(len),
    };
    if len > MAX_FRAME {
        return Err(io::Error::other("oversized frame"));
    }
    let mut key = [0; 4];
    let masked = head[1] & 0x80 != 0;
    if masked {
        reader.read_exact(&mut key)?;
    }
    let mut payload = vec![0; len as usize];
    reader.read_exact(&mut payload)?;
    if masked {
        payload
            .iter_mut()
            .zip(key.iter().cycle())
            .for_each(|(b, k)| *b ^= k);
    }
    Ok(Frame {
        fin: head[0] & 0x80 != 0,
        opcode: head[0] & 0x0f,
        payload,
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::net::UnixStream;

    /// A daemon stand-in: accepts the upgrade, collects the client's messages
    /// up to the request, then sends `reply` or stays silent until hung up on.
    fn fake_daemon(stream: UnixStream, reply: Option<Vec<u8>>) -> Vec<Value> {
        let mut reader = BufReader::new(&stream);
        let mut line = String::from("start");
        while line != "\r\n" {
            line.clear();
            reader.read_line(&mut line).unwrap();
        }
        (&stream)
            .write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n")
            .unwrap();
        let mut messages = Vec::new();
        loop {
            let message: Value = serde_json::from_slice(&read_client_frame(&mut reader)).unwrap();
            let is_request = message.get("method").is_some();
            messages.push(message);
            if is_request {
                break;
            }
        }
        match reply {
            Some(reply) => (&stream).write_all(&reply).unwrap(),
            None => while reader.read(&mut [0; 1]).is_ok_and(|read| read > 0) {},
        }
        messages
    }

    fn read_client_frame(reader: &mut impl Read) -> Vec<u8> {
        let mut head = [0; 2];
        reader.read_exact(&mut head).unwrap();
        assert_eq!(head[0], 0x80 | TEXT, "a final text frame");
        assert!(head[1] & 0x80 != 0, "client frames are masked");
        let len = match head[1] & 0x7f {
            126 => {
                let mut len = [0; 2];
                reader.read_exact(&mut len).unwrap();
                usize::from(u16::from_be_bytes(len))
            }
            len => usize::from(len),
        };
        let mut key = [0; 4];
        reader.read_exact(&mut key).unwrap();
        let mut payload = vec![0; len];
        reader.read_exact(&mut payload).unwrap();
        payload
            .iter_mut()
            .zip(key.iter().cycle())
            .for_each(|(b, k)| *b ^= k);
        payload
    }

    impl SetReadTimeout for &UnixStream {
        fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
            UnixStream::set_read_timeout(self, timeout)
        }
    }

    fn probe(token: &str, reply: Option<Vec<u8>>) -> (io::Result<Option<bool>>, Vec<Value>) {
        let (client, server) = UnixStream::pair().unwrap();
        let daemon = std::thread::spawn(move || fake_daemon(server, reply));
        let deadline = Instant::now() + Duration::from_millis(500);
        let reader = Deadline {
            stream: &client,
            deadline,
        };
        let answered = handshake(reader, &client, "127.0.0.1:1", token, deadline);
        drop(client);
        (answered, daemon.join().unwrap())
    }

    fn server_text(message: Value) -> Vec<u8> {
        let payload = message.to_string().into_bytes();
        let mut frame = vec![0x80 | TEXT, payload.len() as u8];
        frame.extend(payload);
        frame
    }

    #[test]
    fn it_authenticates_then_asks_for_the_handshake() {
        let reply = server_text(json!({ "id": 1, "result": { "owner": "desktop" } }));
        let (answered, messages) = probe("tok", Some(reply));
        assert_eq!(answered.unwrap(), Some(true));
        assert_eq!(messages[0], json!({ "auth": "tok" }));
        assert_eq!(messages[1]["method"], "system.handshake");
        assert_eq!(messages[1]["params"]["protocol_version"], PROTOCOL_VERSION);
    }

    #[test]
    fn a_version_or_protocol_mismatch_is_an_incompatible_answer() {
        for (version, protocol) in [(false, true), (true, false)] {
            let reply = server_text(json!({ "id": 1, "result": {
                "exactVersionMatch": version, "protocolCompatible": protocol
            } }));
            assert_eq!(probe("tok", Some(reply)).0.unwrap(), Some(false));
        }
    }

    #[test]
    fn without_a_token_the_handshake_goes_first() {
        let reply = server_text(json!({ "id": 1, "result": {} }));
        let (answered, messages) = probe("", Some(reply));
        assert_eq!(answered.unwrap(), Some(true));
        assert_eq!(messages.len(), 1);
    }

    #[test]
    fn an_error_reply_is_not_an_answer() {
        let reply = server_text(json!({ "id": 1, "error": { "code": "internal" } }));
        assert_eq!(probe("tok", Some(reply)).0.unwrap(), None);
    }

    #[test]
    fn a_close_frame_is_not_an_answer() {
        assert_eq!(probe("tok", Some(vec![0x80 | CLOSE, 0])).0.unwrap(), None);
    }

    #[test]
    fn silence_is_not_an_answer() {
        assert!(probe("tok", None).0.is_err());
    }

    #[test]
    fn a_reply_split_across_frames_is_reassembled() {
        let payload = json!({ "id": 1, "result": {} }).to_string().into_bytes();
        let (first, rest) = payload.split_at(5);
        let mut reply = vec![TEXT, first.len() as u8];
        reply.extend(first);
        reply.extend([0x80 | CONTINUATION, rest.len() as u8]);
        reply.extend(rest);
        assert_eq!(probe("tok", Some(reply)).0.unwrap(), Some(true));
    }

    #[test]
    fn a_masked_reply_is_unmasked() {
        let payload = json!({ "id": 1, "result": {} }).to_string().into_bytes();
        let mut reply = vec![0x80 | TEXT, 0x80 | payload.len() as u8];
        reply.extend(MASK);
        reply.extend(payload.iter().zip(MASK.iter().cycle()).map(|(b, k)| b ^ k));
        assert_eq!(probe("tok", Some(reply)).0.unwrap(), Some(true));
    }

    #[test]
    fn a_peer_trickling_bytes_cannot_outlast_the_deadline() {
        let (client, server) = UnixStream::pair().unwrap();
        let trickle = std::thread::spawn(move || {
            while (&server).write_all(b"H").is_ok() {
                std::thread::sleep(Duration::from_millis(20));
            }
        });
        let start = Instant::now();
        let reader = Deadline {
            stream: &client,
            deadline: start + Duration::from_millis(300),
        };
        let answered = handshake(
            reader,
            &client,
            "127.0.0.1:1",
            "",
            start + Duration::from_millis(300),
        );
        assert!(answered.is_err());
        assert!(start.elapsed() < Duration::from_secs(2));
        drop(client);
        trickle.join().unwrap();
    }

    #[test]
    fn frames_longer_than_125_bytes_carry_a_16_bit_length() {
        let frame = text_frame(&json!({ "auth": "x".repeat(200) }));
        assert_eq!(frame[1], 0x80 | 126);
        assert_eq!(usize::from(u16::from_be_bytes([frame[2], frame[3]])), 211);
    }
}
