# Developer TODOs for Steven

## 1. Automated Event Rollover & Cloudflare Deploy Workflow

**Context:**
- Static assets are hosted on **Cloudflare Workers with Static Assets** (`yallternative-site`), where static asset requests are free and unlimited.
- `.github/workflows/daily-build-hook.yml` (**Event Rollover Deploy**) runs daily at `09:00 UTC` (5:00 AM EDT / 4:00 AM EST) via `schedule:` (plus manual `workflow_dispatch`) and calls `node scripts/check-events-rollover.js --require-content`.
- Automated daily rollovers are controlled directly in `/admin` via **Site Settings** → **Switches & branding** → **Site · Auto-archive past market dates daily** (`site.enableAutoEventRollover` in `assets/data/content.json`, off by default). When turned on and an upcoming market date has passed, the workflow dispatches `.github/workflows/deploy.yml` in the `main-publish` environment.

### Status & Operations Checklist:
- [x] **Step 1: Verify Cloudflare Account & API Token** _(already configured in the `main-publish` environment consumed by `.github/workflows/deploy.yml`)_
  - In the **Y'allternative Living Cloudflare account** (the account owning `yallternative-site` and `yallternative-checkout`), create an API token with **Workers Scripts: Edit** permission for the account.
  - Copy the Account ID from the Cloudflare dashboard sidebar.
- [x] **Step 2: Save Secrets in GitHub Environment (`main-publish`)** _(already configured for `.github/workflows/deploy.yml`, which `daily-build-hook.yml` dispatches)_
  - In GitHub repository: **Settings** → **Environments** → **`main-publish`** → **Environment secrets**.
  - Verify `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are set.
  - _(When rollover is needed, `.github/workflows/daily-build-hook.yml` dispatches `.github/workflows/deploy.yml` via `gh workflow run deploy.yml`; `deploy.yml` runs in the `main-publish` environment and skips deployment cleanly if either secret is absent.)_
- [x] **Step 3: Daily Schedule Enabled & Gated by CMS Switch**
  - `.github/workflows/daily-build-hook.yml` runs daily at `0 9 * * *` (`09:00 UTC`) and skips deployment automatically unless Savanna turns on **Site · Auto-archive past market dates daily** (`site.enableAutoEventRollover: true`) in `/admin` and an upcoming event date has expired.
- [x] **Step 4: Optional Owner Activation & Manual Test** _(dry-run verified green on 2027-01-02 via GitHub Actions run `53283495183`)_
  - Savanna can enable or disable daily rollovers anytime in `/admin` → **Site Settings** → **Switches & branding** → **Site · Auto-archive past market dates daily**.
  - To test manually in GitHub Actions: go to **Event Rollover Deploy** and click **Run workflow** with `dry_run: true` (or `force_build: true` to force a rebuild via `.github/workflows/deploy.yml` regardless of the CMS switch).
