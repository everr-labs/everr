import {
  ExactTimeRangeSchema,
  LenientTimeRangeSearchSchema as TimeRangeSearchSchema,
} from "@everr/ui/lib/time-range";
import { z } from "zod";
import { attributesField, attributeValuesInputSchema } from "../../attribute-filter/schemas";

export type {
  AttributeFilter,
  AttributeKey,
  AttributeOp,
  AttributeSource,
} from "../../attribute-filter/schemas";
export { AttributeFilterSchema } from "../../attribute-filter/schemas";

const searchString = z.preprocess(
  (value) => (typeof value === "string" ? value : ""),
  z.string().trim(),
);

export { TimeRangeSearchSchema };

export const ErrorSortSchema = z.enum(["lastSeen", "count"]);

// Issues fetched per infinite-scroll page.
export const PAGE_SIZE = 50;

export const ErrorIssueSearchSchema = TimeRangeSearchSchema.extend({
  q: searchString,
  service: z.array(z.string()).catch([]).default([]),
  fingerprint: searchString,
  occurrence: searchString,
  sort: ErrorSortSchema.default("lastSeen").catch("lastSeen"),
  attributes: attributesField(["resource", "log", "scope"]).catch([]),
  withRecording: z.boolean().default(false).catch(false),
});
export type ErrorIssueSearch = z.infer<typeof ErrorIssueSearchSchema>;

export const SearchErrorIssuesInputSchema = z.object({
  fromTs: z.string().min(1),
  toTs: z.string().min(1),
  q: z.string().trim().default(""),
  service: z.array(z.string()).default([]),
  fingerprint: z.string().trim().default(""),
  sort: ErrorSortSchema.default("lastSeen"),
  limit: z.coerce.number().int().positive().max(500).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  attributes: attributesField(["resource", "log", "scope"]),
  withRecording: z.boolean().default(false),
});
export type SearchErrorIssuesInput = z.infer<typeof SearchErrorIssuesInputSchema>;

export const GetErrorIssueInputSchema = z.object({
  fingerprint: z.string().min(1),
  fromTs: z.string().min(1),
  toTs: z.string().min(1),
  service: z.array(z.string()).default([]),
  // Scopes the summary and the occurrences the way `service` does, so the
  // default occurrence of a recorded Error is one that plays.
  withRecording: z.boolean().default(false),
  occurrenceLimit: z.number().int().positive().max(200).default(50),
});
export type GetErrorIssueInput = z.infer<typeof GetErrorIssueInputSchema>;

// Input shape the occurrences SQL builder needs.
export type GetErrorIssuesQueryInput = GetErrorIssueInput;

export const ListErrorServicesInputSchema = z.object({
  fromTs: z.string().min(1),
  toTs: z.string().min(1),
  attributes: attributesField(["resource", "log", "scope"]),
});
export type ListErrorServicesInput = z.infer<typeof ListErrorServicesInputSchema>;

export const ErrorAttributeKeysInputSchema = z.object({
  timeRange: ExactTimeRangeSchema,
});
export type ErrorAttributeKeysInput = z.infer<typeof ErrorAttributeKeysInputSchema>;

export const ErrorAttributeValuesInputSchema = attributeValuesInputSchema([
  "resource",
  "log",
  "scope",
]);
export type ErrorAttributeValuesInput = z.infer<typeof ErrorAttributeValuesInputSchema>;

export const SymbolicateStackInputSchema = z.object({
  service: z.string(),
  /** `service.version` of the occurrence, '' when it has none. */
  version: z.string(),
  stack: z.string().min(1),
});
export type SymbolicateStackInput = z.infer<typeof SymbolicateStackInputSchema>;
