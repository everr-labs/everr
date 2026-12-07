import { createServerFn } from "@tanstack/react-start";
import { env } from "@/env";
import { newsletterConfig, subscribe, subscribeInput } from "@/lib/newsletter";

export const subscribeToNewsletter = createServerFn({ method: "POST" })
  .validator(subscribeInput)
  .handler(({ data }) => subscribe(data, newsletterConfig(env)));
