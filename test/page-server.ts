import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stagePlugin } from "@igouss/pi-roam-kit/testing";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WEBHOOKS_ROOT = resolve(REPO_ROOT, "node_modules", "igouss-webhooks");

/** Stages `igouss.webhooks` alongside `igouss.github` for Chromium `componentPage` tests. */
export async function server() {
  const staged = await stagePlugin({
    root: WEBHOOKS_ROOT,
    hoistRoot: REPO_ROOT,
    prefix: "pi-roam-webhooks-page-dep-",
  });
  return {
    options: {
      plugins: [staged.dir],
    },
    close: () => staged.cleanup(),
  };
}
