#!/usr/bin/env python3
"""Upsert or list A records in a Google Cloud DNS zone.

  cloud_dns.py --project P --zone Z --keyfile K list
  cloud_dns.py --project P --zone Z --keyfile K set app.example.com=100.64.1.2 mcp.example.com=203.0.113.5 [--ttl 300]
  cloud_dns.py --project P --zone Z --keyfile K delete app.example.com

`set` replaces each name's A record (creates it if missing) in one change, and
leaves every other record alone. Names must be inside the zone.
"""

from __future__ import annotations

import argparse
import json
import sys

from google.auth.transport.requests import AuthorizedSession
from google.oauth2 import service_account

API = "https://dns.googleapis.com/dns/v1/projects/{project}/managedZones/{zone}"


def fqdn(name: str) -> str:
    return name if name.endswith(".") else name + "."


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--project", required=True)
    p.add_argument("--zone", required=True, help="managed zone NAME (not its DNS name)")
    p.add_argument("--keyfile", required=True)
    p.add_argument("--ttl", type=int, default=300)
    p.add_argument("command", choices=["list", "set", "delete"])
    p.add_argument("items", nargs="*")
    a = p.parse_args(argv)

    creds = service_account.Credentials.from_service_account_file(
        a.keyfile, scopes=["https://www.googleapis.com/auth/ndev.clouddns.readwrite"]
    )
    http = AuthorizedSession(creds)
    base = API.format(project=a.project, zone=a.zone)

    zone = http.get(base)
    zone.raise_for_status()
    suffix = zone.json()["dnsName"]
    existing = {}
    token = None
    while True:
        r = http.get(f"{base}/rrsets", params={"pageToken": token} if token else None)
        r.raise_for_status()
        body = r.json()
        for rr in body.get("rrsets", []):
            existing[(rr["name"], rr["type"])] = rr
        token = body.get("nextPageToken")
        if not token:
            break

    if a.command == "list":
        for (name, typ), rr in sorted(existing.items()):
            print(f"{name}\t{typ}\t{rr.get('ttl')}\t{' '.join(rr.get('rrdatas', []))}")
        return 0

    additions, deletions = [], []
    for item in a.items:
        name = fqdn(item.split("=", 1)[0])
        if not name.endswith(suffix):
            p.error(f"{name} is not inside the zone {suffix}")
        old = existing.get((name, "A"))
        if old:
            deletions.append(old)
        if a.command == "set":
            if "=" not in item:
                p.error(f"set needs name=address, got {item}")
            additions.append({"name": name, "type": "A", "ttl": a.ttl, "rrdatas": [item.split("=", 1)[1]]})
    # Skip records already exactly right.
    unchanged = [x for x in additions if existing.get((x["name"], "A"), {}).get("rrdatas") == x["rrdatas"]
                 and existing.get((x["name"], "A"), {}).get("ttl") == x["ttl"]]
    additions = [x for x in additions if x not in unchanged]
    deletions = [d for d in deletions if not any(u["name"] == d["name"] for u in unchanged)]
    for u in unchanged:
        print(f"unchanged {u['name']} A {u['rrdatas'][0]}")
    if not additions and not deletions:
        return 0
    r = http.post(f"{base}/changes", json={"additions": additions, "deletions": deletions})
    if r.status_code >= 300:
        print(r.text, file=sys.stderr)
        return 1
    for x in additions:
        print(f"set {x['name']} A {x['rrdatas'][0]}")
    for d in deletions:
        if not any(x["name"] == d["name"] for x in additions):
            print(f"deleted {d['name']} A")
    print(json.dumps({"change": r.json().get("id"), "status": r.json().get("status")}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
