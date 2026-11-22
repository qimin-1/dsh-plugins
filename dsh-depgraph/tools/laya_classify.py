#!/usr/bin/env python3
"""Classify residual (soft) graph relations with the local laya model.

Reads a JSON array of items on stdin:

    [{"id": "edge-key", "text": "nginx proxy_pass ...", "label": "routes_to"}, ...]

Writes a JSON object on stdout:

    {"ok": true, "model": "multilingual", "results": [
        {"id": "...", "choice": "depends-on", "confidence": 0.68,
         "probability": 0.65, "abstained": false, "reason": ""}], ...}

The model is a lead, never a fact: the caller decides what to do with a low
confidence. This script therefore reports the model's own confidence and never
filters anything out -- abstention is the caller's decision, so it has to see
every row.

Runs under the isolated venv (~/laya-venv). The checkpoint lives next to it in
~/laya-models; nothing is downloaded at run time.
"""
import json
import os
import sys
import time

MODEL_ROOT = os.environ.get("LAYA_MODEL_ROOT", "/opt/laya/models")
MULTILINGUAL = os.path.join(MODEL_ROOT, "multilingual")

# Question sets, one per kind of residual relation.
#
# The scanner produces soft edges of different shapes, and a single question
# set fits none of them well: "endpoint resolves_to domain" is not a dependency
# question at all, it asks whether the hostname resolves the same way here as
# it does elsewhere. Each set below asks the question that actually fits the
# edge, so the model's confidence means something.
QUESTION_SETS = {
    # endpoint -> resolves_to -> domain: the hostname cannot be confirmed here.
    "resolves_to": {
        "resolution": {
            "type": "choice",
            "instructions": (
                "A service points at this hostname. How sure are we that the "
                "hostname means the same thing here as it does for the service?"
            ),
            "criteria": {
                "same-host": "the hostname very likely points at the same host on both sides",
                "shared-provider": "the hostname is a shared or provider-managed endpoint, so both sides likely reach the same service",
                "unknown": "the hostname cannot be tied to the same service from here",
            },
        },
    },
    # service/tunnel -> routes_to -> something the kernel did not confirm.
    "routes_to": {
        "direction": {
            "type": "choice",
            "instructions": (
                "Which way does the dependency run between these two entities?"
            ),
            "criteria": {
                "depends-on": "the first entity needs the second one in order to work",
                "exposes": "the first entity provides the second one to somebody else",
                "unrelated": "there is no meaningful relation between them",
            },
        },
    },
}

# Fallback for any edge type without a set of its own.
DEFAULT_QUESTIONS = QUESTION_SETS["routes_to"]

# Below this the model is guessing, and the caller may keep it only as a guess.
ABSTAIN_BELOW = 0.5


def pick_questions(edge_type):
    return QUESTION_SETS.get(str(edge_type or "").strip(), DEFAULT_QUESTIONS)


def item_questions(item):
    """The question set for one item.

    An item may carry its own set. Choice questions need this: the criteria of
    a free-text mapping are that question's own option labels, so the set
    cannot exist here ahead of time. Anything malformed falls back to the
    by-type lookup instead of failing the whole batch.
    """
    own = item.get("questions")
    if isinstance(own, dict) and own:
        first = next(iter(own.values()))
        if isinstance(first, dict) and isinstance(first.get("criteria"), dict) and first["criteria"]:
            return own
    return pick_questions(item.get("type") or "")


def load_router():
    """Load the one checkpoint this plugin is allowed to use."""
    from laya import Router
    return Router(
        models={"multilingual": MULTILINGUAL},
        device="cpu",
        default="multilingual",
        max_loaded=1,
    )


def classify_items(router, items):
    """Classify a batch. Never raises: a bad row degrades to an abstention."""
    results = []
    for item in items:
        text = str(item.get("text") or "").strip()
        questions = item_questions(item)
        qid = list(questions.keys())[0]
        if not text:
            results.append({
                "id": item.get("id", ""),
                "choice": "",
                "confidence": 0.0,
                "probability": 0.0,
                "abstained": True,
                "reason": "empty text",
            })
            continue
        try:
            out = router.predict(text, questions, model="multilingual")
            ans = out["answers"][qid]
            probs = ans.get("probabilities") or {}
            prob = max(probs.values()) if probs else 0.0
            conf = float(ans.get("confidence") or 0.0)
            results.append({
                "id": item.get("id", ""),
                "choice": ans.get("choice", ""),
                "confidence": conf,
                "probability": float(prob),
                "abstained": conf < ABSTAIN_BELOW,
                "reason": (out.get("routing") or {}).get("reason", ""),
            })
        except Exception as exc:
            results.append({
                "id": item.get("id", ""),
                "choice": "",
                "confidence": 0.0,
                "probability": 0.0,
                "abstained": True,
                "reason": "predict failed: %s" % exc,
            })
    return results


def main():
    """One-shot mode: read a JSON array from stdin, write one object, exit."""
    raw = sys.stdin.read()
    try:
        items = json.loads(raw) if raw.strip() else []
    except json.JSONDecodeError as exc:
        print(json.dumps({"ok": False, "error": "bad json: %s" % exc}))
        return 0

    if not isinstance(items, list) or not items:
        print(json.dumps({"ok": True, "model": "none", "results": []}))
        return 0

    if not os.path.isdir(MULTILINGUAL):
        print(json.dumps({
            "ok": False,
            "error": "checkpoint missing at %s" % MULTILINGUAL,
            "results": [],
        }))
        return 0

    t0 = time.time()
    try:
        router = load_router()
        router.load("multilingual")
    except Exception as exc:
        print(json.dumps({"ok": False, "error": "model load failed: %s" % exc, "results": []}))
        return 0

    print(json.dumps({
        "ok": True,
        "model": "multilingual",
        "load_ms": int((time.time() - t0) * 1000),
        "results": classify_items(router, items),
    }, ensure_ascii=False))
    return 0


def serve():
    """Resident mode: load once, then answer one request per line.

    The parent keeps this process warm so an inference costs ~0.2 s instead of
    a ~4.8 s checkpoint load. Idle shutdown belongs to the parent: when it stops
    sending, it kills this process, and the memory goes back to the machine.

    Protocol, one JSON object per line in each direction:

        -> {"id": "1", "items": [ ...same shape as one-shot... ]}
        <- {"id": "1", "ok": true, "model": "multilingual", "results": [...]}

    stdout is reserved for the protocol. The model library logs to stdout while
    loading, so fd 1 is redirected to stderr and the protocol gets its own
    handle first -- otherwise the first log line would be parsed as an answer.
    """
    proto_fd = os.dup(1)
    os.dup2(2, 1)  # anything the library prints now lands on stderr
    protocol = os.fdopen(proto_fd, "w", encoding="utf-8", buffering=1)

    def reply(payload):
        protocol.write(json.dumps(payload, ensure_ascii=False) + "\n")
        protocol.flush()

    if not os.path.isdir(MULTILINGUAL):
        reply({"ready": False, "ok": False, "error": "checkpoint missing at %s" % MULTILINGUAL})
        return 0

    t0 = time.time()
    try:
        router = load_router()
        router.load("multilingual")
    except Exception as exc:
        reply({"ready": False, "ok": False, "error": "model load failed: %s" % exc})
        return 0

    reply({"ready": True, "ok": True, "model": "multilingual", "load_ms": int((time.time() - t0) * 1000)})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError as exc:
            reply({"ok": False, "error": "bad json: %s" % exc, "results": []})
            continue
        if not isinstance(request, dict):
            reply({"ok": False, "error": "request must be an object", "results": []})
            continue
        rid = request.get("id", "")
        items = request.get("items")
        if not isinstance(items, list):
            reply({"id": rid, "ok": False, "error": "items must be an array", "results": []})
            continue
        started = time.time()
        try:
            results = classify_items(router, items)
        except Exception as exc:  # pragma: no cover - classify_items is guarded
            reply({"id": rid, "ok": False, "error": "classify failed: %s" % exc, "results": []})
            continue
        reply({
            "id": rid,
            "ok": True,
            "model": "multilingual",
            "total_ms": int((time.time() - started) * 1000),
            "results": results,
        })
    return 0


if __name__ == "__main__":
    if "--serve" in sys.argv:
        sys.exit(serve())
    sys.exit(main())
