"""Build a traceable DR digest and its mechanical cross-check candidates."""

from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterable
from typing import Any

from .requirements_evidence import (
    COMPARISONS, HEADING, SHEET_NAMES, TEXT_INPUT, Evidence, Table, api_ids, blank,
    compact, first_table, label_key, markdown_table, markdown_tables, norm_key, pick, same_label, sections,
)

Fact = dict[str, str]
MESSAGE_ID = re.compile(r"\b(?:ERR|WRN|WAR|INF|CNF|CFM|MSG)[A-Z]{0,2}\d{3,}\b")
EVENT_ID = re.compile(r"\bEVT[_-][A-Z0-9]+(?:[_-][A-Z0-9]+)*\b", re.IGNORECASE)
MESSAGE_COLUMNS = ("Message ID", "Msg ID", "Message Code", "Error Code", "Error ID")
VAGUE = re.compile(r"\b(?:TBD|TBC|to be (?:confirmed|decided|defined|discussed)|as applicable|if applicable|if any|and so on|etc)(?=\W|$)", re.IGNORECASE)
UNSPECIFIED_LENGTH = re.compile(r"max(?:imum)?\s*(?:length|digits?|characters?)(?![^.;]*\d)", re.IGNORECASE)
DROP_SECTION = re.compile(r"^(?:revision history|change history|document history|(?:screen )?ux design|table of contents)$", re.IGNORECASE)
FIELD_SPEC = re.compile(
    r"^\s*[-*]?\s*([^:]{1,80}?)\s*:\s*Control\s*Type\s*=\s*([^;]+);\s*Mandatory\s*=\s*([^;]+)"
    r"(?:;\s*Default\s*Value\s*=\s*(.*))?$", re.IGNORECASE,
)


def distinct(values: Iterable[str]) -> list[str]:
    return list(dict.fromkeys(value for value in values if value))


def normal_id(value: str) -> str:
    return value.upper().replace("-", "_")


def ids(value: str, separator: str = r"[,;\s/]+") -> list[str]:
    return [item for item in re.split(separator, value) if not blank(item)]


def yes_no(value: str) -> str:
    value = value.strip()
    if blank(value):
        return ""
    if re.fullmatch(r"y|yes|true|mandatory|required|m", value, re.IGNORECASE):
        return "Y"
    if re.fullmatch(r"n|no|false|optional|o", value, re.IGNORECASE):
        return "N"
    if re.match(r"(?:c|conditional)\b", value, re.IGNORECASE):
        return "C"
    return value


def is_action(control: str) -> bool:
    return bool(re.search(r"button|link|icon", control, re.IGNORECASE) and
                not re.search(r"radio|group|toggle|check", control, re.IGNORECASE))


def records(table: Table | None, fields: dict[str, str]) -> list[Fact]:
    if table is None:
        return []
    return [
        {"line": str(line), **{field: pick(row, *aliases.split("|")) for field, aliases in fields.items()}}
        for line, row in table.records()
    ]


def extract_facts(sheet_tables: dict[str, list[Table]]) -> dict[str, list[Fact]]:
    item, api, data = (sheet_tables.get(key, []) for key in ("item", "api", "data"))
    fields = records(first_table(item, r"ui\s*components?"), {
        "id": "Component ID|Item ID", "label": "Field Name Eng|Field me Eng|Field Name|Field|Label|Item Name",
        "th": "Field Name Th|Field me Th|Field Name (TH)", "section": "Section", "control": "Field Type|Control Type|Type",
        "sequence": "Sequence|Seq|No", "placeholder": "Placeholder", "table": "Table Name", "column": "Column Name",
        "length": "Length", "editable": "Editable (Y/N)|Editable", "mandatory": "Mandatory (Y/N)|Mandatory",
        "format": "Format", "default": "Default Value|Default", "tooltip": "Tooltip",
        "description": "Description", "combo": "Combo API", "behavior": "Behavior|Behaviour",
    })
    events = records(first_table(item, r"ui\s*events?"), {
        "id": "Event ID", "type": "Event Type|Event|Event Name", "logic": "Processing Logic",
        "pre": "Pre Condition", "post": "Post Condition", "confirm": "Confirmation Required",
        "confirm_message": "Confirmation Message", "success": "Success Message", "error": "Error Message",
    })
    endpoints = records(first_table(api, r"api\s*endpoints?|^endpoints?"), {
        "id": "API ID", "name": "API Name", "method": "HTTP Method|Method", "path": "Path|Endpoint",
        "summary": "Summary|Description", "events": "Event ID|Event IDs",
    })
    combos = records(first_table(api, r"combo"), {
        "id": "Combo ID", "field": "Field Name", "control": "Control Type", "api": "API ID",
        "path": "Endpoint|Path", "method": "Method|HTTP Method", "params": "Request Params",
        "keys": "Response Key Value", "dependency": "Dependent On|Depends On",
        "default": "Default Logic", "error": "Error Handling", "remarks": "Remarks",
    })
    params = []
    for pattern in (r"request\s*body", r"query\s*param", r"path\s*param"):
        params += records(first_table(api, pattern), {
            "api": "API ID", "name": "Field Name|Param Name", "parent": "Parent Field", "type": "Data Type|Type",
            "format": "Format", "required": "Required", "minimum": "Min Length|Min", "maximum": "Max Length|Max",
            "lower": "Min Value", "upper": "Max Value", "pattern": "Pattern", "enum": "Enum Values",
            "default": "Default Value", "description": "Description",
        })
    return {
        "fields": [field for field in fields if field["label"]],
        "events": [event for event in events if event["id"] or event["logic"]],
        "endpoints": [endpoint for endpoint in endpoints if re.search(r"\d", endpoint["id"])],
        "combos": [combo for combo in combos if combo["id"] or combo["field"]],
        "params": [param for param in params if param["name"] and param["api"]],
        "errors": records(first_table(api, r"error\s*(?:responses?|codes?)"), {
            "id": "Error Code|Message ID|Code", "http": "HTTP Status", "text": "Error Message|Message",
            "description": "Description ENG|Description", "action": "Resolution",
        }),
        "enums": records(first_table(api, r"enum"), {"name": "Enum Name", "value": "Enum Value", "label": "Display Label|Label"}),
        "entities": records(first_table(data, r"db\s*entit|^entit"), {
            "id": "Entity ID", "table": "Table Name", "apis": "API IDs|API ID",
        }),
        "columns": records(first_table(data, r"db\s*columns?|^columns?"), {
            "entity": "Entity ID", "column": "Column Name", "type": "DB Type|Type", "length": "Length|Length h",
            "nullable": "Nullable", "mapping": "Maps To Field",
        }),
        "mappings": records(first_table(data, r"field.*mapping|api\s*field"), {
            "api": "API ID", "request": "Request Field", "response": "Response Field|Response",
            "entity": "Entity ID", "column": "DB Column",
        }),
    }


def field_constraints(field: Fact, facts: dict[str, list[Fact]]) -> tuple[Fact, Fact]:
    key = norm_key(field["label"])
    params = [item for item in facts["params"] if (name := norm_key(item["name"])).startswith(key) and len(name) - len(key) <= 4]
    request = next((item for item in params if norm_key(item["name"]) == key), params[0] if params else {})
    column = compact(re.sub(r"\(.*?\)", "", field["column"])).lower()
    entity = next((item["id"] for item in facts["entities"] if item["table"].lower() == field["table"].lower()), "")
    if field["table"] and column:
        for db in facts["columns"]:
            if db["column"].lower() == column and (not entity or db["entity"] == entity):
                return request, db
    keys = {key, norm_key(request.get("name", ""))}
    return request, next((db for db in facts["columns"] if db["mapping"] and norm_key(db["mapping"]) in keys), {})


def item_loc(field: Fact) -> str:
    return f'item-desc {field["id"] or field["label"]} (L{field["line"]})'


def message_table(table: Table) -> bool:
    return bool(set(map(norm_key, MESSAGE_COLUMNS)) & set(map(norm_key, table.header)))


def messages(page: list[str], tables: list[Table], facts: dict[str, list[Fact]]) -> dict[str, dict[str, Any]]:
    catalogue: dict[str, dict[str, Any]] = defaultdict(lambda: {"dr": [], "api": {}, "refs": []})
    for table in filter(message_table, tables):
        for entry in records(table, {
            "id": "|".join(MESSAGE_COLUMNS), "type": "Type|Message Type", "text": "Display Message|Log Message|Message|Error Message",
            "event": "Event", "cause": "Cause", "action": "Action",
        }):
            for key in MESSAGE_ID.findall(entry["id"]):
                catalogue[key]["dr"].append(entry)
    for entry in facts["errors"]:
        for key in MESSAGE_ID.findall(entry["id"]):
            catalogue[key]["api"] = entry
    refs: dict[str, str] = {}
    for line, value in enumerate(page, 1):
        for key in MESSAGE_ID.findall(value):
            refs.setdefault(key, f"dr-page L{line}")
    for key, locator in refs.items():
        catalogue[key]["refs"].append(locator)
    for kind, columns in (
        ("events", ("logic", "error", "success", "confirm_message")),
        ("combos", ("error", "default")),
        ("fields", ("behavior", "description")),
    ):
        for row in facts[kind]:
            for key in distinct(MESSAGE_ID.findall(" ".join(row[column] for column in columns))):
                catalogue[key]["refs"].append(row["id"] or row.get("label") or kind)
    return dict(sorted(catalogue.items()))


def candidate_checks(
    facts: dict[str, list[Fact]], evidence: Evidence, page_lines: list[str],
    page_tables: list[Table], catalogue: dict[str, dict[str, Any]],
) -> list[Fact]:
    candidates: list[Fact] = []

    def add(review: str, kind: str, topic: str, a: str, b: str = "") -> None:
        candidates.append({"review": review, "kind": kind, "topic": topic, "a": a, "b": b})

    def find_field(label: str) -> Fact | None:
        return next((field for field in fields if same_label(label, field["label"])), None)

    def default_key(value: str) -> str:
        return "" if blank(value) or value.lower() in ("blank", "empty", "''", '""') else label_key(value)

    fields, events, endpoints, combos, params, entities, mappings = (
        facts[group] for group in ("fields", "events", "endpoints", "combos", "params", "entities", "mappings")
    )
    page_text = label_key(" ".join(page_lines))
    rules = sections(page_lines)
    if fields:
        for line, text in enumerate(page_lines, 1):
            match = FIELD_SPEC.fullmatch(text)
            if not match:
                continue
            label, control, required, default = (compact(value) for value in match.groups())
            section = next((s.title for s in reversed(rules) if s.line <= line), "")
            loc = f'dr-page "{section}" L{line}'
            field = find_field(label)
            if field is None:
                add("dr_vs_item_desc", "conflict", f'DR field "{label}" has no Item_Desc component',
                    f"{loc}: {label} ({control})", "item-desc: no matching row")
                continue
            a, b = norm_key(control), norm_key(field["control"])
            if a not in b and b not in a:
                add("dr_vs_item_desc", "conflict", f'Control type of "{label}"', f"{loc}: {control}", f'{item_loc(field)}: {field["control"]}')
            a, b = yes_no(required), yes_no(field["mandatory"])
            if a and b and a != b and "C" not in (a, b):
                add("dr_vs_item_desc", "conflict", f'Mandatory flag of "{label}"', f"{loc}: Mandatory={required}",
                    f'{item_loc(field)}: Mandatory={field["mandatory"]}')
            if not is_action(control) and default_key(default) != default_key(field["default"]):
                add("dr_vs_item_desc", "conflict", f'Default value of "{label}"', f'{loc}: {default or "(blank)"}',
                    f'{item_loc(field)}: {field["default"] or "(blank)"}')
        for row in records(first_table(page_tables, "display order"), {"label": "Field Name|Field|Column Name"}):
            if row["label"] and find_field(row["label"]) is None:
                add("dr_vs_item_desc", "conflict", f'Display Order field "{row["label"]}" has no Item_Desc component',
                    f'dr-page Display Order L{row["line"]}', "item-desc: no matching row")
        buttons: list[str] = []
        for table in page_tables:
            if len(table.header) < 2 or not re.search(r"mode|section", table.header[0], re.IGNORECASE):
                continue
            if not any(re.search(r"button|mode", title, re.IGNORECASE) for title in table.parents):
                continue
            states = [cell for row in table.rows for cell in row[1:] if cell]
            if states and sum(bool(re.fullmatch(r"e|d|v|h|y|n|r|ro|-|\u2013|\u2014", state, re.IGNORECASE)) for state in states) / len(states) >= 0.6:
                buttons.extend(cell for cell in table.header[1:] if not re.fullmatch(r"Column\d+", cell, re.IGNORECASE))
        item_buttons = [field["label"] for field in fields if is_action(field["control"])]
        for button in distinct(buttons):
            if find_field(button) is None:
                add("dr_vs_item_desc", "conflict", f'Button "{button}" in the DR button-state table has no Item_Desc component',
                    f'dr-page Button Settings: "{button}"', "item-desc buttons: " + (", ".join(item_buttons) or "(none)"))
        unlisted = [label for label in item_buttons if not any(same_label(label, button) for button in buttons)]
        if buttons and unlisted:
            add("flow_consistency", "gap", "Item_Desc buttons with no column in the DR button-state table",
                "item-desc: " + ", ".join(unlisted), "dr-page Button Settings: " + ", ".join(distinct(buttons)))
        unmentioned = [field["label"] for field in fields if label_key(field["label"]) not in page_text]
        if unmentioned:
            add("dr_vs_item_desc", "gap", "Item_Desc components not mentioned anywhere on the DR page",
                "item-desc: " + ", ".join(unmentioned), "dr-page: no mention")
        mode = next((table for table in page_tables if "screenmode" in map(norm_key, table.header)
                     and "description" in map(norm_key, table.header)), None)
        mode_sections = distinct(row["section"] for row in records(mode, {"section": "Section"}))
        labels = [label_key(value) for value in mode_sections]
        for section in distinct(field["section"] for field in fields):
            if labels and not any(label_key(section) in label or label in label_key(section) for label in labels):
                add("dr_vs_item_desc", "conflict", f'Item_Desc section "{section}" is not a DR Screen Mode section',
                    f'item-desc Section "{section}"', "dr-page Screen Mode sections: " + ", ".join(mode_sections))

    no_length = []
    for field in fields:
        request, db = field_constraints(field, facts)
        required, api_required = yes_no(field["mandatory"]), yes_no(request.get("required", ""))
        if required and api_required not in ("", "C", required):
            add("rules_vs_workbook", "conflict", f'Required flag of "{field["label"]}"',
                f'{item_loc(field)}: Mandatory={field["mandatory"]}',
                f'api-map {request["api"]}.{request["name"]} L{request["line"]}: Required={request["required"]}; conditional?')
        if TEXT_INPUT.search(field["control"]) and yes_no(field["editable"]) != "N":
            ui, api, length = (value if value.isdecimal() else "" for value in
                               (field["length"], request.get("maximum", ""), db.get("length", "")))
            if not ui and not api and not re.search(r"date|time|picker|calendar", field["control"], re.IGNORECASE):
                no_length.append(field["label"] + (f' (DB {db["column"]}={length})' if length else ""))
            elif ui and (api or length) and ui != (api or length):
                other = f'api-map {request["api"]}.{request["name"]}: {api}' if api else f'data-map {db["entity"]}.{db["column"]}: {length}'
                add("rules_vs_workbook", "conflict", f'Max length of "{field["label"]}"', f"{item_loc(field)}: {ui}", other)
            pattern = request.get("pattern", "")
            if re.search(r"numeric|number", field["control"], re.IGNORECASE) and pattern and r"\d" not in pattern and "0-9" not in pattern:
                add("rules_vs_workbook", "conflict", f'Format of "{field["label"]}"', f'{item_loc(field)}: {field["control"]}',
                    f'api-map {request["api"]}.{request["name"]}: pattern {pattern}')
    if no_length:
        add("rules_vs_workbook", "gap", "Editable text inputs with no UI max length (DB length is not a UI rule)",
            "item-desc: " + ", ".join(no_length), "ask whether the UI enforces a max length")
    api_only = []
    for key, entry in catalogue.items():
        api, dr = entry["api"], entry["dr"]
        if not dr and not api:
            add("rules_vs_workbook", "gap", f"Message {key} is referenced but defined nowhere",
                "referenced by " + ", ".join(distinct(entry["refs"])), "no DR message table or api-map error row")
        elif not dr:
            api_only.append(key)
        elif api and dr[0]["text"] and api["text"] and label_key(dr[0]["text"]) != label_key(api["text"]):
            add("rules_vs_workbook", "conflict", f"Text of message {key}", f'dr-page L{dr[0]["line"]}: "{dr[0]["text"]}"',
                f'api-map error responses L{api["line"]}: "{api["text"]}"')
    if api_only and any(entry["dr"] for entry in catalogue.values()):
        add("rules_vs_workbook", "gap", "Messages defined only in the API workbook, not in the DR validation tables",
            "api-map: " + ", ".join(api_only), "dr-page: not listed")
    for section in rules:
        if not re.search(r"validat|operation|logic|rule|condition|behaviou?r|mode|button", section.title, re.IGNORECASE):
            continue
        for line in range(section.line + 1, section.body_end + 1):
            text = page_lines[line - 1].strip()
            if not text or text.startswith(("|", "#")):
                continue
            loc = f'dr-page "{section.title}" L{line}: {text[:160]}'
            if UNSPECIFIED_LENGTH.search(text):
                add("rules_vs_workbook", "gap", "Rule mentions a length/digit limit without a value", loc)
            elif VAGUE.search(text):
                add("rules_vs_workbook", "gap", "Vague rule wording", loc)
    for event in events:
        if VAGUE.search(event["logic"]):
            add("flow_consistency", "gap", f'Vague logic in {event["id"] or "event"}',
                f'item-desc {event["id"]} (L{event["line"]}): {event["logic"][:160]}')

    endpoint_ids = distinct(normal_id(endpoint["id"]) for endpoint in endpoints)
    if {"api", "data"} <= evidence.sheets.keys():
        data_ids = distinct(
            normal_id(key) for row in (*entities, *mappings)
            for key in api_ids(row.get("apis", row.get("api", ""))) if key.upper().startswith("API")
        )
        unknown = [key for key in data_ids if key not in endpoint_ids]
        unused = [key for key in endpoint_ids if key not in data_ids]
        if unknown:
            add("api_map_vs_data_map", "conflict", "API ids in DATA_MAP that are not in API_Endpoints",
                "data-map: " + ", ".join(unknown), "api-map endpoints: " + ", ".join(endpoint_ids))
        if unused:
            add("api_map_vs_data_map", "gap", "API endpoints with no DATA_MAP entity or field mapping",
                "api-map: " + ", ".join(unused), "data-map: not referenced")
        for entity in entities:
            listed = [normal_id(key) for key in api_ids(entity["apis"])]
            mapped = distinct(normal_id(row["api"]) for row in mappings if row["entity"] == entity["id"])
            missing = [key for key in mapped if key not in listed]
            if listed and missing:
                add("api_map_vs_data_map", "conflict", f'Entity {entity["id"]} ({entity["table"]}) API list disagrees with its field mappings',
                    f'data-map DB_Entity L{entity["line"]}: ' + ", ".join(listed), "data-map API_Field_DB_Mapping: also " + ", ".join(missing))
    api_names = distinct(key for row in (*endpoints, *combos, *entities, *mappings)
                         for key in api_ids(row.get("apis", row.get("api", row.get("id", "")))) if key.upper().startswith("API"))
    if len({"-" in key for key in api_names}) > 1:
        add("api_map_vs_data_map", "conflict", "API id format differs between sources", "ids: " + ", ".join(api_names[:8]), "use one id per API")
    combo_ids = distinct(normal_id(combo["id"]) for combo in combos)
    for field in fields:
        for key in api_ids(field["combo"]):
            if key.upper().startswith("CMB") and combo_ids and normal_id(key) not in combo_ids:
                add("api_map_vs_data_map", "conflict", f'Combo {key} on "{field["label"]}" is not defined in Combo_API_Definition',
                    item_loc(field), "api-map combos: " + ", ".join(combo_ids))
    for combo in combos:
        endpoint = next((row for row in endpoints if normal_id(row["id"]) == normal_id(combo["api"])), None)
        loc = f'api-map combo L{combo["line"]}'
        if combo["api"] and endpoint_ids and not endpoint:
            add("api_map_vs_data_map", "conflict", f'Combo {combo["id"]} uses API {combo["api"]}, which is not in API_Endpoints', loc)
        if endpoint and combo["path"] and endpoint["path"] and not endpoint["path"].split("?")[0].endswith(combo["path"].split("?")[0]):
            add("api_map_vs_data_map", "conflict", f'Combo {combo["id"]} endpoint differs from {combo["api"]}',
                f'{loc}: {combo["method"]} {combo["path"]}', f'api-map endpoint L{endpoint["line"]}: {endpoint["method"]} {endpoint["path"]}')
        if combo["field"] and fields and find_field(combo["field"]) is None:
            add("dr_vs_item_desc", "conflict", f'Combo {combo["id"]} field "{combo["field"]}" has no Item_Desc component', loc)
    enums: dict[str, set[str]] = defaultdict(set)
    for item in facts["enums"]:
        if item["name"] and item["value"]:
            enums[item["name"]].add(item["value"].upper())
    referenced = distinct(key.upper() for param in params for key in ids(param["enum"], r"[,;|\s]+"))
    if enums and referenced:
        unlinked = [name for name, values in enums.items() if not values.intersection(referenced)]
        undefined = [key for key in referenced if not any(key in values for values in enums.values())]
        if unlinked:
            add("api_map_vs_data_map", "gap", "Enum_Master groups not referenced by any request/query parameter",
                "api-map Enum_Master: " + ", ".join(unlinked), "referenced enum values: " + ", ".join(referenced))
        if undefined:
            add("api_map_vs_data_map", "gap", "Enum values used by parameters but missing from Enum_Master",
                "api-map params: " + ", ".join(undefined))

    event_ids = distinct(normal_id(event["id"]) for event in events)
    if event_ids:
        for endpoint in endpoints:
            missing = [key for key in ids(endpoint["events"]) if normal_id(key) not in event_ids]
            if missing:
                add("flow_consistency", "conflict", f'API {endpoint["id"]} names events that are not in UI Event',
                    f'api-map endpoint L{endpoint["line"]}: ' + ", ".join(missing), "item-desc events: " + ", ".join(event_ids))
        event_text = label_key(" ".join(f'{row["type"]} {row["logic"]}' for row in events))
        silent = [field["label"] for field in fields if is_action(field["control"]) and label_key(field["label"]) not in event_text]
        if silent:
            add("flow_consistency", "gap", "Buttons/links with no UI Event describing what they do",
                "item-desc: " + ", ".join(silent), "item-desc UI Event: no mention")
        for event in events:
            loc = f'item-desc {event["id"]} (L{event["line"]})'
            calls_api = re.search(r"save|submit|search|delete|update|create|load|export|upload|download", event["type"], re.IGNORECASE) or re.search(
                r"\b(?:call|invoke)s?\b[^.]*\bapi\b|\bAPI_", event["logic"], re.IGNORECASE
            )
            if calls_api and endpoints and not any(
                normal_id(event["id"]) in map(normal_id, ids(endpoint["events"])) for endpoint in endpoints
            ):
                add("flow_consistency", "gap", f'Event {event["id"]} ({event["type"]}) has no API in API_Endpoints.Event_ID',
                    loc, "confirm whether it calls an API")
            if event["confirm"].lower().startswith("y") and not event["confirm_message"] and not any(
                key.startswith("C") for key in MESSAGE_ID.findall(event["logic"])
            ):
                add("flow_consistency", "gap", f'Event {event["id"]} requires confirmation but names no confirmation message', loc)
        for key in distinct(EVENT_ID.findall(evidence.page)):
            if re.search(r"\d", key) and normal_id(key) not in event_ids:
                add("flow_consistency", "conflict", f"DR page names event {key}, which is not in UI Event", "dr-page")
    order = list(COMPARISONS)
    unique = {(row["review"], row["topic"], row["a"]): row for row in candidates}
    return [
        {"id": f"CHK-{i:02}", **row}
        for i, row in enumerate(sorted(unique.values(), key=lambda row: order.index(row["review"])), 1)
    ]


def identified_scope(
    page_lines: list[str], page_tables: list[Table], sheet_tables: dict[str, list[Table]], facts: dict[str, list[Fact]],
) -> dict[str, Any]:
    def section_text(pattern: str) -> str:
        for section in sections(page_lines):
            if re.search(pattern, section.title, re.IGNORECASE):
                return "\n".join(page_lines[section.line:section.end]).strip()
        return ""

    validations: list[Fact] = []

    def validation(rule: str, message: str, source: str) -> None:
        if rule and not re.search(r"(?:^|:\s*)n/?a\b|not stated in the business document|not applicable to this screen|this screen has no upload", rule, re.IGNORECASE):
            validations.append({"rule": rule, "message": message, "source": source})

    for table in page_tables:
        source = next((name for name in reversed(table.parents) if "validat" in name.lower()), "")
        if source:
            for row in records(table, {"event": "Event", "cause": "Cause", "message": "Display Message|Log Message|Message|Error Message"}):
                rule = ": ".join(filter(None, (row["event"], row["cause"])))
                validation(rule or row["message"], row["message"], f"dr-page:{source}")
    for section in sections(page_lines):
        if "validat" not in section.title.lower():
            continue
        for line in page_lines[section.line:section.end]:
            if bullet := re.match(r"\s*[-*]\s+(.+)", line):
                validation(bullet[1].strip(), "", f"dr-page:{section.title}")
    item_sheet = first_table(sheet_tables.get("item", []), r"ui\s*components?")
    item_source = "item-desc:" + (item_sheet.heading if item_sheet else "UI Components")
    for field in facts["fields"]:
        label = field["label"]
        if yes_no(field["mandatory"]) == "Y":
            validation(f"{label} is mandatory", "", f"{item_source}:mandatory")
        if TEXT_INPUT.search(field["control"]):
            if field["length"].isdecimal():
                validation(f'{label} max length {field["length"]}', "", f"{item_source}:length")
            if field["format"] and field["format"].lower() not in ("text", "string", "varchar", "alphanumeric"):
                validation(f'{label} format: {field["format"]}', "", f"{item_source}:format")
    event_sheet = first_table(sheet_tables.get("item", []), r"ui\s*events?")
    event_source = "item-desc:" + (event_sheet.heading if event_sheet else "UI Event")
    for event in facts["events"]:
        if "validat" in (event["logic"] + event["error"]).lower():
            validation((event["logic"] or event["error"])[:400], event["error"][:240], f'{event_source}:{event["id"]}')
    fields = records(first_table(page_tables, "display order"), {"label": "Field Name|Field|Field Name Eng", "section": "Section"})
    scope_fields = [{"label": row["label"], "section": row["section"], "source": source}
                    for rows, source in ((fields, "dr-page:Display Order"), (facts["fields"], item_source)) for row in rows if row["label"]]
    actions = [{"label": compact(f'{row["id"]} {row["type"]}'), "state": (row["logic"] or row["pre"])[:160], "source": event_source}
               for row in facts["events"]]
    for table in page_tables:
        if any(re.search(r"button (?:settings|state)", name, re.IGNORECASE) for name in table.parents):
            for row in table.rows:
                for label, value in zip(table.header[1:], row[1:]):
                    if value and not re.search(r"mode|section|description", label, re.IGNORECASE):
                        actions.append({"label": label, "state": value, "source": f"dr-page:{table.heading}"})
    endpoints = distinct(row["id"] for row in facts["endpoints"])
    if not endpoints:
        endpoints = distinct(key for row in (*facts["entities"], *facts["fields"], *facts["events"])
                             for key in api_ids(row.get("apis", row.get("combo", row.get("logic", "")))))
    access = first_table(page_tables, "access control")
    return {
        "objective": section_text("objective") or section_text("operation description"),
        "preCondition": section_text(r"pre[- ]condition"), "postCondition": section_text(r"post[- ]condition"),
        "fields": list({(f["label"].lower(), f["section"].lower()): f for f in reversed(scope_fields)}.values())[::-1],
        "actions": list({row["label"].lower(): row for row in reversed(actions) if row["label"]}.values())[::-1],
        "apis": [{"value": key, "source": "api-map" if facts["endpoints"] else "workbook reference"} for key in endpoints],
        "modes": [row for row in records(first_table(page_tables, "screen mode"), {
            "name": "Screen Mode|Mode", "section": "Section", "description": "Description",
        }) if row["name"]],
        "permissions": [dict(zip(access.header, row)) for row in access.rows] if access else [],
        "validations": list({(row["rule"].lower(), row["source"].lower()): row for row in validations}.values()),
    }


def page_logic(page_lines: list[str], page_tables: list[Table]) -> list[str]:
    headings = sections(page_lines)
    omitted: set[int] = set()
    for index, section in enumerate(headings):
        if DROP_SECTION.fullmatch(section.title):
            omitted.update(range(section.line, section.end + 1))
        elif index == 0 and section.level == 1:
            omitted.add(section.line)
            for table in page_tables:
                if section.line < table.start <= section.body_end and not message_table(table):
                    if "functionname" in (norm_key(value) for row in table.rows for value in row):
                        omitted.update(range(table.start, table.end + 1))
    notes: dict[int, str] = {}
    for table in filter(message_table, page_tables):
        notes[table.start] = f"_Message table (L{table.start}-{table.end}); see section 4._"
        omitted.update(range(table.start + 1, table.end + 1))
    lines = []
    for line, text in enumerate(page_lines, 1):
        if line in omitted:
            continue
        if line in notes:
            lines.append(notes[line])
        elif heading := HEADING.match(text):
            lines.append(f"{'#' * min(6, len(heading[1]) + 2)} {heading[2]} (L{line})")
        else:
            lines.append(re.sub(r"!\[[^\]]*\]\([^)]*\)", "", text).rstrip())
    return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip().splitlines()


def build_digest(evidence: Evidence, pack: dict[str, Any], changes: dict[str, Any]) -> tuple[str, list[Fact], dict[str, Any]]:
    page_lines = evidence.page.splitlines()
    page_tables = markdown_tables(evidence.page)
    sheet_tables = {key: markdown_tables(text) for key, text in evidence.sheets.items()}
    facts = extract_facts(sheet_tables)
    catalogue = messages(page_lines, page_tables, facts)
    candidates = candidate_checks(facts, evidence, page_lines, page_tables, catalogue)
    scope = identified_scope(page_lines, page_tables, sheet_tables, facts)
    identified, page = pack["identified"], pack["page"]
    lines = [f'# {pack["functionKey"]} - requirement digest', "",
             f'**{page.get("title", "")}** | DR v{page.get("version") or "?"} | {page.get("url", "")}', "",
             "Locators: `L<n>` is a line in the corresponding raw source. Read the digest, then open the named sources to confirm findings.", ""]
    if changes.get("summary"):
        lines += ["## 0. Changed since the previous fetch", "", *(f"- {change}" for change in changes["summary"]), ""]
        for name, diff in changes.get("details", {}).items():
            lines.append(f"- {name}: " + "; ".join(f"{key}: {', '.join(values)}" for key, values in diff.items() if values))
        lines.append("")

    field_rows = []
    for field in sorted(facts["fields"], key=lambda row: int(row["sequence"]) if row["sequence"].isdecimal() else 0):
        param, db = field_constraints(field, facts)
        lengths = " ".join(f"{key}:{value}" for key, value in (
            ("ui", field["length"]), ("api", param.get("maximum", "")), ("db", db.get("length", "")),
        ) if value.isdecimal())
        combo = next((item for item in facts["combos"] if normal_id(item["id"]) in map(normal_id, api_ids(field["combo"]))), None)
        options = "; ".join(filter(None, (combo["id"], f'{combo["api"]} {combo["method"]} {combo["path"]}'.strip(),
                                           combo["keys"], combo["dependency"], combo["default"], combo["error"]))) if combo else field["combo"]
        constraints = "; ".join(filter(None, (field["format"], param.get("pattern"), param.get("minimum"),
                                               param.get("enum"), f'api {param["name"]} req={param["required"] or "?"}' if param else "")))
        field_rows.append([f'{field["id"]} L{field["line"]}', field["label"], field["th"], field["section"], field["control"],
                           yes_no(field["mandatory"]), yes_no(field["editable"]), field["default"], field["placeholder"],
                           lengths, constraints, options, "; ".join(filter(None, (field["behavior"], field["description"], field["tooltip"])))])
    lines += ["## 1. Fields and controls (Item_Desc)", ""]
    lines += markdown_table(["ID", "Field", "TH", "Section", "Control", "Req", "Edit", "Default", "Placeholder",
                             "Length", "Format / API constraint", "Options", "Behavior / description"], field_rows) if field_rows else ["_No UI components extracted._", ""]
    lines += ["## 2. Events and processing logic (Item_Desc)", "", *markdown_table(
        ["Event", "Type", "Pre-condition", "Processing logic", "Post-condition", "Confirm / messages", "APIs (by Event_ID)"],
        [
            [f'{e["id"]} L{e["line"]}', e["type"], e["pre"], e["logic"], e["post"],
             "; ".join(f"{key.replace('_', ' ')}: {e[key]}" for key in ("confirm", "confirm_message", "success", "error") if e[key]),
             ", ".join(f'{a["id"]} {a["method"]} {a["path"]}' for a in facts["endpoints"]
                       if normal_id(e["id"]) in map(normal_id, ids(a["events"])))]
            for e in facts["events"]
        ],
    )]
    lines += ["## 3. Validation rules extracted onto the grill", "", *markdown_table(
        ["Rule", "Message", "Source"], ((v["rule"], v["message"], v["source"]) for v in scope["validations"])
    )]
    message_rows = []
    for key, entry in catalogue.items():
        api = entry["api"]
        dr = entry["dr"][0] if entry["dr"] else {}
        message_rows.append([key, dr.get("type"), "; ".join(filter(None, (dr.get("event"), dr.get("cause")))),
                             f'{dr["text"]} (L{dr["line"]})' if dr else "", dr.get("action") or api.get("action"),
                             f'{api["text"]} ({api["http"]})' if api else "", ", ".join(distinct(entry["refs"]))])
    lines += ["## 4. Message catalogue", "", *markdown_table(
        ["ID", "Type", "Event / cause", "DR text", "Action", "API-map text (HTTP)", "Referenced by"], message_rows
    )]
    lines += ["## 5. APIs, request parameters, and mappings", "", *markdown_table(
        ["API", "Method", "Path", "Events", "Purpose"], [
            [f'{a["id"]} L{a["line"]}', a["method"], a["path"], a["events"], a["summary"] or a["name"]]
            for a in facts["endpoints"]
        ],
    )]
    lines += markdown_table(
        ["API", "Parameter", "Parent", "Req", "Type / format", "Length", "Pattern / enum / range", "Default"],
        ([p["api"], f'{p["name"]} L{p["line"]}', p["parent"], p["required"], f'{p["type"]} {p["format"]}',
          f'{p["minimum"]} - {p["maximum"]}' if p["minimum"] or p["maximum"] else "",
          "; ".join(filter(None, (p["pattern"], p["enum"], p["lower"], p["upper"]))), p["default"]] for p in facts["params"]),
    )
    for key, title, columns in (
        ("combos", "Combo definitions", ["id", "field", "api", "path", "params", "keys", "dependency", "default", "error", "line"]),
        ("enums", "Enum definitions", ["name", "value", "label", "line"]),
        ("entities", "DATA_MAP entities", ["id", "table", "apis", "line"]),
        ("mappings", "DATA_MAP field mappings", ["api", "request", "response", "entity", "column", "line"]),
    ):
        if facts[key]:
            lines += [f"**{title}**", "", *markdown_table(columns, ([item[col] for col in columns] for item in facts[key]))]
    lines += ["## 6. DR page logic (history, images, and message tables excluded)", "", *page_logic(page_lines, page_tables), ""]
    lines += ["## 7. UX Design", "", "- Figma is not fetched in the testcase-review workflow."]
    lines += [f'- {s["id"]} "{s["title"]}" - `raw/images/{s["image"]}`' for s in identified.get("screens", [])]
    lines += ["", "## 8. Missing evidence", ""]
    lines += [f"- {name}" for name in identified.get("missing", [])] or ["_None reported by fetch._"]
    lines += ["", f"## 9. Cross-check candidates ({len(candidates)})", "",
              "Confirm each candidate as a conflict, gap, or dismissed finding. These checks do not replace the analyst's review.", ""]
    for key, title in COMPARISONS.items():
        lines += [f"### {key} - {title}", ""]
        lines += [f'- **{c["id"]}** [{c["kind"]}] {c["topic"]} - A: {c["a"]}' + (f' | B: {c["b"]}' if c["b"] else "")
                  for c in candidates if c["review"] == key] or ["_No mechanical findings._"]
        lines.append("")
    lines += ["## 10. Read map", "", "- `raw/page.md`: " + " | ".join(
        f"{s.title} L{s.line}-{s.end}" for s in sections(page_lines) if not DROP_SECTION.fullmatch(s.title)
    )]
    for key, tables in sheet_tables.items():
        lines.append(f"- `raw/sheets/{SHEET_NAMES[key]}`: " + " | ".join(f"{table.heading} L{table.start}-{table.end}" for table in tables))
    return "\n".join(lines) + "\n", candidates, scope
