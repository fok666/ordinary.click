# Project Guidelines — ordinary.click

Serverless personal photo gallery on AWS. Scale-to-zero: CloudFront → S3 + API Gateway + Lambda + Cognito + DynamoDB. See [README.md](README.md) for architecture diagram and full docs.

## Tech Stack

- **Infrastructure**: Terraform >= 1.10.0, AWS provider ~> 6.0
- **Backend**: Python 3.14 on Lambda (ARM64), Pillow 13.0.0 for image processing
- **Frontend**: Vanilla ES6+ JavaScript, Leaflet 1.9.4 (CDN), no bundler
- **Auth**: Cognito with PKCE authorization code flow, JWTs validated at API Gateway
- **Google Photos** (admin only, when Terraform `google_client_id` is set): Google Identity Services script
  (token client) and the Photos Picker API, for "From Google Photos" in the upload box and the Replace dialog
- **CI/CD**: GitHub Actions with OIDC federation (no long-lived AWS keys)

## Project Structure

| Directory | Purpose |
|-----------|---------|
| `terraform/` | All AWS infrastructure as code |
| `lambda/api/` | Gallery API Lambda — tags, collections, photos, presigned uploads (DynamoDB-backed) |
| `lambda/processor/` | Image processor Lambda — resize, thumbnails, GPS extraction (S3-triggered) |
| `site/` | Static SPA (HTML/CSS/JS), deployed to S3 via `aws s3 sync` |
| `scripts/` | Local helper scripts (e.g., STS assume-role) |
| `tests/` | Unit and integration test suites (API, Processor, Frontend SPA) |
| `terraform/build/` | Generated build artifacts for Lambda (gitignored) |

## Build & Deploy

Infrastructure and Lambda code deploy through `.github/workflows/terraform.yml`: `terraform plan` on pull
requests touching `terraform/`, `lambda/` or `scripts/build-processor.sh`, and `terraform apply` on merge to `main`.
State is in S3 (`ordinary-click-tfstate`, see `terraform/versions.tf`). Repository variables: `AWS_TERRAFORM_ROLE_ARN`,
`AWS_TERRAFORM_PLAN_ROLE_ARN` (output `github_terraform_role_arns`); repository secret `GOOGLE_CLIENT_ID` (`TF_VAR_google_client_id`).

```bash
# Local plan (read-only; let CI apply)
source scripts/aws-credentials.sh
cd terraform && terraform init && TF_VAR_google_client_id=<id> terraform plan

# Lambda processor bundle (run by Terraform local-exec and by the workflow)
scripts/build-processor.sh 3.14 manylinux_2_28_aarch64

# Local development (zero AWS dependencies)
python3 scripts/dev-server.py 8000

# Site deployment (done by GitHub Actions)
aws s3 sync site/ s3://<site-bucket>/ --delete
aws cloudfront create-invalidation --distribution-id <id> --paths "/*"
```

## Testing

Run all tests via the unified runner:
```bash
./test.sh
```
Or run individually:
- `python3 tests/test_api_handler.py`: API Lambda router authorization & hashtag parsing
- `python3 tests/test_processor.py`: Processor Lambda image resizing, GPS extraction & DynamoDB updates
- `node --test tests/test_site.js`: Client-side feature flags, plugin engine & helper parity tests
- `python3 tests/test_ig_archive.py`: Instagram archive parser, index, import & privacy read-log
- `python3 tests/test_link_ig_media.py`: link old local-hack photos to Instagram media ids (D15)
- `python3 tests/test_api_ig_routes.py`: Instagram archive route validation & auth
- `node --test tests/test_admin_ig_archive.js`: Admin Instagram archive helpers

## Code Conventions

### General

Work in small testable steps. Test after each step. Do not move on until the step is tested and working. Use short lived git branches to isolate changes. Commit frequently, push often. Prefer small incremental pull requests. The goal is to maintain a codebase with minimal regressions and high velocity.

### Python (Lambdas)

- Single `handler(event, context)` entry point per `handler.py`
- Module-level logger: `LOG = logging.getLogger()`
- Validate inputs with regex patterns (`_NAME_RE`, `_HASH_RE`, `_COLLECTION_ID_RE`) — never trust API Gateway alone
- Use `decimal.Decimal` for DynamoDB float values
- Config via environment variables (`IMAGE_BUCKET`, `CATALOG_TABLE`, etc.) — no `.env` files
- Graceful degradation: log errors, return useful responses, don't crash on optional metadata

### JavaScript (Frontend)

- No build step, no transpilation, no framework
- Hash-based routing (`#/`, `#/stream`, `#/index`, `#/t/<tag>`, `#/collection/<id>`, `#/favorites`, `#/search`, `#/map`, `#/near/<lat>,<lng>,<km>`, `#/when/<YYYY-MM-DD>,<day|week|month>`). Legacy aliases: `#/tags`, `#/categories` and `#/collections` open the Index at their section (`#/cloud` opens Tags with a retirement note); `#/recent` and `#/latest` open the Stream filtered to the past week's uploads; `#/c/<tag>` is `#/t/<tag>`
- Pages other than Home share Home's look: build heads with `pageHead()` (mono kicker, serif title, italic sub), no emoji in UI text, hairlines instead of boxes. A global CSS rule on a class Home also uses (`.chip`, `.empty`, `.loading`, `.count`) must be scoped with `:where(:not(#route *))` so Home does not change
- Always escape user content with the `esc()` helper to prevent XSS
- Use `fetchJSON()` / `fetchAuthed()` wrappers for API calls
- Auth tokens in `localStorage`; PKCE implemented manually per RFC 7636

### Terraform

- Project name is `ordinary-click` in locals, referenced everywhere
- Use `data.aws_iam_policy_document` for IAM policies (not inline JSON)
- Multi-region via provider aliasing (`aws.us_east_1` for CloudFront/ACM)
- Conditional resources with `count`
- Common tags applied via `local.common_tags`

## Data Layout

DynamoDB (single table): `pk="PHOTO" sk=<id>` and `pk="COLLECTION" sk=<id>`,
where a photo `<id>` is the SHA-256 of its bytes. A photo's effective tags =
stored tag set (attribute still named `categories` — legacy, no migration) +
`#hashtags` parsed from its description.

PHOTO items may carry `takenAt` (`YYYY-MM-DDTHH:MM`, no zone): from the original's EXIF
(`DateTimeOriginal`, else `DateTimeDigitized`, else `DateTime`; processor, `if_not_exists`) or
from an Instagram import. Existing photos are backfilled with `scripts/backfill-taken-at.py`
(EXIF, then the Instagram archive indexes matched by filename, then dates in the filename).

Instagram archive import (`lambda/api/ig_archive.py`, stdlib only, shared with the dev server):

- `pk="IGARCHIVE" sk=<archiveId>`: `name`, `createdAt`, optional `indexedAt`, `postCount`, `unresolved`
- `pk="IGZIP" sk="<archiveId>#<zipId>"`: `name`, `size`, `createdAt` (one item per uploaded zip)
- `pk="IGMEDIA" sk=<igMediaId>`: curation ledger, `state` (`skipped`|`imported`), `photoId`, `archiveId`, `updatedAt`.
  No item means "new"; "removed" is derived (imported, photo since deleted). Kept when an archive is deleted.
  Photos from the old local hack are linked by `scripts/link-ig-media.py` (filename match, unambiguous only): the
  PHOTO gets `igMediaId` and an `imported` ledger row is written. `source` and `filename` stay as they were.
- PHOTO items created by import also carry `igMediaId`, `takenAt` (`YYYY-MM-DDTHH:MM`, no zone; the export's
  US Pacific time converted to `PHOTO_TZ`, Terraform `photo_timezone`, default `Europe/Berlin`),
  `source="instagram"`, `filename="ig-<mediaId>.<ext>"`. Written with `if_not_exists`; only tags merge (`ADD`).
  Dedup across exports is by Instagram media id, not SHA-256.

S3 (images bucket):

```text
originals/<id>.<ext>    # User uploads (kept forever)
display/<id>.<ext>      # Display size (≤ 2048px), served as /images/<id>.<ext>
thumbs/<id>.<ext>       # Thumbnails (≤ 400px)
archives/<archiveId>/<zipId>.zip   # Uploaded Instagram export zips (private, API-only)
archives/<archiveId>/index.json    # Post index built server-side from the zips
```

## API Endpoints

- `GET /api/config` — public; returns `googleClientId` only when `google_client_id` is configured
- `GET /api/catalog`, `/api/tags`, `/api/tags/<name>`, `/api/collections`, `/api/collections/<id>`, `/api/geo` — public, 60s CloudFront cache (`categories` accepted as path alias for `tags`)
- `POST/PUT/DELETE /api/admin/*` (uploads, photos, collections, tags) — Cognito JWT required
- `POST /api/admin/photos/<id>/labels` — on-demand Rekognition labels for the tag editor's "Tag with AI"; the API
  invokes the processor Lambda synchronously (`{"detectLabels": "thumbs/<id>.<ext>"}`) and returns `{labels}`, storing nothing
- `POST /api/admin/photos/<id>/replace` — body `{newId}`; moves tags, description, collection, cover, date, place and Instagram link onto a ready new photo (gap-fill), then deletes `<id>`; 409 `retry:true` until the new photo is ready.
- Instagram archives (admin, JWT, `Cache-Control: no-store`): `POST/GET /api/admin/archives`,
  `POST /api/admin/archives/<id>/zips` (7-day presigned POST), `POST .../zips/<zipId>/complete`,
  `POST .../index`, `GET /api/admin/archives/<id>?status=&q=&offset=&limit=`, `GET .../media/<mediaId>` (base64 preview ≤ 4 MiB),
  `POST .../import` (1–10 ids), `POST .../state` (`skipped`|`new`), `DELETE /api/admin/archives/<id>` (body `{confirm: <name>}`).
  Only allowlisted zip entries are read (`posts_N.html`, `archived_posts.html`, `posts.html`, `media/posts|archived_posts/*`); never DMs, likes, stories, reels.
  Spec: [docs/specs/admin-ig-import.md](docs/specs/admin-ig-import.md)
- `POST /api/admin/tags/bulk` — body `{op:"delete", names}` or `{op:"merge", names, into}` (1–500 names), one scan, 20 s write budget, returns `{op, changed, names[, into], done}` (`done` false = budget spent, resend the same body to continue); JWT required.
- Tag names, photo ids and collection ids are regex-validated server-side

## Security Notes

- No secrets in code — OIDC for CI, IAM roles for Lambdas
- S3 buckets use OAC (no public access), encryption at rest
- Cognito self-signup is disabled; admin-created users only
- CloudFront enforces security headers (X-Content-Type-Options, X-Frame-Options, etc.)
- The Google Identity Services script runs on the admin page with access to its origin (trade-off accepted for a
  single-owner site); the Google access token is kept in memory only and sent to Google hosts only
