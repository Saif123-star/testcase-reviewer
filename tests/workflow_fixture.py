"""Synthetic Confluence evidence shared by the Python workflow tests."""

import json
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from threading import Thread
from urllib.parse import urlsplit

from openpyxl import Workbook
from PIL import Image

KEY = "WCRM999901"
TITLE = f"[{KEY}] Example record"
PAGE_URL = f"https://fixture.invalid/wiki/spaces/QA/pages/123/{KEY}"
ITEM = "Item_Desc_Example.xlsx"
API = "API_DataMap_Details_Example.xlsx"
DATA = "DATA_MAP_Example.xlsx"


def xlsx(**sheets: list[tuple]) -> bytes:
    workbook = Workbook()
    workbook.remove(workbook.active)
    for name, rows in sheets.items():
        sheet = workbook.create_sheet(name)
        for row in rows:
            sheet.append(row)
    with BytesIO() as data:
        workbook.save(data)
        return data.getvalue()


def reviewed_workbook() -> bytes:
    return xlsx(
        Functional=[
            ("Test Case ID", "Test Case Title", "Expected Result"),
            ("FUN-001", "Valid submission", "Record saved"),
            ("FUN-002", "Required field", "Validation displayed"),
        ],
        Summary=[("Metric", "Value"), ("Cases", 2)],
    )


class FixtureEvidence:
    def __init__(self) -> None:
        self.requests: list[str] = []
        self.version = 1
        self.v2 = True
        self.saved_message = "Record saved."
        self.files = {
            ITEM: xlsx(**{"01_UI_Components": [
                ("Component ID", "Field Name Eng", "Field Type", "Mandatory (Y/N)", "Length"),
                ("COMP-01", "Customer Name", "Text Input", "N", 20),
            ]}),
            API: xlsx(**{"01_API_Endpoints": [
                ("API ID", "API Name", "Method", "Path", "Event ID"),
                ("API-001", "Save record", "POST", "/record", "EVT-01"),
            ]}),
            DATA: xlsx(**{"01_DB_Entities": [
                ("Entity ID", "Table Name", "API IDs"), ("ENT-1", "RECORD", "API-001"),
            ]}),
        }
        with BytesIO() as data, Image.new("RGB", (10, 10), "white") as image:
            image.save(data, format="PNG")
            self.files["save.png"] = data.getvalue()

    def attachment(self, title: str) -> dict:
        return {
            "id": title,
            "title": title,
            "version": {"number": self.version, "when": f"2025-01-0{self.version}"},
            "_links": {"download": f"/wiki/download/attachments/123/{title}"},
        }

    def route(self, target: str) -> dict | bytes | None:
        self.requests.append(target)
        parsed = urlsplit(target)
        if parsed.path in ("/wiki/api/v2/pages/123", "/wiki/rest/api/content/123"):
            if "/v2/" in parsed.path and not self.v2:
                return None
            return {
                "id": "123", "title": TITLE, "version": {"number": self.version},
                "space": {"key": "QA"}, "_links": {"webui": f"/wiki/spaces/QA/pages/123/{KEY}"},
                "body": {"storage": {"value": f"""
                    <h2>Objective</h2><p>Save a record.</p>
                    <h2>Customer form</h2>
                    <p>Customer Name: Control Type=Text Input; Mandatory=Y</p>
                    <p>{self.saved_message}</p>
                    <h2>UX Design</h2>
                    <h3>Save record</h3>
                    <ac:image><ri:attachment ri:filename="save.png"/></ac:image>
                    <h2>Specifications</h2>
                    <ac:link><ri:attachment ri:filename="{ITEM}"/></ac:link>
                    <ac:link><ri:attachment ri:filename="{API}"/></ac:link>
                """}},
            }
        if parsed.path == "/wiki/rest/api/content/search":
            return {"results": [{"id": "123", "title": TITLE, "version": {"number": self.version}}]}
        if parsed.path == "/wiki/api/v2/pages/123/attachments" and self.v2:
            if "cursor=2" in parsed.query:
                return {"results": [self.attachment(title) for title in (ITEM, API)]}
            return {
                "results": [self.attachment("save.png"), self.attachment("Item_Desc_Old.xlsx")],
                "_links": {"next": "/wiki/api/v2/pages/123/attachments?cursor=2"},
            }
        if parsed.path == "/wiki/rest/api/content/123/child/attachment":
            return {"results": [self.attachment(title) for title in ("save.png", ITEM, API)]}
        if parsed.path == f"/rest/api/3/issue/{KEY}":
            return {"fields": {"attachment": [
                {"id": 321, "filename": DATA, "content": "/rest/api/3/attachment/content/321"},
            ]}}
        if parsed.path == "/rest/api/3/attachment/content/321":
            return self.files.get(DATA)
        if parsed.path.startswith("/wiki/download/attachments/123/"):
            return self.files.get(parsed.path.rsplit("/", 1)[-1])
        return None


@contextmanager
def serve_confluence():
    evidence = FixtureEvidence()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            body = evidence.route(self.path)
            if body is None:
                self.send_error(404)
                return
            content_type = "image/png" if self.path.endswith(".png") else "application/octet-stream"
            if isinstance(body, dict):
                body = json.dumps(body).encode()
                content_type = "application/json"
            self.send_response(200)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/wiki", evidence
        finally:
            server.shutdown()
            worker.join()
