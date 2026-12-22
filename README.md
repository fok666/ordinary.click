# ordinary.click

A scale-to-zero personal image gallery hosted on AWS at
[ordinary.click](https://ordinary.click). All infrastructure is defined in
Terraform; the site and API deploy from this repo.

## Architecture

```text
                          ┌──────────────────────────┐
   browser ──HTTPS──▶     │   CloudFront (TLS, edge) │
                          └──────────┬───────────────┘
                                     │
            ┌────────────────────────┼─────────────────────────┐
            │ default                │ /images/* /thumbs/*     │ /api/*
            ▼                        ▼                         ▼
   ┌────────────────┐       ┌─────────────────┐      ┌────────────────────┐
   │ S3: site (OAC) │       │ S3: images (OAC)│      │ API Gateway HTTP   │
   │ index.html, JS │       │ originals/      │      │  ↓ AWS_PROXY       │
   └────────────────┘       │ display/ thumbs/│      │ API Lambda (py3.14)│
                            └───┬─────────▲───┘      └──────────┬─────────┘
                  S3 event on   │         │ writes              │
                  originals/*   ▼         │ derivatives         ▼
                            ┌─────────────┴───┐      ┌────────────────────┐
                            │ processor Lambda│─────▶│ DynamoDB catalog   │
                            │ (Pillow, EXIF)  │ mark │ photos+collections │
                            └─────────────────┘ ready└────────────────────┘
```

* **Scale-to-zero**: nothing runs while idle. S3 charges per byte stored,
  CloudFront per request, API Gateway + Lambda per invocation. No EC2, no
  NAT, no ALB.
* **Fast**: HTML/CSS/JS and images are served from CloudFront edges. The
  API is a single ARM64 Python Lambda behind an API Gateway HTTP API, fronted
  by CloudFront with a 60s cache, so most requests never reach Lambda.
* **Self-contained**: the repo holds Terraform (`terraform/`), the API code
  (`lambda/api/`), the static site (`site/`), and a GitHub Actions workflow
  (`.github/workflows/deploy.yml`) that uses OIDC — no long-lived AWS keys.

> **Why API Gateway and not a Lambda Function URL with CloudFront OAC?**
> The textbook AWS pattern is CloudFront OAC → Lambda Function URL
> (`AuthType=AWS_IAM`). In some AWS Organizations a guardrail blocks all
> non-IAM-principal access to Lambda Function URLs (including the
> `cloudfront.amazonaws.com` service principal used by OAC and unauthenticated
> `Principal:"*"` on `AuthType=NONE`). When that's the case, every CloudFront
> → Lambda URL request returns `403 AccessDeniedException` regardless of
> resource-policy configuration. API Gateway HTTP API invokes Lambda via the
> integration's IAM principal, which is not subject to that guardrail and
> costs ~$1/M requests (1M/month free tier).

## Layout

| Path | Purpose |
| --- | --- |
| `terraform/` | All AWS infrastructure (S3, CloudFront, ACM, Route53, Lambda, DynamoDB, Cognito, IAM, GitHub OIDC). |
| `lambda/api/` | Python 3.14 Lambda serving the catalog (tags, collections, geo) and the admin API (presigned uploads, metadata edits, Instagram archive import) from DynamoDB. |
| `lambda/processor/` | Python 3.14 Lambda (Pillow, AWS Rekognition) that resizes uploads, extracts EXIF GPS, suggests AI tags, and marks photos ready. |
| `site/` | Static front-end deployed to the site bucket. |
| `docs/` | Comprehensive setup guides, including [DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md). |
| `.github/workflows/` | OIDC-based deployment (`deploy.yml`) and unified CI (`ci.yml`). |


## Data model

One photo, many tags. Photos are stored once under a content-hash id (SHA-256
of the bytes — re-uploading the same file merges metadata instead of
duplicating it) and live in a single DynamoDB table together with collections:

* **Tags** — overlapping labels; a photo can carry any number. A photo's
  effective tags are its stored tag set **plus any `#hashtags` written in its
  description** — `#cars` in a description makes the photo show up under the
  `cars` tag, and the site renders it as a clickable link.
* **Collections** — curated, titled sets; a photo belongs to at most one.
* Tag pages (and collection / nearby views) offer additive drill-down: click
  more tags to narrow the grid (AND), click again to widen.

## Bootstrap

> For an in-depth, step-by-step walkthrough covering custom domains, Terraform remote state, Cognito setup, AI auto-tagging, and troubleshooting, see **[docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md)**.

```bash
cd terraform
terraform init
terraform apply \
  -var 'github_repository=<owner>/<repo>'
```

The first apply runs from your machine (it creates the roles GitHub Actions uses). After it:

1. Point `ordinary.click` at the AWS name servers printed in
   `route53_name_servers` (skip if you set `create_route53_zone=false`).
2. In GitHub, add two **Repository variables**:
   * `AWS_DEPLOY_ROLE_ARN` — value of the `github_deployer_role_arn` output.
   * `CLOUDFRONT_DISTRIBUTION_ID` — value of the `cloudfront_distribution_id` output.
3. For infrastructure, also add `AWS_TERRAFORM_ROLE_ARN` and `AWS_TERRAFORM_PLAN_ROLE_ARN` (the
   `github_terraform_role_arns` output), plus the repository secret `GOOGLE_CLIENT_ID` (see the deployment guide; required by the workflow).
4. Push to `main`. `deploy.yml` syncs `site/` to S3 and invalidates CloudFront; `terraform.yml` plans
   changes to `terraform/` and `lambda/` on pull requests and applies them on merge.

## Adding photos

Ways to add photos:

### From the website (recommended)

1. Open `/admin/` (linked as **Admin Portal** in the menu and footer), click
   **Sign in**, and authenticate via the Cognito hosted UI. Sign-up is disabled
   — accounts are created by an administrator (you). Create the first user
   once, after `terraform apply`:

   ```bash
   POOL_ID=$(terraform -chdir=terraform output -raw cognito_user_pool_id)
   aws cognito-idp admin-create-user \
     --user-pool-id "$POOL_ID" \
     --username you@example.com \
     --user-attributes Name=email,Value=you@example.com Name=email_verified,Value=true
   ```

   Cognito emails a temporary password; you'll be asked to change it on first
   login.

2. In the **Upload Photos** section of `/admin/`, optionally set shared tags, a
   collection, a description (`#hashtags` in it become searchable tags), and a
   location, then drop image files onto the dropzone or pick them from disk.
   The browser hashes each file (SHA-256) and sends it directly to S3 via a
   presigned POST; the processor Lambda then produces a max-2048px display
   image and a max-400px thumbnail. The original is kept untouched.

3. In the `/admin/` photo grid, select photos to paint tags on/off, assign a
   collection, or set a shared location from the sticky tag bar; edit metadata
   per photo (including AI tag suggestions and on-demand **Tag with AI**); or
   delete a photo (original + display + thumb + catalog item together).

### From an Instagram export

1. In Instagram, request your account data download in **HTML** format and
   download every zip of the export (a large export comes split in parts).
2. Open `/admin/`, find **Instagram archives** and click **+ New Archive**.
   Open it and use **Add zips…** to pick all parts of one export (you can add
   more exports to the same archive later). Each zip goes straight to S3
   (`archives/`, private) and the archive is indexed automatically after the
   batch; use **Re-index** after adding a missing part.
3. Browse the posts, filter by state (new, imported, skipped, removed,
   unavailable) or search captions and `#hashtags`. Select posts, optionally
   set tags, a collection and a location (otherwise the post's own location
   is used), then **Import selected**. The caption becomes the description, so
   its hashtags become tags. **Skip** marks posts you do not want (they show
   as skipped and drop out of the *new* filter); **Unskip** returns them to new.
4. Importing the same post again, even from a newer export, returns
   "already imported": posts are deduplicated by Instagram media id, and
   anything you edited in the gallery is never overwritten. A post whose photo
   you deleted in the gallery shows as *removed*; tick **Re-import removed** to
   bring it back, or **Skip** it to clear it from *removed*.
5. Deleting an archive (type its name to confirm) removes only its zips and
   index. Imported photos and the skip/import decisions are kept.

Only the post HTML and post media inside the zips are ever opened (the zip's
file list is read to find them); messages,
likes, saved items, stories, reels and profile files are ignored. Photos added
by the old local `ig-upload.js` hack can be linked to their Instagram media ids
before importing by running `scripts/link-ig-media.py` (unambiguous filename
matches only), preventing duplicate imports.

There is no supported CLI upload path: photos are keyed by content hash and
their metadata lives in DynamoDB, so objects dropped straight into the bucket
would never appear in the catalog.

S3 layout (`<id>` = SHA-256 of the original bytes):

| Prefix | Contents | Public path |
| --- | --- | --- |
| `originals/<id>.<ext>` | uploaded original (kept) | _private_ |
| `display/<id>.<ext>` | display image (≤ 2048 px long edge) | `/images/<id>.<ext>` |
| `thumbs/<id>.<ext>` | thumbnail (≤ 400 px long edge) | `/thumbs/<id>.<ext>` |
| `archives/<archiveId>/…` | uploaded Instagram export zips and their post index | _private_ |

The API caches public reads (catalog, tag and collection listings, geo) for
60 seconds at the edge.

## Click for full-size view

The gallery view opens a lightbox when you click a thumbnail. Use the on-
screen arrows or `←`/`→` to step through images, and `Esc` (or click the
backdrop) to close.

## Cost notes

* CloudFront `PriceClass_100` keeps egress costs low (NA + EU edges only).
* The API Lambda is ARM64 with 1024 MB: the Instagram archive index parses
  tens of MB of HTML in pure Python within a 20 s deadline, and CPU scales with
  memory. It scales to zero, so idle cost is unchanged.
* S3 lifecycle rule expires non-current site object versions after 30 days.
* Logs are retained for 14 days by default (override `lambda_log_retention_days`).
