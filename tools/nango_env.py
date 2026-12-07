#!/usr/bin/env python3
"""Set up a Nango environment for one app from a file, and move connections into it.

Every app gets its own Nango environment (or account), so its secret key
opens only its own connections. This tool makes that environment match a
declared list of integrations, imports existing connections from another
environment without asking anyone to sign in again, and makes Connect links
for the ones that need a person.

Keys are read from files (one line, the environment's secret key), never
from the command line. Nothing changes without --apply; without it each
command prints what it would do. Secrets are never printed.

  nango_env.py integrations --config nango.json --to-key-file K [--from-key-file S] [--secrets-file X] [--apply]
      Create each integration in the config that the target lacks; update
      scopes that differ. OAuth client credentials come from --secrets-file
      ({"<unique_key>": {"client_id": ..., "client_secret": ...}}) or, failing
      that, from the same integration in the --from-key-file environment.

  nango_env.py import --to-key-file K --from-key-file S [--apply] <provider_config_key>:<connection_id> ...
      Copy connections, keeping their ids, so an app's records of them stay
      valid: only its NANGO_SECRET_KEY changes. OAuth 2 connections carry
      their refresh token across. A connection whose token no longer
      refreshes is reported, not copied: make a Connect link for it.
      Afterwards both environments hold the connection; delete it from the
      source once the app has switched, so only one of them refreshes it.

  nango_env.py connect-link --to-key-file K --integration <unique_key> [--tag key=value ...] [--reconnect <connection_id>]
      A 30-minute Connect link for a person to sign in (a new connection, or
      the same connection id again with --reconnect).

Config file:
  {"integrations": [
     {"unique_key": "notion", "provider": "notion", "credentials": "oauth"},
     {"unique_key": "google-mail", "provider": "google-mail", "credentials": "oauth",
      "scopes": "https://www.googleapis.com/auth/gmail.readonly"},
     {"unique_key": "google-service-account", "provider": "google-service-account"}
  ]}
"credentials": "oauth" means the integration needs an OAuth client id and
secret; leave it out for providers without an OAuth app.
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.parse
import urllib.request

API = "https://api.nango.dev"


class Nango:
    def __init__(self, key_file: str, label: str):
        with open(key_file) as f:
            self.key = f.read().strip()
        if not self.key:
            sys.exit(f"{key_file} is empty")
        self.label = label

    def call(self, method: str, path: str, body=None, query=None):
        url = API + path + ("?" + urllib.parse.urlencode(query) if query else "")
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header("Authorization", f"Bearer {self.key}")
        if data is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                raw = r.read()
                return r.status, (json.loads(raw) if raw else {})
        except urllib.error.HTTPError as e:
            raw = e.read()
            try:
                return e.code, json.loads(raw)
            except ValueError:
                return e.code, {"error": raw.decode(errors="replace")[:300]}

    def integration(self, unique_key: str, with_credentials=False):
        q = {"include": "credentials"} if with_credentials else None
        s, j = self.call("GET", f"/integrations/{urllib.parse.quote(unique_key)}", query=q)
        return (j.get("data", j) if s == 200 else None)


def err_text(j) -> str:
    e = j.get("error") if isinstance(j, dict) else j
    if isinstance(e, dict):
        return f"{e.get('code')}: {e.get('message')}"
    return str(e)[:300]


def cmd_integrations(a) -> int:
    with open(a.config) as f:
        wanted = json.load(f)["integrations"]
    to = Nango(a.to_key_file, "target")
    src = Nango(a.from_key_file, "source") if a.from_key_file else None
    secrets = {}
    if a.secrets_file:
        with open(a.secrets_file) as f:
            secrets = json.load(f)
    failed = 0
    for w in wanted:
        key, provider = w["unique_key"], w["provider"]
        body = {"unique_key": key, "provider": provider}
        if w.get("display_name"):
            body["display_name"] = w["display_name"]
        if w.get("credentials") == "oauth":
            c = secrets.get(key)
            origin = "secrets file"
            if not c and src:
                got = src.integration(key, with_credentials=True)
                c = (got or {}).get("credentials") or None
                origin = "source environment"
            if not c or not c.get("client_id") or not c.get("client_secret"):
                print(f"  ✗ {key}: no OAuth client id/secret (secrets file or --from-key-file)")
                failed += 1
                continue
            scopes = w.get("scopes", c.get("scopes") or "")
            body["credentials"] = {"type": c.get("type") or "OAUTH2", "client_id": c["client_id"],
                                   "client_secret": c["client_secret"], "scopes": scopes}
        else:
            origin = "none needed"
        have = to.integration(key, with_credentials=True)
        if have is None:
            action, method, path = "create", "POST", "/integrations"
        else:
            hc = have.get("credentials") or {}
            bc = body.get("credentials") or {}
            same = (have.get("provider") == provider and
                    all((hc.get(k) or "") == (bc.get(k) or "") for k in ("client_id", "client_secret", "scopes")))
            if same:
                print(f"  = {key} ({provider}) up to date")
                continue
            if have.get("provider") != provider:
                print(f"  ✗ {key}: target has provider {have.get('provider')}, config says {provider}; change it by hand")
                failed += 1
                continue
            action, method, path = "update", "PATCH", f"/integrations/{urllib.parse.quote(key)}"
            body.pop("provider", None)
        scopes_note = f", scopes {body['credentials']['scopes'] or '(none)'}" if "credentials" in body else ""
        if not a.apply:
            print(f"  + would {action} {key} ({provider}; credentials: {origin}{scopes_note})")
            continue
        s, j = to.call(method, path, body)
        if s in (200, 201):
            print(f"  ✓ {action}d {key} ({provider}; credentials: {origin}{scopes_note})")
        else:
            print(f"  ✗ {action} {key}: HTTP {s} {err_text(j)}")
            failed += 1
    return 1 if failed else 0


def import_body(conn: dict, pck: str, cid: str):
    c = conn.get("credentials") or {}
    t = c.get("type")
    if t == "OAUTH2":
        creds = {"type": "OAUTH2", "access_token": c["access_token"]}
        if c.get("refresh_token"):
            creds["refresh_token"] = c["refresh_token"]
        if c.get("expires_at"):
            creds["expires_at"] = c["expires_at"]
    elif t == "API_KEY":
        creds = {"type": "API_KEY", "apiKey": c.get("apiKey") or c.get("api_key")}
    elif t == "BASIC":
        creds = {"type": "BASIC", "username": c.get("username"), "password": c.get("password")}
    elif t == "TWO_STEP":
        # Not in Nango's documented import schema; tried as stored, minus the
        # cached token, and reported if refused.
        creds = {k: v for k, v in c.items() if k not in ("raw", "token", "expires_at")}
    else:
        return None, f"credential type {t!r} is not importable"
    body = {"provider_config_key": pck, "connection_id": cid, "credentials": creds}
    if conn.get("connection_config"):
        body["connection_config"] = conn["connection_config"]
    if conn.get("metadata"):
        body["metadata"] = conn["metadata"]
    tags = conn.get("tags") or {}
    if tags:
        body["tags"] = {k: v for k, v in tags.items() if v is not None}
    return body, None


def cmd_import(a) -> int:
    to = Nango(a.to_key_file, "target")
    src = Nango(a.from_key_file, "source")
    failed = 0
    for spec in a.connections:
        pck, _, cid = spec.partition(":")
        if not cid:
            sys.exit(f"expected <provider_config_key>:<connection_id>, got {spec!r}")
        s, conn = src.call("GET", f"/connections/{urllib.parse.quote(cid)}",
                           query={"provider_config_key": pck, "refresh_token": "true"})
        if s != 200:
            print(f"  ✗ {pck}:{cid}: source refused ({err_text(conn)}); make a Connect link for it")
            failed += 1
            continue
        body, why = import_body(conn, pck, cid)
        if not body:
            print(f"  ✗ {pck}:{cid}: {why}")
            failed += 1
            continue
        kind = body["credentials"].get("type")
        if not a.apply:
            print(f"  + would import {pck}:{cid} ({kind}{', with refresh token' if body['credentials'].get('refresh_token') else ''})")
            continue
        s, j = to.call("POST", "/connections", body)
        if s in (200, 201):
            print(f"  ✓ imported {pck}:{cid} ({kind})")
        else:
            print(f"  ✗ import {pck}:{cid}: HTTP {s} {err_text(j)}")
            failed += 1
    return 1 if failed else 0


def cmd_connect_link(a) -> int:
    to = Nango(a.to_key_file, "target")
    tags = dict(t.split("=", 1) for t in a.tag)
    if a.reconnect:
        body = {"connection_id": a.reconnect, "integration_id": a.integration}
        if tags:
            body["tags"] = tags
        path = "/connect/sessions/reconnect"
    else:
        body = {"allowed_integrations": [a.integration]}
        if tags:
            body["tags"] = tags
        path = "/connect/sessions"
    if not a.apply:
        print(f"  + would POST {path} for {a.integration}")
        return 0
    s, j = to.call("POST", path, body)
    if s not in (200, 201):
        print(f"  ✗ HTTP {s} {err_text(j)}")
        return 1
    d = j.get("data", j)
    print(f"{d.get('connect_link')}  (expires {d.get('expires_at')})")
    return 0


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    i = sub.add_parser("integrations")
    i.add_argument("--config", required=True)
    i.add_argument("--to-key-file", required=True)
    i.add_argument("--from-key-file")
    i.add_argument("--secrets-file")
    i.add_argument("--apply", action="store_true")
    m = sub.add_parser("import")
    m.add_argument("--to-key-file", required=True)
    m.add_argument("--from-key-file", required=True)
    m.add_argument("--apply", action="store_true")
    m.add_argument("connections", nargs="+")
    c = sub.add_parser("connect-link")
    c.add_argument("--to-key-file", required=True)
    c.add_argument("--integration", required=True)
    c.add_argument("--tag", action="append", default=[])
    c.add_argument("--reconnect")
    c.add_argument("--apply", action="store_true", help="create the session (a link is harmless; default is a dry run like the rest)")
    a = p.parse_args(argv)
    return {"integrations": cmd_integrations, "import": cmd_import, "connect-link": cmd_connect_link}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
