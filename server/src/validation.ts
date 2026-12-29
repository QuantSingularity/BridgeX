import { z } from "zod";

export const institutionId = z.enum([
  "chase",
  "wells_fargo",
  "bank_of_america",
  "barclays",
  "revolut",
]);

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Expected YYYY-MM-DD")
  .refine((value) => {
    const date = new Date(`${value}T00:00:00Z`);
    return (
      !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value)
    );
  }, "Not a real date");

const credential = z.string().min(1).max(200);
const limit = (fallback: number) =>
  z.coerce.number().int().min(1).max(500).default(fallback);

export const credentialsBody = z.object({
  client_id: credential,
  client_secret: credential,
});
/** https, or http on the local machine. Matched exactly, so no fragments. */
export const redirectUri = z
  .string()
  .max(2048)
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    const secure =
      url.protocol === "https:" || (url.protocol === "http:" && local);
    return secure && !url.hash && !url.username && !url.password;
  }, "Must be an https URL (http is allowed for localhost)");

export const createLinkBody = credentialsBody.extend({
  institution_id: institutionId,
  redirect_uri: z.string().max(2048).nullish(),
});
export const linkStatusBody = z.object({ state: z.guid() });
export const authorizeQuery = z.object({ state: z.guid() });
export const callbackQuery = z.object({
  state: z.guid(),
  code: z.string().min(1).max(2048).optional(),
  error: z.string().max(200).optional(),
});

export const institutionQuery = z.object({
  institution_id: institutionId.optional(),
});
export const transactionsQuery = institutionQuery.extend({
  account_id: z.string().min(1).max(200).optional(),
  start_date: isoDate.optional(),
  end_date: isoDate.optional(),
  count: limit(100),
  offset: z.coerce.number().int().min(0).default(0),
});

export const createAppBody = z.object({
  name: z.string().trim().min(1).max(100),
  /** Defaults to whether this server allows sandbox apps. */
  sandbox_mode: z.boolean().optional(),
  redirect_uris: z.array(redirectUri).max(10).default([]),
});
export const updateAppBody = z
  .object({
    is_active: z.boolean().optional(),
    redirect_uris: z.array(redirectUri).max(10).optional(),
  })
  .refine((body) => Object.keys(body).length > 0, "Nothing to update");
export const idParam = z.object({ id: z.guid() });
export const createAdminBody = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .refine((name) => name !== "root", "Reserved name"),
});
export const webhookBody = z.object({ url: z.string().max(2048) });
export const deliveriesQuery = z.object({ limit: limit(50) });
export const adminListQuery = z.object({
  limit: limit(100),
  app_id: z.guid().optional(),
});
