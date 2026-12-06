/**
 * =============================================================================
 * 童軍庫房智慧雲端管家系統 (Scout Smart Warehouse & Asset Management System)
 * 期末專題完整架構：
 *   - 前端 (Frontend) ：Web 管理儀表板 (GitHub Pages) + LINE Bot 互動介面 (Flex Message)
 *   - 後端 (Backend)  ：Google Apps Script (GAS) Webhook & RESTful JSON API
 *   - 資料庫 (Database)：Google Sheets 雲端試算表 (庫存主表 + 借還紀錄流水帳)
 * 
 * 安全規範：
 *   - 嚴禁將金鑰、Token、/exec 網址寫死於程式碼中！
 *   - 請於 Apps Script「專案設定 ➔ 指令碼屬性」配置：
 *     1. LINE_CHANNEL_ACCESS_TOKEN : LINE Messaging API 長效 Token
 *     2. GEMINI_API_KEY            : Google AI Studio Gemini API Key
 *     3. SPREADSHEET_ID            : Google 試算表 ID
 * =============================================================================
 */

const SCRIPT_PROPERTIES = PropertiesService.getScriptProperties();
const LINE_CHANNEL_ACCESS_TOKEN = SCRIPT_PROPERTIES.getProperty("LINE_CHANNEL_ACCESS_TOKEN");
const GEMINI_API_KEY = SCRIPT_PROPERTIES.getProperty("GEMINI_API_KEY");
const TARGET_SPREADSHEET_ID = SCRIPT_PROPERTIES.getProperty("SPREADSHEET_ID") || "1narSASC-lVSBgzPSDh_T18MuwizGU7UtDv_GOXfzT4M";

const CANDIDATE_MODELS = ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-1.5-flash"];

/**
 * 取得目標試算表物件
 */
function getTargetSpreadsheet() {
  if (TARGET_SPREADSHEET_ID) {
    try {
      return SpreadsheetApp.openById(TARGET_SPREADSHEET_ID);
    } catch (e) {
      console.warn("透過 ID 開啟試算表異常: " + e.toString());
    }
  }
  return SpreadsheetApp.getActiveSpreadsheet();
}

/**
 * 取得庫存主工作表（自動跳過紀錄表）
 */
function getInventorySheet() {
  const ss = getTargetSpreadsheet();
  if (!ss) return null;
  const sheets = ss.getSheets();
  for (let i = 0; i < sheets.length; i++) {
    const sName = sheets[i].getName();
    if (sName.indexOf("借還紀錄") !== -1 || sName.indexOf("表單回應") !== -1) continue;
    return sheets[i];
  }
  return sheets[0];
}

/**
 * 取得或建立「借還紀錄」工作表
 */
function getLogSheet() {
  const ss = getTargetSpreadsheet();
  if (!ss) return null;
  let logSheet = ss.getSheetByName("借還紀錄");
  if (!logSheet) {
    logSheet = ss.getSheetByName("表單回應 1") || ss.getSheetByName("表單回應");
  }
  if (!logSheet) {
    logSheet = ss.insertSheet("借還紀錄");
    logSheet.appendRow(["時間戳記", "借用人 / 小隊名稱", "動作類型", "選擇器材或組合包/櫃位", "數量", "備註"]);
  }
  return logSheet;
}

/**
 * 統一包裝 JSON / JSONP 回應 (支援 Web 前端跨域呼叫)
 */
function createApiResponse(obj, callbackName) {
  const jsonStr = JSON.stringify(obj);
  if (callbackName && /^[A-Za-z0-9_$.]+$/.test(callbackName)) {
    return ContentService.createTextOutput(`${callbackName}(${jsonStr});`)
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(jsonStr)
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * GET 請求處理：健康檢查 + Web Dashboard REST API
 * 支援 action：
 *   - inventory : 取得所有器材清單與統計
 *   - logs      : 取得最新借還紀錄
 *   - mylogs    : 取得指定使用者的未歸還清單
 *   - query     : 關鍵字搜尋 (?action=query&keyword=虎頭鉗)
 *   - borrow    : 借出 (?action=borrow&keyword=...&qty=1&user=...)
 *   - return    : 歸還 (?action=return&keyword=...&qty=1&user=...)
 *   - ask       : 詢問 Gemini AI (?action=ask&q=...&user=...)
 */
function doGet(e) {
  if (!e || !e.parameter || !e.parameter.action) {
    return ContentService.createTextOutput("童軍庫房智慧雲端管理 API 運作中 (Ready)！");
  }

  const action = e.parameter.action;
  const callback = e.parameter.callback || "";
  const keyword = (e.parameter.keyword || e.parameter.code || e.parameter.item || "").trim();
  const user = (e.parameter.user || "網頁端使用者").trim();
  const qty = Math.max(1, parseInt(e.parameter.qty || "1", 10) || 1);

  try {
    if (action === "inventory") {
      return createApiResponse(getAllInventoryData(), callback);
    }
    if (action === "logs") {
      return createApiResponse(getRecentLogs(50), callback);
    }
    if (action === "mylogs") {
      return createApiResponse({ success: true, user: user, items: getUserBorrowedItems(user) }, callback);
    }
    if (action === "query" && keyword) {
      return createApiResponse(searchInventory(keyword), callback);
    }
    if (action === "borrow" && keyword) {
      return createApiResponse(handleInventoryChange(keyword, true, qty, user), callback);
    }
    if (action === "return" && keyword) {
      return createApiResponse(handleInventoryChange(keyword, false, qty, user), callback);
    }
    if (action === "ask") {
      const q = (e.parameter.q || "").trim();
      const reply = askGeminiWithContext("", user, q || "你好");
      return createApiResponse({ success: true, reply: reply }, callback);
    }

    return createApiResponse({ success: false, message: "未知的 action 參數" }, callback);
  } catch (err) {
    return createApiResponse({ success: false, message: err.toString() }, callback);
  }
}

/**
 * POST 請求處理：LINE Messaging API Webhook + Web 前端 POST API
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return ContentService.createTextOutput("OK");
    }

    let postData;
    try {
      postData = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return ContentService.createTextOutput("OK");
    }

    // 1. Web 前端系統 POST API
    if (postData.source === "WEB_DASHBOARD") {
      const act = postData.action;
      const kw = (postData.keyword || "").trim();
      const qty = Math.max(1, parseInt(postData.qty || "1", 10) || 1);
      const user = (postData.user || "網頁端使用者").trim();

      if (act === "borrow") {
        return createApiResponse(handleInventoryChange(kw, true, qty, user));
      } else if (act === "return") {
        return createApiResponse(handleInventoryChange(kw, false, qty, user));
      } else if (act === "ask") {
        const reply = askGeminiWithContext("", user, postData.question || "");
        return createApiResponse({ success: true, reply: reply });
      }
      return createApiResponse({ success: false, message: "未知操作" });
    }

    // 2. LINE Messaging API Webhook
    const events = postData.events;
    if (!events || events.length === 0) {
      return ContentService.createTextOutput("OK");
    }

    for (let i = 0; i < events.length; i++) {
      const event = events[i];
      const replyToken = event.replyToken;
      const userId = event.source ? event.source.userId : "";

      // A. 新好友加入 (Follow 事件) -> 主動推送精美歡迎卡片 + 快捷鍵
      if (event.type === "follow") {
        const welcomeFlex = buildWelcomeFlexMessage("童軍夥伴");
        replyLinePayloads(replyToken, [welcomeFlex]);
        continue;
      }

      // B. 文字訊息事件
      if (event.type === "message" && event.message.type === "text") {
        if (userId) {
          sendLineLoadingAnimation(userId, 10);
        }

        const userMsg = event.message.text.trim();
        const userName = getUserDisplayName(userId) || "童軍夥伴";
        const linePayloads = processLineUserMessage(userMsg, userName, userId);
        replyLinePayloads(replyToken, linePayloads);
      }
    }

    return ContentService.createTextOutput("OK");
  } catch (error) {
    console.error("doPost 處理異常: " + error.toString());
    return ContentService.createTextOutput("OK");
  }
}

/**
 * 專用授權觸發函式：第一次部署前於編輯器執行以通過權限審查
 */
function testAuthorizeAll() {
  const ss = getTargetSpreadsheet();
  console.log("試算表存取狀態:", ss ? ss.getName() : "失敗");
  const testFetch = UrlFetchApp.fetch("https://www.google.com", { muteHttpExceptions: true });
  console.log("外部網路連線測試 HTTP Code:", testFetch.getResponseCode());
}

/**
 * LINE 官方載入特效：發送「正在輸入中...」動態氣泡
 */
function sendLineLoadingAnimation(chatId, loadingSeconds) {
  if (!LINE_CHANNEL_ACCESS_TOKEN || !chatId) return;
  try {
    UrlFetchApp.fetch("https://api.line.me/v2/bot/chat/loading/start", {
      method: "post",
      headers: {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + LINE_CHANNEL_ACCESS_TOKEN
      },
      payload: JSON.stringify({
        chatId: chatId,
        loadingSeconds: loadingSeconds || 10
      }),
      muteHttpExceptions: true
    });
  } catch (e) {
    console.warn("發送載入特效失敗: " + e.toString());
  }
}

/**
 * LINE 訊息路由與 Flex 卡片生成
 * 回傳值為 LINE messages 陣列 (可包含 Flex Message 或 Text Message)
 */
function processLineUserMessage(text, userName, userId) {
  const normText = text.trim();
  const lowerText = normText.toLowerCase();

  // 1. 歡迎詞與說明
  if (lowerText === "/help" || normText === "說明" || normText === "功能" || normText === "選單" ||
      normText === "你好" || normText === "您好" || normText === "哈囉" || lowerText === "hello" || lowerText === "hi") {
    return [buildWelcomeFlexMessage(userName)];
  }

  // 2. 個人已借用清單 (新功能!)
  if (normText === "我的借用" || normText === "我借了什麼" || normText === "個人紀錄" || normText === "借用紀錄") {
    const myItems = getUserBorrowedItems(userName);
    return [buildMyBorrowedFlexMessage(userName, myItems)];
  }

  // 3. 查看全庫房總覽
  if (normText === "所有器材" || normText === "全部器材" || normText === "器材清單" || normText === "庫存總覽") {
    return [{ type: "text", text: getAllInventorySummary() }];
  }

  // 4. 查看特定分區 (A~F區)
  const zoneMatch = normText.match(/^([A-Fa-f])(?:區|櫃)?(?:清單)?$/);
  if (zoneMatch) {
    const zoneChar = zoneMatch[1].toUpperCase();
    return [{ type: "text", text: getZoneInventory(zoneChar) }];
  }

  // 5. 缺貨清單查詢
  if (normText === "缺貨清單" || normText === "誰被借完了" || normText === "已全數借出" || normText === "借出清單") {
    return [{ type: "text", text: getOutOfStockSummary() }];
  }

  // 6. 借出指令匹配 (支援：借 虎頭鉗、借 A1-2_虎頭鉗 1、借出 營釘 5)
  const borrowMatch = normText.match(/^(?:借|借出|領取)\s*(.+?)(?:\s+(\d+))?$/);
  if (borrowMatch) {
    const itemKeyword = borrowMatch[1].trim();
    const qty = borrowMatch[2] ? parseInt(borrowMatch[2], 10) : 1;
    const res = handleInventoryChange(itemKeyword, true, qty, userName);
    return [buildTransactionFlexMessage(res)];
  }

  // 7. 歸還指令匹配 (支援：還 虎頭鉗、還 A1-2_虎頭鉗 1、歸還 營釘 5)
  const returnMatch = normText.match(/^(?:還|歸還|放回)\s*(.+?)(?:\s+(\d+))?$/);
  if (returnMatch) {
    const itemKeyword = returnMatch[1].trim();
    const qty = returnMatch[2] ? parseInt(returnMatch[2], 10) : 1;
    const res = handleInventoryChange(itemKeyword, false, qty, userName);
    return [buildTransactionFlexMessage(res)];
  }

  // 8. 庫存查詢指令匹配 (支援：查 虎頭鉗、查詢 A1-2、找 營燈)
  const queryMatch = normText.match(/^(?:查|查詢|庫存|找)\s*(.+)$/);
  if (queryMatch) {
    const keyword = queryMatch[1].trim();
    const searchRes = searchInventory(keyword);
    return [buildSearchCarouselFlexMessage(searchRes)];
  }

  // 9. 直接輸入櫃位格式 (如 A1-2, B3-4, D2-7)
  if (/^[A-Fa-f]\d+-\d+$/i.test(normText) || /^[A-Fa-f]\d+$/i.test(normText)) {
    const searchRes = searchInventory(normText);
    return [buildSearchCarouselFlexMessage(searchRes)];
  }

  // 10. 若直接輸入精確器材名稱且能匹配到唯一或少量品項？先看是否像疑問句，若非疑問句可嘗試精確搜尋或交給 Gemini
  // 為確保問答體驗順暢，其餘自然語言一律交付 Gemini AI 結合庫存情境解答
  return [{ type: "text", text: askGeminiWithContext(userId, userName, normText) }];
}

/**
 * 解析試算表欄位索引 (共用輔助函式)
 */
function detectColumnIndices(headerRow) {
  let cols = { loc: 1, name: 2, total: 3, unit: 4, lent: 5, avail: 6, status: 7 };
  if (!headerRow) return cols;
  for (let c = 0; c < headerRow.length; c++) {
    const title = (headerRow[c] || "").toString().trim();
    if (title === "編號" || title.indexOf("櫃位") !== -1) cols.loc = c;
    else if (title === "名稱" || title.indexOf("器材") !== -1) cols.name = c;
    else if (title === "數量" || title.indexOf("總數量") !== -1) cols.total = c;
    else if (title === "單位") cols.unit = c;
    else if (title.indexOf("借出數") !== -1) cols.lent = c;
    else if (title.indexOf("可用數") !== -1) cols.avail = c;
    else if (title.indexOf("狀態") !== -1) cols.status = c;
  }
  return cols;
}

/**
 * 解析單列器材資料
 */
function parseInventoryRow(row, rowNumber, cols) {
  const loc = (row[cols.loc] || "").toString().trim();
  const name = (row[cols.name] || "").toString().trim();
  if (!name && !loc) return null;
  if (name === "名稱" || loc === "編號") return null;

  const rawTotal = (row[cols.total] !== undefined && row[cols.total] !== null) ? row[cols.total].toString().trim() : "";
  const hasExplicitTotal = (rawTotal !== "" && !isNaN(parseFloat(rawTotal)));
  const total = hasExplicitTotal ? parseFloat(rawTotal) : 1;

  const rawLent = row[cols.lent];
  let lent = 0;
  if (rawLent !== null && rawLent !== "" && typeof rawLent !== "boolean" && !isNaN(parseFloat(rawLent))) {
    lent = parseFloat(rawLent);
  }

  const rawAvail = row[cols.avail];
  let available;
  if (rawAvail !== null && rawAvail !== "" && typeof rawAvail !== "boolean" && !isNaN(parseFloat(rawAvail))) {
    available = parseFloat(rawAvail);
  } else {
    available = Math.max(0, total - lent);
  }

  const unit = (row[cols.unit] && typeof row[cols.unit] === "string" && row[cols.unit].trim()) ? row[cols.unit].trim() : "個";
  const statusStr = (row[cols.status] || "").toString().trim();

  let status = "🟢 正常";
  let isOut = false;
  if (statusStr.indexOf("借完") !== -1 || statusStr.indexOf("已全數借出") !== -1 || statusStr.indexOf("已拿走") !== -1) {
    status = "🔴 已全數借出";
    isOut = true;
    if (available > 0 && lent === 0) available = 0;
  } else if (hasExplicitTotal && total > 0 && available <= 0) {
    status = "🔴 已全數借出";
    isOut = true;
  } else if (statusStr.indexOf("待修") !== -1) {
    status = "🟡 待修中";
  }

  return {
    rowIdx: rowNumber,
    cols: cols,
    location: loc,
    name: name,
    total: total,
    hasExplicitTotal: hasExplicitTotal,
    lent: lent,
    available: available,
    unit: unit,
    status: status,
    isOut: isOut
  };
}

/**
 * 取得完整試算表器材與統計 (供 Web Dashboard API 使用)
 */
function getAllInventoryData() {
  const sheet = getInventorySheet();
  if (!sheet) return { success: false, message: "找不到庫存表" };
  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return { success: true, items: [], summary: {} };

  const cols = detectColumnIndices(data[0]);
  const items = [];
  const zoneCounts = { A: 0, B: 0, C: 0, D: 0, E: 0, F: 0, OTHER: 0 };
  let outCount = 0;

  for (let r = 1; r < data.length; r++) {
    const parsed = parseInventoryRow(data[r], r + 1, cols);
    if (!parsed) continue;
    items.push({
      rowIdx: parsed.rowIdx,
      location: parsed.location,
      name: parsed.name,
      total: parsed.total,
      hasExplicitTotal: parsed.hasExplicitTotal,
      lent: parsed.lent,
      available: parsed.available,
      unit: parsed.unit,
      status: parsed.status,
      isOut: parsed.isOut
    });

    const z = parsed.location.charAt(0).toUpperCase();
    if (zoneCounts.hasOwnProperty(z)) zoneCounts[z]++;
    else zoneCounts.OTHER++;
    if (parsed.isOut) outCount++;
  }

  return {
    success: true,
    summary: {
      totalItems: items.length,
      outOfStock: outCount,
      normalItems: items.length - outCount,
      zones: zoneCounts
    },
    items: items
  };
}

/**
 * 試算表智慧搜尋器材 (支援單詞模糊搜尋 + 「櫃位_品名」精確匹配)
 */
function searchInventory(keyword) {
  const sheet = getInventorySheet();
  if (!sheet) return { success: false, message: "找不到庫存工作表。" };
  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return { success: false, message: "試算表無資料。" };

  const cols = detectColumnIndices(data[0]);
  const rawKey = keyword.toString().trim();
  const normKey = rawKey.toUpperCase();
  const matched = [];

  // 若格式為「櫃位_品名」 (如 A1-2_虎頭鉗)，優先精確比對
  let exactLoc = null;
  let exactName = null;
  if (rawKey.indexOf("_") !== -1) {
    const parts = rawKey.split("_");
    exactLoc = parts[0].trim().toUpperCase();
    exactName = parts.slice(1).join("_").trim().toUpperCase();
  }

  for (let r = 1; r < data.length; r++) {
    const parsed = parseInventoryRow(data[r], r + 1, cols);
    if (!parsed) continue;

    let hit = false;
    if (exactLoc && exactName) {
      hit = (parsed.location.toUpperCase() === exactLoc && parsed.name.toUpperCase() === exactName);
    } else {
      hit = (parsed.location.toUpperCase().indexOf(normKey) !== -1 || parsed.name.toUpperCase().indexOf(normKey) !== -1);
    }

    if (hit) {
      matched.push(parsed);
    }
  }

  // 若精確匹配沒找到，退回模糊搜尋
  if (matched.length === 0 && exactLoc) {
    return searchInventory(exactName || exactLoc);
  }

  return { success: true, keyword: rawKey, count: matched.length, items: matched };
}

/**
 * 借還更動試算表核心邏輯
 */
function handleInventoryChange(keyword, isBorrow, qty, user) {
  const searchRes = searchInventory(keyword);
  if (!searchRes.success || searchRes.count === 0) {
    return {
      success: false,
      action: isBorrow ? "borrow" : "return",
      message: `❌ 找不到器材「${keyword}」，無法進行${isBorrow ? "借出" : "歸還"}登記。`
    };
  }

  const item = searchRes.items[0];
  const sheet = getInventorySheet();
  const rowIdx = item.rowIdx;
  const cols = item.cols;

  let currentTotal = item.total;
  let currentLent = item.lent;
  let currentAvail = item.available;

  let newLent = currentLent;
  let newAvail = currentAvail;

  if (isBorrow) {
    if (currentAvail < qty) {
      return {
        success: false,
        action: "borrow",
        itemName: item.name,
        location: item.location,
        avail: currentAvail,
        total: currentTotal,
        unit: item.unit,
        message: `🔴 無法借出！\n器材「${item.name}」現存可用數僅剩 ${currentAvail} ${item.unit}，不足欲借出的 ${qty} ${item.unit}。`
      };
    }
    newLent += qty;
    newAvail -= qty;
  } else {
    if (currentLent <= 0 && currentAvail >= currentTotal) {
      return {
        success: false,
        action: "return",
        itemName: item.name,
        location: item.location,
        avail: currentAvail,
        total: currentTotal,
        unit: item.unit,
        message: `⚠️ 器材「${item.name}」目前在庫量為滿額 (${currentTotal} ${item.unit})，無人借出，無需重複歸還。`
      };
    }
    newLent = Math.max(0, currentLent - qty);
    newAvail = Math.min(currentTotal, currentAvail + qty);
  }

  // 寫入試算表對應欄位
  sheet.getRange(rowIdx, cols.lent + 1).setValue(newLent);
  sheet.getRange(rowIdx, cols.avail + 1).setValue(newAvail);

  const newStatus = (newAvail <= 0) ? "🔴 已全數借出" : "🟢 正常";
  sheet.getRange(rowIdx, cols.status + 1).setValue(newStatus);
  SpreadsheetApp.flush();

  // 寫入借還流水帳日誌
  const logSheet = getLogSheet();
  const timestamp = Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy-MM-dd HH:mm:ss");
  if (logSheet) {
    const actionText = isBorrow ? "借出" : "歸還";
    logSheet.appendRow([timestamp, user, actionText, `${item.location}_${item.name}`, qty, "雲端系統自動登記"]);
    SpreadsheetApp.flush();
  }

  const actionMsg = isBorrow ? "借出成功 ✅" : "歸還成功 🎉";
  return {
    success: true,
    action: isBorrow ? "borrow" : "return",
    itemName: item.name,
    location: item.location,
    user: user,
    qty: qty,
    avail: newAvail,
    total: currentTotal,
    lent: newLent,
    unit: item.unit,
    status: newStatus,
    timestamp: timestamp,
    message: `📋【${actionMsg}】\n\n` +
             `• 器材名稱：${item.name}\n` +
             `• 櫃位位置：${item.location}\n` +
             `• 登記人員：${user}\n` +
             `• 異動數量：${qty} ${item.unit}\n` +
             `• 最新可用：${newAvail} ${item.unit} (借出中: ${newLent})\n` +
             `• 狀態：${newStatus}`
  };
}

/**
 * 查詢個人尚未歸還之器材清單 (從借還紀錄彙整淨借出數)
 */
function getUserBorrowedItems(userName) {
  const logSheet = getLogSheet();
  if (!logSheet) return [];
  const data = logSheet.getDataRange().getValues();
  if (data.length < 2) return [];

  const targetUser = userName.toString().trim();
  const netMap = {};

  for (let r = 1; r < data.length; r++) {
    const row = data[r];
    const rowUser = (row[1] || "").toString().trim();
    const action = (row[2] || "").toString().trim();
    const itemKey = (row[3] || "").toString().trim();
    const qty = parseFloat(row[4]) || 1;
    const timeStr = row[0] ? row[0].toString() : "";

    if (!itemKey || rowUser !== targetUser) continue;

    if (!netMap[itemKey]) {
      netMap[itemKey] = { itemKey: itemKey, netQty: 0, lastTime: timeStr };
    }
    if (action === "借出") {
      netMap[itemKey].netQty += qty;
      netMap[itemKey].lastTime = timeStr;
    } else if (action === "歸還") {
      netMap[itemKey].netQty -= qty;
    }
  }

  const outstanding = [];
  for (const key in netMap) {
    if (netMap[key].netQty > 0) {
      const parts = key.split("_");
      outstanding.push({
        itemKey: key,
        location: parts[0] || "",
        name: parts.slice(1).join("_") || key,
        qty: netMap[key].netQty,
        lastTime: netMap[key].lastTime
      });
    }
  }
  return outstanding;
}

/**
 * 取得最新借還紀錄 (供 Web Dashboard API 使用)
 */
function getRecentLogs(limit) {
  const logSheet = getLogSheet();
  if (!logSheet) return { success: true, logs: [] };
  const data = logSheet.getDataRange().getValues();
  const logs = [];
  for (let r = data.length - 1; r >= 1 && logs.length < (limit || 50); r--) {
    const row = data[r];
    if (!row[0] && !row[1] && !row[3]) continue;
    let timeFormatted = row[0];
    if (row[0] instanceof Date) {
      timeFormatted = Utilities.formatDate(row[0], "Asia/Taipei", "yyyy-MM-dd HH:mm:ss");
    } else {
      timeFormatted = (row[0] || "").toString();
    }
    logs.push({
      timestamp: timeFormatted,
      user: (row[1] || "").toString(),
      action: (row[2] || "").toString(),
      item: (row[3] || "").toString(),
      qty: row[4] || 1,
      note: (row[5] || "").toString()
    });
  }
  return { success: true, logs: logs };
}

/**
 * 統計全數借出清單
 */
function getOutOfStockSummary() {
  const allData = getAllInventoryData();
  if (!allData.success) return "找不到庫存表。";
  const outList = allData.items.filter(it => it.isOut).map(it => `• [${it.location}] ${it.name}`);

  if (outList.length === 0) {
    return "🟢 太棒了！目前庫房所有童軍器材皆在庫存中，沒有被借光的器材！";
  }

  return `🔴 【目前全數借出 / 缺貨器材】(共 ${outList.length} 項)\n\n` +
         outList.slice(0, 25).join("\n") +
         (outList.length > 25 ? `\n\n(其餘 ${outList.length - 25} 項已省略，可於網頁版查看完整清單)` : "");
}

/**
 * 統計全庫房總覽與分類摘要
 */
function getAllInventorySummary() {
  const allData = getAllInventoryData();
  if (!allData.success) return "找不到庫存表。";
  const s = allData.summary;

  return `📊 【童軍庫房器材總體現況】\n\n` +
         `• 建檔器材品項總數：${s.totalItems} 項\n` +
         `• 正常在庫品項：${s.normalItems} 項\n` +
         `• 已全數借出/缺貨：${s.outOfStock} 項\n` +
         `────────────\n` +
         `🏢 【各分區器材數量】\n` +
         `• A 櫃 (五金工具與繩索)：${s.zones.A} 項\n` +
         `• B 櫃 (炊事裝備與營火)：${s.zones.B} 項\n` +
         `• C 櫃 (廚房器具與餐飲)：${s.zones.C} 項\n` +
         `• D 櫃 (活動耗材與工藝)：${s.zones.D} 項\n` +
         `• E / F 櫃 (活動教材與服裝)：${s.zones.E + s.zones.F} 項\n` +
         `────────────\n` +
         `💡 請點選下方快捷鍵，或輸入「查 虎頭鉗」開啟互動圖卡！`;
}

/**
 * 列出特定分區的所有器材
 */
function getZoneInventory(zoneChar) {
  const allData = getAllInventoryData();
  if (!allData.success) return "找不到庫存表。";

  const list = allData.items
    .filter(it => it.location.toUpperCase().startsWith(zoneChar))
    .map(it => `• [${it.location}] ${it.name} (${it.available}/${it.total}${it.unit})`);

  if (list.length === 0) {
    return `🔍 ${zoneChar} 區目前尚無建檔器材。`;
  }

  const showList = list.slice(0, 30);
  let reply = `📦 【${zoneChar} 區器材清單】(共 ${list.length} 項)\n\n` + showList.join("\n");
  if (list.length > 30) {
    reply += `\n\n(清單較長，已顯示前 30 項。請輸入特定櫃位如「${zoneChar}1-2」開啟該箱互動卡片)`;
  }
  return reply;
}

// =============================================================================
// LINE Flex Message 視覺化卡片建構器 (前端互動大幅升級！)
// =============================================================================

/**
 * 歡迎與功能導覽 Flex Card
 */
function buildWelcomeFlexMessage(userName) {
  return {
    type: "flex",
    altText: "童軍庫房智慧管家 - 功能導覽",
    contents: {
      type: "bubble",
      header: {
        type: "box",
        layout: "vertical",
        backgroundColor: "#1B5E20",
        paddingAll: "16px",
        contents: [
          { type: "text", text: "🏕️ 童軍庫房智慧管家", color: "#FFFFFF", weight: "bold", size: "lg" },
          { type: "text", text: `您好，${userName}！請選擇下方操作或直接輸入指令`, color: "#C8E6C9", size: "xs", margin: "sm", wrap: true }
        ]
      },
      body: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [
          { type: "text", text: "📦 快速查詢與借還", weight: "bold", size: "sm", color: "#1B5E20" },
          { type: "text", text: "• 查 虎頭鉗 / 查 A1-2（顯示一鍵借還卡片）\n• 借 虎頭鉗 / 還 虎頭鉗\n• 我的借用（查看自己借了哪些裝備）\n• A區 / B區 / C區 / D區（分區清單）", size: "xs", color: "#444444", wrap: true },
          { type: "separator", margin: "md" },
          { type: "text", text: "🧠 AI 童軍顧問", weight: "bold", size: "sm", color: "#1B5E20", margin: "sm" },
          { type: "text", text: "直接提問露營炊事、繩結或工程安全，由 Gemini AI 即時解答！", size: "xs", color: "#666666", wrap: true }
        ]
      },
      footer: {
        type: "box",
        layout: "horizontal",
        spacing: "sm",
        contents: [
          {
            type: "button",
            style: "primary",
            color: "#2E7D32",
            height: "sm",
            action: { type: "message", label: "📊 庫存總覽", text: "所有器材" }
          },
          {
            type: "button",
            style: "secondary",
            height: "sm",
            action: { type: "message", label: "🙋 我的借用", text: "我的借用" }
          }
        ]
      }
    }
  };
}

/**
 * 查詢結果 Flex Carousel (附帶「一鍵借出」「一鍵歸還」按鈕！)
 */
function buildSearchCarouselFlexMessage(searchRes) {
  if (!searchRes.success) {
    return { type: "text", text: searchRes.message };
  }
  if (searchRes.count === 0) {
    return {
      type: "text",
      text: `🔍 查無與「${searchRes.keyword}」相關的器材。\n請確認品名或櫃位編號（例如：虎頭鉗、A1-2、營燈、瓦斯爐）。`
    };
  }

  const maxShow = Math.min(searchRes.count, 10);
  const bubbles = [];

  for (let i = 0; i < maxShow; i++) {
    const it = searchRes.items[i];
    const headerColor = it.isOut ? "#C62828" : "#1B5E20";
    const statusBadgeText = it.isOut ? "已全數借出" : "正常在庫";
    const exactTarget = `${it.location}_${it.name}`;

    bubbles.push({
      type: "bubble",
      size: "kilo",
      header: {
        type: "box",
        layout: "horizontal",
        backgroundColor: headerColor,
        paddingAll: "12px",
        contents: [
          { type: "text", text: `櫃位 ${it.location || "未編號"}`, color: "#FFFFFF", weight: "bold", size: "sm", flex: 1 },
          { type: "text", text: statusBadgeText, color: "#FFE082", weight: "bold", size: "xs", align: "end" }
        ]
      },
      body: {
        type: "box",
        layout: "vertical",
        spacing: "sm",
        contents: [
          { type: "text", text: it.name, weight: "bold", size: "md", wrap: true, color: "#222222" },
          {
            type: "box",
            layout: "baseline",
            margin: "sm",
            contents: [
              { type: "text", text: "現存可用", size: "xs", color: "#888888", flex: 2 },
              { type: "text", text: `${it.available} ${it.unit} (總量 ${it.total})`, size: "sm", weight: "bold", color: it.isOut ? "#C62828" : "#2E7D32", flex: 4 }
            ]
          },
          {
            type: "box",
            layout: "baseline",
            contents: [
              { type: "text", text: "目前借出", size: "xs", color: "#888888", flex: 2 },
              { type: "text", text: `${it.lent} ${it.unit}`, size: "xs", color: "#555555", flex: 4 }
            ]
          }
        ]
      },
      footer: {
        type: "box",
        layout: "horizontal",
        spacing: "sm",
        contents: [
          {
            type: "button",
            style: "primary",
            color: it.available > 0 ? "#2E7D32" : "#9E9E9E",
            height: "sm",
            action: { type: "message", label: "📤 借出 1", text: `借 ${exactTarget} 1` }
          },
          {
            type: "button",
            style: "secondary",
            height: "sm",
            action: { type: "message", label: "📥 歸還 1", text: `還 ${exactTarget} 1` }
          }
        ]
      }
    });
  }

  return {
    type: "flex",
    altText: `查詢到 ${searchRes.count} 筆「${searchRes.keyword}」器材結果`,
    contents: {
      type: "carousel",
      contents: bubbles
    }
  };
}

/**
 * 借出 / 歸還交易回執 Flex Card
 */
function buildTransactionFlexMessage(res) {
  if (!res.success) {
    return {
      type: "flex",
      altText: res.message,
      contents: {
        type: "bubble",
        size: "kilo",
        header: {
          type: "box",
          layout: "vertical",
          backgroundColor: "#C62828",
          paddingAll: "12px",
          contents: [{ type: "text", text: "⚠️ 操作未完成", color: "#FFFFFF", weight: "bold", size: "md" }]
        },
        body: {
          type: "box",
          layout: "vertical",
          contents: [{ type: "text", text: res.message, size: "sm", wrap: true, color: "#333333" }]
        }
      }
    };
  }

  const isBorrow = (res.action === "borrow");
  const headerColor = isBorrow ? "#1565C0" : "#2E7D32";
  const titleText = isBorrow ? "📤 借出登記成功" : "📥 歸還入庫成功";
  const exactTarget = `${res.location}_${res.itemName}`;

  return {
    type: "flex",
    altText: `${titleText}：${res.itemName}`,
    contents: {
      type: "bubble",
      size: "kilo",
      header: {
        type: "box",
        layout: "vertical",
        backgroundColor: headerColor,
        paddingAll: "12px",
        contents: [
          { type: "text", text: titleText, color: "#FFFFFF", weight: "bold", size: "md" }
        ]
      },
      body: {
        type: "box",
        layout: "vertical",
        spacing: "xs",
        contents: [
          { type: "text", text: res.itemName, weight: "bold", size: "md", color: "#222222", wrap: true },
          { type: "separator", margin: "sm" },
          { type: "text", text: `• 櫃位編號：${res.location}`, size: "xs", color: "#555555", margin: "sm" },
          { type: "text", text: `• 登記人員：${res.user}`, size: "xs", color: "#555555" },
          { type: "text", text: `• 異動數量：${res.qty} ${res.unit}`, size: "xs", color: "#555555" },
          { type: "text", text: `• 最新可用：${res.avail} ${res.unit} (借出中 ${res.lent})`, size: "sm", weight: "bold", color: res.avail <= 0 ? "#C62828" : "#2E7D32", margin: "xs" },
          { type: "text", text: `• 狀態：${res.status}`, size: "xs", color: "#555555" }
        ]
      },
      footer: {
        type: "box",
        layout: "horizontal",
        spacing: "sm",
        contents: [
          {
            type: "button",
            style: "secondary",
            height: "sm",
            action: { type: "message", label: "🙋 我的借用", text: "我的借用" }
          },
          {
            type: "button",
            style: "primary",
            color: isBorrow ? "#2E7D32" : "#1565C0",
            height: "sm",
            action: {
              type: "message",
              label: isBorrow ? "📥 立即歸還" : "📤 再次借出",
              text: isBorrow ? `還 ${exactTarget} 1` : `借 ${exactTarget} 1`
            }
          }
        ]
      }
    }
  };
}

/**
 * 個人未歸還清單 Flex Card
 */
function buildMyBorrowedFlexMessage(userName, items) {
  if (!items || items.length === 0) {
    return {
      type: "text",
      text: `🟢 ${userName} 您好！您目前沒有任何尚未歸還的借用器材。`
    };
  }

  const rows = [];
  const maxShow = Math.min(items.length, 8);
  for (let i = 0; i < maxShow; i++) {
    const it = items[i];
    rows.push({
      type: "box",
      layout: "horizontal",
      margin: "sm",
      alignItems: "center",
      contents: [
        { type: "text", text: `[${it.location}] ${it.name} x${it.qty}`, size: "xs", color: "#333333", flex: 4, wrap: true },
        {
          type: "button",
          style: "secondary",
          height: "sm",
          flex: 2,
          action: { type: "message", label: "歸還 1", text: `還 ${it.itemKey} 1` }
        }
      ]
    });
  }

  return {
    type: "flex",
    altText: `${userName} 的借用清單 (共 ${items.length} 項)`,
    contents: {
      type: "bubble",
      header: {
        type: "box",
        layout: "vertical",
        backgroundColor: "#E65100",
        paddingAll: "12px",
        contents: [
          { type: "text", text: `🙋 ${userName} 的未歸還清單`, color: "#FFFFFF", weight: "bold", size: "md" }
        ]
      },
      body: {
        type: "box",
        layout: "vertical",
        spacing: "xs",
        contents: rows
      }
    }
  };
}

/**
 * 結合童軍情境與 Gemini AI 智慧顧問
 */
function askGeminiWithContext(userId, userName, userMessage) {
  if (!GEMINI_API_KEY) {
    return "⚠️ 尚未在指令碼屬性中設定 GEMINI_API_KEY。";
  }

  const promptContext = `你是童軍團器材裝備庫的智慧管家 AI。
提問者是童軍夥伴：${userName}。
如果使用者是在諮詢露營裝備清單、童軍工程架設、炊事用具或安全注意事項，請以親切、專業、結構清晰的繁體中文回答（不使用 Markdown ** 符號，改用項目符號與換行排版，適合手機閱讀）。
若對方想借還器材，請引導他使用「借 [器材名]」或「查 [器材名]」指令。`;

  try {
    const payload = {
      systemInstruction: { parts: [{ text: promptContext }] },
      contents: [{ role: "user", parts: [{ text: userMessage }] }],
      generationConfig: { temperature: 0.7, maxOutputTokens: 2000 }
    };

    for (let m = 0; m < CANDIDATE_MODELS.length; m++) {
      const model = CANDIDATE_MODELS[m];
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`;
      const res = UrlFetchApp.fetch(url, {
        method: "post",
        contentType: "application/json",
        payload: JSON.stringify(payload),
        muteHttpExceptions: true
      });
      if (res.getResponseCode() === 200) {
        const json = JSON.parse(res.getContentText());
        const text = json.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) return text.replace(/\*\*/g, "");
      }
    }
    return "抱歉，AI 思考忙碌中，請稍候重試或輸入「說明」查看庫存操作指令。";
  } catch (err) {
    return "系統處理異常: " + err.toString();
  }
}

/**
 * 取得 LINE 使用者暱稱
 */
function getUserDisplayName(userId) {
  if (!LINE_CHANNEL_ACCESS_TOKEN || !userId) return null;
  try {
    const url = "https://api.line.me/v2/bot/profile/" + userId;
    const res = UrlFetchApp.fetch(url, {
      headers: { "Authorization": "Bearer " + LINE_CHANNEL_ACCESS_TOKEN },
      muteHttpExceptions: true
    });
    if (res.getResponseCode() === 200) {
      return JSON.parse(res.getContentText()).displayName;
    }
  } catch (e) {}
  return null;
}

/**
 * 統一回覆 LINE 訊息 (附加 8 顆完善底部快捷按鈕 Quick Reply)
 */
function replyLinePayloads(replyToken, payloadMessages) {
  if (!LINE_CHANNEL_ACCESS_TOKEN || !payloadMessages || payloadMessages.length === 0) {
    return;
  }

  const quickReplyItems = {
    items: [
      { type: "action", action: { type: "message", label: "📊 庫存總覽", text: "所有器材" } },
      { type: "action", action: { type: "message", label: "🙋 我的借用", text: "我的借用" } },
      { type: "action", action: { type: "message", label: "🔨 A區(五金)", text: "A區" } },
      { type: "action", action: { type: "message", label: "⛺ B區(露營)", text: "B區" } },
      { type: "action", action: { type: "message", label: "🍳 C區(餐廚)", text: "C區" } },
      { type: "action", action: { type: "message", label: "🎨 D區(工藝)", text: "D區" } },
      { type: "action", action: { type: "message", label: "⚠️ 缺貨清單", text: "缺貨清單" } },
      { type: "action", action: { type: "message", label: "📖 功能說明", text: "說明" } }
    ]
  };

  // 將 Quick Reply 掛載到最後一則訊息上
  const lastIdx = payloadMessages.length - 1;
  payloadMessages[lastIdx].quickReply = quickReplyItems;

  if (payloadMessages[lastIdx].type === "text") {
    payloadMessages[lastIdx].text = payloadMessages[lastIdx].text.substring(0, 4000);
  }

  const res = UrlFetchApp.fetch("https://api.line.me/v2/bot/message/reply", {
    method: "post",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + LINE_CHANNEL_ACCESS_TOKEN
    },
    payload: JSON.stringify({ replyToken: replyToken, messages: payloadMessages }),
    muteHttpExceptions: true
  });

  if (res.getResponseCode() !== 200) {
    console.error("LINE 回覆失敗:", res.getContentText());
  }
}
