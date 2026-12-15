//! Cloning and creating repositories.

use std::path::{Path, PathBuf};

use serde::Deserialize;
use ts_rs::TS;

use crate::error::{Error, Result};
use crate::git::{Git, Progress};

/// Ways to make a clone of a big repository smaller and quicker.
#[derive(Debug, Default, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
pub struct CloneOptions {
    /// Leave files stored with Git LFS as small pointer files, to download later (all at
    /// once, or as other branches are checked out).
    #[ts(as = "Option<_>", optional)]
    pub skip_lfs: bool,
    /// Only check out these folders (a sparse checkout). The contents of files outside
    /// them aren't downloaded at all.
    #[ts(as = "Option<_>", optional)]
    pub folders: Vec<String>,
    /// Only download this many of the latest commits (a shallow clone).
    #[ts(optional = nullable)]
    pub depth: Option<u32>,
    /// Also clone its submodules (and theirs), each at the commit it records.
    #[ts(as = "Option<_>", optional)]
    pub submodules: bool,
    /// Which of your accounts to sign in as, on each server (when you're signed in to more
    /// than one there): set in the new repository's settings before it downloads anything,
    /// so the clone, and pushes from it later, use it.
    #[ts(as = "Option<_>", optional)]
    pub sign_in_as: Vec<SignInAs>,
}

/// One of your accounts on a server, to sign in to it as.
#[derive(Debug, Clone, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SignInAs {
    /// The server, like "github.com" (Bitbucket's is "bitbucket.org").
    pub host: String,
    /// The name git keeps the account's sign-in under (on Bitbucket, the Atlassian
    /// account's email its API signs in with).
    pub user: String,
    /// On Bitbucket, the user name git signs in to its repositories with.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub login: Option<String>,
}

impl SignInAs {
    /// The settings for `git clone -c`, like `credential.https://github.com.username=maya`;
    /// for Bitbucket, one for its API's sign-in and one for git's.
    fn settings(&self) -> Result<Vec<String>> {
        let host = crate::accounts::server_name(&self.host)
            .ok_or_else(|| format!("\"{}\" isn't a server's name.", self.host))?;
        let user = account_name(&self.user)?;
        if host == crate::bitbucket::HOST {
            let login = account_name(self.login.as_deref().unwrap_or_default())?;
            let api = crate::bitbucket::api().host;
            return Ok(vec![
                format!("credential.https://{api}.username={user}"),
                format!("credential.https://{host}.username={login}"),
            ]);
        }
        Ok(vec![format!("credential.https://{host}.username={user}")])
    }
}

/// An account's name, as it can go in a setting.
fn account_name(name: &str) -> Result<&str> {
    let name = name.trim();
    if name.is_empty() || name.starts_with('-') || name.contains(char::is_control) {
        return Err(format!("\"{name}\" isn't an account's name.").into());
    }
    Ok(name)
}

impl CloneOptions {
    /// The folders as git takes them: `Content/Maps`, without leading or trailing slashes.
    fn checked_folders(&self) -> Result<Vec<String>> {
        let mut folders = Vec::new();
        for folder in &self.folders {
            let folder = folder.trim().replace('\\', "/");
            let folder = folder.trim_matches('/');
            if folder.is_empty() {
                continue;
            }
            if folder.starts_with('-')
                || folder.contains(char::is_control)
                || folder.split('/').any(|part| part == ".." || part == ".")
            {
                return Err(format!("\"{folder}\" isn't a folder in the repository.").into());
            }
            if !folders.iter().any(|known| known == folder) {
                folders.push(folder.to_owned());
            }
        }
        Ok(folders)
    }
}

pub fn init_repository(path: &Path) -> Result<String, Error> {
    if !path.is_dir() {
        return Err(format!("{} isn't a folder.", path.display()).into());
    }
    if path.join(".git").exists() {
        return Err(format!("{} is already a git repository.", path.display()).into());
    }
    let git = Git::find(path.to_owned())?;
    git.run(&["init", "--quiet"])?;
    Ok(format!("Created a repository in {}", path.display()))
}

/// Clone `url` into a new folder called `name` inside `parent`, returning that folder.
/// Reports progress like a fetch, and can be cancelled with [`crate::git::cancel`].
pub fn clone_repository(
    url: &str,
    parent: &Path,
    name: &str,
    options: &CloneOptions,
    on_progress: &dyn Fn(Progress),
) -> Result<PathBuf, Error> {
    let url = url.trim();
    if url.is_empty() {
        return Err("Enter the address of the repository to clone.".into());
    }
    if url.starts_with('-') || url.contains(char::is_control) || url.contains(' ') {
        return Err(format!("\"{url}\" doesn't look like a repository address.").into());
    }
    let name = name.trim();
    if name.is_empty() || name == "." || name == ".." || name.contains(['/', '\\']) {
        return Err("Choose a folder name, without slashes.".into());
    }
    if !parent.is_dir() {
        return Err(format!("{} isn't a folder.", parent.display()).into());
    }
    let target = parent.join(name);
    let existed = target.exists();
    let empty = || {
        std::fs::read_dir(&target)
            .map(|mut entries| entries.next().is_none())
            .unwrap_or(false)
    };
    if existed && !(target.is_dir() && empty()) {
        return Err(format!(
            "{} already exists. Choose another name or folder.",
            target.display()
        )
        .into());
    }
    // git inside WSL, when the folder is there.
    let git = Git::find(parent.to_owned())?;
    let target_arg = git.path_arg(&target)?;
    let folders = options.checked_folders()?;
    let depth = match options.depth {
        Some(0) => return Err("Download at least one commit.".into()),
        Some(depth) => Some(depth.to_string()),
        None => None,
    };
    let settings = options
        .sign_in_as
        .iter()
        .map(SignInAs::settings)
        .collect::<Result<Vec<_>>>()?
        .concat();
    let mut args = vec!["clone", "--progress"];
    for setting in &settings {
        args.extend(["-c", setting.as_str()]);
    }
    if let Some(depth) = &depth {
        args.extend(["--depth", depth.as_str()]);
    }
    if !folders.is_empty() {
        // Only what's checked out is downloaded, so file contents come when they're needed.
        args.extend(["--filter=blob:none", "--sparse"]);
    }
    if options.submodules {
        args.push("--recurse-submodules");
        if depth.is_some() {
            args.push("--shallow-submodules");
        }
    }
    args.extend(["--", url, &target_arg]);
    let env: &[(&str, &str)] = if options.skip_lfs {
        &[("GIT_LFS_SKIP_SMUDGE", "1")]
    } else {
        &[]
    };
    let cloned = git
        .run_progress_with_env(&args, env, on_progress)
        .and_then(|_| {
            if folders.is_empty() {
                return Ok(());
            }
            // Check out the chosen folders, downloading their files.
            let inside = Git::find(target.clone())?;
            let mut args = vec!["sparse-checkout", "set", "--cone"];
            args.extend(folders.iter().map(String::as_str));
            inside
                .run_progress_with_env(&args, env, on_progress)
                .map(|_| ())
        });
    if let Err(error) = cloned {
        // Don't leave a half-finished clone behind.
        if existed {
            if let Ok(entries) = std::fs::read_dir(&target) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    let _ = if path.is_dir() {
                        std::fs::remove_dir_all(path)
                    } else {
                        std::fs::remove_file(path)
                    };
                }
            }
        } else {
            let _ = std::fs::remove_dir_all(&target);
        }
        return Err(error);
    }
    Ok(target)
}

#[cfg(test)]
mod tests {
    use super::SignInAs;

    #[test]
    fn signs_a_clone_in_as_the_chosen_account() {
        let as_work = SignInAs {
            host: "GitHub.com".into(),
            user: "maya-acme".into(),
            login: None,
        };
        assert_eq!(
            as_work.settings().unwrap_or_default(),
            ["credential.https://github.com.username=maya-acme"]
        );
        let on_bitbucket = SignInAs {
            host: "bitbucket.org".into(),
            user: "maya@acme.example".into(),
            login: Some("maya-acme".into()),
        };
        assert_eq!(
            on_bitbucket.settings().unwrap_or_default(),
            [
                format!(
                    "credential.https://{}.username=maya@acme.example",
                    crate::bitbucket::api().host
                ),
                "credential.https://bitbucket.org.username=maya-acme".to_owned(),
            ]
        );
        for (host, user, login) in [
            ("github.com", "-c", None),
            ("github.com", "maya\nhelper=evil", None),
            ("github.com", " ", None),
            ("github.com/acme", "maya", None),
            ("github.com\nevil", "maya", None),
            ("bitbucket.org", "maya@acme.example", None),
            ("bitbucket.org", "maya@acme.example", Some("-c")),
        ] {
            let bad = SignInAs {
                host: host.into(),
                user: user.into(),
                login: login.map(str::to_owned),
            };
            assert!(bad.settings().is_err(), "{host:?} {user:?} {login:?}");
        }
    }
}
