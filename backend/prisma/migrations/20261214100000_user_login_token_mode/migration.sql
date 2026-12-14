-- Which tokens /v1 needs when user login is ON (2026-12-14). "either" = exactly as before (a person's token OR a
-- service token), so every existing API is unchanged. "both" = a person's token AND this API's service token
-- (X-Api-Key) in the same call. "user_only" = only a person's token.
CREATE TYPE "token_mode" AS ENUM ('either', 'both', 'user_only');
ALTER TABLE "api_user_login" ADD COLUMN "token_mode" "token_mode" NOT NULL DEFAULT 'either';
