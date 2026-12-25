//! Sources and AI services of one's own that listen on a port of their own,
//! such as Jackett, Prowlarr or Ollama.
//!
//! The app's pages may open web addresses on ports 80 and 443 only
//! (`capabilities/default.json` and `mobile.json`). An address the person gave
//! is added here: that one scheme, host and port, for the app's own pages and
//! until the app closes. The pages of a server can't use this command.

use std::{collections::HashSet, net::Ipv6Addr, sync::Mutex};
use tauri::{ipc::CapabilityBuilder, AppHandle, Manager, Runtime, State, Url};

/// Far more than anybody has. A rule can be added but never taken back.
const MOST: usize = 64;

#[derive(Default)]
pub struct OwnAddresses(Mutex<HashSet<String>>);

/// The rule for one address, or nothing when its port is open anyway.
///
/// A rule is read as a pattern, in which `*`, `:name` and brackets have a
/// meaning. So it is put together from checked parts, never from the text.
fn rule(address: &str) -> Result<Option<String>, String> {
    let refused = || "This is not a web address the app can open.".to_string();
    let url = Url::parse(address.trim()).map_err(|_| refused())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(refused());
    }
    let Some(port) = url.port() else {
        return Ok(None);
    };
    let host = url.host_str().ok_or_else(refused)?;
    let host = if let Some(ip) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        let ip: Ipv6Addr = ip.parse().map_err(|_| refused())?;
        format!("[{}]", ip.to_string().replace(':', "\\:"))
    } else if host
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    {
        host.to_string()
    } else {
        return Err(refused());
    };
    Ok(Some(format!("{}://{host}:{port}", url.scheme())))
}

#[tauri::command]
pub fn allow_own_address<R: Runtime>(
    app: AppHandle<R>,
    added: State<'_, OwnAddresses>,
    address: String,
) -> Result<(), String> {
    let Some(rule) = rule(&address)? else {
        return Ok(());
    };
    let mut added = added.0.lock().map_err(|e| e.to_string())?;
    if added.contains(&rule) {
        return Ok(());
    }
    if added.len() >= MOST {
        return Err("Too many addresses. Restart the app to add another one.".to_string());
    }
    app.add_capability(
        CapabilityBuilder::new(format!("own-address-{}", added.len() + 1))
            .window("main")
            .permission_scoped(
                "http:default",
                vec![serde_json::json!({ "url": rule })],
                vec![],
            ),
    )
    .map_err(|e| e.to_string())?;
    added.insert(rule);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::utils::acl::RemoteUrlPattern;

    fn opens(address: &str, url: &str) -> bool {
        let pattern: RemoteUrlPattern = rule(address).unwrap().unwrap().parse().unwrap();
        pattern.test(&url.parse().unwrap())
    }

    #[test]
    fn opens_one_address_and_no_other() {
        let jackett = "http://127.0.0.1:9117/api/v2.0/indexers/all?apikey=x";
        assert!(opens(jackett, "http://127.0.0.1:9117/"));
        assert!(opens(
            jackett,
            "http://127.0.0.1:9117/dl/film?path=a%2Fb&file=c"
        ));
        for other in [
            "http://127.0.0.1:9118/",
            "http://127.0.0.1/",
            "https://127.0.0.1:9117/",
            "http://localhost:9117/",
            "http://127.0.0.2:9117/",
            "http://evil.example:9117/",
            "file:///etc/passwd",
        ] {
            assert!(!opens(jackett, other), "{other}");
        }
        assert!(opens(
            "https://nas.example:8443",
            "https://nas.example:8443/x"
        ));
        assert!(!opens(
            "https://nas.example:8443",
            "https://a.nas.example:8443/"
        ));
        assert!(!opens(
            "https://nas.example:8443",
            "https://nasxexample:8443/"
        ));
        assert!(opens("http://[::1]:11434", "http://[::1]:11434/api/tags"));
        assert!(!opens("http://[::1]:11434", "http://[::2]:11434/api/tags"));
    }

    #[test]
    fn needs_no_rule_for_the_usual_ports() {
        for address in ["http://nas.example", "https://nas.example:443/x"] {
            assert_eq!(rule(address), Ok(None), "{address}");
        }
    }

    #[test]
    fn refuses_patterns_and_anything_that_is_not_the_web() {
        for address in [
            "http://*:*",
            "http://*:9117",
            "http://*.example:9117",
            "http://(.*):9117",
            "http://{a,b}:9117",
            "http://:host:9117",
            "file:///etc/passwd",
            "ftp://127.0.0.1:21",
            "ws://127.0.0.1:9117",
            "javascript:alert(1)",
            "127.0.0.1:9117",
            "",
        ] {
            assert!(rule(address).is_err(), "{address}");
        }
    }

    #[test]
    fn a_name_that_looks_like_a_pattern_stays_a_name() {
        // Dots are the only sign of a pattern a host name may contain.
        assert_eq!(
            rule("http://my_nas.local:9696/api").unwrap().as_deref(),
            Some("http://my_nas.local:9696")
        );
        assert_eq!(
            rule("http://user:pass@nas.local:9696").unwrap().as_deref(),
            Some("http://nas.local:9696")
        );
    }
}
