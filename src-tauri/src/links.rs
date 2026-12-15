//! Web pages for remotes: turning a remote's address, like `git@github.com:owner/repo.git`,
//! into the repository's page on the web, like `https://github.com/owner/repo`. An SSH
//! address can use a nickname from ~/.ssh/config (`git@github-work:owner/repo.git`, with
//! `Host github-work` / `HostName github.com`), which ssh is asked about.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use ts_rs::TS;

/// The kind of site a remote lives on, which decides how its pages are laid out.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "lowercase")]
#[ts(rename = "WebHost")]
pub enum Host {
    GitHub,
    GitLab,
    Bitbucket,
    /// Forgejo and Gitea servers, like Codeberg.
    Gitea,
    /// Anything else: only the repository's own page is known.
    Other,
}

/// A remote whose repository has a web page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct WebRemote {
    /// The remote's name, like `origin`.
    pub name: String,
    pub host: Host,
    /// The repository's page, like `https://github.com/owner/repo`.
    pub url: String,
}

/// The web page for a remote address, or `None` for local paths and addresses that
/// can't be read. Credentials in the address are never kept.
pub fn web_url(remote_url: &str) -> Option<(Host, String)> {
    web_url_with(remote_url, &ssh_host_name)
}

/// The servers SSH addresses commonly name, which are never nicknames.
const KNOWN_SSH_HOSTS: [&str; 8] = [
    "github.com",
    "ssh.github.com",
    "gitlab.com",
    "altssh.gitlab.com",
    "bitbucket.org",
    "ssh.bitbucket.org",
    "altssh.bitbucket.org",
    "codeberg.org",
];

/// [`web_url`], with `resolve` saying which server an SSH host name stands for (None when
/// it can't tell).
fn web_url_with(
    remote_url: &str,
    resolve: &dyn Fn(&str) -> Option<String>,
) -> Option<(Host, String)> {
    let url = remote_url.trim();
    let scp_like;
    let (scheme, rest) = match url.split_once("://") {
        Some((scheme, rest)) => (scheme.to_ascii_lowercase(), rest),
        None => {
            // scp-like syntax: [user@]host:path, as long as the part before the colon
            // has no slash (otherwise it's a local path like ./a:b or C:\repo).
            let (host, path) = url.split_once(':')?;
            if host.contains('/') || host.contains('\\') || host.len() <= 1 {
                return None;
            }
            scp_like = format!("{host}/{path}");
            ("ssh".to_owned(), scp_like.as_str())
        }
    };
    let web_scheme = match scheme.as_str() {
        "https" | "ssh" | "git" | "git+ssh" | "ssh+git" => "https",
        "http" => "http",
        _ => return None,
    };
    let (authority, path) = rest.split_once('/')?;
    // Drop any user name or password.
    let authority = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host);
    // SSH ports aren't web ports; HTTP(S) ports are kept.
    let authority = if web_scheme == "https" && scheme != "https" {
        authority
            .split_once(':')
            .map_or(authority, |(host, _)| host)
    } else {
        authority
    };
    let host_name = authority
        .split_once(':')
        .map_or(authority, |(host, _)| host)
        .to_ascii_lowercase();
    if host_name.is_empty() {
        return None;
    }
    // A nickname from ~/.ssh/config stands for its HostName: its pages are there.
    let resolved = (web_scheme == "https"
        && scheme != "https"
        && scheme != "git"
        && !KNOWN_SSH_HOSTS.contains(&host_name.as_str()))
    .then(|| resolve(&host_name))
    .flatten()
    .map(|real| real.to_ascii_lowercase())
    .filter(|real| *real != host_name);
    let (host_name, authority) = match &resolved {
        Some(real) => (real.clone(), real.as_str()),
        None => (host_name, authority),
    };
    let path = path.trim_matches('/');
    let path = path
        .strip_suffix(".git")
        .unwrap_or(path)
        .trim_end_matches('/');
    // Old-style GitLab and Bitbucket SSH addresses put the path after a leading `~` or `scm/`.
    let path = path.strip_prefix("scm/").unwrap_or(path);
    if path.is_empty() || path.contains(char::is_whitespace) {
        return None;
    }

    let host = if host_name == "ssh.github.com" {
        // GitHub's SSH on port 443: its pages are on github.com.
        return Some((Host::GitHub, format!("https://github.com/{path}")));
    } else if host_name == "altssh.gitlab.com" {
        return Some((Host::GitLab, format!("https://gitlab.com/{path}")));
    } else if host_name == "github.com" || host_name.starts_with("github.") {
        Host::GitHub
    } else if host_name == "gitlab.com" || host_name.starts_with("gitlab.") {
        Host::GitLab
    } else if host_name == "bitbucket.org" {
        Host::Bitbucket
    } else if host_name == "ssh.bitbucket.org" || host_name == "altssh.bitbucket.org" {
        // Bitbucket's SSH addresses: its pages are on bitbucket.org.
        return Some((Host::Bitbucket, format!("https://bitbucket.org/{path}")));
    } else if host_name == "codeberg.org"
        || host_name.starts_with("gitea.")
        || host_name.starts_with("forgejo.")
        // A server you signed in to, or that said it runs Forgejo when asked.
        || crate::forgejo::servers::is_forgejo(authority)
    {
        Host::Gitea
    } else {
        Host::Other
    };
    Some((host, format!("{web_scheme}://{authority}/{path}")))
}

/// How long what ssh said about a host name is trusted, before it's asked again (after
/// ~/.ssh/config changed, say).
const ASK_SSH_AGAIN: Duration = Duration::from_secs(60);

/// What ssh said a host name stands for, and when it was asked.
type SshAnswer = (Instant, Option<String>);

/// What ssh said each host name stands for.
static SSH_HOSTS: LazyLock<Mutex<HashMap<String, SshAnswer>>> = LazyLock::new(Default::default);

/// The server an SSH host name stands for, from ssh's own reading of its settings
/// (`ssh -G <name>`, which connects to nothing): the `HostName` of a nickname in
/// ~/.ssh/config, or the name itself. None when ssh can't be run.
fn ssh_host_name(name: &str) -> Option<String> {
    if !is_host_name(name) {
        return None;
    }
    if let Some((asked, found)) = SSH_HOSTS.lock().ok()?.get(name)
        && asked.elapsed() < ASK_SSH_AGAIN
    {
        return found.clone();
    }
    let found = crate::host::program("ssh")
        .args(["-G", "--", name])
        .stdin(std::process::Stdio::null())
        .output()
        .ok()
        .filter(|output| output.status.success())
        .and_then(|output| read_ssh_host_name(&String::from_utf8_lossy(&output.stdout)));
    if let Ok(mut hosts) = SSH_HOSTS.lock() {
        hosts.insert(name.to_owned(), (Instant::now(), found.clone()));
    }
    found
}

/// Only plain host names go to ssh: never an option, or anything with spaces in it.
fn is_host_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

/// The `hostname` line of what `ssh -G` printed.
fn read_ssh_host_name(printed: &str) -> Option<String> {
    printed.lines().find_map(|line| {
        let (key, value) = line.trim().split_once(char::is_whitespace)?;
        let value = value.trim();
        (key.eq_ignore_ascii_case("hostname") && is_host_name(value)).then(|| value.to_owned())
    })
}

/// The address of a pull request page that git printed after a push, like GitHub's
/// "Create a pull request for 'feature' on GitHub by visiting: https://…".
pub fn pull_request_url(push_output: &str) -> Option<String> {
    push_output.lines().find_map(|line| {
        let text = line.trim().strip_prefix("remote:")?.trim();
        let looks_like_one = text.starts_with("https://") || text.starts_with("http://");
        let is_new_request = [
            "/pull/new/",
            "merge_requests/new",
            "pull-requests/new",
            "/compare/",
        ]
        .iter()
        .any(|part| text.contains(part));
        (looks_like_one && is_new_request && !text.contains(char::is_whitespace))
            .then(|| text.to_owned())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// As [`web_url`], with the nicknames in a made-up ~/.ssh/config.
    fn web(url: &str) -> Option<(Host, String)> {
        web_url_with(url, &|name| {
            Some(
                match name {
                    "github-work" | "github.com-work" => "github.com",
                    "gh443" => "ssh.github.com",
                    "work-gitlab" => "gitlab.example.com",
                    "berg" => "codeberg.org",
                    "bb" => "bitbucket.org",
                    other => other,
                }
                .to_owned(),
            )
        })
    }

    #[test]
    fn follows_nicknames_from_the_ssh_settings() {
        let work = Some((
            Host::GitHub,
            "https://github.com/acme-studio/notebook".to_owned(),
        ));
        assert_eq!(web("git@github-work:acme-studio/notebook.git"), work);
        // Named like the server, as people often do: still a nickname.
        assert_eq!(web("git@github.com-work:acme-studio/notebook.git"), work);
        assert_eq!(web("ssh://git@github-work/acme-studio/notebook.git"), work);
        assert_eq!(web("ssh://git@github-work:2222/acme-studio/notebook"), work);
        // GitHub's SSH on port 443.
        assert_eq!(web("ssh://git@gh443:443/acme-studio/notebook.git"), work);
        assert_eq!(web("git@ssh.github.com:acme-studio/notebook.git"), work);
        assert_eq!(
            web("git@work-gitlab:team/app.git"),
            Some((Host::GitLab, "https://gitlab.example.com/team/app".into()))
        );
        assert_eq!(
            web("git@berg:someone/thing.git"),
            Some((Host::Gitea, "https://codeberg.org/someone/thing".into()))
        );
        assert_eq!(
            web("git@bb:team/repo.git"),
            Some((Host::Bitbucket, "https://bitbucket.org/team/repo".into()))
        );
        // A name ssh knows nothing about stays as it is.
        assert_eq!(
            web("git@plain-server:team/app.git"),
            Some((Host::Other, "https://plain-server/team/app".into()))
        );
    }

    #[test]
    fn only_asks_ssh_about_ssh_addresses() {
        let asked = std::cell::RefCell::new(Vec::<String>::new());
        let resolve = |name: &str| {
            asked.borrow_mut().push(name.to_owned());
            Some("github.com".to_owned())
        };
        // HTTPS and git:// addresses name the server itself; well-known servers aren't nicknames.
        for url in [
            "https://github-work/acme-studio/notebook.git",
            "git://github-work/acme-studio/notebook.git",
            "git@github.com:acme-studio/notebook.git",
            "git@gitlab.com:team/app.git",
            "git@ssh.bitbucket.org:team/repo.git",
            "git@codeberg.org:someone/thing.git",
        ] {
            web_url_with(url, &resolve);
        }
        assert!(asked.borrow().is_empty(), "{:?}", asked.borrow());
        web_url_with("git@github-work:acme-studio/notebook.git", &resolve);
        web_url_with("ssh://git@Github-Work/acme-studio/notebook.git", &resolve);
        assert_eq!(*asked.borrow(), ["github-work", "github-work"]);
    }

    #[test]
    fn reads_what_ssh_says_a_name_stands_for() {
        let printed =
            "user git\nhostname github.com\nport 22\nidentityfile ~/.ssh/id_ed25519_acme\n";
        assert_eq!(read_ssh_host_name(printed).as_deref(), Some("github.com"));
        assert_eq!(
            read_ssh_host_name("HostName  ssh.github.com\n").as_deref(),
            Some("ssh.github.com")
        );
        assert_eq!(read_ssh_host_name("user git\nport 22\n"), None);
        // Nothing that isn't a host name.
        assert_eq!(read_ssh_host_name("hostname -oProxyCommand=x\n"), None);
        assert_eq!(read_ssh_host_name("hostname a b\n"), None);
    }

    #[test]
    fn never_hands_ssh_an_option() {
        for name in [
            "",
            "-oProxyCommand=touch",
            "a b",
            "host;rm",
            "host/../x",
            "-G",
        ] {
            assert!(!is_host_name(name), "{name}");
            assert_eq!(ssh_host_name(name), None, "{name}");
        }
        for name in ["github-work", "github.com-work", "git_server", "gh443"] {
            assert!(is_host_name(name), "{name}");
        }
    }

    #[test]
    fn reads_common_remote_addresses() {
        let github = Some((Host::GitHub, "https://github.com/owner/repo".to_owned()));
        assert_eq!(web("git@github.com:owner/repo.git"), github);
        assert_eq!(web("https://github.com/owner/repo.git"), github);
        assert_eq!(web("https://github.com/owner/repo"), github);
        assert_eq!(
            web("https://user:secret@github.com/owner/repo.git/"),
            github
        );
        assert_eq!(web("ssh://git@github.com:22/owner/repo.git"), github);
        assert_eq!(web("git://github.com/owner/repo.git"), github);
        assert_eq!(
            web("git@gitlab.com:group/sub/project.git"),
            Some((Host::GitLab, "https://gitlab.com/group/sub/project".into()))
        );
        assert_eq!(
            web("git@bitbucket.org:team/repo.git"),
            Some((Host::Bitbucket, "https://bitbucket.org/team/repo".into()))
        );
        // Bitbucket's SSH addresses, as its clone links give them, and the one on port 443.
        for url in [
            "git@ssh.bitbucket.org:team/repo.git",
            "ssh://git@altssh.bitbucket.org:443/team/repo.git",
            "https://maya@bitbucket.org/team/repo.git",
        ] {
            assert_eq!(
                web(url),
                Some((Host::Bitbucket, "https://bitbucket.org/team/repo".into())),
                "{url}"
            );
        }
        assert_eq!(
            web("https://codeberg.org/someone/thing.git"),
            Some((Host::Gitea, "https://codeberg.org/someone/thing".into()))
        );
        assert_eq!(
            web("http://git.example.com:8080/repos/thing"),
            Some((
                Host::Other,
                "http://git.example.com:8080/repos/thing".into()
            ))
        );
        assert_eq!(
            web("git@github.mycompany.com:team/app.git"),
            Some((Host::GitHub, "https://github.mycompany.com/team/app".into()))
        );
    }

    #[test]
    fn knows_the_forgejo_servers_signed_in_to() {
        let host = |url: &str| web(url).map(|(host, _)| host);
        assert_eq!(
            host("https://forge.links-test.example/team/app"),
            Some(Host::Other)
        );
        crate::forgejo::servers::remember("forge.links-test.example", true);
        assert_eq!(
            web("git@forge.links-test.example:team/app.git"),
            Some((
                Host::Gitea,
                "https://forge.links-test.example/team/app".into()
            ))
        );
    }

    #[test]
    fn ignores_local_paths() {
        assert_eq!(web("/home/me/repos/thing.git"), None);
        assert_eq!(web("../thing"), None);
        assert_eq!(web("C:\\repos\\thing"), None);
        assert_eq!(web("C:/repos/thing"), None);
        assert_eq!(web("file:///home/me/thing.git"), None);
        assert_eq!(web(""), None);
    }

    #[test]
    fn finds_pull_request_links_in_push_output() {
        let github = "remote: \nremote: Create a pull request for 'feature' on GitHub by visiting:\n\
                      remote:      https://github.com/owner/repo/pull/new/feature\nremote: \n\
                      To github.com:owner/repo.git\n * [new branch]      feature -> feature";
        assert_eq!(
            pull_request_url(github).as_deref(),
            Some("https://github.com/owner/repo/pull/new/feature")
        );
        let gitlab = "remote: To create a merge request for feature, visit:\nremote:   \
                      https://gitlab.com/group/project/-/merge_requests/new?merge_request%5Bsource_branch%5D=feature";
        assert!(
            pull_request_url(gitlab)
                .unwrap()
                .contains("merge_requests/new")
        );
        assert_eq!(
            pull_request_url("To /tmp/remote.git\n   abc..def  main -> main"),
            None
        );
    }
}
