//! The sign-ins git keeps with its credential helper (the system keychain, Git Credential
//! Manager, …): reading, saving and forgetting the one for a host. These carry passwords
//! and tokens, so they're never written to the activity log.

use std::io::{Read, Write};
use std::process::Stdio;
use std::time::Duration;

use super::{Git, QUIET};
use crate::error::{Error, Result};

/// A user name and password (or token) for a host.
#[derive(Clone)]
pub(crate) struct Credential {
    pub(crate) username: String,
    pub(crate) password: String,
}

/// How long to wait for a stored credential.
const LOOKUP: Duration = Duration::from_secs(10);

/// The request git's credential commands read: one `key=value` per line, then a blank
/// line. Values can't contain line breaks, which would let them add keys of their own.
/// With `user`, it's for that account's sign-in (git's own `credential.username` setting
/// names one when it's left out); a `credential` carries its own.
fn request(host: &str, user: Option<&str>, credential: Option<&Credential>) -> Result<String> {
    let mut fields = vec![("protocol", "https"), ("host", host)];
    match credential {
        Some(credential) => {
            fields.push(("username", &credential.username));
            fields.push(("password", &credential.password));
        }
        None => {
            if let Some(user) = user {
                fields.push(("username", user));
            }
        }
    }
    lines(&fields)
}

/// The request for the sign-in git uses for a remote's HTTPS address, which may name the
/// account (`https://maya@github.com/…`).
fn url_request(url: &str) -> Result<String> {
    if !url.starts_with("https://") {
        return Err(Error::Message("That address isn't an HTTPS one.".into()));
    }
    lines(&[("url", url)])
}

fn lines(fields: &[(&str, &str)]) -> Result<String> {
    let mut text = String::new();
    for (key, value) in fields {
        if value.is_empty() || value.contains(['\n', '\r', '\0']) {
            return Err(Error::Message(format!("That {key} can't be saved.")));
        }
        text.push_str(&format!("{key}={value}\n"));
    }
    text.push('\n');
    Ok(text)
}

/// The setting that says which of your accounts git signs in to `host` as, when nothing
/// else does: `credential.https://{host}.username`.
fn user_setting(host: &str) -> String {
    format!("credential.https://{host}.username")
}

impl Git {
    /// The sign-in git's credential helper keeps for `https://{host}`, if it has one: the
    /// one git would use, which `credential.username` (in git's settings) can choose when
    /// it keeps more than one. With `interactive`, a helper like Git Credential Manager may
    /// ask the user to sign in (in a browser); otherwise it never asks. Gives up after
    /// `timeout`.
    pub(crate) fn fill_credential(
        &self,
        host: &str,
        interactive: bool,
        timeout: Duration,
    ) -> Option<Credential> {
        self.fill_credential_as(host, None, interactive, timeout)
    }

    /// The sign-in git keeps for `https://{host}` as `user` (one of your accounts there),
    /// or, without one, the one git would use.
    pub(crate) fn fill_credential_as(
        &self,
        host: &str,
        user: Option<&str>,
        interactive: bool,
        timeout: Duration,
    ) -> Option<Credential> {
        let input = request(host, user, None).ok()?;
        let command = self.fill_command(interactive, false);
        fill(command, &input, timeout)
    }

    /// `git credential fill`, which only asks the user anything when `interactive`: in the
    /// working tree when `in_repo` (so the repository's own settings count, as they do when
    /// git pushes from it), otherwise not in any folder in particular.
    fn fill_command(&self, interactive: bool, in_repo: bool) -> std::process::Command {
        let quiet: &[(&str, &str)] = if interactive { &[] } else { &QUIET };
        let env: Vec<(&str, &str)> = [("GIT_TERMINAL_PROMPT", "0")]
            .into_iter()
            .chain(quiet.iter().copied())
            .collect();
        let mut child = if in_repo {
            self.command(&["credential", "fill"], &env)
        } else {
            self.plain(&["credential", "fill"], &env)
        };
        child
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        child
    }

    /// The sign-in git keeps for `https://{host}` as `user`, or the one it would use without
    /// one. Never asks the user.
    pub(crate) fn stored_credential_as(
        &self,
        host: &str,
        user: Option<&str>,
    ) -> Option<Credential> {
        self.fill_credential_as(host, user, false, LOOKUP)
    }

    /// The sign-in git would use in this repository for `https://{host}`, or for the
    /// remote's HTTPS address `url` when there is one: the account named in the address,
    /// else the one the repository's settings choose, else git's own choice. Never asks
    /// the user.
    pub(crate) fn repo_credential(&self, host: &str, url: Option<&str>) -> Option<Credential> {
        let input = match url {
            Some(url) => url_request(url),
            None => request(host, None, None),
        }
        .ok()?;
        fill(self.fill_command(false, true), &input, LOOKUP)
    }

    /// Which account git signs in to `https://{host}` as when nothing else says, if your
    /// git settings choose one.
    pub(crate) fn default_user(&self, host: &str) -> Option<String> {
        let (code, out) = self
            .run_status(&["config", "--global", "--get", &user_setting(host)])
            .ok()?;
        let user = out.trim();
        (code == Some(0) && !user.is_empty()).then(|| user.to_owned())
    }

    /// Choose the account git signs in to `https://{host}` as when nothing else says (in
    /// your git settings), or stop choosing one.
    pub(crate) fn set_default_user(&self, host: &str, user: Option<&str>) -> Result<()> {
        let setting = user_setting(host);
        match user {
            Some(user) => {
                check_value(user)?;
                self.run(&["config", "--global", &setting, user]).map(drop)
            }
            None => {
                // Unsetting what isn't set is no failure (git exits with 5).
                self.run_status(&["config", "--global", "--unset-all", &setting])
                    .map(drop)
            }
        }
    }

    /// Which account this repository's own settings sign in to `https://{host}` as, if they
    /// choose one.
    pub(crate) fn repo_user(&self, host: &str) -> Option<String> {
        let (code, out) = self
            .run_status(&["config", "--local", "--get", &user_setting(host)])
            .ok()?;
        let user = out.trim();
        (code == Some(0) && !user.is_empty()).then(|| user.to_owned())
    }

    /// Sign in to `https://{host}` as `user` in this repository (in its own settings, so
    /// git in a terminal does too).
    pub(crate) fn set_repo_user(&self, host: &str, user: &str) -> Result<()> {
        check_value(user)?;
        self.run(&["config", "--local", &user_setting(host), user])
            .map(drop)
    }

    /// Keep `credential` for `https://{host}` with git's credential helper.
    pub(crate) fn approve_credential(&self, host: &str, credential: &Credential) -> Result<()> {
        self.credential_command("approve", &request(host, None, Some(credential))?)
    }

    /// Forget what git's credential helper keeps for `https://{host}`: the sign-in git
    /// would use, when it keeps more than one.
    pub(crate) fn reject_credential(&self, host: &str) -> Result<()> {
        self.credential_command("reject", &request(host, None, None)?)
    }

    /// Forget the sign-in git's credential helper keeps for `https://{host}` as `user`,
    /// leaving any others for the host.
    pub(crate) fn reject_credential_as(&self, host: &str, user: &str) -> Result<()> {
        self.credential_command("reject", &request(host, Some(user), None)?)
    }

    /// The credential helpers git is set up with, like `osxkeychain` or `manager`.
    pub(crate) fn credential_helpers(&self) -> Vec<String> {
        self.run(&["config", "--get-all", "credential.helper"])
            .map(|helpers| {
                helpers
                    .lines()
                    .map(str::trim)
                    .filter(|helper| !helper.is_empty())
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default()
    }

    fn credential_command(&self, verb: &str, input: &str) -> Result<()> {
        let env: Vec<(&str, &str)> = [("GIT_TERMINAL_PROMPT", "0")]
            .into_iter()
            .chain(QUIET)
            .collect();
        let mut child = self
            .plain(&["credential", verb], &env)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not run git: {e}"))?;
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(input.as_bytes())
                .map_err(|e| format!("Could not talk to git: {e}"))?;
        }
        let output = child
            .wait_with_output()
            .map_err(|e| format!("Could not run git: {e}"))?;
        if output.status.success() {
            Ok(())
        } else {
            Err(Error::Git(
                String::from_utf8_lossy(&output.stderr).trim().to_owned(),
            ))
        }
    }
}

/// Run `command` (`git credential fill`) with `input`, and read the sign-in it gives back;
/// None if it has none, or doesn't answer within `timeout`.
fn fill(mut command: std::process::Command, input: &str, timeout: Duration) -> Option<Credential> {
    let mut child = command.spawn().ok()?;
    child.stdin.take()?.write_all(input.as_bytes()).ok()?;
    let mut stdout = child.stdout.take()?;
    let (sender, answer) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = stdout.read_to_string(&mut text);
        let _ = sender.send(text);
    });
    let text = answer.recv_timeout(timeout).ok();
    let _ = child.kill();
    let _ = child.wait();
    let text = text?;
    let field = |key: &str| {
        text.lines()
            .find_map(|line| line.strip_prefix(key)?.strip_prefix('='))
            .map(str::to_owned)
    };
    let password = field("password").filter(|password| !password.is_empty())?;
    Some(Credential {
        username: field("username").unwrap_or_default(),
        password,
    })
}

/// An account's name as a git setting's value: on one line, and not starting with a dash
/// (which git would read as an option).
fn check_value(user: &str) -> Result<()> {
    if user.is_empty() || user.starts_with('-') || user.contains(['\n', '\r', '\0']) {
        return Err(Error::Message(format!(
            "\"{user}\" isn't an account's name."
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Credential, Git, request};
    use std::ffi::OsStr;
    use std::path::PathBuf;

    /// What `command` sets `name` to, if it sets it.
    fn env<'a>(command: &'a std::process::Command, name: &str) -> Option<Option<&'a OsStr>> {
        command
            .get_envs()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| value)
    }

    #[test]
    fn looks_up_a_sign_in_without_ever_asking() {
        let git = Git {
            executable: PathBuf::from("git"),
            wsl: None,
            workdir: std::env::temp_dir(),
            background: false,
        };
        // Quietly: no password window (KDE's ksshaskpass, from SSH_ASKPASS, opened at
        // startup), and no Git Credential Manager window (its GitLab one opened at startup).
        let quiet = git.fill_command(false, false);
        assert_eq!(env(&quiet, "GIT_ASKPASS"), Some(Some(OsStr::new(""))));
        assert_eq!(
            env(&quiet, "GCM_INTERACTIVE"),
            Some(Some(OsStr::new("never")))
        );
        assert_eq!(
            env(&quiet, "GCM_GUI_PROMPT"),
            Some(Some(OsStr::new("false")))
        );
        assert_eq!(
            env(&quiet, "GIT_TERMINAL_PROMPT"),
            Some(Some(OsStr::new("0")))
        );
        // Signing in, which someone asked for, may open the helper's window.
        let asked = git.fill_command(true, false);
        assert_eq!(env(&asked, "GIT_ASKPASS"), None);
        assert_eq!(env(&asked, "GCM_INTERACTIVE"), None);
        assert_eq!(env(&asked, "GCM_GUI_PROMPT"), None);
    }

    #[test]
    fn writes_credential_requests_without_letting_values_add_lines() {
        assert_eq!(
            request("github.com", None, None).unwrap_or_default(),
            "protocol=https\nhost=github.com\n\n"
        );
        let good = Credential {
            username: "maya-chen".into(),
            password: "ghp_token".into(),
        };
        assert!(
            request("github.com", None, Some(&good))
                .unwrap_or_default()
                .ends_with("username=maya-chen\npassword=ghp_token\n\n")
        );
        let sneaky = Credential {
            username: "maya".into(),
            password: "token\nhost=evil.example".into(),
        };
        assert!(request("github.com", None, Some(&sneaky)).is_err());
    }
}
