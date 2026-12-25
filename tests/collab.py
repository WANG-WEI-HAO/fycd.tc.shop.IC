"""Guest-mode test using local Univer bundles and an offline Firebase stub."""
from playwright.sync_api import sync_playwright
from pathlib import Path
from urllib.parse import urlparse
import re

root = Path("public").resolve()
sdk = (root / "js/firebase.js").read_text()
exports = re.search(r"export \{([^}]+)", sdk)[1].strip().split(",")
mock = (
    "export const db={},auth={},"
    + ",".join(
        k.strip() + "=()=>{}" for k in exports if k.strip() != "onAuthStateChanged"
    )
    + ",onAuthStateChanged=(_,cb)=>queueMicrotask(()=>cb(null));"
)


def route(r):
    u = urlparse(r.request.url)
    if u.hostname != "localhost":
        return r.abort()
    path = u.path.strip("/")
    if path in ["docs", "sheets"]:
        path += ".html"
    f = (root / path).resolve()
    if not f.is_relative_to(root) or not f.is_file():
        return r.fulfill(status=404, body="")
    if path == "js/firebase.js":
        return r.fulfill(body=mock, content_type="text/javascript")
    if path.endswith("-app.js"):
        return r.fulfill(
            body=f.read_text() + "\nwindow.probe={collab,get api(){return univerAPI}};",
            content_type="text/javascript",
        )
    r.fulfill(path=f)


with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/chromium")
    for name in ["docs", "sheets"]:
        ctx = b.new_context(service_workers="block")
        ctx.route("**/*", route)
        pages = [ctx.new_page(), ctx.new_page()]
        errors = []
        for page in pages:
            page.on("pageerror", lambda error: errors.append(error))
            page.on(
                "console", lambda m: print(m.text[:180]) if m.type == "error" else None
            )
            page.goto("http://localhost/" + name)
            page.wait_for_function("window.probe?.api", timeout=7000)
        a, c = pages
        a.wait_for_function("probe.collab.getPeers().length>0", timeout=5000)
        print(name, "both editors ready, peer visible", flush=True)
        a.wait_for_timeout(3000)
        if name == "sheets":
            a.evaluate(
                "probe.api.getActiveWorkbook().getActiveSheet().getRange(1,1).setValue('test123');void 0"
            )
            c.wait_for_function(
                "probe.api.getActiveWorkbook().getActiveSheet().getRange(1,1).getValue()==='test123'",
                timeout=10000,
            )
        else:
            a.bring_to_front()
            canvas = a.locator("#univer-doc-container canvas").first
            canvas.click(position={"x": 500, "y": 170}, force=True)
            a.keyboard.type("test123")
            a.wait_for_function(
                "probe.api.getActiveDocument().save().body.dataStream.includes('test123')",
                timeout=5000,
            )
            c.wait_for_function(
                "probe.api.getActiveDocument().save().body.dataStream.includes('test123')",
                timeout=10000,
            )
        assert not errors, errors
        print(name, "sync passed", flush=True)
        ctx.close()
    b.close()
