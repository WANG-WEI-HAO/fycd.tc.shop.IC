"""Authenticated editor test using local Univer bundles and an offline Firebase stub."""
from playwright.sync_api import sync_playwright
from pathlib import Path
from urllib.parse import urlparse
import re

root = Path("public").resolve()
sdk = (root / "js/firebase.js").read_text()
exports = re.search(r"export \{([^}]+)", sdk)[1].strip().split(",")
mock = Path("tests/collab-firebase.js").read_text()
for symbol in map(str.strip, exports):
    if symbol and not re.search(rf"export (?:function|const) {symbol}\b", mock):
        mock += f"\nexport const {symbol}=()=>{{}};"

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
            body=f.read_text() + "\nwindow.probe={collab,createCollabController,get api(){return univerAPI}};",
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
            # Opening the editors must not publish their starter data.
            assert a.evaluate("!localStorage.getItem('qa/collab_docs/sheets_erp_main')")
            # Model an unmounted viewport in the background tab.
            c.evaluate("""() => {
              const sheet = probe.api.getActiveWorkbook().getActiveSheet();
              Object.getPrototypeOf(sheet).getScrollState = () => {
                window.scrollUnavailable = true;
                throw new Error('viewport not ready');
              };
            }""")
            a.bring_to_front()
            a.evaluate(
                "probe.api.getActiveWorkbook().getActiveSheet().getRange(1,1).setValue('test123');void 0"
            )
            c.wait_for_function(
                "probe.api.getActiveWorkbook().getActiveSheet().getRange(1,1).getValue()==='test123'",
                timeout=30000, polling=200,
            )
            assert c.evaluate("window.scrollUnavailable")
            c.wait_for_timeout(1800)
            assert c.evaluate("probe.api.getActiveWorkbook().getActiveSheet().getRange(1,1).getValue()") == "test123"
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
                timeout=30000, polling=200,
            )
        # Simulate a concurrent commit between the initial attempt and retry.
        assert a.evaluate("""async () => {
          const collab = probe.createCollabController({kind:"doc",initialRoomId:"doc_retry"});
          collab.setAuthContext({user:{uid:'tester'},isApproved:true,canEditDoc:true});
          let rev = 0;
          const writes = [];
          const tx = {
            get: async () => ({exists:()=>rev>0,data:()=>({rev})}),
            set: (_,data) => writes.push(data.rev),
            update: (_,data) => writes.push(data.rev)
          };
          window.transaction = fn => fn(tx);
          if (await collab.pushSnapshot({name:'first'}) !== 'ok') return false;
          rev = 1;
          window.transaction = async fn => {
            await fn(tx);
            rev = 2;
            return fn(tx);
          };
          for (let i=0; i<2; i++) {
            try { await collab.pushSnapshot({name:'stale'}); return false; }
            catch (e) { if (!e.message.includes('版本衝突')) throw e; }
          }
          return writes.join() === '1,2';
        }""")
        assert not errors, errors
        print(name, "sync passed", flush=True)
        ctx.close()
    b.close()
