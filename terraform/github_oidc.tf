################################################################################
# GitHub Actions OIDC — lets the repo's workflow assume a deploy role with no
# long-lived AWS keys. Self-contained: provider + role + policy.
################################################################################

data "tls_certificate" "github" {
  url = "https://token.actions.githubusercontent.com/.well-known/openid-configuration"
}

resource "aws_iam_openid_connect_provider" "github" {
  url             = "https://token.actions.githubusercontent.com"
  client_id_list  = ["sts.amazonaws.com"]
  thumbprint_list = [data.tls_certificate.github.certificates[0].sha1_fingerprint]
}

data "aws_iam_policy_document" "github_assume" {
  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringLike"
      variable = "token.actions.githubusercontent.com:sub"
      values   = [for ref in var.github_deploy_branches : "repo:${var.github_repository}:ref:${ref}"]
    }
  }
}

resource "aws_iam_role" "github_deployer" {
  name               = "${local.project}-github-deployer"
  assume_role_policy = data.aws_iam_policy_document.github_assume.json
}

data "aws_iam_policy_document" "github_deployer" {
  statement {
    sid    = "SyncSiteBucket"
    effect = "Allow"
    actions = [
      "s3:ListBucket",
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
    ]
    resources = [
      aws_s3_bucket.site.arn,
      "${aws_s3_bucket.site.arn}/*",
    ]
  }

  statement {
    sid    = "UploadImages"
    effect = "Allow"
    actions = [
      "s3:ListBucket",
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
    ]
    resources = [
      aws_s3_bucket.images.arn,
      "${aws_s3_bucket.images.arn}/*",
    ]
  }

  statement {
    sid    = "InvalidateCloudFront"
    effect = "Allow"
    actions = [
      "cloudfront:CreateInvalidation",
      "cloudfront:GetDistribution",
      "cloudfront:GetInvalidation",
    ]
    resources = [aws_cloudfront_distribution.site.arn]
  }
}

resource "aws_iam_role_policy" "github_deployer" {
  name   = "${local.project}-github-deployer"
  role   = aws_iam_role.github_deployer.id
  policy = data.aws_iam_policy_document.github_deployer.json
}

################################################################################
# Terraform in GitHub Actions (.github/workflows/terraform.yml).
# Plan on pull requests with a read-only role; apply from main with admin:
# Terraform manages IAM itself, so a narrower apply role could widen itself.
################################################################################

locals {
  github_terraform_roles = {
    terraform = {
      subs   = [for ref in var.github_deploy_branches : "repo:${var.github_repository}:ref:${ref}"]
      policy = "arn:aws:iam::aws:policy/AdministratorAccess"
    }
    terraform-plan = {
      subs   = ["repo:${var.github_repository}:pull_request"]
      policy = "arn:aws:iam::aws:policy/ReadOnlyAccess"
    }
  }
}

data "aws_iam_policy_document" "github_terraform_assume" {
  for_each = local.github_terraform_roles

  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [aws_iam_openid_connect_provider.github.arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = each.value.subs
    }
  }
}

resource "aws_iam_role" "github_terraform" {
  for_each           = local.github_terraform_roles
  name               = "${local.project}-github-${each.key}"
  assume_role_policy = data.aws_iam_policy_document.github_terraform_assume[each.key].json
}

resource "aws_iam_role_policy_attachment" "github_terraform" {
  for_each   = local.github_terraform_roles
  role       = aws_iam_role.github_terraform[each.key].name
  policy_arn = each.value.policy
}
