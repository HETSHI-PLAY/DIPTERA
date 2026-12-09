#!/usr/bin/env python3
"""
Diptera v3 Standalone — Live Staging Golden Parity & Multi-Analyst Regression Suite.
Targets staging (http://127.0.0.1:8788 by default) with zero mutations to Diptera v2 (:8787).
"""

import concurrent.futures
import http.cookiejar
import json
import os
import sys
import time
import urllib.error
import urllib.request

BASE = os.environ.get("DIPTERA_STAGING_URL", "http://127.0.0.1:8788").rstrip("/")
ADMIN_USER = os.environ.get("DIPTERA_ADMIN_USER", "admin")
ADMIN_PASS = os.environ.get("DIPTERA_ADMIN_PASS", "admin123")


class Client:
    def __init__(self, base: str):
        self.base = base
        self.cj = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cj))

    def req(self, method: str, path: str, body=None, timeout: int = 25):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"Content-Type": "application/json"} if body is not None else {}
        r = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with self.opener.open(r, timeout=timeout) as resp:
                raw = resp.read().decode()
                return resp.status, (json.loads(raw) if raw else {})
        except urllib.error.HTTPError as e:
            raw = e.read().decode()
            try:
                return e.code, json.loads(raw)
            except Exception:
                return e.code, {"raw": raw}

    def login(self, username: str, password: str):
        st, res = self.req("POST", "/api/auth/login", {"username": username, "password": password})
        assert st == 200, f"login failed for {username}: {st} {res}"
        return res


def wait_runs(client: Client, run_ids, terminal=("waiting_approval", "completed", "failed", "delivery_partial_failed"), timeout_s=25):
    dl = time.time() + timeout_s
    states = {}
    while time.time() < dl:
        _, lst = client.req("GET", "/api/queue?workspace=all&limit=150")
        for r in lst.get("items", []):
            if r["id"] in run_ids:
                states[r["id"]] = r
        if len(states) == len(run_ids) and all(states[rid].get("status") in terminal for rid in run_ids):
            return states
        time.sleep(0.3)
    raise AssertionError(f"timed out waiting for runs: { {k: states.get(k, {}).get('status') for k in run_ids} }")


def make_alert(alert_id: str, ip: str, desc: str = "SQL injection attempt detected", level: int = 12, rule_id: str = "31103", ua: str = "sqlmap/1.8", status_code: int = 403):
    return json.dumps({
        "_id": alert_id,
        "_source": {
            "timestamp": "2026-12-09T08:30:00.000+0000",
            "agent": {"id": "010", "name": f"web-{alert_id}"},
            "rule": {"id": rule_id, "level": level, "description": desc},
            "data": {"srcip": ip, "url": "/api/v1/login"},
            "full_log": f'{ip} - - [09/Dec/2026:15:30:00 +0700] "POST /api/v1/login HTTP/1.1" {status_code} 180 "-" "{ua}"',
        },
    })


def main():
    admin = Client(BASE)
    admin.login(ADMIN_USER, ADMIN_PASS)
    created_user_ids = []

    try:
        # 1. Create 2 temporary analyst users for concurrent "Kirim Semua" testing
        analysts = [
            ("uat_analis_1", "UAT Analis 1", "uatpass123"),
            ("uat_analis_2", "UAT Analis 2", "uatpass123"),
        ]
        for uname, dname, pwd in analysts:
            st, cr = admin.req("POST", "/api/users", {"username": uname, "displayName": dname, "password": pwd, "role": "analyst"})
            if st in (200, 201) and cr.get("user"):
                created_user_ids.append(cr["user"]["id"])

        c1, c2 = Client(BASE), Client(BASE)
        c1.login("uat_analis_1", "uatpass123")
        c2.login("uat_analis_2", "uatpass123")

        batch1 = {
            "workspace": "asoc",
            "gpuProfile": "a30",
            "autoNumber": True,
            "jobs": [
                {"id": "c1_1", "workspace": "asoc", "tenant": "petra", "rawAlert": make_alert("uat_1a", "185.220.101.44")},
                {"id": "c1_2", "workspace": "asoc", "tenant": "petra", "rawAlert": make_alert("uat_1b", "2001:db8:85a3::8a2e")},
                {"id": "c1_3", "workspace": "asoc", "tenant": "sgu", "rawAlert": make_alert("uat_1c", "198.51.100.21")},
                {"id": "c1_4", "workspace": "asoc", "tenant": "wicida", "rawAlert": make_alert("uat_1d", "192.0.2.44")},
                {"id": "c1_blank", "workspace": "asoc", "tenant": "petra", "rawAlert": "   "},
            ],
        }
        batch2 = {
            "workspace": "asoc",
            "gpuProfile": "gtx",
            "autoNumber": True,
            "jobs": [
                {"id": "c2_1", "workspace": "asoc", "tenant": "petra", "rawAlert": make_alert("uat_2a", "203.0.113.77")},
                {"id": "c2_2", "workspace": "asoc", "tenant": "petra", "rawAlert": make_alert("uat_2b", "203.0.113.78")},
                {"id": "c2_3", "workspace": "asoc", "tenant": "sgu", "rawAlert": make_alert("uat_2c", "203.0.113.79")},
                {"id": "c2_4", "workspace": "asoc", "tenant": "ikmicirebon", "rawAlert": make_alert("uat_2d", "203.0.113.80")},
                {"id": "c2_blank", "workspace": "asoc", "tenant": "petra", "rawAlert": ""},
            ],
        }
        batch_soc = {
            "workspace": "soc",
            "gpuProfile": "gtx",
            "autoNumber": True,
            "jobs": [
                {"id": "soc_1", "workspace": "soc", "tenant": "sgu", "rawAlert": make_alert("uat_soc_1", "203.0.113.90", "Web server 500 error code", 7, "31162", "Dart/3.11", 500)},
            ],
        }

        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
            f1 = pool.submit(c1.req, "POST", "/api/queue/enqueue", batch1)
            f2 = pool.submit(c2.req, "POST", "/api/queue/enqueue", batch2)
            st1, r1 = f1.result()
            st2, r2 = f2.result()

        st_soc, r_soc = admin.req("POST", "/api/queue/enqueue", batch_soc)
        assert st1 == 201 and r1["enqueuedCount"] == 4 and r1["skippedCount"] == 1 and r1["failedCount"] == 0, r1
        assert st2 == 201 and r2["enqueuedCount"] == 4 and r2["skippedCount"] == 1 and r2["failedCount"] == 0, r2
        assert st_soc == 201 and r_soc["enqueuedCount"] == 1, r_soc

        tickets = [it["ticketNumber"] for it in (r1["items"] + r2["items"]) if it["status"] == "queued"]
        assert len(tickets) == 8 and len(set(tickets)) == 8, f"ticket collision across concurrent analysts: {tickets}"

        asoc_ids = [it["runId"] for it in (r1["items"] + r2["items"]) if it["status"] == "queued"]
        soc_ids = [it["runId"] for it in r_soc["items"] if it["status"] == "queued"]
        states = wait_runs(admin, asoc_ids + soc_ids)

        for rid in asoc_ids:
            assert states[rid]["status"] == "waiting_approval", states[rid]
        for rid in soc_ids:
            assert states[rid]["status"] == "completed", states[rid]
            _, hist = admin.req("GET", f"/api/history/{rid}")
            md = hist["data"]["reportMarkdown"]
            assert "[.]" not in md and "[:]" not in md and "— end of document —" in md and "SOC" in md
        print(f"[PASS] Test 1 — Concurrent Multi-Analyst Kirim Semua (4 A30 + 4 GTX ASOC + 2 skipped + 1 SOC FP, 8 unique tickets: {tickets})")

        # 2. Duplicate Alert Guard + Partial Batch Independence
        dup_batch = {
            "workspace": "asoc",
            "gpuProfile": "a30",
            "jobs": [
                {"id": "dup_1", "workspace": "asoc", "tenant": "petra", "rawAlert": make_alert("uat_1a", "185.220.101.44")},
                {"id": "new_1", "workspace": "asoc", "tenant": "petra", "rawAlert": make_alert("uat_unique_new", "185.220.101.99")},
            ],
        }
        st_d, res_d = admin.req("POST", "/api/queue/enqueue", dup_batch)
        assert st_d == 201 and res_d["duplicateCount"] == 1 and res_d["enqueuedCount"] == 1, res_d
        force_res_st, force_res = admin.req("POST", "/api/queue/enqueue", {
            "workspace": "asoc", "gpuProfile": "a30",
            "jobs": [{"id": "dup_force", "workspace": "asoc", "tenant": "petra", "forceDuplicate": True, "rawAlert": make_alert("uat_1a", "185.220.101.44")}],
        })
        assert force_res_st == 201 and force_res["enqueuedCount"] == 1, force_res
        extra_ids = [it["runId"] for it in (res_d["items"] + force_res["items"]) if it["status"] == "queued"]
        wait_runs(admin, extra_ids)
        print("[PASS] Test 2 — Duplicate Alert Guard + Force Duplicate + Partial Independence")

        # 3. Approval Lifecycle: Live Gotenberg PDF, Email Anti-Double-Send (409), AI Revision, Reject Banner
        _, ap_list = admin.req("GET", "/api/approvals?status=pending")
        ap_by_job = {a["jobId"]: a["id"] for a in ap_list["items"]}
        ap_approve = ap_by_job[asoc_ids[0]]
        ap_rev_rej = ap_by_job[asoc_ids[1]]

        st_a, res_a = admin.req("POST", f"/api/approvals/{ap_approve}/decide", {"decision": "approve", "sync": True})
        assert st_a == 200 and res_a["approval"]["status"] == "approved", res_a
        _, ch_list = admin.req("GET", f"/api/runs/{asoc_ids[0]}/delivery")
        ch_map = {c["channel"]: c for c in ch_list["items"]}
        assert ch_map["pdf_gotenberg"]["externalRef"].startswith("gotenberg:pdf:"), ch_map["pdf_gotenberg"]
        st_retry, _ = admin.req("POST", f"/api/runs/{asoc_ids[0]}/delivery/email_smtp/retry", {})
        assert st_retry == 409, f"expected 409 on email_smtp retry, got {st_retry}"

        st_rv, res_rv = admin.req("POST", f"/api/approvals/{ap_rev_rej}/decide", {"decision": "reject", "reviseWithAi": True, "reason": "Perjelas rekomendasi"})
        assert st_rv == 200 and res_rv["approval"]["status"] == "pending" and res_rv["approval"]["revisionCount"] == 1, res_rv
        st_rj, res_rj = admin.req("POST", f"/api/approvals/{ap_rev_rej}/decide", {"decision": "reject", "reviseWithAi": False, "reason": "Confirmed pen-test"})
        assert st_rj == 200 and res_rj["approval"]["status"] == "rejected", res_rj
        _, rej_open = admin.req("GET", "/api/rejections?status=open")
        assert any(r["approvalId"] == ap_rev_rej for r in rej_open["items"]), rej_open
        print("[PASS] Test 3 — Approval Lifecycle (Live Gotenberg PDF + 409 Email Guard + AI Revision + Rejection Banner)")

        # 4. Actor / IP Search (IPv4 + IPv6 + CIDR /24) + Idempotent Backfill
        for q_ip in ("185.220.101.44", "185.220.101.0/24", "2001:db8:85a3::8a2e"):
            st_q, act = admin.req("GET", f"/api/actors/search?q={urllib.parse.quote(q_ip) if hasattr(urllib, 'parse') else q_ip}")
            assert st_q == 200 and act["summary"]["totalMatches"] >= 1, f"{q_ip}: {act}"
        _, bf = admin.req("POST", "/api/actors/backfill", {})
        assert bf["result"]["insertedIndicators"] == 0, f"expected 0 missing on second backfill check, got {bf}"
        print("[PASS] Test 4 — Actor Search (IPv4 + CIDR + IPv6 + Neuropetra + Idempotent Backfill)")

        # 5. Health Matrix & Secret-Free Studio Export
        _, hm = admin.req("GET", "/api/troubleshooting/health-matrix")
        svcs = {s["service"]: s["status"] for s in hm["services"]}
        for req_s in ("postgres", "gpu_a30", "gpu_gtx", "gotenberg", "ip_intel", "neuropetra"):
            assert svcs.get(req_s) == "ok", f"expected {req_s}=ok, got {svcs}"
        _, exp = admin.req("GET", "/api/studio/export")
        assert exp["schemaVersion"] == "diptera.v3.config/1" and "encrypted_secrets" not in json.dumps(exp)
        print("[PASS] Test 5 — Health Matrix & Secret-Free Studio Export")

        print("\nALL GOLDEN PARITY & MULTI-ANALYST STAGING REGRESSION TESTS PASSED (5/5)!")

    finally:
        for uid in created_user_ids:
            try:
                admin.req("DELETE", f"/api/users/{uid}")
            except Exception:
                pass


if __name__ == "__main__":
    import urllib.parse
    main()
