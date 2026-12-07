import { createServerFn } from "@tanstack/react-start";
import { readNewsletterConfig, subscribe, subscribeInput } from "@/lib/newsletter";

export const subscribeToNewsletter = createServerFn({ method: "POST" })
  .validator(subscribeInput)
  .handler(({ data }) => subscribe(data, readNewsletterConfig()));
