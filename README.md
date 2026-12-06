# 🏕️ 童軍庫房智慧雲端管理系統 (Scout Smart Warehouse System)

> **創意應用課 期末專題**  
> 一套具備 **前端（Web 網頁儀表板 ＋ LINE Bot 互動介面）× 後端（Google Apps Script 微服務）× 資料庫（Google Sheets 雲端試算表）** 之完整三層式智慧倉儲管理系統，並結合 **Google Gemini AI** 提供童軍裝備與露營顧問服務。

🌐 **線上公開網頁版系統 (GitHub Pages)**：  
👉 **https://411554002-rgb.github.io/scout-smart-warehouse/**

---

## 🏗️ 完整三層式系統架構 (Three-Tier Architecture)

```mermaid
flowchart TD
    subgraph Frontend ["🖥️ 前端層 (Presentation Tier)"]
        Web["🌐 Web 網頁儀表板<br>(GitHub Pages 全球公開存取)<br>• 805+ 項器材即時搜尋/分區<br>• 借還操作 / 流水日誌 / AI 顧問"]
        LINE["📱 LINE Bot 智慧管家<br>(LINE Messaging API)<br>• Flex Message 彩色圖卡 + 一鍵借還<br>• Loading 特效 + 8 大快捷按鈕"]
    end

    subgraph Backend ["⚙️ 後端層 (Application Tier)"]
        GAS["☁️ Google Apps Script (GAS)<br>• Webhook 事件路由與正則解析<br>• RESTful JSON API (doGet / doPost)<br>• 防呆校驗與 SpreadsheetApp.flush() 持久化<br>• 個人淨借用統計演算法"]
        AI["🧠 Google Gemini AI<br>(露營裝備與童軍技能顧問)"]
    end

    subgraph Database ["🗄️ 資料庫層 (Database Tier)"]
        Sheet1["📊 庫存主資料表 (Google Sheets)<br>編號 / 品名 / 總量 / 借出數 / 可用數 / 狀態"]
        Sheet2["📝 借還紀錄流水表 (Google Sheets)<br>時間戳記 / 借用人 / 動作 / 器材 / 數量"]
    end

    Web <-->|HTTPS JSON / Gviz| GAS
    Web -.->|免設定即時讀取公開庫存| Sheet1
    LINE <-->|HTTPS Webhook| GAS
    GAS <-->|即時讀寫與強制落盤| Sheet1
    GAS <-->|追加流水紀錄與個人統計| Sheet2
    GAS <-->|生成式問答| AI
```

---

## ✨ 核心功能與亮點

### 1. 🌐 網頁版智慧庫房系統 (`index.html`)
- **即時載入 805 項真實童軍裝備**：支援品名、櫃位代碼（如 `A1-2`、`B3-4`、`D2-7`）毫秒級過濾。
- **分區視覺化篩選**：A 區（五金繩索）、B 區（炊事露營）、C 區（廚房餐飲）、D 區（工藝耗材）、E/F 區、以及一鍵過濾「缺貨清單」。
- **即時 KPI 儀表板**：呈現建檔總品項、正常在庫數、缺貨品項與庫存進度條。
- **借還與日誌**：可於瀏覽器透過「⚙️ 後端連線設定」安全填入個人 GAS 端點（儲存於本機 `localStorage`，絕不將端點寫死於程式碼），實現網頁端直接寫入 Google 試算表。

### 2. 📱 LINE Bot 智慧管家 (`Code.gs`)
- **LINE 官方 Loading 動態特效**：發送指令後即刻顯示「正在輸入中...」氣泡，消除等待焦慮。
- **Flex Message 視覺化互動圖卡**：查詢器材（如 `查 虎頭鉗`）時回傳彩色卡片，內建 **`📤 借出 1`** 與 **`📥 歸還 1`** 一鍵按鈕，免打字直接借還。
- **個人未歸還追蹤 (`我的借用`)**：自動比對「借還紀錄」計算每位夥伴的淨借出數量，列出尚未歸還的裝備並支援一鍵歸還。
- **8 顆完善底部快捷鍵 (Quick Reply)**：加入好友即主動附帶快捷按鈕，涵蓋 `📊 庫存總覽`、`🙋 我的借用`、`🔨 A區`、`⛺ B區`、`🍳 C區`、`🎨 D區`、`⚠️ 缺貨清單`、`📖 功能說明`。
- **精準缺貨清單演算法**：自動排除標題列與未建檔數量雜項，只精確列出可用數歸零或標記借完的器材。
- **Gemini AI 童軍顧問**：自然語言提問露營炊事、繩結與安全指引，由 AI 結合庫房情境回答。

---

## 📁 專案檔案結構

```text
scout-smart-warehouse/
├── index.html          # Web 網頁前端系統 (部署於 GitHub Pages)
├── Code.gs             # Google Apps Script 後端核心 (LINE Webhook + Web REST API + Gemini)
├── README.md           # 系統架構與使用說明文件
└── docs/
    ├── 【期末發表】童軍庫房智慧雲端管理系統_簡報.pptx   # 期末上台發表簡報
    └── 期末專題報告_童軍庫房雲端智慧管理系統_前後端完整版.docx
```

---

## 🔐 資安與環境變數設定 (部署指南)

為符合資訊安全規範，本專案所有金鑰與端點皆透過 Google Apps Script **「指令碼屬性 (Script Properties)」** 管理，未寫死於任何程式碼中：

| 屬性名稱 | 說明 |
| :--- | :--- |
| `LINE_CHANNEL_ACCESS_TOKEN` | LINE Messaging API 長效存取權杖 |
| `GEMINI_API_KEY` | Google AI Studio 申請之 Gemini API Key |
| `SPREADSHEET_ID` | 目標 Google 試算表 ID |

### 部署步驟摘要
1. 開啟目標 Google 試算表 ➔「擴充功能」➔「Apps Script」，貼入 [`Code.gs`](Code.gs)。
2. 於「專案設定 ➔ 指令碼屬性」填入上述 3 項環境變數。
3. 手動執行一次 `testAuthorizeAll()` 通過試算表與外部網路授權。
4. 點選「部署 ➔ 新增部署 ➔ 網頁應用程式」（執行身分：**我**、誰可以存取：**所有人**）。
5. 將部署網址貼至 LINE Developers Webhook URL，或於本網頁系統右上角「⚙️ 後端連線設定」貼上即可同步寫入。
