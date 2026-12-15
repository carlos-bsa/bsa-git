//! Which servers run Forgejo (or Gitea, whose API Forgejo shares). Codeberg, and servers
//! named like `forgejo.example.org` or `gitea.example.org`, are known by name (see
//! [`crate::links`]); the servers you sign in to are known from then on; and any other
//! server a remote is on is asked once whether it runs Forgejo, without the sign-in.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use crate::links::Host;

/// Whether a server runs Forgejo, and until when that holds (None: for as long as
/// ForgeGIT runs).
type Known = (bool, Option<Instant>);

/// What's known of each server, by its name (with its port if it has one).
static KNOWN: LazyLock<Mutex<HashMap<String, Known>>> = LazyLock::new(Default::default);

/// How long to wait for a server's answer to whether it runs Forgejo.
const ASKING: Duration = Duration::from_secs(5);
/// A server that couldn't be reached is asked again after this long.
const UNREACHABLE: Duration = Duration::from_secs(10 * 60);

/// Whether the server `host` (like "git.example.org", or "git.example.org:3000") is known
/// to run Forgejo.
pub(crate) fn is_forgejo(host: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let known = KNOWN.lock().unwrap_or_else(|e| e.into_inner());
    matches!(known.get(&host), Some((true, _)))
}

/// Remember that `host` runs Forgejo (you signed in to it), or doesn't.
pub(crate) fn remember(host: &str, forgejo: bool) {
    remember_until(host, forgejo, None);
}

fn remember_until(host: &str, forgejo: bool, until: Option<Instant>) {
    KNOWN
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(host.to_ascii_lowercase(), (forgejo, until));
}

/// Whether `host` has been asked (or is known) already, and that still holds.
fn asked(host: &str) -> bool {
    let known = KNOWN.lock().unwrap_or_else(|e| e.into_inner());
    known
        .get(&host.to_ascii_lowercase())
        .is_some_and(|(_, until)| until.is_none_or(|until| Instant::now() < until))
}

/// `https://git.example.org:3000/team/app` → `("https", "git.example.org:3000")`.
fn server_of(url: &str) -> Option<(&str, &str)> {
    let (scheme, rest) = url.split_once("://")?;
    let authority = rest.split('/').next()?;
    (!authority.is_empty()).then_some((scheme, authority))
}

/// Ask the servers of the repository's remotes that aren't known yet whether they run
/// Forgejo, so its pull requests can be shown. Each is asked once (again later only if it
/// couldn't be reached), with its version page, which every Forgejo and Gitea server has.
pub(crate) async fn recognize(path: &Path) {
    let path = path.to_owned();
    let remotes = tauri::async_runtime::spawn_blocking(move || {
        crate::repo::open(&path)
            .map(|repo| crate::repo::web_remotes(&repo))
            .unwrap_or_default()
    })
    .await
    .unwrap_or_default();
    // A repository on a known site, or a known Forgejo server, needs no asking.
    if remotes.iter().any(|remote| remote.host != Host::Other) {
        return;
    }
    let mut servers: Vec<(String, String)> = Vec::new();
    for remote in &remotes {
        if let Some((scheme, host)) = server_of(&remote.url)
            && !asked(host)
            && !servers.iter().any(|(_, known)| known == host)
        {
            servers.push((scheme.to_owned(), host.to_owned()));
        }
    }
    let Ok(client) = crate::github::client_waiting(ASKING, true) else {
        return;
    };
    for (scheme, host) in servers {
        match runs_forgejo(&client, &scheme, &host).await {
            Some(forgejo) => remember(&host, forgejo),
            None => remember_until(&host, false, Some(Instant::now() + UNREACHABLE)),
        }
    }
}

/// Whether the server answers its version page as Forgejo and Gitea do; None when it can't
/// be reached.
async fn runs_forgejo(client: &reqwest::Client, scheme: &str, host: &str) -> Option<bool> {
    let answer = client
        .get(format!("{scheme}://{host}/api/v1/version"))
        .header("Accept", "application/json")
        .send()
        .await
        .ok()?;
    if !answer.status().is_success() {
        return Some(false);
    }
    let body: serde_json::Value = match answer.json().await {
        Ok(body) => body,
        Err(_) => return Some(false),
    };
    Some(is_version_answer(&body))
}

/// `{"version": "11.0.1+gitea-1.22.0"}`, as Forgejo and Gitea answer their version page.
fn is_version_answer(body: &serde_json::Value) -> bool {
    body.as_object().is_some_and(|fields| {
        fields.len() == 1
            && fields
                .get("version")
                .is_some_and(serde_json::Value::is_string)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn knows_a_forgejo_server_by_its_version_page() {
        assert!(is_version_answer(
            &json!({ "version": "17.0.2+gitea-1.22.0" })
        ));
        assert!(is_version_answer(&json!({ "version": "1.22.6" })));
        // GitLab's, and pages that aren't one.
        assert!(!is_version_answer(
            &json!({ "version": "17.5.0", "revision": "abc" })
        ));
        assert!(!is_version_answer(&json!({ "message": "404 Not Found" })));
        assert!(!is_version_answer(&json!("1.22.6")));
    }

    #[test]
    fn finds_the_server_of_a_web_address() {
        assert_eq!(
            server_of("https://git.example.org:3000/team/app"),
            Some(("https", "git.example.org:3000"))
        );
        assert_eq!(
            server_of("http://forge.local/team/app"),
            Some(("http", "forge.local"))
        );
        assert_eq!(server_of("https:///team/app"), None);
    }

    #[test]
    fn remembers_servers_by_name_whatever_their_case() {
        remember("Forge.Studio.Example", true);
        assert!(is_forgejo("forge.studio.example"));
        assert!(asked("FORGE.studio.example"));
        remember("forge.studio.example", false);
        assert!(!is_forgejo("forge.studio.example"));
        // One that couldn't be reached is asked again later.
        remember_until("down.example", false, Some(Instant::now()));
        assert!(!asked("down.example"));
    }
}
