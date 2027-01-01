# Developer TODOs for Steven

## 1. Automated Event Rollover & Cloudflare Deploy Workflow

**Context:**
- Static assets are hosted on **Cloudflare Workers with Static Assets** (`yallternative-site`), where static asset requests are free and unlimited.
- `.github/workflows/daily-build-hook.yml` is **DORMANT** by default (`schedule:` commented out, `workflow_dispatch` only) and uses `scripts/check-events-rollover.js` so it only builds and deploys when an upcoming market date has actually passed.

### Activation Checklist (When Ready):
- [x] **Step 1: Verify Cloudflare Account & API Token** _(already configured for `deploy.yml`, `cms-publish.yml`, and `search-enrich.yml`)_
  - In the **Y'allternative Living Cloudflare account** (the account owning `yallternative-site` and `yallternative-checkout`), create an API token with **Workers Scripts: Edit** permission for the account.
  - Copy the Account ID from the Cloudflare dashboard sidebar.
- [x] **Step 2: Save Secrets in GitHub Repository** _(already configured for `deploy.yml`, `cms-publish.yml`, and `search-enrich.yml`; confirm scope covers `daily-build-hook.yml` if enabling it)_
  - In GitHub repository: **Settings** → **Secrets and variables** → **Actions**.
  - Add two repository secrets:
    - `CLOUDFLARE_API_TOKEN`: the Workers Scripts: Edit token from Step 1.
    - `CLOUDFLARE_ACCOUNT_ID`: the Y'allternative Living Cloudflare Account ID.
  - _(If either secret is absent, `.github/workflows/daily-build-hook.yml` delegates to `.github/workflows/deploy-storefront.yml`, which emits a warning and skips deployment cleanly.)_
- [ ] **Step 3: Uncomment Schedule in GitHub Actions**
  - In `.github/workflows/daily-build-hook.yml`, uncomment the `schedule:` cron block:
    ```yaml
    schedule:
      - cron: "0 9 * * *" # 09:00 UTC = 5:00 AM EDT / 4:00 AM EST daily
    ```
- [ ] **Step 4: Test Execution**
  - In GitHub Actions: go to **Event Rollover Deploy (Dormant)**.
  - Click **Run workflow** with `dry_run: true` to test the rollover detector without deploying.
  - If an event is expired and you want to run a real deploy (delegated to `.github/workflows/deploy-storefront.yml`, which runs `node scripts/deploy-site.js --build-only` + `cloudflare/wrangler-action`), run with `dry_run: false`.
