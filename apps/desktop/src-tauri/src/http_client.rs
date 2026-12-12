//! Outbound HTTP client policy shared by model listing and chat streaming.
//!
//! reqwest (built with the `system-proxy` feature) routes every request
//! through the OS HTTP/HTTPS proxy when one is configured. The macOS backend
//! (hyper-util) only reads `HTTPProxy` / `HTTPSProxy` — it ignores the system
//! "Exceptions List" (`*.corp`, RFC1918 ranges, ...). Provider gateways are
//! frequently LAN hosts (e.g. `llm.lan` → `192.168.x.x`), so sending
//! those through a public proxy fails with the opaque
//! `error sending request for url (...)`.
//!
//! Policy: keep the system proxy for public targets, drop it when the
//! provider host is a loopback / private / link-local address. Resolution is
//! best-effort — an unresolvable host keeps the proxy, so the user still sees
//! the proxy's error rather than a silently different route.

use std::net::IpAddr;
use std::sync::OnceLock;
use std::time::Duration;

/// Longest we wait for the pre-flight DNS lookup. A local resolver answers in
/// milliseconds; a stuck one must not add a per-turn stall, so on timeout the
/// system proxy is kept.
const RESOLVE_TIMEOUT: Duration = Duration::from_millis(500);

/// Pooled client for LAN targets. Direct routing is independent of the system
/// proxy configuration, so one client can outlive the turn and keep the TCP +
/// TLS connection warm — the handshake to a slow gateway costs 0.1–3s, paid
/// on every chat turn otherwise. Proxied (public) targets deliberately build a
/// fresh client per call so toggling the OS proxy takes effect immediately.
static DIRECT_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

/// HTTP client for provider traffic. `base_url` is the configured provider
/// base URL (path or query included is fine — only the authority is used);
/// `None` means "the provider's built-in default", which is always a public
/// host, so the system proxy is kept.
pub async fn provider_client(base_url: Option<&str>) -> reqwest::Client {
    let target = base_url.and_then(target_of);
    let bypass_proxy = match &target {
        Some((host, port)) => resolves_local(host, *port).await,
        None => false,
    };
    if bypass_proxy {
        return DIRECT_CLIENT
            .get_or_init(|| {
                reqwest::Client::builder()
                    .no_proxy()
                    .build()
                    .unwrap_or_else(|_| reqwest::Client::new())
            })
            .clone();
    }
    // A builder error here is TLS-config only (the default provider list
    // always loads); falling back to a stock client beats failing the turn.
    reqwest::Client::builder()
        .build()
        .unwrap_or_else(|_| reqwest::Client::new())
}

/// `(host, port)` of an absolute URL. Returns `None` for inputs without a
/// scheme (`://`), which we can't route anyway.
fn target_of(url: &str) -> Option<(String, u16)> {
    let (scheme, rest) = url.split_once("://")?;
    let default_port = if scheme.eq_ignore_ascii_case("https") {
        443
    } else {
        80
    };
    // Drop userinfo and path/query/fragment; keep the host[:port] authority.
    let authority = rest.split('/').next()?.rsplit('@').next()?;
    if authority.is_empty() {
        return None;
    }
    // Bracketed IPv6 literal: `[::1]:8080`.
    if let Some(inner) = authority.strip_prefix('[') {
        let (host, tail) = inner.split_once(']')?;
        let port = tail
            .strip_prefix(':')
            .and_then(|p| p.parse().ok())
            .unwrap_or(default_port);
        return Some((host.to_string(), port));
    }
    match authority.rsplit_once(':') {
        Some((host, port)) if !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) => {
            Some((host.to_string(), port.parse().unwrap_or(default_port)))
        }
        _ => Some((authority.to_string(), default_port)),
    }
}

/// True when `host:port` resolves to (or literally is) a LAN/loopback
/// address. Any local address is enough to bypass the proxy: a host that
/// mixes public and private records is almost certainly reached over the
/// LAN, and the public record would still work without a proxy.
async fn resolves_local(host: &str, port: u16) -> bool {
    if let Ok(ip) = host.parse::<IpAddr>() {
        return is_local_ip(ip);
    }
    let lookup = tokio::net::lookup_host((host, port));
    match tokio::time::timeout(RESOLVE_TIMEOUT, lookup).await {
        Ok(Ok(addrs)) => addrs.map(|addr| addr.ip()).any(is_local_ip),
        _ => false,
    }
}

fn is_local_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [first, second, ..] = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || (first == 100 && (64..=127).contains(&second)) // CGNAT 100.64/10
        }
        IpAddr::V6(v6) => {
            // IPv4-mapped (`::ffff:192.168.0.1`) is local iff its v4 part is.
            if let Some(v4) = v6.to_ipv4_mapped() {
                return is_local_ip(IpAddr::V4(v4));
            }
            let first = v6.segments()[0];
            v6.is_loopback()
                || v6.is_unspecified()
                || (first & 0xfe00) == 0xfc00 // unique-local fc00::/7
                || (first & 0xffc0) == 0xfe80 // link-local fe80::/10
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_of_extracts_authority() {
        assert_eq!(
            target_of("https://llm.lan/v1/models?limit=1000"),
            Some(("llm.lan".to_string(), 443))
        );
        assert_eq!(
            target_of("http://localhost:11434/v1"),
            Some(("localhost".to_string(), 11434))
        );
        assert_eq!(
            target_of("https://user:pass@example.com/"),
            Some(("example.com".to_string(), 443))
        );
        assert_eq!(
            target_of("https://[::1]:8443/v1"),
            Some(("::1".to_string(), 8443))
        );
        assert_eq!(target_of("api.openai.com/v1"), None);
    }

    #[test]
    fn private_and_loopback_are_local() {
        for ip in [
            "127.0.0.1",
            "192.168.1.10",
            "10.1.2.3",
            "172.16.0.9",
            "169.254.1.1",
            "100.64.0.1",
            "::1",
            "fd00::1",
            "fe80::1",
            "::ffff:192.168.0.1",
        ] {
            assert!(is_local_ip(ip.parse().unwrap()), "{ip} should be local");
        }
        for ip in ["1.1.1.1", "8.8.8.8", "2606:4700::1111"] {
            assert!(!is_local_ip(ip.parse().unwrap()), "{ip} should be public");
        }
    }

    #[test]
    fn ip_literals_skip_async_lookup() {
        // `resolves_local` short-circuits IP literals before touching DNS.
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        assert!(rt.block_on(resolves_local("192.168.1.10", 443)));
        assert!(!rt.block_on(resolves_local("8.8.8.8", 443)));
    }
}
