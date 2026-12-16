// GitHub: signing in, and open pull requests.
import { invoke } from "./invoke";
import type { CheckLog, CheckState, DeviceSignIn, CommitChecks, CommitMessage, CommitRuns, Forge, Job, JobGroup, Run, GitHubAccount, GitHubStatus, LineSide, MergeMethod, MergeRequestOptions, NewRequest, NewRequestInfo, PullRequest, RequestChange, RequestCheck, RequestComment, RequestConversation, RequestDetails, RequestReview, RequestTask, ReviewVerdict } from "./generated";
export type { CheckState, DeviceSignIn, CommitChecks, CommitMessage, CommitRuns, Forge, Job, JobGroup, Run, GitHubAccount, GitHubStatus, LineSide, MergeMethod, MergeRequestOptions, NewRequest, NewRequestInfo, PullRequest, RequestChange, RequestCheck, RequestComment, RequestConversation, RequestDetails, RequestReview, RequestTask, ReviewVerdict };

/** Who's signed in to GitHub: the account `login`, else the one git uses there by default. */
export function gitHubStatus(login?: string): Promise<GitHubStatus> {
  return invoke("github_status", { login: login ?? null });
}

export function signInToGitHub(token: string): Promise<GitHubAccount> {
  return invoke("github_sign_in", { token });
}

export function signInToGitHubWithBrowser(): Promise<GitHubAccount> {
  return invoke("github_sign_in_with_browser");
}

/** Start signing in to GitHub with a code to approve in the browser. */
export function startGitHubDeviceSignIn(): Promise<DeviceSignIn> {
  return invoke("github_device_start");
}

/** Wait while the code is approved on GitHub; resolves to the account signed in. */
export function finishGitHubDeviceSignIn(signIn: DeviceSignIn): Promise<GitHubAccount> {
  return invoke("github_device_finish", { signIn });
}

/** Stop waiting for a GitHub sign-in in the browser. */
export function cancelGitHubDeviceSignIn(): Promise<void> {
  return invoke("github_device_cancel");
}

/** Sign out of one of your GitHub accounts (the others stay signed in). */
export function signOutOfGitHub(login: string): Promise<void> {
  return invoke("github_sign_out", { login });
}

export function pullRequests(path: string): Promise<PullRequest[]> {
  return invoke("pull_requests", { path });
}

/** `branch`: its name on the remote; `local`: the local branch, if there is one. */
export function newRequestInfo(path: string, branch: string, local: string | null): Promise<NewRequestInfo> {
  return invoke("new_request_info", { path, branch, local });
}

/** Open a pull request (GitHub) or merge request (GitLab). */
export function createPullRequest(path: string, request: NewRequest): Promise<PullRequest> {
  return invoke("create_pull_request", { path, request });
}

export function pullRequestDetails(path: string, number: number): Promise<RequestDetails> {
  return invoke("pull_request_details", { path, number });
}

export function requestConversation(path: string, number: number): Promise<RequestConversation> {
  return invoke("request_conversation", { path, number });
}

/** Comment on a request, or reply in one of its threads. Resolves to what was done. */
export function commentOnRequest(path: string, number: number, body: string, thread: string | null): Promise<string> {
  return invoke("comment_on_request", { path, number, body, thread });
}

/** Approve a request, ask for changes, or comment on it as a review. */
export function reviewRequest(path: string, number: number, verdict: ReviewVerdict, body: string): Promise<string> {
  return invoke("review_request", { path, number, verdict, body });
}

/** Merge a request on its site. */
export function mergeRequest(path: string, number: number, options: MergeRequestOptions): Promise<string> {
  return invoke("merge_request", { path, number, options });
}

/** The CI state of each of `ids` (full commit ids) that has one, on GitHub, GitLab or a Forgejo server. */
export function commitStates(path: string, ids: string[]): Promise<Record<string, CheckState>> {
  return invoke("commit_states", { path, ids });
}

export function commitChecks(path: string, id: string): Promise<CommitChecks> {
  return invoke("commit_checks", { path, id });
}

/** A commit's CI run by run (GitHub Actions workflow runs, or its latest GitLab pipeline), each run's jobs in groups, with which waits for which. */
export function commitRuns(path: string, id: string): Promise<CommitRuns> {
  return invoke("commit_runs", { path, id });
}

/** Run a commit's failed checks again; says what was done. */
export function rerunFailedChecks(path: string, id: string): Promise<string> {
  return invoke("rerun_failed_checks", { path, id });
}

/** Why a check failed: its job's steps, and the end of the failed step's log (`url` is the check's page). */
export function checkLog(path: string, url: string): Promise<CheckLog> {
  return invoke("check_log", { path, url });
}

/** Run a check's job again (`url` is the check's page); says what was done. */
export function rerunJob(path: string, url: string): Promise<string> {
  return invoke("rerun_job", { path, url });
}

/** Tick task `task` of pull request `number` off, or mark it not done again (Bitbucket's); the task as it is now. */
export function setRequestTask(path: string, number: number, task: number, done: boolean): Promise<RequestTask> {
  return invoke("set_request_task", { path, number, task, done });
}

/** Change request `number`: ready or a draft, more reviewers, or auto-merge; says what was done. */
export function changeRequest(path: string, number: number, change: RequestChange): Promise<string> {
  return invoke("change_request", { path, number, change });
}
