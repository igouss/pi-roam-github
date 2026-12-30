import { arr, bool, int, method, nul, obj, oneOf, opt, str, union } from "@earendil-works/pi-roam/v1";
import {
  GitHubApiAuthStatus,
  GitHubCommitChecks,
  GitHubCommitStatusResult,
  GitHubCommitStatusState,
  GitHubCreatedComment,
  GitHubFileContent,
  GitHubPullRequest,
  GitHubPullRequestComment,
  GitHubPullRequestDiff,
  GitHubPullRequestFile,
  GitHubRepoFullName,
  GitHubReviewInlineComment,
  GitHubSubmittedReview,
} from "./contract.ts";
import { githubPlugin } from "./plugin.ts";

/**
 * Server-only GitHub REST API client contract.
 *
 * Consumer plugins on the server call `self.get(GitHubClient, {})` instead of duplicating
 * GitHub HTTP calls or reading `GitHubTokenSecret` directly. Workers, agents, and web pages
 * cannot hold this contract.
 */
export const GitHubClient = githubPlugin.local("client", {
  version: 1,
  params: {},
  members: {
    authStatus: method(obj({}), GitHubApiAuthStatus),
    listAccessibleRepos: method(obj({ limit: opt(int({ min: 1, max: 100 })) }), arr(GitHubRepoFullName)),
    listRepositoryPullRequests: method(
      obj({
        repo: GitHubRepoFullName,
        state: opt(oneOf("open", "closed", "all")),
        limit: opt(int({ min: 1, max: 50 })),
      }),
      arr(GitHubPullRequest),
    ),
    getCommitChecks: method(
      obj({ repo: GitHubRepoFullName, sha: str({ min: 1, max: 64 }) }),
      GitHubCommitChecks,
    ),
    getFileContent: method(
      obj({
        repo: GitHubRepoFullName,
        ref: str({ min: 1, max: 200 }),
        path: str({ min: 1, max: 500 }),
      }),
      union([GitHubFileContent, nul()]),
    ),
    getPullRequest: method(
      obj({ repo: GitHubRepoFullName, pullNumber: int({ min: 1 }) }),
      GitHubPullRequest,
    ),
    getPullRequestDiff: method(
      obj({
        repo: GitHubRepoFullName,
        pullNumber: int({ min: 1 }),
        maxChars: opt(int({ min: 1000, max: 500_000 })),
      }),
      GitHubPullRequestDiff,
    ),
    listPullRequestFiles: method(
      obj({ repo: GitHubRepoFullName, pullNumber: int({ min: 1 }) }),
      arr(GitHubPullRequestFile),
    ),
    listPullRequestComments: method(
      obj({ repo: GitHubRepoFullName, pullNumber: int({ min: 1 }) }),
      arr(GitHubPullRequestComment),
    ),
    commentOnPullRequest: method(
      obj({
        repo: GitHubRepoFullName,
        pullNumber: int({ min: 1 }),
        body: str({ min: 1, max: 65536 }),
      }),
      GitHubCreatedComment,
    ),
    submitPullRequestReview: method(
      obj({
        repo: GitHubRepoFullName,
        pullNumber: int({ min: 1 }),
        event: oneOf("COMMENT", "APPROVE", "REQUEST_CHANGES"),
        body: opt(str({ max: 65536 })),
        commitId: opt(str({ max: 64 })),
        comments: opt(arr(GitHubReviewInlineComment)),
        fallbackToCommentOn422: opt(bool()),
      }),
      GitHubSubmittedReview,
    ),
    setCommitStatus: method(
      obj({
        repo: GitHubRepoFullName,
        sha: str({ min: 1, max: 64 }),
        state: GitHubCommitStatusState,
        context: str({ min: 1, max: 128 }),
        description: str({ max: 140 }),
        targetUrl: opt(str({ max: 1000 })),
      }),
      GitHubCommitStatusResult,
    ),
  },
});
