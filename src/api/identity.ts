// Who commits are made as in a repository.
import { invoke } from "./invoke";
import type { CommitTemplate, IdentitySetup, ProjectSetup, RemoteInfo, RepoIdentity, SetupCheck, SetupFix, SigningKey, SigningMode, SigningSettings } from "./generated";
export type { CommitTemplate, IdentitySetup, ProjectSetup, RemoteInfo, RepoIdentity, SetupCheck, SetupFix, SigningKey, SigningMode, SigningSettings };

export function repoIdentity(path: string): Promise<RepoIdentity> {
  return invoke("repo_identity", { path });
}

export function commitTemplate(path: string): Promise<CommitTemplate> {
  return invoke("commit_template", { path });
}

export function signingSettings(path: string): Promise<SigningSettings> {
  return invoke("signing_settings", { path });
}

/** The keys commits could be signed with, for an identity: GPG's, and the SSH keys in ~/.ssh. */
export function signingKeys(): Promise<SigningKey[]> {
  return invoke("signing_keys");
}

export function remotes(path: string): Promise<RemoteInfo[]> {
  return invoke("remotes", { path });
}

export function projectSetup(path: string): Promise<ProjectSetup> {
  return invoke("project_setup", { path });
}
