-- Task 9.3 (Phase 9): the call log names a signed-in user's calls. Additions only, plus ONE rule widened
-- (token_kind may now also be 'user'; every value allowed before is still allowed).
-- AlterTable
ALTER TABLE "api_call_logs" ADD COLUMN     "user_check" JSONB,
ADD COLUMN     "user_ref" TEXT;


-- Hand-written rules:
ALTER TABLE "api_call_logs" DROP CONSTRAINT "api_call_logs_token_kind";
ALTER TABLE "api_call_logs"
  ADD CONSTRAINT "api_call_logs_token_kind" CHECK ("token_kind" IS NULL OR "token_kind" IN ('this_api', 'other_api', 'unknown', 'not_checked', 'none', 'user')),
  -- only a user call names a user / has a user check; a user value is at most 320 characters (an email's limit)
  ADD CONSTRAINT "api_call_logs_user" CHECK (
    ("user_ref" IS NULL OR (COALESCE("token_kind" = 'user', false) AND char_length("user_ref") BETWEEN 1 AND 320))
    AND ("user_check" IS NULL OR (COALESCE("token_kind" = 'user', false) AND pg_column_size("user_check") <= 4096)));
