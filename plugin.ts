import { plugin } from "@earendil-works/pi-roam/v1";

/** Single source of truth for all `igouss.github` plugin names and IDs. */
export const githubPlugin = plugin("igouss.github");

/** Webhook source slug mounted by `igouss.webhooks` at `/x/igouss.webhooks/ingest/github`. */
export const GITHUB_SOURCE_SLUG = "github";
