# FALCON CASE — test backend setup

## Vercel Environment Variables
Set these for the Vercel project (Production and Preview):
- APP_ORIGIN = https://falcon-case.vercel.app
- SESSION_SECRET = a long random secret (at least 32 random bytes)
- SUPABASE_URL = your Supabase project URL
- SUPABASE_SERVICE_ROLE_KEY = Supabase service_role secret. Server-side only; never put it in HTML or GitHub.

## Database
1. Create a Supabase project.
2. Open SQL Editor and run supabase/schema.sql.
3. Add the environment variables above in Vercel.
4. Redeploy the Vercel project.

## Steam
Steam OpenID sign-in is implemented in /api/auth/steam and /api/auth/steam/callback. It verifies the response with Steam and stores the SteamID in profiles. Steam does not provide a user's email address through OpenID; email verification must be an optional separate step if needed.

## Current limits
- Upgrade now has a server-side test flow: it can use an inventory item, balance only, or both. Each attempt is recorded transactionally; failed attempts consume the selected stake.
- Case opening, deposits and Steam withdrawals are not live yet.
- No real funds or Steam skins are transferred.
- Wallet changes and item awards must be implemented as server-side transactional functions before enabling paid features.
- Do not expose service-role credentials to the browser.
