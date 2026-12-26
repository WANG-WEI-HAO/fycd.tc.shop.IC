# 崇元福利社智慧核

[![Version](https://img.shields.io/badge/version-v1.34.6-0284c7)](./public/version.json)
[![Firebase Hosting](https://img.shields.io/badge/Firebase-Hosting%20%2B%20Firestore-ffca28)](https://fycd-tc-shop-ic.web.app)
[![PWA](https://img.shields.io/badge/PWA-Offline%20Ready-10b981)](./public/manifest.json)

> **目前版本：`v1.34.6`** ｜ 線上入口：<https://fycd-tc-shop-ic.web.app> ｜ 線上圖文說明書：<https://fycd-tc-shop-ic.web.app/guide.html>

站內下拉欄位共用自訂選單，超過 10 個選項可搜尋，方向鍵移動、Enter 選取、Esc 關閉。供應商與印表機名稱可從建議選擇或直接輸入。

在「進銷存管理 → 庫存」直接點商品列的「印標籤」，選擇「條碼標籤」、「貨架小卡」或「貨架大卡」即可帶入該商品並開啟列印設定。批次列印仍使用勾選後的工具列。

v1.34.4 修正部分退貨後的應收餘額、分價進貨與試算表同步。結帳、沖銷、部分退貨使用交易碼查重。

**升級順序** 先部署並驗證三個 Cloud Functions，再發布 Hosting。後端將請求與結果寫入僅伺服器可用的 `pos_requests` 集合，需納入資料保留與備份計畫。舊客戶端沒有交易碼，更新後請重新載入所有收銀分頁。若遇到「結果待核對」，先查單，切勿換機重送。相同分頁以相同內容重試會沿用原交易碼，關閉分頁後不保留。

進貨草稿保留各單價，入帳依商品合計數量與加權成本，分價明細附於備註。試算表只更新變動欄位，庫存變更需確認並記錄異動。每批最多六項，部分批次成功後若發生衝突，請先核對已寫入項目。

**崇元福利社智慧核** 是一套專為門市與福利社打造的雲端高併發 **POS 收銀、進銷存管理與相容 BarTender `.btw` 條碼標籤設計套印平台**，結合 Firebase Cloud Firestore 原子交易、Vertex AI（Gemini）智慧拍照辨識、多廠牌條碼列印（預設 `TSC TTP-345`）與 Progressive Web App（PWA）跨裝置體驗。

---

## 歷史交易核對

在專案根目錄執行 `node scripts/audit-sales.mjs <匯出檔路徑>`。工具只讀取本機 JSON 的銷售清單，列出退款金額、件數、全退毛利與 30 秒內同機相似交易等待查項目。請核對原始憑證，切勿直接按清單調帳。匯出僅含當時已載入的資料，請先確認資料範圍與筆數，並妥善保管檔案。

## 核心功能模組

### 1. 高併發 POS 收銀台（`/pos`）
- **5 台以上 POS 同步併發防撞單**：採用 Firestore `runTransaction` 原子交易扣減庫存與配發流水單號（銷售 `S-YYYYMMDD-NNN`、進貨 `P-YYYYMMDD-NNN`、退貨 `R-YYYYMMDD-NNN`）。
- **極速掃碼與防誤觸快速選單**：記憶體 `Map` `O(1)` 條碼索引、USB 掃碼槍／手機相機掃碼、支援單品折扣（打折 `%`／折價 `NT$`／自訂價）與整單折讓。
- **跨機台保留訂單（`held_orders`）**：一鍵暫存未結帳購物車，任一收銀機台皆可即時叫回結帳（原子交易防重複取單）。
- **多元付款與結帳憑證**：支援現金（自動找零與自訂毛玻璃數字鍵盤）、轉帳、記帳（綁定記帳對象與應收未結核銷），結帳後可一鍵 **複製明細（傳 LINE）** 或 **列印明細（80mm）**。
- **Vertex AI 拍照智慧辨識**：整合 Firebase AI Logic（Vertex AI Gemini 模型 + App Check 防護），拍照即可自動辨識商品或進貨單明細。

### 2. 進銷存管理與財務內控（`/admin/*`）
- **營運總覽與日結關帳（`/admin/overview`）**：即時毛利、近 14 日營收趨勢 SVG 圖表、付款佔比、月份報表與熱銷 Top 10、開班備用金／實點現金長短款核對與關帳存檔。
- **庫存（`/admin/products`）**：支援 **勾選現有商品一鍵套印「貨架小卡（130.7×27.8mm）」、「貨架大卡（130.7×40.75mm）」與「條碼貼紙」**、**自由批次匯入（`.csv / .xlsx / .xls / .json` 含範例檔下載、中英文欄位辨識、即時預覽與重複條碼處理）**、移動加權平均成本、安全庫存警示、低庫存叫貨清單（一鍵複製傳 LINE／匯出 CSV）、掃碼補綁條碼，以及 **最高權限（`admin`）專用之多選批次刪除與整批清空資料（庫存／進貨／銷售頁籤皆有「🗑 清除…」快捷按鈕，須輸入「確認清空」並通過自訂紅框視窗二次確認；清空後保留欄位表頭並支援可選「商品庫存數量歸零」，涵蓋商品／供應商／銷售／進貨／盤點／日結計數器／保留訂單，雙重鎖定 `firestore.rules`）**。
- **整批進貨與應付管理（`/admin/purchases`）**：多品項整批原子入庫、進貨頁直接 **`+ 新增商品`（含掃到新條碼自動開窗建檔並帶入入庫）**、供應商應付未結彙總與核銷、進貨單紅字作廢沖銷、入庫完成一鍵套印條碼標籤並回寫列印狀態。
- **銷售明細與退貨沖銷（`/admin/sales`）**：展開單據明細支援 **「🖨 列印明細（補印）」**（與 POS 結帳共用 `js/receipt.js` 模組並自動標註 **`【補印】`** 與補印時間）、整單或單品部分退貨（自動產生 `R-` 紅字沖銷單並回補庫存）、記帳應收彙總與核銷、CSV／完整 JSON 備份匯出。
- **盤點調整（`/admin/inventory`）**：單品盤點與多品項批次實盤模式，自動記錄盤盈虧流水帳與盤損成本合計。

### 3. 「一人多角」五角色權限與預先指派白名單（`/admin/staff`）
- **五種標準職能角色**：
  - `admin`（管理員）：全權限、人員審核／預先指派、單據作廢與主檔刪除。
  - `accountant`（財務 / 會計）：管帳不管貨（營運毛利、日結關帳、應收／應付核銷、唯讀查閱進貨與盤損）。
  - `inventory`（倉管 / 進貨）：商品增修、進貨入庫、盤點與雲端條碼範本設計（隱藏全店營收毛利）。
  - `cashier`（POS 收銀員）：POS 收銀、單品折扣／記帳、保留訂單與條碼套印。
  - `staff`（機動志工）：防誤觸原價收銀（鎖定現金／轉帳原價結帳）與現場條碼套印。
- **複合多角色聯集 ＋ 個人細項微調**：支援一人複選多角色（權限自動取聯集），並可個別微調 `+支援 POS 收銀`、`+改價／折扣／記帳`、`+辦理銷售退貨`、`+儲存雲端條碼範本`。
- **信箱白名單預先指派**：管理員可事先登錄 Google 信箱、角色與預設機台；人員首次登入即自動原子認領開通，免停留在待審核畫面（前後端與 `firestore.rules` 雙重驗證）。

### 4. 條碼標籤設計與列印工作台（`/labels`，相容 BarTender `.btw` 與 `.docx`）
- **「🏷 選商品印貨架卡」極簡一頁流程 ＋ A4 直／橫印自動調整填滿整頁**：系統已有商品時無須經過試算表，直接選取 **貨架小卡（A4 橫印 `130.7×27.8 mm` 滿版 14 張 ／ A4 直印 `100×28.7 mm` 滿版 20 張）**、**貨架大卡（A4 橫印 `130.7×40.75 mm` 滿版 10 張 ／ A4 直印 `100×41 mm` 滿版 14 張）** 或 **含條碼標價卡（A4 直印 `90×38 mm` 14 張 ／ A4 橫印 `94×38 mm` 15 張）**，勾選商品（單一 `tbody` 事件委派與 `content-visibility` 虛擬化渲染，數百筆全選毫秒級秒勾；自動擷取品名括號內重量／規格並支援雙卡同品），亦可自由設定上下排數×左右欄數、單卡寬高或點 **「✨ 依尺寸排滿 / 📐 滿版均分拉滿」**，一鍵直接列印、整頁預覽或匯出原生 `.docx`。
- **「⚡ 自動排滿整頁」自訂表格一鍵多商品連續遞補 ＋ 整頁同步翻頁（`第 1 / M 頁`）**：在 A4 直印或橫印畫布上自由拉好單張表格大小與排版後，點擊 **`⚡ 自動排滿整頁`**（或畫布上方智慧提示橫幅、手機懸浮膠囊），即自動依 5mm 安全邊距與無條件捨去格高格寬計算最大欄列數置中填滿整張 A4（嚴格限制於紙張與畫面範圍內不溢出），並讓所有系統商品（或已選清單）依序遞補進同頁所有格位即時預覽，不再一個商品印一張紙；多格版面下底部導覽列自動切換為整頁翻頁器（`第 1 / M 頁`），翻頁時第 `#1..#N` 格所有標籤整張紙同步切換。
- **進銷存 ↔ 試算表（`/sheets`）↔ 條碼／貨價標籤（`/labels`）雙向即時同步與唯一化中文欄位**：`/labels` 左側「🧰 元件與欄位」採用卡片化折疊架構（含即時欄位搜尋），將同義欄位折疊為唯一標準中文欄位（不再重複出現兩個「品名」或「備註」，同時向下相容 `.btw` 歷史鍵名）；進銷存「庫存」與 `/sheets` 三大連動頁簽（`🏷 條碼標籤 / 💲 貨價標籤 / 📦 商品主檔`）支援雙向自動同步，不論在進銷存或試算表修改商品，兩邊皆即時一致並直接對應套印條碼標籤與貨價標籤。
- **6 大 `O(1)` 記憶體查找與分頁分配快取表（Memory Lookup & Allocation Tables）**：內建跨頁共用商品主檔暖快取（開啟 `/labels` 零網路等待）、`WeakMap` 欄位鍵名與規格拆解索引、儲存格 `{{欄位}}` 預編譯 AST 與字寬快取、32-bit FNV-1a 實體分頁分配快取表（`PACK_MEMO_CACHE`）、副格與雙軸尺規 DOM 差異簽章重用、`requestIdleCallback` 非同步草稿寫入與 `requestAnimationFrame` 分幀漸進式整頁預覽，全程毫秒級回應。
- **純前端 `.btw / .docx` 解包與毫米級 CAD 畫布**：單一精簡工具列，支援 `📄 開新空白（Alt+N）`、`🧹 清空`、拖曳匯入 `.btw` 或 `.docx`、尺規雙擊／拖曳全幅參考線與物件磁吸對齊、字寬比例（如 `69.2%` 窄體）與多子字串串接（Multi-SubStrings）。
- **貼紙耗材 ＋ A4 / A5 / B5 一般文件雙用途（直印／橫印／貨架卡自動排版／編輯區 Ctrl＋滾輪／雙指捏合縮放、單邊框線選擇（可選上/右/下/左與 0 = 無框線）／樣式／色彩、自定義右鍵與長按選單、分組式下拉工具列）**：
  - 工具列內建醒目 **紙張下拉選單**，直接一鍵切換 **貨架小卡／貨架大卡（A4 橫印／直印滿版）**、`1×3` 三排小貼（`99×15mm`、`100×15mm`）、單排大貼（`71.3×50mm`、`100×80mm`）、**A4 / A5 / B5 滿版放大單張與多格參照表（`2×5=10格`、`3×7=21格`、`2×4=8格`）**及自訂尺寸（精確至 `0.01 mm`），並提供 **`⚡ 自動排滿整頁`**、**`🔄 直/橫印`**（保持價卡水平閱讀並自動重新排滿旋轉後紙張）與 **`🔍 等比放大`**。
  - 內建 **「貨架標籤／插卡一鍵自動排滿計算器」**（輸入卡槽寬高自動算出最大欄列數、置中邊距與可選虛線裁切外框），以及專屬 **框線／線條與彩印色彩屬性面板**（`0.1–10 mm` 粗細、實線／虛線／點線／雙線、顏色色票、圓角、底色填滿、橫線↔直線切換，文字物件亦支援選配色彩、背景色與外框）。
  - 內建 **「🧩 貨架標籤套板庫」**（貨架小卡 A4 14張、貨架大卡 A4 10張、經典標價卡 A4 14格、促銷特價牌 A4 14格、表格資訊卡 A4 10格、A4/A5 橫式海報）、**類 Word「▦ 表格」元件**（支援**長品名與四位數售價智慧自動縮字防裁切與列高鎖定**、雙擊儲存格開啟富文字與框線編輯器、右側分段膠囊獨立調字級、一鍵此格多加一行／下方加一列／右側加一欄、非等分欄寬列高、框選合併／分割儲存格與空值斜線／空行自動收合）、**⧉ 複製／圖層順序** 與 **圖片樣式** 編輯。
- **多廠牌條碼機支援（預設 `TSC TTP-345`）與四大列印通道**：
  - 預設 **`TSC TTP-345`（`300 dpi · TSPL2`）**，同時相容 TSC、Zebra（`ZPL II`）、Godex、Argox、Xprinter／Gprinter／HPRT（`203 dpi · TSPL2`）、`ESC/POS` 熱感機與一般雷射／噴墨印表機。
  - 支援 **① 驅動 / Wi-Fi / AirPrint / PDF 列印（`@page`）**、**② Chrome/Edge/Android WebUSB 直連列印**、**③ `📡 店內列印主機` 雲端無線中繼列印（手機／平板無線驅動櫃台條碼機）**、**④ Wi-Fi IP 直傳與 `.tspl / .zpl / .prn` 指令檔下載**，並內建歷史重印主控台（Reprint Console）。
- **全畫面 RWD 觸控與柔和過渡體驗**：電腦三欄工作台、平板左右滑出抽屜、手機底部抽屜與懸浮操作膠囊，針對 Android 系統底部導覽列自動計算安全距離防遮擋，並具備全站跨頁頂部光暈載入進度條與分頁／對話框極速柔和過渡動畫（支援 `prefers-reduced-motion`）。

---

## 網址路由一覽

| 路由路徑 | 功能畫面 |
| :--- | :--- |
| `/pos` | POS 收銀台（掃碼、快速選單、折扣、保留訂單、結帳收據） |
| `/labels` | 條碼與貨架標籤工作台（選商品印貨架小卡／大卡、相容 `.btw / .docx`、貼紙與 A4/A5 參照單） |
| `/sheets` | 進階試算表工作區（自託管 Univer v1.7.0 Sheets，支援**多人即時共同編輯、線上人員列、彩色鼠標與選取格高亮／防撞提示**、篩選／排序／尋找取代／資料驗證／條件式格式／圖片／超連結／註解／十字準線等工具；與進銷存三頁簽雙向同步、雲端共用檔案庫／`.xlsx`／Google Sheets 匯出拋轉） |
| `/docs` | 進階文件工作區（自託管 Univer v1.7.0 Docs，支援**雲端共用文件庫、多人即時共同編輯、線上人員列與彩色鼠標**、圖片、超連結、尋找取代、自動目錄、留言；特殊公告、通知單與 `.docx`／Google Docs 匯出） |
| `/admin/overview` | 進銷存管理 — 營運總覽、日結關帳與月份報表 |
| `/admin/products` | 進銷存管理 — 庫存（含標籤連動規格欄位）、勾選商品一鍵印貨架小卡／大卡、低庫存叫貨清單 |
| `/admin/purchases` | 進銷存管理 — 整批進貨單、供應商應付核銷與進貨套印 |
| `/admin/sales` | 進銷存管理 — 銷售明細、補印明細、退貨沖銷與記帳應收核銷 |
| `/admin/inventory` | 進銷存管理 — 單品／批次實盤調整與盤損紀錄 |
| `/admin/staff` | 進銷存管理 — 人員多角色權限、預先指派白名單與機台設定 |
| `/guide.html` | 內建圖文操作說明書與完整版本更新紀錄（支援關鍵字搜尋與離線閱讀） |
| `/reset.html` | 緊急清除 Service Worker 快取與重新載入工具頁 |

---

## 專案目錄結構

```text
fycd.tc.shop.IC/
├── public/                        # Firebase Hosting 靜態部署根目錄
│   ├── index.html                 # 主應用入口（POS 收銀 + 進銷存管理 SPA）
│   ├── labels.html                # 條碼標籤設計與列印工作台（/labels）
│   ├── guide.html                 # 內建圖文操作說明書與版本更新紀錄
│   ├── reset.html                 # PWA 快取緊急重設頁
│   ├── service-worker.js          # PWA 離線快取與智慧更新 Service Worker
│   ├── manifest.json              # PWA 安裝設定與捷徑
│   ├── version.json               # 線上版本號對照檔（SemVer）
│   ├── css/
│   │   ├── app.css                # POS 與進銷存管理樣式（含毛玻璃細滾動條與 80mm 明細列印）
│   │   └── labels.css             # 條碼工作台 CAD 畫布、RWD 抽屜與列印樣式
│   └── js/
│       ├── config.js              # 版本常數、Firebase 設定與多角色權限矩陣（ROLE_ACCESS）
│       ├── firebase.js            # Firebase Auth / Firestore / App Check / Vertex AI 初始化
│       ├── collab-engine.js       # /sheets 與 /docs 共用即時協作引擎（線上人員、遠端鼠標、雲端／本機雙軌同步）
│       ├── router.js              # History API 前端路由管理
│       ├── receipt.js             # 共用銷售明細／收據渲染、LINE 複製明細與列印模組（支援補印標註）
│       ├── utils.js               # 原子流水單號交易、加權平均成本、台北時區工具
│       ├── pwa.js                 # Service Worker 註冊與非侵入式更新橫幅
│       ├── numpad.js              # 自訂觸控數字鍵盤
│       ├── app.js                 # POS 收銀與進銷存管理核心業務邏輯
│       └── labels/
│           ├── barcode-engine.js  # Code 128 Auto/A/B/C、EAN/UPC/Code39/ITF14、QR/DataMatrix SVG 引擎
│           ├── btw-parser.js      # BarTender .btw Compound File 解包與欄位／底圖擷取器
│           ├── tspl-webusb.js     # TSPL2 / ZPL II / ESC-POS 1-bit 點陣指令編譯與 WebUSB 通訊
│           └── labels-app.js      # 條碼工作台 CAD 畫布、A4/A5 拼版縮放、Excel JOIN 與雲端列印佇列
├── scripts/
│   ├── bump.mjs                   # 一鍵同步升級全站 SemVer 版本號腳本
│   └── check.mjs                  # JS/ESM 語法、版本一致性、關鍵介面契約與命名規範自動檢查
├── docs/
│   └── label-studio-spec.md       # 條碼標籤工作台與 .btw 相容規格書
├── firestore.rules                # Cloud Firestore 安全性規則（多角色 RBAC 與原子交易驗證）
├── firebase.json                  # Firebase Hosting 路由重寫與 Cache-Control 設定
├── AGENTS.md                      # 儲存庫開發規範與維護守則
└── package.json                   # 專案資訊與檢查／升版指令
```

---

## v1.33.x 協作、權限與結帳注意事項

- `/sheets`、`/docs` 與 `collab_docs` 僅限**管理員／倉管**完整檢視、編輯、存檔與匯出下載；**會計**為唯讀（不可編輯、存檔、上傳或下載）；**收銀／志工／未登入／待審核**全面顯示毛玻璃遮罩並於前後端阻擋存取。
- 雲端儲存時會比對版本並先檢查內容摘要（digest），避免空點誤觸發同步；若顯示版本衝突，請先匯出本機內容再重新載入雲端版本手動整合。
- 協作工具列固定單列高度並顯示精簡圓形彩色頭像；鼠標節流採 `400ms`、心跳 `40s`，單人在線零鼠標寫入、背景分頁暫停心跳以節省 Firestore 寫入額度（並由排程函式 `cleanupStalePresence` 每日凌晨 03:30 清理超過 24 小時的殘留紀錄）。
- 結帳／退貨上限（**v1.34.x Cloud Functions 後端驗證**）：**一般結帳（`pos`／`admin`）單筆最多 50 項**，**機動志工（`staff`）單筆原價最多 20 項**（`posCheckout`）；**全單沖銷與單品部分退貨**亦走後端 `posVoidSale`／`posPartialReturn`，首次呼叫明確回傳 not-found 或 unimplemented 才進入相容模式。網路錯誤或服務異常時暫停交易，請先核對。已刪除商品只記錄退貨，不回補庫存。
- **Cloud Functions 與 Artifact Registry 自動清理**（需開通 Blaze 方案）：
  - 部署函式：`cd functions && npm install && cd .. && npm run deploy:functions`
  - 套用映像檔自動清理（保留最新 2 版、超過 7 天自動刪除）：`npm run functions:cleanup`（設定檔位於 `functions/cleanup-policy.json`）
- **一般售貨員不可進貨**（進貨僅限 `admin` 與 `warehouse`）；如需讓售貨員協助進貨，請於後台「人員權限」疊加 `倉管`（`warehouse`）角色。

## 開發、檢查與部署流程

### 1. 執行語法與版本一致性檢查
每次修改後請執行自動檢查（驗證所有 Classic JS / ES Modules 語法、全站 SemVer 版本號同步、核心資料契約與品牌用語規範）：
```bash
npm run check
```

在專案根目錄測試前端備援交易、後端交易與本機雙分頁協作。瀏覽器測試需要 Python Playwright 和 Chromium，會在測試中替換 Firebase 登入與資料服務。

```bash
node --test tests/transactions.mjs tests/backend.mjs tests/audit-sales.mjs
python tests/collab.py
python tests/inventory_labels.py
```

使用 Java 21 與測試專用 Firebase CLI 在隔離的示範專案驗證規則。測試會清空該示範專案的本機模擬資料。

```bash
npm ci --prefix tests
tests/node_modules/.bin/firebase emulators:exec --only firestore --project demo-fycd 'node --test tests/firestore.mjs'
```

### 2. 升級版本號（SemVer）
發布新功能或修正時，請先更新 [`public/guide.html`](./public/guide.html)（功能章節與 `#sec-changelog`）及本 `README.md`（若新增模組或路由），再執行一鍵升版：
```bash
npm run bump -- <MAJOR.MINOR.PATCH>
npm run check
```
> `npm run bump` 會自動同步更新 `package.json`、`public/version.json`、`public/service-worker.js`、`public/index.html`、`public/labels.html`、`public/guide.html`、`README.md` 及所有前端模組的快取參數。

### 3. 部署至 Firebase
```bash
# 部署前端靜態網站（Firebase Hosting）
npx -y firebase-tools@latest deploy --only hosting --project fycd-tc-shop-ic --non-interactive

# 若有修改 firestore.rules，先執行 dry-run 驗證再部署規則
npx -y firebase-tools@latest deploy --only firestore:rules --project fycd-tc-shop-ic --dry-run --non-interactive
npx -y firebase-tools@latest deploy --only firestore:rules --project fycd-tc-shop-ic --non-interactive
```

---

## 維護規範摘要（詳見 [`AGENTS.md`](./AGENTS.md)）
1. **文件同步**：新增功能或變更流程時，務必同步更新內建操作說明書 [`public/guide.html`](./public/guide.html)（含 `#sec-changelog`）與本 [`README.md`](./README.md)。
2. **版本一致**：全站嚴格採用 `MAJOR.MINOR.PATCH` SemVer，並透過 `npm run bump` 與 `npm run check` 確保版本一致。
3. **名稱與術語**：品牌名稱一律使用 **「崇元福利社智慧核」**（不加「系統」二字）；交易術語一律使用 **「銷售」**（不使用「銷貨」）。
