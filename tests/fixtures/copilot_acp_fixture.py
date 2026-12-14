"""A subprocess that implements the ACP turns exercised by the browser tests."""

import json
import re
import sys
import time
from pathlib import Path

KEY = "WCRM999901"
SESSION = "fixture-session"
LIGHT = "synthetic-light"
RECOMMENDATION = "Verify the saved record after submitting."


def send(**message):
    print(json.dumps({"jsonrpc": "2.0", **message}), flush=True)


def write(path: Path, payload):
    with path.open("x", encoding="utf-8") as file:
        json.dump(payload, file)


def model(value):
    return {
        "id": "model", "currentValue": value, "options": [
            {"value": "auto", "name": "Auto"},
            {"value": LIGHT, "name": "Synthetic Light", "_meta": {"copilotEnablement": "enabled"}},
            {"value": "disabled-model", "name": "Disabled", "_meta": {"copilotEnablement": "disabled"}},
        ],
    }


def report_payload():
    return {
        "function_key": KEY,
        "dr_title": "Example record",
        "overall_assessment": "The save journey is covered, but the result needs a stronger assertion.",
        "summary": {"requirements_reviewed": 35, "requirements_covered": 34, "gap_count": 1},
        "coverage": [
            {"requirement": "Verify the record identifier.", "source": "DECISION-001",
             "status": "partial", "testcase_ids": ["FUN-001"]},
            *[
                {"requirement": f"Verify synthetic requirement {number}.", "source": f"DR L{number}",
                 "status": "covered", "testcase_ids": ["FUN-002"]}
                for number in range(1, 35)
            ],
        ],
        "gaps": [
            {"id": "GAP-001", "severity": "High", "category": "Functional",
             "description": "The testcase does not verify the saved record's identifier.",
             "requirement_evidence": "DECISION-001 requires the saved record.",
             "testcase_evidence": "FUN-001 checks only the confirmation.",
             "affected_testcase_ids": ["FUN-001"], "recommendation": RECOMMENDATION},
        ],
    }



def output_json(payload):
    send(method="session/update", params={"sessionId": SESSION, "update": {
        "sessionUpdate": "agent_message_chunk",
        "content": {"type": "text", "text": json.dumps(payload)},
    }})


def worker_findings(root, trace, prompt, number):
    attempts = list(trace.parent.glob(f"worker-{number}-*.started"))
    attempt = len(attempts) + 1
    (trace.parent / f"worker-{number}-{attempt}.started").touch(exist_ok=False)
    deadline = time.monotonic() + 5
    while len(list(trace.parent.glob("worker-*-1.started"))) != 3:
        assert time.monotonic() < deadline, "Three workers never overlapped."
        time.sleep(0.02)
    if "--pause-workers" in sys.argv:
        return None

    assert "create" not in sys.argv and "edit" not in sys.argv
    assert not any(arg.startswith("--allow-tool=write(") for arg in sys.argv)
    answers = json.loads((root / "review-answers.json").read_text(encoding="utf-8"))["questions"]
    parsed = json.loads((root / KEY / "input" / "reviewed_testcases.json").read_text(encoding="utf-8"))
    assert parsed["testcase_ids"] == ["FUN-001", "FUN-002"]
    assert answers[0]["answer"] == "Save."
    follow_ups = [item["answer"] for item in answers[1]["clarifications"]]
    assert follow_ups[0] == "The saved record."
    assigned = json.loads(re.search(r"^Assigned requirements: (.+)$", prompt, re.M)[1])
    dependency = ["DECISION-001"] if number in (1, 2) else []
    result = {"coverage": [], "gaps": [], "questions": [], "decision_ids": dependency}
    if number == 1 and not follow_ups[1:]:
        result["questions"] = [{"id": "DECISION-001", "question": "Which value identifies it?"}]
        return result

    payload = report_payload()
    for row in assigned:
        index = int(row["id"].split("-")[1]) - 1
        item = payload["coverage"][index]
        result["coverage"].append({
            "requirement_id": row["id"], "source": item["source"],
            "status": item["status"], "testcase_ids": item["testcase_ids"],
        })
    if number == 2 and result["coverage"] and (attempt == 1 or "--fail-worker" in sys.argv):
        result["coverage"][0]["testcase_ids"] = ["UNKNOWN-001"]
    if number in (1, 3):
        gap = {**payload["gaps"][0], "requirement_id": "REQ-001" if number == 1 else None}
        result["gaps"].append(gap)
    return result

def main():
    def argument(flag):
        return sys.argv[sys.argv.index(flag) + 1]

    root = Path(argument("--add-dir"))
    agent = argument("--agent")
    trace = Path(sys.argv[1])
    if any(arg.endswith("model-selection.json)") for arg in sys.argv) or agent != "Review Testcase Gaps":
        trace.write_text(str(root), encoding="utf-8")
    worker = None
    pending = None
    phase = 0
    model_selected = False
    for line in sys.stdin:
        rpc = json.loads(line)
        method, params = rpc.get("method"), rpc.get("params", {})
        request = rpc.get("id")
        if method == "initialize":
            assert params["protocolVersion"] == 1
            send(id=request, result={"protocolVersion": 1})
        elif method == "session/new":
            assert Path(params["cwd"]) == Path.cwd()
            send(id=request, result={"sessionId": SESSION, "configOptions": [
                {"id": "agent", "currentValue": agent}, model("auto"),
            ]})
        elif method == "session/set_config_option":
            assert params == {"sessionId": SESSION, "configId": "model", "value": LIGHT}
            model_selected = True
            send(id=request, result={"configOptions": [model(LIGHT)]})
        elif method == "session/prompt":
            assert params["sessionId"] == SESSION
            prompt = params["prompt"][0]["text"]
            if agent != "Review Testcase Gaps":
                pending = request
                send(method="session/update", params={"sessionId": SESSION, "update": {
                    "sessionUpdate": "tool_call", "toolCallId": "read-evidence", "title": "Read evidence",
                    "rawInput": {"path": "synthetic.md"},
                }})
                send(id="permission", method="session/request_permission", params={
                    "sessionId": SESSION, "toolCall": {"toolCallId": "read-evidence"},
                    "options": [
                        {"optionId": "allow", "name": "Allow once", "kind": "allow_once"},
                        {"optionId": "reject", "name": "Reject", "kind": "reject_once"},
                    ],
                })
                continue
            if "PHASE=model-selection" in prompt:
                assert phase == 0 and LIGHT in prompt and "disabled-model" not in prompt
                assert not list(root.rglob("*.xlsx"))
                assert "--deny-tool=read(*.xlsx)" in sys.argv and "shell" not in sys.argv
                write(root / "model-selection.json", {
                    "model": LIGHT, "complexity": "low", "rationale": "One short save journey.",
                })
            elif "PHASE=requirements" in prompt:
                assert phase == 1 and model_selected and not list(root.rglob("*.xlsx"))
                register = {
                    "confirmed_journeys": ["Submit a record."], "evidence_limits": [],
                    "questions": [
                        {"id": "CONFLICT-001", "topic": "Button label", "evidence_a": "DR: Save.",
                         "evidence_b": "Mockup: Submit.", "impact": "Testcase button assertion differs.",
                         "question": "Which label is used?"},
                        {"id": "DECISION-001", "topic": "After save", "evidence_a": "DR: Record saved.",
                         "evidence_b": "Mockup: No next screen.", "impact": "Cannot verify destination.",
                         "question": "What opens after save?"},
                    ],
                }
                if "--register-as-output" in sys.argv:
                    send(method="session/update", params={"sessionId": SESSION, "update": {
                        "sessionUpdate": "agent_message_chunk",
                        "content": {"type": "text", "text": json.dumps(register)},
                    }})
                else:
                    write(root / "requirements-register.json", register)
            elif "PHASE=review-plan" in prompt:
                assert phase >= 2 and model_selected and not list(root.rglob("*.xlsx"))
                answers = json.loads((root / "review-answers.json").read_text(encoding="utf-8"))["questions"]
                assert answers[0]["answer"] == "Save."
                follow_ups = answers[1]["clarifications"]
                if not follow_ups:
                    write(root / "parallel-review-plan.json", {
                        "requirements": [],
                        "questions": [{"id": "DECISION-001", "question": "Which record opens?"}],
                    })
                else:
                    assert [item["answer"] for item in follow_ups] == ["The saved record."]
                    coverage = report_payload()["coverage"]
                    if "--small-plan" in sys.argv:
                        coverage = coverage[:1]
                    output_json({
                        "requirements": [{"journey": "Save record", "requirement": row["requirement"],
                                          "source": row["source"]} for row in coverage],
                        "questions": [],
                    })
            elif "PHASE=parallel-testcases" in prompt:
                assert phase == 0 and model_selected
                worker = int(re.search(r"worker ([1-3]) of 3", prompt)[1])
                result = worker_findings(root, trace, prompt, worker)
                if result is None:
                    continue
                output_json(result)
            else:
                assert "PHASE=testcases" in prompt and phase >= 2
                answers = json.loads((root / "review-answers.json").read_text(encoding="utf-8"))["questions"]
                parsed = json.loads((root / KEY / "input" / "reviewed_testcases.json").read_text(encoding="utf-8"))
                assert parsed["testcase_ids"] == ["FUN-001", "FUN-002"]
                assert answers[0]["answer"] == "Save." and not answers[0]["clarifications"]
                assert answers[1]["answer"] == "The detail page."
                follow_ups = answers[1]["clarifications"]
                if phase == 2:
                    assert not follow_ups
                    write(root / "clarification-requests.json", {
                        "questions": [{"id": "DECISION-001", "question": "Which record opens?"}],
                    })
                elif phase == 3:
                    assert [item["answer"] for item in follow_ups] == ["The saved record."]
                    write(root / "clarification-requests.json", {
                        "questions": [{"id": "DECISION-001", "question": "Which value identifies it?"}],
                    })
                else:
                    assert phase == 4 and [item["answer"] for item in follow_ups] == [
                        "The saved record.", "The generated identifier.",
                    ]
                    write(root / KEY / "artifact" / "gap_report.json", report_payload())
            phase += 1
            send(id=request, result={"stopReason": "end_turn"})
        elif request == "permission":
            assert rpc["result"] == {"outcome": {"outcome": "selected", "optionId": "reject"}}
            send(id="question", method="elicitation/create", params={
                "sessionId": SESSION, "message": "Confirm the source.",
                "requestedSchema": {"type": "object", "properties": {"source": {"type": "string"}}},
            })
        elif request == "question":
            assert rpc["result"] == {"action": "accept", "content": {"source": "DR"}}
            send(id=pending, result={"stopReason": "end_turn"})
        elif method == "session/cancel":
            assert params["sessionId"] == SESSION
            if worker is not None:
                (trace.parent / f"worker-{worker}.cancelled").touch(exist_ok=False)
        else:
            raise AssertionError(f"Unexpected ACP message: {rpc}")


if __name__ == "__main__":
    main()
