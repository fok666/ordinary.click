# Complete Beginner Deployment & Setup Guide — ordinary.click

This guide walks you through deploying **ordinary.click** from scratch to AWS. Every step is explained in plain language, from purchasing a domain to deploying automated serverless infrastructure, enabling AI auto-tagging, and configuring zero-secret GitHub Actions CI/CD.

---

## Architecture at a Glance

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
                                  │ (Pillow, AI)    │ mark │ photos+collections │
                                  └────────┬────────┘ ready└────────────────────┘
                                           │ optional
                                           ▼
                                  ┌─────────────────┐
                                  │ AWS Rekognition │ (auto-labels)
                                  └─────────────────┘
```

- **Scale-to-zero**: When no one visits or uploads, AWS charges $0.00 for computing.
- **No long-lived AWS keys**: GitHub Actions authenticates with AWS via OpenID Connect (OIDC).
- **Private buckets**: S3 buckets are completely private; only CloudFront accesses them via Origin Access Control (OAC).

---

## 1. Prerequisites & Tooling

Install the following tools on your local machine:

1. **AWS CLI v2**:
   ```bash
   aws --version
   aws configure   # enter your AWS Access Key, Secret, and default region (e.g. eu-west-1)
   ```
2. **Terraform** (>= 1.6.0):
   ```bash
   terraform -version
   ```
3. **Python 3.12+** & **pip**:
   ```bash
   python3 --version
   ```
4. **Node.js 20+** (for running local frontend tests):
   ```bash
   node --version
   ```
5. **A Domain Name**:
   - You can buy one directly via **AWS Route 53 Domains**, or use an external registrar (**Cloudflare**, **Namecheap**, **Porkbun**, etc.).

---

## 2. Step-by-Step Deployment Walkthrough

### Step 1: DNS & Domain Setup

Decide where your DNS hosted zone lives:

- **Option A: Route 53 Managed (Easiest)**
  If you bought your domain on Route 53 or delegated nameservers to Route 53:
  Set `create_route53_zone = true` in `terraform.tfvars`. Terraform will create the public hosted zone and automatically configure DNS validation records for your SSL/TLS certificates.

- **Option B: External DNS (Cloudflare, Namecheap, etc.)**
  Set `create_route53_zone = false`. Terraform will output the ACM certificate DNS validation records (`acm_certificate_validation_records`). Copy the `CNAME` name and value into your external DNS dashboard to prove domain ownership.

---

### Step 2: Terraform State Backend (required before `terraform init`)

For personal development, Terraform saves state locally in `terraform.tfstate`. To store state safely in the cloud with concurrent run locking:

1. Run the bootstrap script:
   ```bash
   AWS_REGION=eu-west-1 scripts/bootstrap-tf-backend.sh
   ```
   Or use the included Terraform module:
   ```bash
   cd terraform/backend_bootstrap
   terraform init && terraform apply
   ```

2. The backend is set in `terraform/versions.tf` (bucket `ordinary-click-tfstate`, region `eu-west-1`, S3-native
   locking; the bootstrap's DynamoDB lock table is no longer used). Edit it there if you customized the names.

---

### Step 3: Configure & Deploy Infrastructure

1. Navigate to the `terraform/` directory:
   ```bash
   cd terraform
   ```

2. Create a `terraform.tfvars` file:
   ```hcl
   domain_name               = "yourdomain.com"
   subject_alternative_names = ["www.yourdomain.com"]
   github_repository         = "yourusername/ordinary.click"
   aws_region                = "eu-west-1"

   # DNS configuration
   create_route53_zone       = true   # true if Route 53 manages the zone

   # Optional AI auto-tagging (AWS Rekognition)
   rekognition_enabled        = true
   rekognition_min_confidence = 80.0
   rekognition_max_labels     = 5
   rekognition_auto_merge     = false  # true to auto-add AI tags, false for admin approval
   ```

3. Initialize Terraform (moving an existing local `terraform.tfstate` to S3 if you have one):
   ```bash
   terraform init -migrate-state
   ```
   Once `terraform state list` works against S3, delete the local `terraform.tfstate` and `terraform.tfstate.backup`:
   S3 holds the only copy in use, and the local files are a full plaintext copy of the state.

4. Review and apply the infrastructure plan:
   ```bash
   terraform plan -out=tfplan
   terraform apply tfplan
   ```

> **Note on initial apply duration**: CloudFront distributions and ACM certificates take about 3 to 5 minutes to provision and deploy to all edge locations globally.

---

### Step 4: Create Your Admin Account (Cognito)

Public registration is disabled by design. To create your administrator account:

1. Note the `cognito_user_pool_id` printed in Terraform outputs:
   ```bash
   terraform output cognito_user_pool_id
   ```

2. Create your admin user with the AWS CLI:
   ```bash
   aws cognito-idp admin-create-user \
     --user-pool-id "<COGNITO_USER_POOL_ID>" \
     --username "your-email@example.com" \
     --user-attributes Name=email,Value="your-email@example.com" Name=email_verified,Value=true \
     --message-action SUPPRESS
   ```

3. Set a permanent password:
   ```bash
   aws cognito-idp admin-set-user-password \
     --user-pool-id "<COGNITO_USER_POOL_ID>" \
     --username "your-email@example.com" \
     --password "YourSecurePassword123!" \
     --permanent
   ```

4. Open `https://yourdomain.com/admin/` in a browser, click **Sign in**, and enter your credentials. You now have full admin privileges (uploading, batch tag/location/collection editing, Instagram archive import, and AI tag approvals).

---

### Step 5: Configure GitHub Actions CI/CD (OIDC)

ordinary.click uses GitHub Actions OIDC federation, meaning **no AWS Secret Keys are ever stored in GitHub**.

In your GitHub repository settings (**Settings > Secrets and variables > Actions > Variables** tab), add:

| Variable Name | Description | Source |
|---|---|---|
| `AWS_DEPLOY_ROLE_ARN` | IAM role assumed by GitHub Actions | Terraform output `github_deployer_role_arn` |
| `CLOUDFRONT_DISTRIBUTION_ID` | CloudFront Distribution ID for edge cache invalidations | Terraform output `cloudfront_distribution_id` |
| `AWS_TERRAFORM_ROLE_ARN` | Admin role for `terraform apply` from `main` | Terraform output `github_terraform_role_arns["terraform"]` |
| `AWS_TERRAFORM_PLAN_ROLE_ARN` | Read-only role for `terraform plan` on pull requests | Terraform output `github_terraform_role_arns["terraform-plan"]` |
| `GOOGLE_CLIENT_ID` *(secret, not variable)* | Google Photos OAuth client id, passed as `TF_VAR_google_client_id` (required by the workflow) | Section 4 below |

Once set:
- Any Pull Request automatically runs the **CI Suite** (`ci.yml`: `./test.sh`, Python tests, and `terraform fmt/validate`).
- Merging to `main` automatically runs `deploy.yml` to sync `site/` to S3 and invalidate the CloudFront cache.
- Pull Requests touching `terraform/`, `lambda/` or `scripts/build-processor.sh` run `terraform plan` (`terraform.yml`); merging them to `main` runs `terraform apply`. Lambda code ships this way.
- Only the first apply runs from your machine, because it creates the roles above.

---

## 3. AI Auto-Tagging with AWS Rekognition

### How It Works
When you upload a photo:
1. The **Processor Lambda** generates high-quality display and thumbnail images using Pillow.
2. If `rekognition_enabled = true`, it calls `rekognition:DetectLabels` on the display image bytes.
3. Labels exceeding `rekognition_min_confidence` (e.g. 80%) are normalized into valid tags (e.g. "Mountain Peak" → `mountain-peak`).
4. Labels are stored in DynamoDB under the `ai_tags` attribute.

### Approving AI Suggestions
In the photo editing modal (`✏️`):
- AI suggestions appear in the **✨ AI Suggestions (Rekognition)** section.
- Click any tag to add it to your photo's tags.
- Click **+ Add all** to accept all suggestions, or **Dismiss** to discard them.
- If you prefer fully automatic tagging without manual approval, set `rekognition_auto_merge = true` in `terraform.tfvars`.

### Tagging any photo with AI on demand
In the same modal, **Tag with AI** runs label detection now, even for photos uploaded
before tagging was enabled and even when `rekognition_enabled = false`. New labels are merged into the
tag chips (case-insensitive, up to 25 tags) and matching suggestions disappear; nothing is stored until
you click **Save**. The API Lambda synchronously invokes the processor (`POST /api/admin/photos/<id>/labels`),
which reads the stored thumbnail and converts WebP/GIF to JPEG first. Each click costs one Rekognition image.

### Backfilling capture dates (one-off)
The processor stores each new photo's EXIF capture time as `takenAt`. For photos uploaded before that change, run a dry run, check the report, then apply it locally with AWS credentials:

```bash
source scripts/aws-credentials.sh
python3 scripts/backfill-taken-at.py --table <catalog-table> --bucket <images-bucket> --report taken.csv  # dry run
python3 scripts/backfill-taken-at.py --table <catalog-table> --bucket <images-bucket> --apply            # write
```

Each photo takes the first date found:

1. **EXIF** of the original (camera photos).
2. **Instagram archives** uploaded in `/admin/`: a photo whose filename is a post's media id or media file name (as the old local importer saved them) gets that post's date. This is the posting date shown in the export, not the capture time; Instagram strips EXIF. The export shows those dates in US Pacific time, so they are converted to the local time zone of the machine running the script (`--ig-tz ''` keeps them as written). `--no-instagram` skips this source.
3. **Filename**: camera names such as `IMG_20260711_095532.jpg`, or a 13-digit epoch-milliseconds name (converted in the local time zone of the machine running the script).

Photos that already have `takenAt` are skipped, and existing values are never overwritten, with one exception: a photo imported from Instagram before the importer converted dates (`PHOTO_TZ`) still holds the export's Pacific value, and is converted once (`igfix` in the summary). Only a value still equal to the export's is touched.

`--geo` also fills `latitude`/`longitude` on photos that have neither: from the original's EXIF GPS, else the matched Instagram post's location. Existing coordinates are never overwritten, but the script cannot tell a photo that never had a location from one whose location was cleared in `/admin/`: check the `geo_instagram`/`geo_exif` rows of the dry-run report before `--apply`. Run the script in the same zone as `PHOTO_TZ` (the mode line prints the local zone), e.g. `TZ=Europe/Berlin python3 scripts/backfill-taken-at.py ...`.

Behind a TLS-inspecting proxy (e.g. Zscaler), point `AWS_CA_BUNDLE` at a bundle that includes the proxy's root CA.

### AWS Cost & Free Tier
- **AWS Free Tier** includes **5,000 image analyses per month** for the first 12 months.
- Beyond the free tier, Rekognition costs **$0.001 per image** (1,000 photos = $1.00).

---

## Google Photos (optional)

The admin can add a "From Google Photos" source (Google Photos Picker API). It is off until you give the gallery an OAuth client id. The client id is public, not a secret; the access token stays in the browser and never reaches the API.

1. Open <https://console.cloud.google.com/> and create a project, e.g. `ordinary-click-photos`.
2. **APIs & Services > Library**: search "Photos Picker API" and click **Enable**.
3. **Google Auth Platform > Branding** (older consoles: "OAuth consent screen"): app name `ordinary.click`, your email as support and developer contact. User type **External**.
4. **Audience**: leave the publishing status on **Testing** and add the gallery owner's Google account under **Test users**. Google shows an "unverified app" warning at sign-in; choose **Continue**. Tokens last about an hour.
5. **Data Access** > Add scope > filter `photospicker` > tick `https://www.googleapis.com/auth/photospicker.mediaitems.readonly` > Update > Save.
6. **Clients** > Create client > **Web application**. Under **Authorized JavaScript origins** add:
   - `https://<domain>` for the domain and for every alias (e.g. `https://yourdomain.com` and `https://www.yourdomain.com`)
   - `http://localhost:8000` for the local dev server

   No redirect URIs are needed. Google only accepts `https` origins (or localhost). Copy the **Client ID**.
7. Set it as the `GOOGLE_CLIENT_ID` repository secret (the terraform workflow passes it as `TF_VAR_google_client_id`)
   and re-run the workflow. For a local plan, export `TF_VAR_google_client_id=1234567890-abc.apps.googleusercontent.com`.
   The API serves it as `googleClientId` in `GET /api/config` (cached up to 5 minutes). Leave it empty and the Google Photos buttons stay hidden.
8. For the dev server, export it before starting: `GOOGLE_CLIENT_ID=<id> python3 scripts/dev-server.py 8000`.

---

## 4. Local Development (Offline & Instant)

You can run and test the complete gallery offline with zero AWS dependencies:

```bash
# Start the local development server (serves site/ and mock API)
python3 scripts/dev-server.py 8000

# Open in your browser:
open http://localhost:8000
```

- Open `http://localhost:8000/admin/` and click **Sign in** (which calls `/api/dev/auth` to obtain a mock JWT locally) to test admin features offline.
- Test drag-and-drop uploads, batch tagging, Instagram archive imports, instant search, and AI tag suggestions offline.

To run all automated test suites:
```bash
./test.sh
```

---

## 5. Troubleshooting & FAQ

### CloudFront returns 403 Forbidden on images or site
- **Cause**: CloudFront Origin Access Control (OAC) policy has not propagated or S3 bucket policy is blocking the distribution.
- **Fix**: Verify that the S3 bucket policy allows `s3:GetObject` for `Service: cloudfront.amazonaws.com` matching your distribution's ARN. Terraform manages this automatically, but if you modified the S3 bucket manually, re-run `terraform apply`.

### Changes to `index.html` or `styles.css` are not appearing
- **Cause**: CloudFront caches static HTML/CSS files at edge locations.
- **Fix**: Invalidate the cache manually:
  ```bash
  aws cloudfront create-invalidation \
    --distribution-id "<DISTRIBUTION_ID>" \
    --paths "/*"
  ```
  The GitHub Actions deploy workflow runs this invalidation automatically on every push.

### Cognito Hosted UI returns "redirect_mismatch"
- **Cause**: The callback URL in Cognito does not exactly match the URL in your browser.
- **Fix**: In `terraform/cognito.tf`, the callback URL is configured as `https://${var.domain_name}/admin/`. Ensure you are signing in from `https://yourdomain.com/admin/` and not `http://` or an unconfigured subdomain. Trailing slashes matter.

### API Gateway returns 401 Unauthorized for admin actions
- **Cause**: The JWT token in `localStorage` expired or was issued by a different Cognito User Pool.
- **Fix**: Click **Sign out** and log in again through the Cognito hosted UI. Tokens are valid for 60 minutes.

### Processor Lambda times out on large uploads
- **Cause**: Very high-resolution raw photos (e.g. 48MP+) take more memory and CPU for Pillow to downscale.
- **Fix**: In `terraform.tfvars`, increase processor memory:
  ```hcl
  processor_memory_mb = 1536   # increases available CPU proportionally
  ```

---

## 6. Cleanup / Teardown

If you ever wish to destroy all deployed AWS resources and return to zero cost:

```bash
# 1. Empty S3 buckets (AWS prohibits deleting non-empty buckets)
aws s3 rm "s3://ordinary-click-images" --recursive
aws s3 rm "s3://ordinary-click-site" --recursive

# 2. Destroy infrastructure via Terraform
cd terraform
terraform destroy
```
