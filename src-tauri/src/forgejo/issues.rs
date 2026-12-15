//! Issues on a Forgejo server: the ones commit messages mention (#12), and those assigned
//! to you.

use serde::Deserialize;

use super::{RawUser, Repo, get, get_json, request, unreachable};
use crate::error::Result;
use crate::git::Credential;
use crate::github::client;
use crate::issues::Issue;

#[derive(Deserialize)]
struct RawIssue {
    number: u64,
    title: String,
    state: String,
    html_url: String,
    /// Set when it's a pull request: they're numbered with the issues.
    #[serde(default)]
    pull_request: Option<serde_json::Value>,
}

fn issue(raw: RawIssue) -> Issue {
    let closed = raw.state == "closed";
    Issue {
        key: format!("#{}", raw.number),
        title: raw.title,
        status: Some(if closed { "Closed" } else { "Open" }.to_owned()),
        done: closed,
        url: raw.html_url,
    }
}

/// Issues `numbers`, the ones that can be found.
pub(crate) async fn issues(
    repo: &Repo,
    sign_in: Option<&Credential>,
    numbers: &[u64],
) -> Result<Vec<Issue>> {
    let client = client()?;
    let mut found = Vec::new();
    for number in numbers {
        let url = format!("{}/issues/{number}", repo.api());
        if let Some(raw) = get_json::<RawIssue>(&client, repo, &url, sign_in).await {
            found.push(issue(raw));
        }
    }
    Ok(found)
}

/// The open issues in the repository assigned to you, most recently updated first.
pub(crate) async fn assigned(repo: &Repo, sign_in: &Credential) -> Result<Vec<Issue>> {
    let client = client()?;
    let site = repo.site();
    // Who you are: the name git keeps may be an email address, or anything with a token.
    let you = request(
        &client,
        reqwest::Method::GET,
        &format!("{}/user", repo.root()),
        Some(sign_in),
    )
    .send()
    .await
    .map_err(|e| unreachable(repo, &e))?;
    if !you.status().is_success() {
        return Err(format!(
            "{site} didn't accept the sign-in git keeps for it: sign in again (Settings, Accounts)."
        )
        .into());
    }
    let you: RawUser = you
        .json()
        .await
        .map_err(|e| format!("Couldn't read {site}'s answer ({e})"))?;
    let mut url =
        reqwest::Url::parse(&format!("{}/issues", repo.api())).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("state", "open")
        .append_pair("type", "issues")
        .append_pair("assigned_by", &you.login)
        .append_pair("limit", "50");
    let answer = get(&client, repo, url.as_str(), Some(sign_in)).await?;
    if !answer.status().is_success() {
        return Err(format!("{site} couldn't list your issues ({}).", answer.status()).into());
    }
    let raw: Vec<RawIssue> = answer
        .json()
        .await
        .map_err(|e| format!("Couldn't read {site}'s answer ({e})"))?;
    Ok(raw
        .into_iter()
        .filter(|raw| raw.pull_request.is_none())
        .map(issue)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_an_issue() {
        let raw: RawIssue = serde_json::from_value(serde_json::json!({
            "number": 7, "title": "Export to PDF", "state": "closed",
            "html_url": "https://codeberg.org/maya/notebook/issues/7", "pull_request": null
        }))
        .unwrap_or_else(|e| panic!("{e}"));
        let found = issue(raw);
        assert_eq!(found.key, "#7");
        assert!(found.done);
        assert_eq!(found.status.as_deref(), Some("Closed"));
    }
}
