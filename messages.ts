import { githubPlugin } from "./plugin.ts";

/** English UI strings for `igouss.github`. */
export const messages = githubPlugin.messages({
  en: {
    webhooksTitle: "GitHub",
    tickEvents: "Watch typed GitHub webhook events",
    ownerOnly: "Only the machine owner can change GitHub webhook settings.",
    deliveryNotFound: (id: string) => `GitHub webhook delivery not found: ${id}`,
    cardStatus: "Checked GitHub webhook status",
    cardListDeliveries: "Listed GitHub webhook deliveries",
    cardGetDelivery: "Read GitHub webhook delivery",
  },
});
