"""Static HCL checks for the admin-segregation Terraform wiring.
Run: python3 tests/test_infra.py

Terraform is never executed: `terraform validate`/`plan` need an initialised
.terraform directory (provider download) and credentials, which a clean
checkout or CI lacks. The .tf files are parsed as text instead (a small brace
matcher that skips strings, comments and heredocs). The live in-place check is
the terraform plan at deploy time.
"""

import os
import re
import unittest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TF_DIR = os.path.join(REPO_ROOT, "terraform")

ALIASES = ["ordinary.click", "www.ordinary.click"]
CACHING_DISABLED = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad"
ALL_VIEWER_EXCEPT_HOST = "b689b0a8-53d0-40ab-baf2-68738e2966ac"


def read_tf(name):
    with open(os.path.join(TF_DIR, name), encoding="utf-8") as fh:
        return fh.read()


def _skip_string(text, i):
    """text[i] == '"'; return index just past the closing quote."""
    i += 1
    while i < len(text):
        if text[i] == "\\":
            i += 2
            continue
        if text[i] == '"':
            return i + 1
        i += 1
    return i


def _skip_heredoc(text, i):
    """text[i:] starts with <<[-]TAG; return index just past the terminator line."""
    m = re.compile(r"<<-?([A-Za-z_][A-Za-z0-9_]*)[ \t]*\n").match(text, i)
    if not m:
        return None
    term = re.compile(r"^[ \t]*" + re.escape(m.group(1)) + r"[ \t]*$", re.M)
    t = term.search(text, m.end())
    return t.end() if t else len(text)


def _skip_comment(text, i):
    if text[i] == "#" or text.startswith("//", i):
        nl = text.find("\n", i)
        return len(text) if nl < 0 else nl
    if text.startswith("/*", i):
        end = text.find("*/", i + 2)
        return len(text) if end < 0 else end + 2
    return None


def _match_brace(text, open_idx):
    """text[open_idx] == '{'; return index of the matching '}' (or -1)."""
    depth = 0
    i = open_idx
    while i < len(text):
        c = text[i]
        if c == '"':
            i = _skip_string(text, i)
            continue
        if text.startswith("<<", i):
            j = _skip_heredoc(text, i)
            if j is not None:
                i = j
                continue
        j = _skip_comment(text, i)
        if j is not None:
            i = j
            continue
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def find_blocks(text, header):
    """Bodies (text between the braces) of every block whose header matches the
    regex `header` (anchored at a line start), in file order."""
    bodies = []
    pattern = re.compile(r"^[ \t]*" + header + r"[ \t]*\{", re.M)
    for m in pattern.finditer(text):
        open_idx = m.end() - 1
        close = _match_brace(text, open_idx)
        if close > open_idx:
            bodies.append(text[open_idx + 1 : close])
    return bodies


def top_level(body):
    """Body with every nested {...} region blanked out, so attribute lookups
    only see the block's own attributes."""
    out = []
    i = 0
    depth = 0
    while i < len(body):
        c = body[i]
        if c == '"':
            j = _skip_string(body, i)
            if depth == 0:
                out.append(body[i:j])
            i = j
            continue
        if body.startswith("<<", i):
            j = _skip_heredoc(body, i)
            if j is not None:
                if depth == 0:
                    out.append(body[i:j])
                i = j
                continue
        j = _skip_comment(body, i)
        if j is not None:
            i = j
            continue
        if c == "{":
            depth += 1
            if depth == 1:
                out.append("{}")
        elif c == "}":
            depth -= 1
        elif depth == 0:
            out.append(c)
        i += 1
    return "".join(out)


def attr(body, name):
    """Raw text of top-level attribute `name` in a block body (None if absent).
    Reads to the end of the line, extending across unbalanced [ ( brackets."""
    flat = top_level(body)
    m = re.search(r"^[ \t]*" + re.escape(name) + r"[ \t]*=[ \t]*", flat, re.M)
    if not m:
        return None
    i = m.end()
    depth = 0
    start = i
    while i < len(flat):
        c = flat[i]
        if c == '"':
            i = _skip_string(flat, i)
            continue
        if c in "[(":
            depth += 1
        elif c in "])":
            depth -= 1
        elif c == "\n" and depth <= 0:
            break
        i += 1
    return flat[start:i].strip()


def norm(expr):
    return re.sub(r"\s+", "", expr or "")


def literal(expr):
    """Unquote a plain string literal; None when it is not one."""
    m = re.fullmatch(r'"([^"]*)"', (expr or "").strip())
    return m.group(1) if m else None


def parse_list(expr):
    """['"a"', ...] -> ['a', ...] for a literal list of strings; None otherwise."""
    m = re.fullmatch(r"\[(.*)\]", (expr or "").strip(), re.S)
    if not m:
        return None
    return re.findall(r'"([^"]*)"', m.group(1))


def resolve(text, expr):
    """A string literal, or a `local.<name>` reference resolved through the
    locals blocks of the same file. None when it cannot be resolved."""
    lit = literal(expr)
    if lit is not None:
        return lit
    m = re.fullmatch(r"local\.([A-Za-z_][A-Za-z0-9_]*)", (expr or "").strip())
    if not m:
        return None
    for body in find_blocks(text, r"locals"):
        value = attr(body, m.group(1))
        if value is not None:
            return literal(value)
    return None


def eval_alias_template(expr, aliases):
    """Evaluate '[for h in local.all_aliases : "<template with ${h}>"]'."""
    m = re.fullmatch(
        r'\[for\s+h\s+in\s+local\.all_aliases\s*:\s*"([^"]*)"\]', (expr or "").strip()
    )
    if not m:
        return None
    return [m.group(1).replace("${h}", h) for h in aliases]


class CognitoClientTest(unittest.TestCase):
    def _client(self):
        text = read_tf("cognito.tf")
        blocks = find_blocks(text, r'resource\s+"aws_cognito_user_pool_client"\s+"site"')
        self.assertEqual(len(blocks), 1, "aws_cognito_user_pool_client.site must exist once")
        return blocks[0]

    def test_callback_and_logout_urls_point_at_admin(self):
        # GIVEN the site user pool client in cognito.tf
        client = self._client()
        # WHEN its callback_urls and logout_urls are parsed
        callback = attr(client, "callback_urls")
        logout = attr(client, "logout_urls")
        # THEN both are the /admin/ per-alias expression
        expected = norm('[for h in local.all_aliases : "https://${h}/admin/"]')
        self.assertEqual(norm(callback), expected)
        self.assertEqual(norm(logout), expected)

    def test_urls_expand_to_admin_urls_for_the_aliases(self):
        # GIVEN the site user pool client and the aliases ordinary.click + www
        client = self._client()
        # WHEN the for-expressions are evaluated over the aliases
        callback = eval_alias_template(attr(client, "callback_urls"), ALIASES)
        logout = eval_alias_template(attr(client, "logout_urls"), ALIASES)
        # THEN they yield the /admin/ URLs for each alias
        expected = ["https://ordinary.click/admin/", "https://www.ordinary.click/admin/"]
        self.assertEqual(callback, expected)
        self.assertEqual(logout, expected)


class CloudFrontAdminApiBehaviorTest(unittest.TestCase):
    def setUp(self):
        self.text = read_tf("cloudfront.tf")
        dists = find_blocks(
            self.text, r'resource\s+"aws_cloudfront_distribution"\s+"site"'
        )
        self.assertEqual(len(dists), 1, "aws_cloudfront_distribution.site must exist once")
        self.behaviors = find_blocks(dists[0], r"ordered_cache_behavior")

    def _patterns(self):
        return [literal(attr(b, "path_pattern")) for b in self.behaviors]

    def test_admin_api_behavior_precedes_generic_api(self):
        # GIVEN the distribution's ordered_cache_behavior blocks in file order
        # WHEN the path patterns are listed
        patterns = self._patterns()
        # THEN /api/admin/* exists and comes before /api/*
        self.assertIn("/api/admin/*", patterns)
        self.assertIn("/api/*", patterns)
        self.assertLess(patterns.index("/api/admin/*"), patterns.index("/api/*"))

    def test_admin_api_behavior_origin_and_methods(self):
        # GIVEN the /api/admin/* behavior block
        blocks = [b for b in self.behaviors if literal(attr(b, "path_pattern")) == "/api/admin/*"]
        self.assertEqual(len(blocks), 1, "exactly one /api/admin/* behavior expected")
        block = blocks[0]
        # WHEN its origin and allowed methods are read
        target = literal(attr(block, "target_origin_id"))
        methods = parse_list(attr(block, "allowed_methods"))
        # THEN it targets lambda-api with every method allowed
        self.assertEqual(target, "lambda-api")
        self.assertEqual(
            methods, ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
        )

    def test_admin_api_behavior_uses_caching_disabled_and_all_viewer_except_host(self):
        # GIVEN the /api/admin/* behavior block
        blocks = [b for b in self.behaviors if literal(attr(b, "path_pattern")) == "/api/admin/*"]
        self.assertEqual(len(blocks), 1, "exactly one /api/admin/* behavior expected")
        block = blocks[0]
        # WHEN its cache and origin request policy ids are resolved
        cache_id = resolve(self.text, attr(block, "cache_policy_id"))
        origin_id = resolve(self.text, attr(block, "origin_request_policy_id"))
        # THEN they are CachingDisabled and AllViewerExceptHostHeader
        self.assertEqual(cache_id, CACHING_DISABLED)
        self.assertEqual(origin_id, ALL_VIEWER_EXCEPT_HOST)


class CloudFrontAdminRewriteFunctionTest(unittest.TestCase):
    def setUp(self):
        self.text = read_tf("cloudfront.tf")

    def _function(self):
        blocks = find_blocks(
            self.text, r'resource\s+"aws_cloudfront_function"\s+"admin_rewrite"'
        )
        self.assertEqual(
            len(blocks), 1, 'resource aws_cloudfront_function "admin_rewrite" must exist once'
        )
        return blocks[0]

    def test_function_runtime_publish_and_code_file(self):
        # GIVEN the admin_rewrite CloudFront function resource
        fn = self._function()
        # WHEN runtime, publish and code are read
        runtime = literal(attr(fn, "runtime"))
        publish = attr(fn, "publish")
        code = attr(fn, "code")
        # THEN it is cloudfront-js-2.0, published, and loads the real source file
        self.assertEqual(runtime, "cloudfront-js-2.0")
        self.assertEqual(publish, "true")
        self.assertEqual(code, 'file("${path.module}/functions/admin-rewrite.js")')
        path = os.path.join(TF_DIR, "functions", "admin-rewrite.js")
        self.assertTrue(os.path.isfile(path), "functions/admin-rewrite.js must exist")

    def test_default_behavior_attaches_function_on_viewer_request(self):
        # GIVEN the distribution's default_cache_behavior
        dists = find_blocks(
            self.text, r'resource\s+"aws_cloudfront_distribution"\s+"site"'
        )
        self.assertEqual(len(dists), 1)
        defaults = find_blocks(dists[0], r"default_cache_behavior")
        self.assertEqual(len(defaults), 1)
        # WHEN its function_association blocks are read
        assocs = [
            (literal(attr(a, "event_type")), attr(a, "function_arn"))
            for a in find_blocks(defaults[0], r"function_association")
        ]
        # THEN the admin_rewrite function is attached on viewer-request
        self.assertIn(
            ("viewer-request", "aws_cloudfront_function.admin_rewrite.arn"), assocs
        )


class ApiGatewayAdminRouteTest(unittest.TestCase):
    def test_get_admin_route_is_jwt_protected(self):
        # GIVEN every aws_apigatewayv2_route in lambda.tf
        text = read_tf("lambda.tf")
        routes = find_blocks(text, r'resource\s+"aws_apigatewayv2_route"\s+"[^"]+"')
        # WHEN the one keyed 'GET /api/admin/{proxy+}' is looked up
        matches = [r for r in routes if literal(attr(r, "route_key")) == "GET /api/admin/{proxy+}"]
        self.assertEqual(len(matches), 1, "one GET /api/admin/{proxy+} route expected")
        route = matches[0]
        # THEN it uses the JWT authorizer from Cognito
        self.assertEqual(literal(attr(route, "authorization_type")), "JWT")
        self.assertEqual(attr(route, "authorizer_id"), "aws_apigatewayv2_authorizer.cognito.id")


class ArchiveImportInfraTest(unittest.TestCase):
    """Instagram archive import: IAM grant, timeout, and what must not change."""

    def setUp(self):
        self.text = read_tf("lambda.tf")

    def _api_statements(self):
        docs = find_blocks(self.text, r'data\s+"aws_iam_policy_document"\s+"api_inline"')
        self.assertEqual(len(docs), 1)
        return find_blocks(docs[0], r"statement")

    def test_api_timeout_is_30(self):
        fns = find_blocks(self.text, r'resource\s+"aws_lambda_function"\s+"api"')
        self.assertEqual(len(fns), 1)
        self.assertEqual(attr(fns[0], "timeout"), "30")

    def test_api_memory_default_gives_the_index_parser_cpu(self):
        # 256 MB is about 0.14 vCPU: parsing tens of MB of archive HTML would pass the 20 s deadline.
        fns = find_blocks(self.text, r'resource\s+"aws_lambda_function"\s+"api"')
        self.assertEqual(attr(fns[0], "memory_size"), "var.lambda_memory_mb")
        var = find_blocks(read_tf("variables.tf"), r'variable\s+"lambda_memory_mb"')
        self.assertGreaterEqual(int(attr(var[0], "default")), 1024)

    def test_api_can_put_and_delete_archive_objects(self):
        grants = [(parse_list(attr(s, "actions")), parse_list(attr(s, "resources")))
                  for s in self._api_statements()]
        archive = [(a, r) for a, r in grants if r and any(x.endswith("/archives/*") for x in r)]
        self.assertEqual(len(archive), 1, "one api_inline statement on archives/*")
        actions, resources = archive[0]
        self.assertEqual(sorted(actions), ["s3:DeleteObject", "s3:PutObject"])
        self.assertEqual(resources, ["${aws_s3_bucket.images.arn}/archives/*"])

    def test_processor_notification_still_originals_only(self):
        notes = find_blocks(self.text, r'resource\s+"aws_s3_bucket_notification"\s+"images"')
        self.assertEqual(len(notes), 1)
        prefixes = [literal(attr(b, "filter_prefix")) for b in find_blocks(notes[0], r"lambda_function")]
        self.assertEqual(prefixes, ["originals/"])

    def test_no_cloudfront_behavior_for_archives(self):
        text = read_tf("cloudfront.tf")
        patterns = [literal(attr(b, "path_pattern")) or attr(b, "path_pattern")
                    for b in find_blocks(text, r"ordered_cache_behavior")]
        self.assertTrue(patterns)
        self.assertFalse([p for p in patterns if "archives" in p])

    def test_dev_data_is_gitignored(self):
        with open(os.path.join(REPO_ROOT, ".gitignore"), encoding="utf-8") as fh:
            self.assertIn(".dev-data/", fh.read().split())


class GoogleClientIdInfraTest(unittest.TestCase):
    """Optional Google Photos client id: variable (default empty) -> API Lambda env."""

    def test_variable_defaults_to_empty(self):
        var = find_blocks(read_tf("variables.tf"), r'variable\s+"google_client_id"')
        self.assertEqual(len(var), 1)
        self.assertEqual(attr(var[0], "type"), "string")
        self.assertEqual(attr(var[0], "default"), '""')

    def test_api_function_gets_it_as_env(self):
        fns = find_blocks(read_tf("lambda.tf"), r'resource\s+"aws_lambda_function"\s+"api"')
        self.assertEqual(len(fns), 1)
        self.assertRegex(fns[0], r"GOOGLE_CLIENT_ID\s*=\s*var\.google_client_id\b")


if __name__ == "__main__":
    unittest.main()
