import { githubPlugin } from "./plugin.ts";

/** English UI strings for `igouss.github`. */
export const messages = githubPlugin.messages({
  en: {
    webhooksTitle: "GitHub",
    tickEvents: "Watch typed GitHub webhook events",
    tickGitHubRead: "Read GitHub pull requests, diffs, and comments",
    tickGitHubWrite: "Comment on and review GitHub pull requests",
    ownerOnly: "Only the machine owner can change GitHub webhook settings.",
    deliveryNotFound: (id: string) => `GitHub webhook delivery not found: ${id}`,
    cardStatus: "Checked GitHub webhook status",
    cardListDeliveries: "Listed GitHub webhook deliveries",
    cardGetDelivery: "Read GitHub webhook delivery",
    cardGetPr: "Read GitHub pull request",
    cardListPrFiles: "Listed GitHub pull request changed files",
    cardListPrComments: "Listed GitHub pull request comments",
    cardCommentPr: "Commented on GitHub pull request",
    cardSubmitPrReview: "Submitted GitHub pull request review",
  },
});
