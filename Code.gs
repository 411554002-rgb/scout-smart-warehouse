/**
 * =============================================================================
 * 童軍庫房智慧雲端管理系統 (Scout Smart Warehouse & Asset Management System)
 * 期末專題完整三層式系統後端：
 *   - 前端 (Frontend) ：獨立多功能網頁系統 (GitHub Pages) + LINE Bot (Flex Message)
 *   - 後端 (Backend)  ：Google Apps Script (GAS) Webhook & RESTful JSON API
 *   - 資料庫 (Database)：Google Sheets 雲端試算表 (庫存主表 + 借還紀錄流水帳)
 * 
 * 支援完整功能：
 *   1. 單品與整批購物車式借還 (Batch Borrow / Return) + 強制落盤持久化 (flush)
 *   2. 完整 CRUD 管理 (新增器材、盤點數量修正、待修/報廢狀態標記)
 *   3. 個人「我的借用」未歸還追蹤
 *   4. LINE Bot Flex Message 互動卡片 + Loading 特效 + 8 大快捷鍵
 *   5. Gemini AI 智慧配裝師 (結合真實庫存清單推薦裝備與櫃位)
 * 
 * 安全規範：
 *   - 嚴禁將金鑰、Token、/exec 網址寫死於程式碼中！
 *   - 請於 Apps Script「專案設定 ➔ 指令碼屬性」配置：
 *     1. LINE_CHANNEL_ACCESS_TOKEN
 *     2. GEMINI_API_KEY
 *     3. SPREADSHEET_ID
 * =============================================================================
 */

const SCRIPT_PROPERTIES = PropertiesService.getScriptProperties();
const LINE_CHANNEL_ACCESS_TOKEN = SCRIPT_PROPERTIES.getProperty("LINE_CHANNEL_ACCESS_TOKEN");
const GEMINI_API_KEY = SCRIPT_PROPERTIES.getProperty("GEMINI_API_KEY");
const TARGET_SPREADSHEET_ID = SCRIPT_PROPERTIES.getProperty("SPREADSHEET_ID") || "1narSASC-lVSBgzPSDh_T18MuwizGU7UtDv_GOXfzT4M";
const DEFAULT_CAMP_SPREADSHEET_ID = SCRIPT_PROPERTIES.getProperty("CAMP_SPREADSHEET_ID") || "1_WPmBPCoxa1bcEbYRfiKNii_L_FbJ8kcskV8VWfPQlk";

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
    if (sName.indexOf("借還紀錄") !== -1 || sName.indexOf("表單回應") !== -1 || sName.indexOf("異常回報") !== -1) continue;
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
 * GET 請求處理：健康檢查 + Web 系統 REST API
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
      return createApiResponse(getRecentLogs(80), callback);
    }
    if (action === "mylogs") {
      return createApiResponse({ success: true, user: user, items: getUserBorrowedItems(user) }, callback);
    }
    if (action === "query" && keyword) {
      return createApiResponse(searchInventory(keyword), callback);
    }
    if (action === "borrow" && keyword) {
      return createApiResponse(handleInventoryChange(keyword, true, qty, user, e.parameter.note || ""), callback);
    }
    if (action === "return" && keyword) {
      return createApiResponse(handleInventoryChange(keyword, false, qty, user, e.parameter.note || ""), callback);
    }
    if (action === "ask") {
      const q = (e.parameter.q || "").trim();
      const reply = askGeminiKitAdvisor(q || "你好", user);
      return createApiResponse({ success: true, reply: reply }, callback);
    }
    if (action === "camp_list") {
      const campId = (e.parameter.campSheetId || "").trim();
      return createApiResponse(getCampScheduleData(campId), callback);
    }
    if (action === "report_list") {
      return createApiResponse(getAllIssueReports(), callback);
    }

    return createApiResponse({ success: false, message: "未知的 action 參數" }, callback);
  } catch (err) {
    return createApiResponse({ success: false, message: err.toString() }, callback);
  }
}

/**
 * POST 請求處理：LINE Webhook + Web 前端完整 CRUD / 整批借還 API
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

    // 1. Web / Mobile 前端系統 POST API (使用 text/plain 避開 CORS 預檢)
    if (postData.source === "WEB_DASHBOARD" || postData.source === "MOBILE_APP") {
      const act = postData.action;
      const user = (postData.user || "網頁端使用者").trim();

      if (act === "borrow" || act === "return") {
        const kw = (postData.keyword || "").trim();
        const qty = Math.max(1, parseInt(postData.qty || "1", 10) || 1);
        return createApiResponse(handleInventoryChange(kw, act === "borrow", qty, user, postData.note || ""));
      }
      if (act === "batch_borrow" || act === "batch_return") {
        const items = Array.isArray(postData.items) ? postData.items : [];
        const activity = (postData.activity || "活動領用").trim();
        return createApiResponse(handleBatchTransaction(items, act === "batch_borrow", user, activity));
      }
      if (act === "add_item") {
        return createApiResponse(addNewInventoryItem(postData, user));
      }
      if (act === "update_item") {
        return createApiResponse(updateInventoryItem(postData, user));
      }
      if (act === "ask") {
        const reply = askGeminiKitAdvisor(postData.question || "", user);
        return createApiResponse({ success: true, reply: reply });
      }
      if (act === "camp_update") {
        return createApiResponse(updateCampActivityRow(postData, user));
      }
      if (act === "camp_add") {
        return createApiResponse(addCampActivityRow(postData, user));
      }
      if (act === "report_add") {
        return createApiResponse(addIssueReport(postData, user));
      }
      if (act === "report_resolve") {
        return createApiResponse(resolveIssueReport(postData, user));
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

      if (event.type === "follow") {
        const welcomeFlex = buildWelcomeFlexMessage("童軍夥伴");
        replyLinePayloads(replyToken, [welcomeFlex]);
        continue;
      }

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
 */
function processLineUserMessage(text, userName, userId) {
  const normText = text.trim();
  const lowerText = normText.toLowerCase();

  if (lowerText === "/help" || normText === "說明" || normText === "功能" || normText === "選單" ||
      normText === "你好" || normText === "您好" || normText === "哈囉" || lowerText === "hello" || lowerText === "hi") {
    return [buildWelcomeFlexMessage(userName)];
  }

  if (normText === "我的借用" || normText === "我借了什麼" || normText === "個人紀錄" || normText === "借用紀錄") {
    const myItems = getUserBorrowedItems(userName);
    return [buildMyBorrowedFlexMessage(userName, myItems)];
  }

  if (normText === "所有器材" || normText === "全部器材" || normText === "器材清單" || normText === "庫存總覽") {
    return [{ type: "text", text: getAllInventorySummary() }];
  }

  const zoneMatch = normText.match(/^([A-Fa-f])(?:區|櫃)?(?:清單)?$/);
  if (zoneMatch) {
    const zoneChar = zoneMatch[1].toUpperCase();
    return [{ type: "text", text: getZoneInventory(zoneChar) }];
  }

  if (normText === "缺貨清單" || normText === "誰被借完了" || normText === "已全數借出" || normText === "借出清單") {
    return [{ type: "text", text: getOutOfStockSummary() }];
  }

  const borrowMatch = normText.match(/^(?:借|借出|領取)\s*(.+?)(?:\s+(\d+))?$/);
  if (borrowMatch) {
    const itemKeyword = borrowMatch[1].trim();
    const qty = borrowMatch[2] ? parseInt(borrowMatch[2], 10) : 1;
    const res = handleInventoryChange(itemKeyword, true, qty, userName, "LINE Bot 登記");
    return [buildTransactionFlexMessage(res)];
  }

  const returnMatch = normText.match(/^(?:還|歸還|放回)\s*(.+?)(?:\s+(\d+))?$/);
  if (returnMatch) {
    const itemKeyword = returnMatch[1].trim();
    const qty = returnMatch[2] ? parseInt(returnMatch[2], 10) : 1;
    const res = handleInventoryChange(itemKeyword, false, qty, userName, "LINE Bot 登記");
    return [buildTransactionFlexMessage(res)];
  }

  const queryMatch = normText.match(/^(?:查|查詢|庫存|找)\s*(.+)$/);
  if (queryMatch) {
    const keyword = queryMatch[1].trim();
    const searchRes = searchInventory(keyword);
    return [buildSearchCarouselFlexMessage(searchRes)];
  }

  if (/^[A-Fa-f]\d+-\d+$/i.test(normText) || /^[A-Fa-f]\d+$/i.test(normText)) {
    const searchRes = searchInventory(normText);
    return [buildSearchCarouselFlexMessage(searchRes)];
  }

  return [{ type: "text", text: askGeminiKitAdvisor(normText, userName) }];
}

/**
 * 解析試算表欄位索引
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
 * 解析單列器材資料 (含效期、待修與待盤點標記)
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
  let needsRepair = false;

  if (statusStr.indexOf("待修") !== -1 || statusStr.indexOf("壞") !== -1 || statusStr.indexOf("報廢") !== -1 ||
      name.indexOf("待修") !== -1 || name.indexOf("(壞)") !== -1 || name.indexOf("壞掉") !== -1) {
    status = "🟡 待修中";
    needsRepair = true;
  } else if (statusStr.indexOf("借完") !== -1 || statusStr.indexOf("已全數借出") !== -1 || statusStr.indexOf("已拿走") !== -1) {
    status = "🔴 已全數借出";
    isOut = true;
    if (available > 0 && lent === 0) available = 0;
  } else if (hasExplicitTotal && total > 0 && available <= 0) {
    status = "🔴 已全數借出";
    isOut = true;
  }

  const needsAudit = (!hasExplicitTotal || rawTotal === "?" || rawTotal === "N" || row[cols.avail] === true);

  return {
    rowIdx: rowNumber,
    cols: cols,
    location: loc,
    name: name,
    rawTotal: rawTotal,
    total: total,
    hasExplicitTotal: hasExplicitTotal,
    lent: lent,
    available: available,
    unit: unit,
    status: status,
    statusNote: statusStr,
    isOut: isOut,
    needsRepair: needsRepair,
    needsAudit: needsAudit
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
  let repairCount = 0;
  let auditCount = 0;

  for (let r = 1; r < data.length; r++) {
    const parsed = parseInventoryRow(data[r], r + 1, cols);
    if (!parsed) continue;
    items.push({
      rowIdx: parsed.rowIdx,
      location: parsed.location,
      name: parsed.name,
      rawTotal: parsed.rawTotal,
      total: parsed.total,
      hasExplicitTotal: parsed.hasExplicitTotal,
      lent: parsed.lent,
      available: parsed.available,
      unit: parsed.unit,
      status: parsed.status,
      statusNote: parsed.statusNote,
      isOut: parsed.isOut,
      needsRepair: parsed.needsRepair,
      needsAudit: parsed.needsAudit
    });

    const z = parsed.location.charAt(0).toUpperCase();
    if (zoneCounts.hasOwnProperty(z)) zoneCounts[z]++;
    else zoneCounts.OTHER++;
    if (parsed.isOut) outCount++;
    if (parsed.needsRepair) repairCount++;
    if (parsed.needsAudit) auditCount++;
  }

  return {
    success: true,
    summary: {
      totalItems: items.length,
      outOfStock: outCount,
      normalItems: items.length - outCount,
      repairCount: repairCount,
      auditCount: auditCount,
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

  if (matched.length === 0 && exactLoc) {
    return searchInventory(exactName || exactLoc);
  }

  return { success: true, keyword: rawKey, count: matched.length, items: matched };
}

/**
 * 單品借還更動試算表
 */
function handleInventoryChange(keyword, isBorrow, qty, user, note) {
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

  sheet.getRange(rowIdx, cols.lent + 1).setValue(newLent);
  sheet.getRange(rowIdx, cols.avail + 1).setValue(newAvail);

  const newStatus = (newAvail <= 0) ? "🔴 已全數借出" : (item.needsRepair ? "🟡 待修中" : "🟢 正常");
  sheet.getRange(rowIdx, cols.status + 1).setValue(newStatus);
  SpreadsheetApp.flush();

  const logSheet = getLogSheet();
  const timestamp = Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy-MM-dd HH:mm:ss");
  if (logSheet) {
    const actionText = isBorrow ? "借出" : "歸還";
    logSheet.appendRow([timestamp, user, actionText, `${item.location}_${item.name}`, qty, note || "雲端系統自動登記"]);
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
 * 活動裝備籃：整批借出 / 整批歸還 (Batch Transaction)
 */
function handleBatchTransaction(itemsArray, isBorrow, user, activityName) {
  if (!itemsArray || itemsArray.length === 0) {
    return { success: false, message: "裝備籃是空的，無法執行批次處理。" };
  }

  const results = [];
  let okCount = 0;
  let failCount = 0;
  const noteTag = `活動：${activityName}`;

  for (let i = 0; i < itemsArray.length; i++) {
    const entry = itemsArray[i];
    const kw = (entry.keyword || entry.name || "").trim();
    const qty = Math.max(1, parseInt(entry.qty || "1", 10) || 1);
    if (!kw) continue;

    const r = handleInventoryChange(kw, isBorrow, qty, user, noteTag);
    results.push({ keyword: kw, qty: qty, success: r.success, message: r.message });
    if (r.success) okCount++;
    else failCount++;
  }

  return {
    success: okCount > 0,
    okCount: okCount,
    failCount: failCount,
    activity: activityName,
    results: results,
    message: `整批處理完成：成功 ${okCount} 項，未通過 ${failCount} 項。`
  };
}

/**
 * CRUD - 新增器材至試算表
 */
function addNewInventoryItem(payload, user) {
  const sheet = getInventorySheet();
  if (!sheet) return { success: false, message: "找不到庫存工作表" };

  const location = (payload.location || "").toString().trim().toUpperCase();
  const name = (payload.name || "").toString().trim();
  const total = Math.max(0, parseFloat(payload.total) || 1);
  const unit = (payload.unit || "個").toString().trim();
  const statusNote = (payload.statusNote || "🟢 正常").toString().trim();

  if (!location || !name) {
    return { success: false, message: "請填寫完整的櫃位編號與器材名稱！" };
  }

  // 依照庫存主表欄位順序寫入: [空白, 編號, 名稱, 數量, 單位, 借出數(0), 可用數(total), 狀態]
  sheet.appendRow(["", location, name, total, unit, 0, total, statusNote]);
  SpreadsheetApp.flush();

  const logSheet = getLogSheet();
  if (logSheet) {
    const timestamp = Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy-MM-dd HH:mm:ss");
    logSheet.appendRow([timestamp, user, "新增建檔", `${location}_${name}`, total, `單位:${unit}`]);
    SpreadsheetApp.flush();
  }

  return {
    success: true,
    message: `✅ 已新增器材「[${location}] ${name} (${total}${unit})」至資料庫！`
  };
}

/**
 * CRUD - 盤點修改現有器材資訊 / 報修標記
 */
function updateInventoryItem(payload, user) {
  const sheet = getInventorySheet();
  if (!sheet) return { success: false, message: "找不到庫存工作表" };

  const rowIdx = parseInt(payload.rowIdx, 10);
  if (!rowIdx || rowIdx < 2) {
    return { success: false, message: "無效的資料列索引 (rowIdx)" };
  }

  const data = sheet.getDataRange().getValues();
  if (rowIdx > data.length) {
    return { success: false, message: "指定的器材列不存在" };
  }

  const cols = detectColumnIndices(data[0]);
  const newLoc = (payload.location || data[rowIdx - 1][cols.loc] || "").toString().trim().toUpperCase();
  const newName = (payload.name || data[rowIdx - 1][cols.name] || "").toString().trim();
  const newTotal = (payload.total !== undefined && payload.total !== "") ? Math.max(0, parseFloat(payload.total)) : parseFloat(data[rowIdx - 1][cols.total]) || 1;
  const newUnit = (payload.unit || data[rowIdx - 1][cols.unit] || "個").toString().trim();
  const newLent = (payload.lent !== undefined && payload.lent !== "") ? Math.max(0, parseFloat(payload.lent)) : 0;
  const newAvail = Math.max(0, newTotal - newLent);
  const newStatus = (payload.statusNote !== undefined && payload.statusNote !== "") ? payload.statusNote.toString().trim() : (newAvail <= 0 ? "🔴 已全數借出" : "🟢 正常");

  sheet.getRange(rowIdx, cols.loc + 1).setValue(newLoc);
  sheet.getRange(rowIdx, cols.name + 1).setValue(newName);
  sheet.getRange(rowIdx, cols.total + 1).setValue(newTotal);
  sheet.getRange(rowIdx, cols.unit + 1).setValue(newUnit);
  sheet.getRange(rowIdx, cols.lent + 1).setValue(newLent);
  sheet.getRange(rowIdx, cols.avail + 1).setValue(newAvail);
  sheet.getRange(rowIdx, cols.status + 1).setValue(newStatus);
  SpreadsheetApp.flush();

  const logSheet = getLogSheet();
  if (logSheet) {
    const timestamp = Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy-MM-dd HH:mm:ss");
    logSheet.appendRow([timestamp, user, "盤點修正", `${newLoc}_${newName}`, newTotal, `狀態:${newStatus}`]);
    SpreadsheetApp.flush();
  }

  return {
    success: true,
    message: `✅ 已更新「[${newLoc}] ${newName}」：總數 ${newTotal}${newUnit}，狀態 ${newStatus}`
  };
}

/**
 * 查詢個人尚未歸還之器材清單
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
 * 取得最新借還紀錄
 */
function getRecentLogs(limit) {
  const logSheet = getLogSheet();
  if (!logSheet) return { success: true, logs: [] };
  const data = logSheet.getDataRange().getValues();
  const logs = [];
  for (let r = data.length - 1; r >= 1 && logs.length < (limit || 80); r--) {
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
         `• 待修中器材：${s.repairCount} 項\n` +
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
// LINE Flex Message 視覺化卡片建構器
// =============================================================================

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
          { type: "text", text: "🧠 AI 智慧配裝顧問", weight: "bold", size: "sm", color: "#1B5E20", margin: "sm" },
          { type: "text", text: "直接提問露營炊事、繩結或工程安全，由 Gemini AI 結合倉庫實際庫存推薦裝備與櫃位！", size: "xs", color: "#666666", wrap: true }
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
 * Gemini AI 智慧配裝顧問：讀取真實庫存給出對應櫃位與裝備建議
 */
function askGeminiKitAdvisor(userMessage, userName) {
  if (!GEMINI_API_KEY) {
    return "⚠️ 尚未在指令碼屬性中設定 GEMINI_API_KEY。";
  }

  // 取樣庫存清單提供給 AI 作為真實庫存參考 (A~D 常用露營/五金/炊事/工藝器材)
  let catalogSnapshot = "";
  try {
    const all = getAllInventoryData();
    if (all.success && all.items.length > 0) {
      const availableSamples = all.items
        .filter(it => !it.isOut && !it.needsRepair && it.available > 0)
        .slice(0, 120)
        .map(it => `[${it.location}] ${it.name}(剩${it.available}${it.unit})`);
      catalogSnapshot = availableSamples.join("、");
    }
  } catch (e) {}

  const promptContext = `你是童軍團器材裝備庫的「智慧配裝師 AI」。提問者是童軍夥伴：${userName}。
以下是倉庫目前的真實可用裝備清單參考（含櫃位編號）：
${catalogSnapshot}

回答原則：
1. 請以親切、專業、結構清晰的繁體中文回答（不要使用 Markdown ** 符號，改用 • 與換行排版）。
2. 若對方詢問活動/露營配裝，請優先從上方真實倉庫清單中挑選適合的器材並標註【櫃位編號與品名】，例如：[A1-7] 粗童軍繩、[B3-1] 卡式瓦斯爐。
3. 提醒使用者可以直接輸入「借 [品名]」或到網頁版將裝備加入活動裝備籃！`;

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

// =============================================================================
// 營隊三位一體指揮中心 (總召細流 × 教案編輯 × 事務長備料) API
// =============================================================================

function getCampSheet(overrideSheetId) {
  const id = (overrideSheetId || DEFAULT_CAMP_SPREADSHEET_ID || "").trim();
  if (!id) return null;
  try {
    const ss = SpreadsheetApp.openById(id);
    return ss ? ss.getSheets()[0] : null;
  } catch (e) {
    console.warn("無法開啟營隊細流試算表:", e.toString());
    return null;
  }
}

function getCampScheduleData(overrideSheetId) {
  const sheet = getCampSheet(overrideSheetId);
  if (!sheet) return { success: false, message: "無法開啟營隊細流試算表，請確認 ID 與共享權限。" };

  const data = sheet.getDataRange().getValues();
  const rows = [];
  let currentDay = "未分類日期";

  for (let r = 1; r < data.length; r++) {
    const row = data[r];
    const col0 = (row[0] || "").toString().trim();
    const activity = (row[1] || "").toString().trim();
    const owner = (row[2] || "").toString().trim();
    const desc = (row[3] || "").toString().trim();
    const progress = (row[4] || "").toString().trim();
    const materials = (row[5] || "").toString().trim();
    const location = (row[6] || "").toString().trim();
    const staffing = (row[7] || "").toString().trim();
    const notes = (row[8] || "").toString().trim();

    if (!col0 && !activity && !owner && !desc && !materials) continue;

    // 偵測日期分隔列 (如 1/29, 1/30, 2/2（一）)
    if (col0 && !activity && !materials && /^\d{1,2}\/\d{1,2}/.test(col0)) {
      currentDay = col0;
      continue;
    }

    rows.push({
      rowIdx: r + 1,
      day: currentDay,
      time: col0,
      activity: activity || "(未命名活動)",
      owner: owner,
      desc: desc,
      progress: progress,
      materials: materials,
      location: location,
      staffing: staffing,
      notes: notes
    });
  }

  return { success: true, sheetName: sheet.getName(), count: rows.length, rows: rows };
}

function updateCampActivityRow(payload, user) {
  const sheet = getCampSheet(payload.campSheetId);
  if (!sheet) return { success: false, message: "無法開啟營隊細流試算表。" };

  const rowIdx = parseInt(payload.rowIdx, 10);
  if (!rowIdx || rowIdx < 2) return { success: false, message: "無效的細流列索引" };

  const values = [[
    (payload.time || "").toString(),
    (payload.activity || "").toString(),
    (payload.owner || "").toString(),
    (payload.desc || "").toString(),
    (payload.progress || "").toString(),
    (payload.materials || "").toString(),
    (payload.location || "").toString(),
    (payload.staffing || "").toString(),
    (payload.notes || "").toString()
  ]];

  sheet.getRange(rowIdx, 1, 1, 9).setValues(values);
  SpreadsheetApp.flush();

  return { success: true, message: `✅ 已同步更新「${payload.activity}」細流與教案資料！` };
}

function addCampActivityRow(payload, user) {
  const sheet = getCampSheet(payload.campSheetId);
  if (!sheet) return { success: false, message: "無法開啟營隊細流試算表。" };

  const activity = (payload.activity || "").toString().trim();
  if (!activity) return { success: false, message: "請填寫活動名稱！" };

  sheet.appendRow([
    (payload.time || "").toString(),
    activity,
    (payload.owner || "").toString(),
    (payload.desc || "").toString(),
    (payload.progress || "").toString(),
    (payload.materials || "").toString(),
    (payload.location || "").toString(),
    (payload.staffing || "").toString(),
    (payload.notes || "").toString()
  ]);
  SpreadsheetApp.flush();

  return { success: true, message: `✅ 已新增活動「${activity}」至營隊細流試算表！` };
}

// =============================================================================
// 庫房找不到 / 異常回報追蹤模組 (Issue & Missing Item Reports)
// =============================================================================

function getReportSheet() {
  const ss = getTargetSpreadsheet();
  if (!ss) return null;
  let sheet = ss.getSheetByName("異常回報");
  if (!sheet) {
    sheet = ss.insertSheet("異常回報");
    sheet.appendRow(["回報編號", "回報時間", "回報人", "櫃位", "器材名稱", "問題類型", "現場說明", "處理狀態"]);
    SpreadsheetApp.flush();
  }
  return sheet;
}

function getAllIssueReports() {
  const sheet = getReportSheet();
  if (!sheet) return { success: false, message: "無法開啟異常回報工作表", reports: [] };
  const data = sheet.getDataRange().getValues();
  const reports = [];
  for (let i = data.length - 1; i >= 1; i--) {
    const r = data[i];
    if (!r[0] && !r[4]) continue;
    const ts = r[1] instanceof Date
      ? Utilities.formatDate(r[1], Session.getScriptTimeZone(), "yyyy/MM/dd HH:mm")
      : (r[1] || "").toString();
    reports.push({
      rowIdx: i + 1,
      id: (r[0] || "").toString(),
      timestamp: ts,
      reporter: (r[2] || "").toString(),
      location: (r[3] || "").toString(),
      itemName: (r[4] || "").toString(),
      issueType: (r[5] || "").toString(),
      note: (r[6] || "").toString(),
      status: (r[7] || "🔴 待處理").toString()
    });
  }
  return { success: true, count: reports.length, reports: reports };
}

function addIssueReport(payload, user) {
  const sheet = getReportSheet();
  if (!sheet) return { success: false, message: "無法寫入異常回報工作表" };

  const id = "RPT-" + Math.floor(100000 + Math.random() * 900000);
  const nowStr = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "yyyy/MM/dd HH:mm");
  const reporter = (payload.reporter || user || "團員").toString().trim();
  const location = (payload.location || "").toString().trim().toUpperCase();
  const itemName = (payload.itemName || "").toString().trim();
  const issueType = (payload.issueType || "❓ 找不到／箱內無此物").toString().trim();
  const note = (payload.note || "").toString().trim();

  if (!itemName && !location) {
    return { success: false, message: "請填寫器材名稱或櫃位！" };
  }

  sheet.appendRow([id, nowStr, reporter, location, itemName, issueType, note, "🔴 待處理"]);
  SpreadsheetApp.flush();

  return {
    success: true,
    message: `🚨 已成功提交回報「[${location}] ${itemName}」(${issueType})，器材組將盡快處理！`,
    report: { id: id, timestamp: nowStr, reporter: reporter, location: location, itemName: itemName, issueType: issueType, note: note, status: "🔴 待處理" }
  };
}

function resolveIssueReport(payload, user) {
  const sheet = getReportSheet();
  if (!sheet) return { success: false, message: "無法開啟異常回報工作表" };

  const targetId = (payload.id || "").toString().trim();
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if ((data[i][0] || "").toString().trim() === targetId) {
      const doneText = `✅ 已處理 (${user || "器材組"})`;
      sheet.getRange(i + 1, 8).setValue(doneText);
      SpreadsheetApp.flush();
      return { success: true, message: `✅ 回報 ${targetId} 已標記為已處理！` };
    }
  }
  return { success: false, message: `找不到回報編號 ${targetId}` };
}
