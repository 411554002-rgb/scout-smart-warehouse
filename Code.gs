/**
 * =============================================================================
 * 童軍庫房智慧雲端管家系統 (Scout Smart Warehouse & Asset Management)
 * 期末專題：前端 (LINE Client) + 後端 (GAS Webhook Engine) + 資料庫 (Google Sheets)
 * 
 * 核心功能：
 * 1. ⚡ 即時性體驗：支援 LINE 官方「正在輸入中 (Loading Animation)」特效
 * 2. 🎯 一開始即附帶快捷鍵：好友加入 (Follow) 與任何問候，第一時間主動彈出 Quick Reply
 * 3. 📦 完整分區捷徑：A區 (五金)、B區 (露營)、C區 (餐廚)、D區 (工藝耗材) 全面到齊
 * 4. 🛡️ 缺貨清單精準過濾：
 *    - 解決第 1 列被當作資料印出「`編號` 名稱」的錯誤 (從 r = 1 開始檢查，並跳過標題)
 *    - 解決「未建檔數量」的器材 (如麻繩、竹子) 被誤報為缺貨的錯誤
 *    - 嚴格只列出【真正被借光】的器材 (借完 / 已全數借出 / 借出數 >= 總量)
 * 5. 🔄 雙向閉環：自然語言查庫存、即時借還扣帳、防呆警報、自動登記人員與時間
 * 6. 🧠 Gemini AI 露營與童軍技能顧問
 * =============================================================================
 */

// 讀取環境變數
const SCRIPT_PROPERTIES = PropertiesService.getScriptProperties();
const LINE_CHANNEL_ACCESS_TOKEN = SCRIPT_PROPERTIES.getProperty("LINE_CHANNEL_ACCESS_TOKEN");
const GEMINI_API_KEY = SCRIPT_PROPERTIES.getProperty("GEMINI_API_KEY");
const TARGET_SPREADSHEET_ID = SCRIPT_PROPERTIES.getProperty("SPREADSHEET_ID") || "1narSASC-lVSBgzPSDh_T18MuwizGU7UtDv_GOXfzT4M";

// 可用 Gemini 備援模型
const CANDIDATE_MODELS = ["gemini-1.5-flash", "gemini-2.0-flash"];

/**
 * 取得目標試算表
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
 * 取得庫存主工作表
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
 * 取得借還紀錄工作表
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
 * GET 請求健康檢查
 */
function doGet(e) {
  return ContentService.createTextOutput("童軍倉庫雲端管理 API 運作中 (Ready)！");
}

/**
 * POST 請求處理 (LINE Webhook 入口)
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

    const events = postData.events;
    if (!events || events.length === 0) {
      return ContentService.createTextOutput("OK");
    }

    for (let i = 0; i < events.length; i++) {
      const event = events[i];
      const replyToken = event.replyToken;
      const userId = event.source ? event.source.userId : "";

      // 1. 好友加入 (Follow 事件) ➔ 主動推播精美歡迎詞 + 底部快捷鍵
      if (event.type === "follow") {
        const welcomeText = "🏕️ **您好！歡迎使用【童軍庫房智慧管家】**\n\n" +
                            "我是您的專屬器材管理助理。無論是在團部庫房整理裝備，或是在戶外營地，您都可以直接透過手機快速查詢庫存與辦理借還！\n\n" +
                            "💡 **快速開始：**\n" +
                            "請直接點選下方【快捷按鈕】，或輸入「說明」查看完整指令。";
        replyLineMessage(replyToken, welcomeText);
        continue;
      }

      // 2. 文字訊息事件
      if (event.type === "message" && event.message.type === "text") {
        // ✨ 發送 LINE 官方「正在輸入中 (Loading Animation)」特效！
        if (userId) {
          sendLineLoadingAnimation(userId, 10);
        }

        const userMsg = event.message.text.trim();
        const userName = getUserDisplayName(userId) || "童軍夥伴";

        // 處理使用者指令與自然語言
        const replyText = processUserMessage(userMsg, userName, userId);
        replyLineMessage(replyToken, replyText);
      }
    }

    return ContentService.createTextOutput("OK");
  } catch (error) {
    console.error("doPost 處理異常: " + error.toString());
    return ContentService.createTextOutput("OK");
  }
}

/**
 * LINE 官方載入特效：發送「正在輸入中...」動態氣泡
 */
function sendLineLoadingAnimation(chatId, loadingSeconds) {
  if (!LINE_CHANNEL_ACCESS_TOKEN || !chatId) return;
  try {
    const url = "https://api.line.me/v2/bot/chat/loading/start";
    UrlFetchApp.fetch(url, {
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
 * 核心訊息邏輯：指令解析與自然語言處理
 */
function processUserMessage(text, userName, userId) {
  const normText = text.trim();

  // 1. 歡迎詞 / 開頭詞與功能說明
  if (normText === "/help" || normText === "說明" || normText === "功能" || normText === "選單" || 
      normText === "你好" || normText === "您好" || normText === "哈囉" || normText === "hello" || normText === "hi") {
    return `🏕️ **【童軍庫房智慧管家】使用指引**\n\n` +
           `👋 您好，${userName}！您可以直接點擊下方【快捷鍵】或直接輸入文字：\n\n` +
           `📦 **【查詢器材與庫存】**\n` +
           `• 查 虎頭鉗 (查單項品名)\n` +
           `• 查 繩 / 查 爐 / 查 刀 (關鍵字模糊搜尋)\n` +
           `• 查 A1-2 (查詢某特定箱子內的所有物品)\n` +
           `• 輸入 **A區** / **B區** / **C區** / **D區** 查看分區清單\n` +
           `• 輸入 **所有器材** 查看庫房總體統計\n\n` +
           `🔄 **【登記借出 / 歸還】**\n` +
           `• 借 虎頭鉗  /  借 A1-2\n` +
           `• 還 虎頭鉗  /  還 A1-2\n` +
           `• 借 營釘 5 (指定數量)\n\n` +
           `⚠️ **【特別查詢】**\n` +
           `• 輸入 **缺貨清單** 查看目前被借完的器材\n` +
           `• 直接發問露營、生火、童軍技能，AI 顧問為您解答！`;
  }

  // 2. 查看所有器材總覽
  if (normText === "所有器材" || normText === "全部器材" || normText === "器材清單" || normText === "庫存總覽") {
    return getAllInventorySummary();
  }

  // 3. 查看分區清單 (支援 A區, B區, C區, D區)
  const zoneMatch = normText.match(/^([A-Da-d])(?:區|櫃)?(?:清單)?$/);
  if (zoneMatch) {
    const zoneChar = zoneMatch[1].toUpperCase();
    return getZoneInventory(zoneChar);
  }

  // 4. 缺貨清單查詢 (精準判斷可用數與狀態)
  if (normText === "缺貨清單" || normText === "誰被借完了" || normText === "已全數借出" || normText === "借出清單") {
    return getOutOfStockSummary();
  }

  // 5. 借出指令匹配 (支援：借 虎頭鉗、借出 A1-2、借 營釘 5)
  const borrowMatch = normText.match(/^(借|借出|領取)\s*([A-Za-z0-9_\-\u4e00-\u9fa5\s]+?)(?:\s+(\d+))?$/);
  if (borrowMatch) {
    const itemKeyword = borrowMatch[2].trim();
    const qty = borrowMatch[3] ? parseInt(borrowMatch[3], 10) : 1;
    const res = handleInventoryChange(itemKeyword, true, qty, userName);
    return res.message;
  }

  // 6. 歸還指令匹配 (支援：還 虎頭鉗、歸還 A1-2、還 營釘 5)
  const returnMatch = normText.match(/^(還|歸還|放回)\s*([A-Za-z0-9_\-\u4e00-\u9fa5\s]+?)(?:\s+(\d+))?$/);
  if (returnMatch) {
    const itemKeyword = returnMatch[2].trim();
    const qty = returnMatch[3] ? parseInt(returnMatch[3], 10) : 1;
    const res = handleInventoryChange(itemKeyword, false, qty, userName);
    return res.message;
  }

  // 7. 庫存查詢指令匹配 (支援：查 虎頭鉗、查詢 A1-2、找 營燈)
  const queryMatch = normText.match(/^(查|查詢|庫存|找)\s*([A-Za-z0-9_\-\u4e00-\u9fa5\s]+)$/);
  if (queryMatch) {
    const keyword = queryMatch[2].trim();
    return formatQueryResult(searchInventory(keyword));
  }

  // 8. 若直接輸入櫃位格式 (如 A1-2, B3-4, d2-1)
  if (/^[A-Za-z]\d+-\d+$/i.test(normText) || /^[A-Za-z]\d+$/i.test(normText)) {
    return formatQueryResult(searchInventory(normText));
  }

  // 9. 其餘訊息交付 Google Gemini 智慧解答 (結合童軍庫存情境)
  return askGeminiWithContext(userId, userName, normText);
}

/**
 * 試算表智慧搜尋器材
 */
function searchInventory(keyword) {
  const sheet = getInventorySheet();
  if (!sheet) return { success: false, message: "找不到庫存工作表。" };

  const data = sheet.getDataRange().getValues();
  if (data.length < 2) return { success: false, message: "試算表無資料。" };

  const normKey = keyword.toString().trim().toUpperCase();
  const matched = [];

  // 表頭欄位定位
  let locCol = 1;      // Col 1: 編號/櫃位
  let nameCol = 2;     // Col 2: 名稱
  let totalCol = 3;    // Col 3: 數量 (總量)
  let unitCol = 4;     // Col 4: 單位
  let lentCol = 5;     // Col 5: 借出數
  let availCol = 6;    // Col 6: 可用數
  let statusCol = 7;   // Col 7: 狀態 (例如: 借完, 正常)

  // 動態檢查第 1 列欄位索引
  const header = data[0];
  for (let c = 0; c < header.length; c++) {
    const title = (header[c] || "").toString().trim();
    if (title === "編號" || title.indexOf("櫃位") !== -1) locCol = c;
    else if (title === "名稱" || title.indexOf("器材") !== -1) nameCol = c;
    else if (title === "數量" || title.indexOf("總數量") !== -1) totalCol = c;
    else if (title === "單位") unitCol = c;
    else if (title.indexOf("借出數") !== -1) lentCol = c;
    else if (title.indexOf("可用數") !== -1) availCol = c;
    else if (title.indexOf("狀態") !== -1) statusCol = c;
  }

  for (let r = 1; r < data.length; r++) {
    const row = data[r];
    const loc = (row[locCol] || "").toString().trim();
    const name = (row[nameCol] || "").toString().trim();
    if (!name && !loc) continue;
    if (name === "名稱" || loc === "編號") continue; // 排除標題列

    // 比對櫃位或器材名稱
    if (loc.toUpperCase().indexOf(normKey) !== -1 || name.toUpperCase().indexOf(normKey) !== -1) {
      let rawTotal = row[totalCol];
      let total = 1;
      if (rawTotal !== "" && !isNaN(parseFloat(rawTotal))) {
        total = parseFloat(rawTotal);
      }

      // 借出數讀取
      let rawLent = row[lentCol];
      let lent = 0;
      if (rawLent !== null && rawLent !== "" && typeof rawLent !== "boolean" && !isNaN(parseFloat(rawLent))) {
        lent = parseFloat(rawLent);
      }

      // 可用數讀取
      let rawAvail = row[availCol];
      let available;
      if (rawAvail !== null && rawAvail !== "" && typeof rawAvail !== "boolean" && !isNaN(parseFloat(rawAvail))) {
        available = parseFloat(rawAvail);
      } else {
        available = Math.max(0, total - lent);
      }

      let unit = (row[unitCol] && typeof row[unitCol] === "string" && row[unitCol].trim()) ? row[unitCol].trim() : "個";
      
      // 狀態判斷
      let statusStr = (row[statusCol] || "").toString().trim();
      let status = "🟢 正常";
      if (available <= 0 || statusStr.indexOf("借完") !== -1 || statusStr.indexOf("已全數借出") !== -1) {
        status = "🔴 已全數借出";
      } else if (statusStr.indexOf("待修") !== -1) {
        status = "🟡 待修中";
      }

      matched.push({
        rowIdx: r + 1,
        locCol: locCol,
        totalCol: totalCol,
        lentCol: lentCol,
        availCol: availCol,
        statusCol: statusCol,
        location: loc,
        name: name,
        total: total,
        lent: lent,
        available: available,
        unit: unit,
        status: status
      });
    }
  }

  return { success: true, keyword: keyword, count: matched.length, items: matched };
}

/**
 * 格式化查詢文字回傳
 */
function formatQueryResult(searchResult) {
  if (!searchResult.success) return searchResult.message;
  if (searchResult.count === 0) {
    return `🔍 查無與「${searchResult.keyword}」相關的器材。\n請確認品名或櫃位編號（如 A1-2、營燈、瓦斯爐）。`;
  }

  let text = `📦 **【器材庫存查詢結果】(共 ${searchResult.count} 筆)**\n`;
  const maxShow = Math.min(searchResult.count, 5);

  for (let i = 0; i < maxShow; i++) {
    const it = searchResult.items[i];
    text += `\n🏷️ **${it.name}**\n` +
            `• 櫃位編號：\`${it.location}\`\n` +
            `• 現存可用：**${it.available}** ${it.unit} (總量 ${it.total})\n` +
            `• 借出狀態：${it.status}\n` +
            `────────────`;
  }

  if (searchResult.count > 5) {
    text += `\n*(還有 ${searchResult.count - 5} 筆未列出，請縮小關鍵字精確查詢)*`;
  }
  return text;
}

/**
 * 借還更動試算表核心邏輯
 */
function handleInventoryChange(keyword, isBorrow, qty, user) {
  const searchRes = searchInventory(keyword);
  if (!searchRes.success || searchRes.count === 0) {
    return {
      success: false,
      message: `❌ 找不到器材「${keyword}」，無法進行${isBorrow ? "借出" : "歸還"}登記。`
    };
  }

  const item = searchRes.items[0];
  const sheet = getInventorySheet();
  const rowIdx = item.rowIdx;

  let currentTotal = item.total;
  let currentLent = item.lent;
  let currentAvail = item.available;

  let newLent = currentLent;
  let newAvail = currentAvail;

  if (isBorrow) {
    if (currentAvail < qty) {
      return {
        success: false,
        message: `🔴 **【無法借出】**\n器材「${item.name}」現存可用數僅剩 **${currentAvail}** ${item.unit}，不足欲借出的 ${qty} ${item.unit}。`
      };
    }
    newLent += qty;
    newAvail -= qty;
  } else {
    // 歸還
    if (currentLent <= 0 && currentAvail >= currentTotal) {
      return {
        success: false,
        message: `⚠️ **【提醒】** 器材「${item.name}」目前在庫量為滿額 (${currentTotal} ${item.unit})，無人借出，無需重複歸還。`
      };
    }
    newLent = Math.max(0, currentLent - qty);
    newAvail = Math.min(currentTotal, currentAvail + qty);
  }

  // 寫入試算表對應欄位
  // Col 6 (F欄): 借出數
  sheet.getRange(rowIdx, item.lentCol + 1).setValue(newLent);
  // Col 7 (G欄): 可用數
  sheet.getRange(rowIdx, item.availCol + 1).setValue(newAvail);
  
  // Col 8 (H欄): 狀態文字
  const newStatus = (newAvail <= 0) ? "🔴 已全數借出" : "🟢 正常";
  sheet.getRange(rowIdx, item.statusCol + 1).setValue(newStatus);

  // 強制立即同步寫入 Google 試算表實體儲存
  SpreadsheetApp.flush();

  // 寫入借還流水帳日誌
  const logSheet = getLogSheet();
  if (logSheet) {
    const timestamp = Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy-MM-dd HH:mm:ss");
    const actionText = isBorrow ? "借出" : "歸還";
    logSheet.appendRow([timestamp, user, actionText, `${item.location}_${item.name}`, qty, "LINE Bot 自動登記"]);
    SpreadsheetApp.flush();
  }

  const actionMsg = isBorrow ? "借出成功 ✅" : "歸還成功 🎉";
  return {
    success: true,
    action: isBorrow ? "borrow" : "return",
    itemName: item.name,
    location: item.location,
    avail: newAvail,
    lent: newLent,
    message: `📋 **【${actionMsg}】**\n\n` +
             `• 器材名稱：${item.name}\n` +
             `• 櫃位位置：\`${item.location}\`\n` +
             `• 登記人員：${user}\n` +
             `• 異動數量：${qty} ${item.unit}\n` +
             `• 最新可用：**${newAvail}** ${item.unit} (在庫借出中: ${newLent})\n` +
             `• 狀態：${newStatus}`
  };
}

/**
 * 統計全數借出清單 (已精準重構：排除標題、排除未標數量品項，只抓真正被借光的裝備)
 */
function getOutOfStockSummary() {
  const sheet = getInventorySheet();
  if (!sheet) return "找不到庫存表。";
  const data = sheet.getDataRange().getValues();
  const outList = [];

  for (let r = 1; r < data.length; r++) {
    const row = data[r];
    const loc = (row[1] || "").toString().trim();
    const name = (row[2] || "").toString().trim();
    if (!name && !loc) continue;

    // 排除標題列或無效字樣
    if (name === "名稱" || loc === "編號") continue;

    const rawTotal = (row[3] || "").toString().trim();
    const statusColVal = (row[7] || "").toString().trim();

    // 1. 若備註明確寫著「借完」或「已全數借出」
    if (statusColVal.indexOf("借完") !== -1 || statusColVal.indexOf("已全數借出") !== -1) {
      outList.push(`• \`${loc}\` ${name}`);
      continue;
    }

    // 2. 檢查可用數與借出數 (必須是有建檔總數量的器材)
    if (rawTotal !== "" && !isNaN(parseFloat(rawTotal))) {
      const total = parseFloat(rawTotal);
      if (total > 0) {
        const rawAvail = row[6];
        const rawLent = row[5];
        
        let avail = -1;
        if (rawAvail !== "" && typeof rawAvail !== "boolean" && !isNaN(parseFloat(rawAvail))) {
          avail = parseFloat(rawAvail);
        } else if (rawLent !== "" && typeof rawLent !== "boolean" && !isNaN(parseFloat(rawLent))) {
          avail = Math.max(0, total - parseFloat(rawLent));
        }

        // 只有明確被借到 0 的才算缺貨
        if (avail === 0) {
          outList.push(`• \`${loc}\` ${name}`);
        }
      }
    }
  }

  if (outList.length === 0) {
    return "🟢 **太棒了！目前庫房所有童軍器材皆在庫存中，沒有被借光的器材！**";
  }

  return `🔴 **【目前全數借出 / 缺貨器材】(共 ${outList.length} 項)**\n\n` +
         outList.slice(0, 25).join("\n") +
         (outList.length > 25 ? `\n\n*(其餘 ${outList.length - 25} 項已省略)*` : "");
}

/**
 * 統計全庫房總覽與分類摘要
 */
function getAllInventorySummary() {
  const sheet = getInventorySheet();
  if (!sheet) return "找不到庫存表。";
  const data = sheet.getDataRange().getValues();

  let totalItems = 0;
  let zoneCount = { "A": 0, "B": 0, "C": 0, "D": 0, "其他": 0 };

  for (let r = 1; r < data.length; r++) {
    const loc = (data[r][1] || "").toString().trim();
    const name = (data[r][2] || "").toString().trim();
    if (!name && !loc) continue;
    if (name === "名稱" || loc === "編號") continue;

    totalItems++;
    const firstChar = loc.charAt(0).toUpperCase();
    if (zoneCount.hasOwnProperty(firstChar)) {
      zoneCount[firstChar]++;
    } else {
      zoneCount["其他"]++;
    }
  }

  return `📊 **【童軍庫房器材總體現況】**\n\n` +
         `• 建檔器材品項總數：**${totalItems}** 項\n` +
         `────────────\n` +
         `🏢 **【各分區器材數量】**\n` +
         `• **A 櫃 (五金工具與繩索)**：${zoneCount["A"]} 項\n` +
         `• **B 櫃 (炊事裝備與營火)**：${zoneCount["B"]} 項\n` +
         `• **C 櫃 (廚房器具與餐飲)**：${zoneCount["C"]} 項\n` +
         `• **D 櫃 (活動耗材與工藝)**：${zoneCount["D"]} 項\n` +
         `────────────\n` +
         `💡 請點選下方快捷鍵，或直接輸入：\n` +
         `👉 **A區**、**B區**、**C區**、**D區**`;
}

/**
 * 列出特定分區的所有器材
 */
function getZoneInventory(zoneChar) {
  const sheet = getInventorySheet();
  if (!sheet) return "找不到庫存表。";
  const data = sheet.getDataRange().getValues();
  const list = [];

  for (let r = 1; r < data.length; r++) {
    const loc = (data[r][1] || "").toString().trim().toUpperCase();
    const name = (data[r][2] || "").toString().trim();
    if (!name || name === "名稱") continue;

    if (loc.startsWith(zoneChar)) {
      let qty = data[r][3] || 1;
      let unit = data[r][4] || "個";
      list.push(`• \`${loc}\` ${name} (${qty}${unit})`);
    }
  }

  if (list.length === 0) {
    return `🔍 ${zoneChar} 區目前尚無建檔器材。`;
  }

  const showList = list.slice(0, 30);
  let reply = `📦 **【${zoneChar} 區器材清單】(共 ${list.length} 項)**\n\n` + showList.join("\n");
  if (list.length > 30) {
    reply += `\n\n*(清單較長，已顯示前 30 項。可輸入特定櫃位如「${zoneChar}1-2」查看特定箱子)*`;
  }
  return reply;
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
如果使用者是在諮詢露營裝備清單、童軍工程架設、炊事用具或安全注意事項，請以親切、專業、結構清晰的繁體中文回答。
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
        return json.candidates?.[0]?.content?.parts?.[0]?.text || "收到您的訊息！";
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
 * 回覆訊息給 LINE 使用者 (附加 7 顆超完善底部快捷按鈕 Quick Reply)
 */
function replyLineMessage(replyToken, text) {
  if (!LINE_CHANNEL_ACCESS_TOKEN) {
    console.error("尚未配置 LINE_CHANNEL_ACCESS_TOKEN");
    return;
  }

  // ⭐️ 完美快捷鍵按鈕：包含 A、B、C、D 四大區與總覽、缺貨
  const quickReplyItems = {
    items: [
      {
        type: "action",
        action: { type: "message", label: "📊 庫存總覽", text: "所有器材" }
      },
      {
        type: "action",
        action: { type: "message", label: "🔨 A區(五金)", text: "A區" }
      },
      {
        type: "action",
        action: { type: "message", label: "⛺ B區(露營)", text: "B區" }
      },
      {
        type: "action",
        action: { type: "message", label: "🍳 C區(餐廚)", text: "C區" }
      },
      {
        type: "action",
        action: { type: "message", label: "🎨 D區(工藝)", text: "D區" }
      },
      {
        type: "action",
        action: { type: "message", label: "⚠️ 缺貨清單", text: "缺貨清單" }
      },
      {
        type: "action",
        action: { type: "message", label: "📖 功能說明", text: "說明" }
      }
    ]
  };

  const messages = [{
    type: "text",
    text: text.substring(0, 4000),
    quickReply: quickReplyItems
  }];

  const url = "https://api.line.me/v2/bot/message/reply";
  UrlFetchApp.fetch(url, {
    method: "post",
    headers: {
      "Content-Type": "application/json",
      "Authorization": "Bearer " + LINE_CHANNEL_ACCESS_TOKEN
    },
    payload: JSON.stringify({ replyToken: replyToken, messages: messages }),
    muteHttpExceptions: true
  });
}
