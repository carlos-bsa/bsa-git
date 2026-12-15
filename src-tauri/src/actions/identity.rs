//! The name and email address commits are made with in one repository, when it should
//! differ from the usual one (a work repository on a personal computer, say), and using
//! one of your identities there: its name and email, signing key, SSH key and accounts.

use std::path::Path;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::signing::{self, SigningMode};
use crate::error::{Error, Result};
use crate::git::Git;
use crate::repo_account::KnownAccount;

/// Who commits are made as here, and where that comes from.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct RepoIdentity {
    /// Set for this repository only (`git config --local`).
    pub local_name: Option<String>,
    pub local_email: Option<String>,
    /// The usual one, for every repository (`git config --global`).
    pub global_name: Option<String>,
    pub global_email: Option<String>,
    /// The ones git commits with here, from every level of its settings (including files
    /// those include, as `includeIf` does by folder).
    pub name: Option<String>,
    pub email: Option<String>,
    /// The SSH key pushes over SSH use here, when this repository's settings choose one
    /// (`core.sshCommand`, as an identity sets it): its private key's file.
    pub ssh_key: Option<String>,
}

/// One of your identities, to commit, sign and push as in a repository.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct IdentitySetup {
    /// What you call it, like "Work".
    pub label: String,
    /// The name and email on commits.
    pub name: String,
    pub email: String,
    /// How commits are signed: as git is set up everywhere, never, or with a key.
    pub signing: SigningMode,
    /// A GPG key's id, or an SSH public key's file.
    #[ts(optional = nullable)]
    #[serde(default)]
    pub signing_key: Option<String>,
    /// The public key's file (.pub) of the SSH key to push with; None: as ssh is set up.
    #[ts(optional = nullable)]
    #[serde(default)]
    pub ssh_key: Option<String>,
    /// Its accounts, at most one a site: the one on the repository's site is used.
    #[serde(default)]
    pub accounts: Vec<KnownAccount>,
}

/// The identities that apply to the repository at `path`.
pub fn repo_identity(path: &Path) -> Result<RepoIdentity, Error> {
    let repo = gix::discover(path).map_err(|e| Error::not_a_repository(path, e))?;
    let folder = repo.workdir().unwrap_or_else(|| repo.git_dir()).to_owned();
    let git = Git::find(folder)?.in_background();
    let read = |scope: &str, key: &str| {
        git.run(&["config", scope, "--get", key])
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
    };
    let any = |key: &str| {
        git.run(&["config", "--get", key])
            .ok()
            .map(|value| value.trim().to_owned())
            .filter(|value| !value.is_empty())
    };
    Ok(RepoIdentity {
        local_name: read("--local", "user.name"),
        local_email: read("--local", "user.email"),
        global_name: read("--global", "user.name"),
        global_email: read("--global", "user.email"),
        name: any("user.name"),
        email: any("user.email"),
        ssh_key: read("--local", "core.sshCommand").and_then(|command| ssh_key_in(&command)),
    })
}

/// The `core.sshCommand` that pushes with only the key at `private` (its private key's file).
fn ssh_command(private: &str) -> String {
    format!(
        "ssh -i '{}' -o IdentitiesOnly=yes",
        private.replace('\'', r"'\''")
    )
}

/// The key a `core.sshCommand` made by [`ssh_command`] pushes with; None for any other.
fn ssh_key_in(command: &str) -> Option<String> {
    let quoted = command
        .trim()
        .strip_prefix("ssh -i '")?
        .strip_suffix("' -o IdentitiesOnly=yes")?;
    Some(quoted.replace(r"'\''", "'"))
}

/// The `core.sshCommand` value that pushes with only the SSH key whose public half is the
/// file `public`, or None for no key (as ssh is set up). Fails when there's no such key.
fn ssh_command_for(git: &Git, public: Option<&str>) -> Result<Option<String>> {
    let Some(public) = public.map(str::trim).filter(|key| !key.is_empty()) else {
        return Ok(None);
    };
    let private = public
        .strip_suffix(".pub")
        .ok_or("Choose the public key's file (.pub) of the SSH key to push with.")?;
    let file = signing::expand_home(private);
    if !file.is_file() {
        return Err(format!("There's no SSH key at {private}.").into());
    }
    // As git's shell takes it: forward slashes (Windows), or the path inside WSL.
    let arg = git.path_arg(&file)?.replace('\\', "/");
    Ok(Some(ssh_command(&arg)))
}

/// Push over SSH with `command` here (see [`ssh_command_for`]), or as ssh is set up again
/// (None). Another `core.sshCommand` set here is only replaced by a key.
fn set_ssh_command(git: &Git, command: Option<&str>) -> Result<()> {
    match command {
        Some(command) => {
            git.run(&["config", "--local", "core.sshCommand", command])?;
        }
        None => {
            let ours = git
                .run(&["config", "--local", "--get", "core.sshCommand"])
                .ok()
                .is_some_and(|command| ssh_key_in(&command).is_some());
            if ours {
                git.run(&["config", "--local", "--unset", "core.sshCommand"])?;
            }
        }
    }
    Ok(())
}

/// Commit, sign and push as `identity` here: its name and email, how it signs, the SSH key
/// it pushes with, and its account on the repository's site (when it has one there).
/// Nothing is changed when any part of it can't be used (a key that's gone, say).
pub(super) fn use_identity(git: &Git, path: &Path, identity: IdentitySetup) -> Result<String> {
    let label = identity.label.trim();
    let (name, email) = (identity.name.trim(), identity.email.trim());
    if name.is_empty() || email.is_empty() {
        return Err(format!("Give the identity {label} a name and an email first.").into());
    }
    check_identity(name, email)?;
    signing::check_signing(identity.signing, identity.signing_key.as_deref())?;
    let ssh = ssh_command_for(git, identity.ssh_key.as_deref())?;
    set_identity(git, name.to_owned(), email.to_owned())?;
    signing::set_signing(git, identity.signing, identity.signing_key.clone())?;
    set_ssh_command(git, ssh.as_deref())?;
    let account = crate::repo_account::use_one_of(path, &identity.accounts)?;
    Ok(match account {
        Some(account) => format!(
            "Commits here are made as {label} ({email}), and pushed as {}",
            account.login
        ),
        None => format!(
            "Commits here are made as {label} ({})",
            identity.email.trim()
        ),
    })
}

/// Commit as `name` <`email`> in this repository; both empty go back to the usual identity.
pub(super) fn set_identity(git: &Git, name: String, email: String) -> Result<String> {
    let (name, email) = (name.trim(), email.trim());
    if name.is_empty() && email.is_empty() {
        for key in ["user.name", "user.email"] {
            // Exit code 5: it wasn't set, which is fine.
            if let Err(error) = git.run(&["config", "--local", "--unset", key])
                && git.run(&["config", "--local", "--get", key]).is_ok()
            {
                return Err(error);
            }
        }
        return Ok("Commits here use your usual name and email again".to_owned());
    }
    check_identity(name, email)?;
    git.run(&["config", "--local", "user.name", name])?;
    git.run(&["config", "--local", "user.email", email])?;
    Ok(format!("Commits here are made as {name} <{email}>"))
}

/// Why commits can't be made as `name` <`email`>, if they can't.
fn check_identity(name: &str, email: &str) -> Result<()> {
    if name.is_empty() || email.is_empty() {
        return Err("Enter both a name and an email address.".into());
    }
    if name.contains(['\n', '\r', '<', '>']) {
        return Err("A name can't contain line breaks or angle brackets.".into());
    }
    if !email.contains('@') || email.contains(char::is_whitespace) || email.contains(['<', '>']) {
        return Err(format!("\"{email}\" doesn't look like an email address.").into());
    }
    Ok(())
}

/// The message new commits start from: git's `commit.template`, which a team can share (a
/// file in the repository, set up for everyone) or ForgeGIT keeps for one repository.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct CommitTemplate {
    /// What the file says (None when there's no template, or it can't be read).
    pub text: Option<String>,
    /// The file, as configured.
    pub file: Option<String>,
    /// It's the one ForgeGIT keeps for this repository (so it can be edited here).
    pub ours: bool,
}

/// Where ForgeGIT keeps a repository's own template.
const OUR_TEMPLATE: &str = "forgegit-commit-template.txt";

fn our_template(git: &Git) -> Option<std::path::PathBuf> {
    let dir = git.run(&["rev-parse", "--absolute-git-dir"]).ok()?;
    Some(git.local_path(dir.trim()).join(OUR_TEMPLATE))
}

/// The commit message template that applies to the repository at `path`.
pub fn commit_template(path: &Path) -> Result<CommitTemplate, Error> {
    let repo = gix::discover(path).map_err(|e| Error::not_a_repository(path, e))?;
    let folder = repo.workdir().unwrap_or_else(|| repo.git_dir()).to_owned();
    let git = Git::find(folder.clone())?.in_background();
    let Some(file) = git
        .run(&["config", "--path", "--get", "commit.template"])
        .ok()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
    else {
        return Ok(CommitTemplate::default());
    };
    // A relative path is the repository's own file.
    let full = git.local_path(&file);
    let full = if full.is_absolute() {
        full
    } else {
        folder.join(full)
    };
    let ours = our_template(&git).is_some_and(|our| our == full);
    Ok(CommitTemplate {
        text: std::fs::read_to_string(&full).ok(),
        file: Some(file),
        ours,
    })
}

/// Start new commits' messages from `text` in this repository (empty: no template of its own).
pub(super) fn set_commit_template(git: &Git, text: String) -> Result<String> {
    let file = our_template(git).ok_or("Couldn't find the repository's .git folder")?;
    if text.trim().is_empty() {
        let configured = git
            .run(&["config", "--local", "--path", "--get", "commit.template"])
            .ok()
            .map(|value| value.trim().to_owned());
        if configured.is_some_and(|value| git.local_path(&value) == file) {
            git.run(&["config", "--local", "--unset", "commit.template"])?;
        }
        let _ = std::fs::remove_file(&file);
        return Ok("New commits here start empty again".to_owned());
    }
    let mut text = text.replace("\r\n", "\n");
    if !text.ends_with('\n') {
        text.push('\n');
    }
    std::fs::write(&file, text).map_err(|e| format!("Couldn't save the template: {e}"))?;
    git.run(&[
        "config",
        "--local",
        "commit.template",
        &git.path_arg(&file)?,
    ])?;
    Ok("New commits here start from the template".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_and_reads_the_ssh_command_of_a_key() {
        for key in [
            "/home/maya/.ssh/id_ed25519_acme",
            "C:/Users/Maya Chen/.ssh/id_ed25519",
            "/home/o'brien/.ssh/work key",
        ] {
            let command = ssh_command(key);
            assert!(command.starts_with("ssh -i '"), "{command}");
            assert_eq!(ssh_key_in(&command).as_deref(), Some(key), "{command}");
        }
        assert_eq!(
            ssh_command("/home/o'brien/key"),
            r"ssh -i '/home/o'\''brien/key' -o IdentitiesOnly=yes"
        );
    }

    #[test]
    fn leaves_other_ssh_commands_alone() {
        for command in [
            "ssh -F /home/maya/.ssh/work_config",
            "ssh -i ~/.ssh/id_rsa",
            "plink -batch",
            "",
        ] {
            assert_eq!(ssh_key_in(command), None, "{command}");
        }
    }

    #[test]
    fn checks_a_name_and_email() {
        assert!(check_identity("Maya Chen", "maya@acme-studio.example").is_ok());
        for (name, email) in [
            ("", "maya@acme-studio.example"),
            ("Maya Chen", ""),
            ("Maya <Chen>", "maya@acme-studio.example"),
            ("Maya\nChen", "maya@acme-studio.example"),
            ("Maya Chen", "not an address"),
            ("Maya Chen", "maya@acme studio.example"),
            ("Maya Chen", "<maya@acme-studio.example>"),
        ] {
            assert!(check_identity(name, email).is_err(), "{name:?} {email:?}");
        }
    }
}
