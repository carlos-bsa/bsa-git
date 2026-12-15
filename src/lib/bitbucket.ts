// Signing in to Bitbucket Cloud: with an Atlassian account's email and an API token made for
// Bitbucket, with the scopes ForgeGIT needs.

/** Atlassian's page for making an API token, where "Create API token with scopes" makes one for Bitbucket. */
export const NEW_BITBUCKET_TOKEN_URL = "https://id.atlassian.com/manage-profile/security/api-tokens";

/** The scopes a token needs for what ForgeGIT does on Bitbucket (as `SCOPES` in src-tauri/src/bitbucket/account.rs). */
export const BITBUCKET_SCOPES = [
  "read:user:bitbucket",
  "read:workspace:bitbucket",
  "read:repository:bitbucket",
  "write:repository:bitbucket",
  "read:pullrequest:bitbucket",
  "write:pullrequest:bitbucket",
  "read:pipeline:bitbucket",
  "write:pipeline:bitbucket",
];
