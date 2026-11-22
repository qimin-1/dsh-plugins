#!/usr/bin/env python3
"""Stand-in for the laya classifier, used by the plugin's own test suite.

It reads the same stdin JSON as tools/laya_classify.py and answers with a
fixed table, so the Node side can be tested without a checkpoint on disk.
Text naming "ali245" gets a high confidence, anything else a low one.
"""
import json
import sys

CONFIDENCE = {"high": 0.82, "low": 0.21}

raw = sys.stdin.read()
try:
    items = json.loads(raw) if raw.strip() else []
except Exception as exc:
    print(json.dumps({"ok": False, "error": "bad json: %s" % exc}))
    raise SystemExit(0)

results = []
for item in items:
    text = str(item.get("text") or "")
    kind = "high" if "ali245" in text else "low"
    results.append({
        "id": item.get("id", ""),
        "choice": "depends-on",
        "confidence": CONFIDENCE[kind],
        "probability": CONFIDENCE[kind],
        "abstained": kind == "low",
        "reason": "stub",
    })

print(json.dumps({"ok": True, "model": "stub", "load_ms": 1, "results": results}))
