"""Check product -> print dialog routing with offline Firebase and no printer."""
from pathlib import Path
from urllib.parse import urlparse
import re
from playwright.sync_api import sync_playwright

root = Path("public").resolve()
sdk = (root / "js/firebase.js").read_text()
symbols = re.search(r"export \{([^}]+)", sdk)[1].split(",")
stub = """
export const db={}, auth={}, functions={}, app={}, getAIInstance=()=>null;
export class GoogleAuthProvider {addScope(){} setCustomParameters(){}}
export const onAuthStateChanged=(_,cb)=>queueMicrotask(()=>cb({uid:'qa',displayName:'QA'}));
const profile={exists:()=>true,data:()=>({status:'approved',active:true,role:'admin'}),
  docs:[],empty:true,forEach(){},docChanges:()=>[]};
export const getDoc=async()=>profile, getDocs=async()=>profile;
export const onSnapshot=(_,cb)=>{queueMicrotask(()=>cb(profile));return ()=>{}};
"""
for symbol in map(str.strip, symbols):
    if symbol and not re.search(rf"\b{symbol}\b", stub):
        stub += f"export const {symbol}=async()=>{{}};\n"


def route(r):
    u = urlparse(r.request.url)
    if u.hostname != "localhost":
        return r.abort()
    name = "labels.html" if u.path == "/labels" else u.path.lstrip("/")
    f = (root / name).resolve()
    if not f.is_relative_to(root) or not f.is_file():
        return r.fulfill(status=404, body="")
    if name == "js/firebase.js":
        return r.fulfill(body=stub, content_type="text/javascript")
    if name == "js/app.js":
        extra = """window.loadProduct=()=>{
          products=[{id:'tea',name:'紅茶',barcode:'QA123',price:25,cost:10,stock:8}];
          rebuildProductIndexes();renderAdmin();
        };"""
    elif name == "js/labels/labels-app.js":
        extra = "window.labelState=()=>({name:template.name,rows:dbRecords,objects:template.objects});"
    else:
        return r.fulfill(path=f)
    r.fulfill(body=f.read_text() + "\n" + extra, content_type="text/javascript")


with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path="/usr/bin/chromium")
    ctx = browser.new_context(service_workers="block", has_touch=True)
    ctx.route("**/*", route)
    page = ctx.new_page()
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda error: errors.append(error))
    for width in [1280, 390]:
        page.set_viewport_size({"width": width, "height": 850})
        for choice, title in [("shelf_small", "貨架小卡"), ("shelf_large", "貨架大卡"), ("barcode", "條碼")]:
            page.goto("http://localhost/index.html")
            page.click('#nav-admin a:visible, .mobile-nav-btn[data-page="admin"]:visible')
            page.click('.admin-tab[data-tab="products"]')
            if choice == "shelf_small":
                category = page.locator("#cms-cat-filter")
                category.tap() if width == 390 else category.click()
                page.locator(".fy-option", has_text="飲品類").click()
                assert category.input_value() == "飲品類"
                category.press("Enter")
                page.keyboard.press("Home")
                page.keyboard.press("Enter")
                assert category.input_value() == ""
                page.click('.admin-tab[data-tab="purchases"]')
                page.evaluate("""() => {
                  const field = document.querySelector('#batch-product');
                  for (let i=1;i<=20;i++) field.add(new Option('茶葉'+i, 'p'+i));
                }""")
                page.click("#batch-product")
                page.fill(".fy-search", "茶葉17")
                page.keyboard.press("Enter")
                assert page.input_value("#batch-product") == "p17"
                page.evaluate("document.querySelector('#supplier-datalist').append(new Option('茶莊','茶莊'))")
                page.fill("#batch-supplier", "茶")
                page.locator(".fy-option", has_text="茶莊").click()
                assert page.input_value("#batch-supplier") == "茶莊"
                page.click('.admin-tab[data-tab="products"]')
            page.evaluate("loadProduct()")
            control = page.locator('[data-printlabel="tea"]')
            assert control.evaluate("el=>el.tagName") == "BUTTON", control.evaluate("el=>el.outerHTML")
            control.scroll_into_view_if_needed()
            assert control.is_visible()
            if choice == "shelf_small":
                control.click()
                page.keyboard.press("Escape")
                assert not page.locator(".fy-choice-panel").count()
            control.tap() if width == 390 else control.click()
            rect = page.locator(".fy-choice-panel").bounding_box()
            assert rect["x"] >= 0 and rect["x"] + rect["width"] <= width
            page.get_by_role("menuitem", name=re.compile(title)).click()
            page.wait_for_url("**/labels")
            page.locator("#modal-print").wait_for(state="visible")
            if choice == "barcode":
                page.click("#pr-dpi")
                page.locator(".fy-option", has_text="600 dpi").click()
                assert page.input_value("#pr-dpi") == "600"
                assert page.locator("#modal-print").is_visible()
            state = page.evaluate("labelState()")
            assert len(state["rows"]) == 1
            row = state["rows"][0]
            assert row["product_name"] == "紅茶" and row["barcode"] == "QA123", row
            assert int(row["print"]) == (3 if choice == "barcode" else 1)
            if choice == "barcode":
                assert not state["name"].startswith("貨架")
                assert any(obj["type"] == "barcode" for obj in state["objects"])
            else:
                assert state["name"].startswith(title), state["name"]
            assert not errors, errors
            print(width, title, state["name"], row["print"], flush=True)
    browser.close()
