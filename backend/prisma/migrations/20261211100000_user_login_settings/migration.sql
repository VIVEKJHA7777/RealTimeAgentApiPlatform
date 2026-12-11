-- Task 9.2a (Phase 9, user login): storage only, additions only. Existing rows: every data source becomes
-- role = public (what it always was); no API gets a login row, so /v1 behaves exactly as before.

-- CreateEnum
CREATE TYPE "data_source_role" AS ENUM ('public', 'member_profile', 'member_offers');

-- CreateEnum
CREATE TYPE "user_claim" AS ENUM ('email', 'sub', 'preferred_username');

-- AlterTable
ALTER TABLE "data_sources" ADD COLUMN     "product_column" TEXT,
ADD COLUMN     "role" "data_source_role" NOT NULL DEFAULT 'public';

-- CreateTable
CREATE TABLE "api_user_login" (
    "api_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "discovery_url" TEXT,
    "issuer" TEXT,
    "jwks_url" TEXT,
    "audience" TEXT,
    "required_scope" TEXT,
    "allowed_clients" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "user_claim" "user_claim" NOT NULL DEFAULT 'email',
    "member_profile_source_id" TEXT,
    "member_offers_source_id" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "api_user_login_pkey" PRIMARY KEY ("api_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "api_user_login_api_id_organization_id_key" ON "api_user_login"("api_id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "apis_id_organization_id_key" ON "apis"("id", "organization_id");

-- AddForeignKey
ALTER TABLE "api_user_login" ADD CONSTRAINT "api_user_login_api_id_organization_id_fkey" FOREIGN KEY ("api_id", "organization_id") REFERENCES "apis"("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_user_login" ADD CONSTRAINT "api_user_login_member_profile_source_id_organization_id_fkey" FOREIGN KEY ("member_profile_source_id", "organization_id") REFERENCES "data_sources"("id", "organization_id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "api_user_login" ADD CONSTRAINT "api_user_login_member_offers_source_id_organization_id_fkey" FOREIGN KEY ("member_offers_source_id", "organization_id") REFERENCES "data_sources"("id", "organization_id") ON DELETE NO ACTION ON UPDATE CASCADE;


-- Hand-written rules (Prisma can't express CHECKs):
-- member_offers rows are keyed by user + product: only that role has (and must have) a product column,
-- a real one, different from the user column.
ALTER TABLE "data_sources"
  ADD CONSTRAINT "data_sources_product_column" CHECK (
    ("role" = 'member_offers') = ("product_column" IS NOT NULL)
    AND ("product_column" IS NULL OR (char_length("product_column") BETWEEN 1 AND 200 AND "product_column" <> "id_column")));

-- Login settings: switched on only when the token can actually be checked (an issuer and its keys);
-- sane sizes; the two member sources are different files; the version only grows from 0.
ALTER TABLE "api_user_login"
  ADD CONSTRAINT "api_user_login_enabled_complete" CHECK (NOT "enabled" OR ("issuer" IS NOT NULL AND "jwks_url" IS NOT NULL)),
  ADD CONSTRAINT "api_user_login_sizes" CHECK (
    COALESCE(char_length("discovery_url"), 0) <= 2000 AND COALESCE(char_length("jwks_url"), 0) <= 2000
    AND COALESCE(char_length("issuer"), 0) <= 500 AND COALESCE(char_length("audience"), 0) <= 200
    AND COALESCE(char_length("required_scope"), 0) <= 200
    AND COALESCE(cardinality("allowed_clients"), 0) <= 20),
  ADD CONSTRAINT "api_user_login_two_sources" CHECK (
    "member_profile_source_id" IS NULL OR "member_offers_source_id" IS NULL OR "member_profile_source_id" <> "member_offers_source_id"),
  ADD CONSTRAINT "api_user_login_version" CHECK ("version" >= 0);

-- "A member file in use can't be deleted" is checked at COMMIT, not per step: deleting a whole brand removes
-- its data sources and its APIs (→ login settings) in separate cascade steps, and an immediate check could fire
-- between them (found by the 9.2a test; it depends on internal trigger order). Deferred = checked after all of them.
ALTER TABLE "api_user_login" ALTER CONSTRAINT "api_user_login_member_profile_source_id_organization_id_fkey" DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE "api_user_login" ALTER CONSTRAINT "api_user_login_member_offers_source_id_organization_id_fkey" DEFERRABLE INITIALLY DEFERRED;
