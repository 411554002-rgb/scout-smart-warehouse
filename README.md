# 🏕️ 童軍智慧雲端管理平台 (Scout Smart Warehouse & Camp Command Platform)

> **創意應用課 期末專題**  
> 一套以 **「單一雲端資料庫 × 雙場域獨立運作」** 為核心設計的童軍數位化平台：結合 **🏢 營隊外時間（日常庫房管理系統）** 與 **🏕️ 營隊時間（營隊三位一體指揮中心）**，並整合 **LINE Bot 智慧管家** 與 **Google Gemini AI 露營配裝師**。

🌐 **線上公開網頁版系統 (GitHub Pages)**：  
- **雙場域入口首頁 (Portal)**：https://411554002-rgb.github.io/scout-smart-warehouse/
- **📱 手機行動版 App**：https://411554002-rgb.github.io/scout-smart-warehouse/mobile.html
- **🏢 營隊外時間｜日常庫房管理系統**：https://411554002-rgb.github.io/scout-smart-warehouse/warehouse.html
- **🏕️ 營隊時間｜營隊三位一體指揮中心**：https://411554002-rgb.github.io/scout-smart-warehouse/camp.html

---

## 🏗️ 雙場域 × 三層式雲端架構

```mermaid
flowchart TD
    Portal["⚜️ 入口首頁 (index.html)<br>雙場域導覽 + 共用 API 設定 + 舊版 QR 自動轉址"]
    Portal --> WH["🏢 營隊外時間 (warehouse.html)<br>手繪等比互動地圖 • 庫存借還<br>裝備健檢 • QR 貼紙 • CRUD • 紀錄"]
    Portal --> Camp["🏕️ 營隊時間 (camp.html)<br>👑總召細流 × 📖聯隊長教案 × 📦事務長備料<br>營隊整批裝備籃 • AI 配裝師"]
    Camp -.->|一鍵跨頁地圖尋物導航| WH

    LINE["📱 LINE Bot 智慧管家<br>Flex Message 互動圖卡 + Loading 特效 + 8 大快捷鍵"]

    subgraph Backend ["⚙️ 後端層 (Google Apps Script)"]
        GAS["☁️ Code.gs<br>LINE Webhook + REST API (doGet/doPost)<br>倉庫庫存 / 營隊細流雙向讀寫"]
        AI["🧠 Google Gemini AI<br>露營與活動配裝顧問"]
    end

    subgraph Database ["🗄️ 資料庫層 (Google Sheets)"]
        SheetWH["📊 倉庫庫存主表 (805+ 器材) & 借還流水表"]
        SheetCamp["📅 營隊細流試算表 (可自由匯入任意營隊)"]
    end

    WH <-->|HTTPS JSON / Gviz| GAS
    Camp <-->|HTTPS JSON / Gviz| GAS
    LINE <-->|HTTPS Webhook| GAS
    GAS <--> SheetWH
    GAS <--> SheetCamp
    GAS <--> AI
```

---

## ✨ 兩大場域核心功能

### 1. 🏢 營隊外時間：日常庫房管理系統 (`warehouse.html`)
- **🗺️ 倉庫手繪等比互動地圖**：完整還原實體庫房格局（A–F 六大櫃區、隔間牆、L 型 B 櫃、右側單向出入口），輸入器材名稱即可繪製尋物動畫路徑並透視各排儲物箱。
- **📦 庫存總覽與單品借還**：即時同步 805 項真實童軍裝備，支援分區篩選、快速搜尋與一鍵借還。
- **🩺 裝備健檢中心**：自動彙整「待維修異常」、「效期管理」、「數量待盤點補登」三大清冊，一鍵帶入編輯器修正原始試算表。
- **📱 QR Code 箱體標籤列印**：依櫃位自然編號排序產生箱體專屬 QR Code，掃碼直達 `?box=A1-2` 快速領用專頁。
- **✏️ 庫房管理 CRUD & 📋 借還紀錄**：支援新增器材、修改盤點數量與匯出 CSV 報表。

### 2. 🏕️ 營隊時間：營隊三位一體指揮中心 (`camp.html`)
- **📂 任意營隊細流即時匯入**：貼上 Google 試算表網址即可自動解析多日活動細流，一鍵切換不同營隊專案。
- **👑 總召視角（細流總控台）**：跨日時間軸總覽、地點、人力與教案進度一覽無遺。
- **📖 聯隊長／授課視角（教案與請料）**：依負責人篩選教案，內建「倉庫 805 項裝備搜尋插入器」，直接編輯教案說明、進度與請料並寫回試算表。
- **📦 事務長視角（全營隊備料總表）**：自動彙整全營隊材料需求，**即時交叉比對倉庫真實庫存**，自動分類為「🟢 庫存足夠」、「🔴 庫存不足預警」與「🛒 需外購／自備採購清單」，並支援一鍵跳轉 `warehouse.html?locate=...` 開啟倉庫地圖尋物導航。
- **🎒 營隊整批裝備籃 & 🧠 AI 營隊配裝師**：一鍵將營隊所需倉庫器材全數裝籃並整批領用／歸還，搭配 Gemini AI 依活動與人數推薦配裝。

### 3. 📱 LINE Bot 智慧管家 (`Code.gs`)
- LINE 官方 Loading 動態特效、Flex Message 一鍵借還圖卡、個人未歸還追蹤（`我的借用`）、8 大 Quick Reply 快捷鍵與 Gemini AI 問答。

---

## 📁 專案檔案結構

```text
scout-smart-warehouse/
├── index.html          # 雙場域智慧入口首頁 (Portal + 共用 API 設定 + QR 相容轉址)
├── warehouse.html      # 營隊外時間：日常庫房管理系統 (6 大模組)
├── camp.html           # 營隊時間：營隊三位一體指揮中心 (3 大模組)
├── Code.gs             # Google Apps Script 後端核心 (LINE Webhook + Web REST API + Camp API + Gemini)
├── README.md           # 系統架構與使用說明文件
└── docs/
    ├── 【期末發表】童軍庫房智慧雲端管理系統_簡報.pptx   # 期末上台發表簡報
    └── 期末專題報告_童軍庫房雲端智慧管理系統_前後端完整版.docx
```

---

## 🔐 資安與環境變數設定 (部署指南)

為符合資訊安全規範，本專案所有金鑰與私有端點皆不寫死於程式碼中，而是透過 Google Apps Script **「指令碼屬性 (Script Properties)」** 與瀏覽器本機 `localStorage` 管理：

| 屬性名稱 | 說明 |
| :--- | :--- |
| `LINE_CHANNEL_ACCESS_TOKEN` | LINE Messaging API 長效存取權杖 |
| `GEMINI_API_KEY` | Google AI Studio 申請之 Gemini API Key |
| `SPREADSHEET_ID` | 倉庫庫存主試算表 ID |
| `CAMP_SPREADSHEET_ID` | 預設營隊細流試算表 ID（選填，前端亦可動態指定） |
