import type { Lang } from "@batzio/core/swiss/chart-of-accounts";
import { audit } from "./audit";
import { acceptInvitation, createUser, findInvitation, findUserByEmail, getTenantBySlug, hitLimit, insertTenant, slugify, validateSlug, type TenantRow, type UserRow } from "./control";
import { systemCtx, type Ctx } from "./ctx";
import { allocateTenantDatabase, openTenantDb, type DbEnv } from "./db/connections";
import type { Db } from "./db/db";
import type { R2LikeBucket } from "./db/types";
import { AppError } from "./errors";
import { seedDemo, seedTenant } from "./seed";

export interface CreateCompanyInput {
  name: string;
  slug?: string;
  language: Lang;
  demo?: boolean;
}

const slugFor = (input: Pick<CreateCompanyInput, "name" | "slug">) => (input.slug?.trim() ? slugify(input.slug) : slugify(input.name));

/** Checks the address before a database is claimed for it. */
async function assertSlugFree(control: Db, slug: string): Promise<void> {
  const error = validateSlug(slug);
  if (error) throw new AppError("validation", error, { slug: error });
  if (await getTenantBySlug(control, slug)) throw new AppError("conflict", "This company address is already taken.", { slug: "Already taken" });
}

const DAY_MS = 86_400_000;

export interface SignUpInput {
  name: string;
  email: string;
  password: string;
  locale: string;
  invite?: string | null;
  ip?: string | null;
  company?: CreateCompanyInput | null;
}

/**
 * Creates an account together with its first company, or as the answer to an invitation.
 * Everything that can be refused is checked before the account exists, so that a taken
 * company address can simply be corrected and sent again.
 */
export async function signUp(env: DbEnv & { FILES?: unknown }, control: Db, input: SignUpInput): Promise<{ user: UserRow; tenant: TenantRow }> {
  if (!input.name.trim()) throw new AppError("validation", "Please enter your name.", { name: "Required" });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.email.trim())) throw new AppError("validation", "Enter a valid email.", { email: "Invalid" });
  await hitLimit(control, `signup:${input.ip ?? "unknown"}`, 20, DAY_MS);
  const invitation = input.invite ? await findInvitation(control, input.invite) : null;
  if (input.invite && !invitation) throw new AppError("validation", "This invitation has expired or was withdrawn. Ask for a new one.");
  if (invitation && invitation.email.toLowerCase() !== input.email.trim().toLowerCase()) {
    throw new AppError("validation", "This invitation is for {email}. Use that address to accept it.", { email: "Another address was invited" }, { email: invitation.email });
  }
  if (!invitation) {
    if (!input.company?.name.trim()) throw new AppError("validation", "Please enter your company name.", { company: "Required" });
    await assertSlugFree(control, slugFor(input.company));
  }
  if (await findUserByEmail(control, input.email)) throw new AppError("conflict", "An account with this email already exists.", { email: "Already registered" });

  const user = await createUser(control, input);
  if (invitation) return { user, tenant: (await acceptInvitation(control, input.invite!, user))! };
  try {
    return { user, tenant: await createCompany(env, control, user, input.company!) };
  } catch (error) {
    // Without a company the account is of no use yet: undo it, so the same form can be sent again.
    await control.run("DELETE FROM users WHERE id = ? AND NOT EXISTS (SELECT 1 FROM memberships WHERE user_id = ?)", user.id, user.id);
    throw error;
  }
}

/** Provisions a company: allocates an isolated D1 database, migrates and seeds it. */
export async function createCompany(
  env: DbEnv & { FILES?: unknown },
  control: Db,
  owner: UserRow,
  input: CreateCompanyInput,
): Promise<TenantRow> {
  const slug = slugFor(input);
  await assertSlugFree(control, slug);
  await hitLimit(control, `companies:${owner.id}`, 10, DAY_MS);
  const allocation = await allocateTenantDatabase(env, control, slug);
  const tenant = await insertTenant(control, {
    slug,
    name: input.name.trim(),
    locale: `${input.language}-CH`,
    ownerId: owner.id,
    allocation,
  });
  try {
    const db = await openTenantDb(env, tenant);
    const ctx: Ctx = {
      ...systemCtx({
        tenant: { id: tenant.id, slug: tenant.slug, name: tenant.name, locale: tenant.locale },
        db,
        control,
        files: env.FILES as R2LikeBucket | undefined,
      }),
      user: { id: owner.id, name: owner.name, email: owner.email },
      actor: { type: "user", id: owner.id, name: owner.name, source: "ui" },
    };
    await seedTenant(ctx, { name: tenant.name, language: input.language });
    await audit(ctx, { action: "create_company", resource: "company", summary: `Company ${tenant.name} created` });
    if (input.demo) await seedDemo(ctx);
  } catch (error) {
    // Release the tenant record; the half-initialised slot is skipped by future allocations.
    await control.run("DELETE FROM tenants WHERE id = ?", tenant.id);
    throw error;
  }
  return tenant;
}
