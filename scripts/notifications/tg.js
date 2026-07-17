/**
 * Komari -> Telegram notification script (Goja compatibility edition)
 *
 * Why this edition exists:
 * - Komari runs custom JavaScript with Goja.
 * - Komari's injected fetch()/Promise implementation may touch the same Goja
 *   runtime from background goroutines, which can cause random errors such as:
 *     "Value is not an object"
 *     "Cannot access a variable before initialization"
 * - This script intentionally uses synchronous XMLHttpRequest and ES5-style
 *   syntax. It does not use fetch, Promise, async/await, let/const, arrow
 *   functions, or optional chaining.
 * - Synchronous XHR reduces background access to the Goja runtime. It cannot
 *   serialize concurrent calls made by Komari itself; that requires an
 *   upstream runtime fix.
 *
 * Required Komari interfaces:
 *   sendMessage(message, title)
 *   sendEvent(event)
 */

var CONFIG = {
  TOKEN: "REPLACE_BOT_TOKEN",
  CHAT_ID: "REPLACE_CHAT_ID",
  // Public Komari site root and the active theme's node route prefix.
  BASE_URL: "https://example.invalid",
  DASHBOARD_NODE_PATH: "/instance/",
  BRAND_NAME: "𝙈𝙤𝙣𝙞𝙩𝙤𝙧",

  // Telegram forum topic ID. Leave null when not using a topic.
  TOPIC_ID: null,

  // UTC+8 / China Standard Time.
  TIMEZONE_OFFSET_MINUTES: 480,
  TIMEZONE_LABEL: "CST",

  MASK_IP: true,
  SHOW_DASHBOARD_BUTTON: true,
  DASHBOARD_BUTTON_TEXT: "View Dashboard",

  // Keep below Telegram's 4096-character limit.
  MAX_MESSAGE_LENGTH: 3700,
  MAX_BUTTONS_PER_MESSAGE: 8,

  DEBUG: false
};

// -----------------------------------------------------------------------------
// Basic helpers
// -----------------------------------------------------------------------------

function isNil(value) {
  return value === null || value === undefined;
}

function toText(value, fallback) {
  if (isNil(value)) {
    return isNil(fallback) ? "" : String(fallback);
  }
  return String(value);
}

function trimText(value) {
  return toText(value).replace(/^\s+|\s+$/g, "");
}

function normalizeNewlines(value) {
  return toText(value).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function escapeHtml(value) {
  return toText(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function safeErrorText(error) {
  try {
    if (isNil(error)) return "Unknown error";
    if (typeof error === "string") return error;
    if (error && !isNil(error.message)) return String(error.message);
    return String(error);
  } catch (ignored) {
    return "Unknown error";
  }
}

function debugLog(value) {
  if (CONFIG.DEBUG) {
    console.log("[Komari Telegram] " + toText(value));
  }
}

function toNumber(value) {
  var number;
  if (isNil(value) || value === "") return null;
  number = Number(value);
  if (!isFinite(number)) return null;
  return number;
}

function truncate(value, maxLength) {
  var text = toText(value);
  var size = Number(maxLength) || 0;
  if (size <= 0 || text.length <= size) return text;
  if (size === 1) return "…";
  return text.substring(0, size - 1) + "…";
}

function repeatText(text, count) {
  var result = "";
  var index;
  for (index = 0; index < count; index += 1) result += text;
  return result;
}

// -----------------------------------------------------------------------------
// Formatting helpers
// -----------------------------------------------------------------------------

function pad2(value) {
  var number = Number(value) || 0;
  return number < 10 ? "0" + number : String(number);
}

function parseDate(value) {
  var date;
  if (isNil(value) || value === "") return null;
  date = new Date(value);
  if (isNaN(date.getTime())) return null;
  if (date.getUTCFullYear() < 2000) return null;
  return date;
}

function formatTime(value, fallbackNow) {
  var date = parseDate(value);
  var offset;
  var shifted;
  var label;

  if (!date && fallbackNow !== false) date = new Date();
  if (!date) return "";

  offset = Number(CONFIG.TIMEZONE_OFFSET_MINUTES) || 0;
  shifted = new Date(date.getTime() + offset * 60000);
  label = trimText(CONFIG.TIMEZONE_LABEL);

  return shifted.getUTCFullYear() + "/" +
    pad2(shifted.getUTCMonth() + 1) + "/" +
    pad2(shifted.getUTCDate()) + " " +
    pad2(shifted.getUTCHours()) + ":" +
    pad2(shifted.getUTCMinutes()) + ":" +
    pad2(shifted.getUTCSeconds()) +
    (label ? " " + label : "");
}

function formatBytes(value, decimals) {
  var bytes = toNumber(value);
  var precision = toNumber(decimals);
  var units = ["B", "KB", "MB", "GB", "TB", "PB"];
  var base = 1024;
  var index;
  var converted;

  if (bytes === null || bytes <= 0) return "0 B";
  if (precision === null || precision < 0) precision = 1;

  index = Math.floor(Math.log(bytes) / Math.log(base));
  if (index < 0) index = 0;
  if (index >= units.length) index = units.length - 1;

  converted = bytes / Math.pow(base, index);
  return converted.toFixed(index === 0 ? 0 : precision) + " " + units[index];
}

function maskIP(value) {
  var raw = trimText(value);
  var parts;
  var halves;
  var left;
  var right;
  var prefix;
  var index;
  var number;

  if (!raw) return "";
  if (!CONFIG.MASK_IP) return raw;

  if (raw.charAt(0) === "[") {
    index = raw.indexOf("]");
    if (index === -1) return "***";
    raw = raw.substring(1, index);
  }
  raw = raw.split("%")[0].toLowerCase();

  if (raw.indexOf(":") === -1 && raw.indexOf(".") !== -1) {
    parts = raw.split(".");
    if (parts.length !== 4) return "***";
    for (index = 0; index < parts.length; index += 1) {
      if (!/^\d{1,3}$/.test(parts[index])) return "***";
      number = Number(parts[index]);
      if (number < 0 || number > 255) return "***";
    }
    return parts[0] + "." + parts[1] + ".*.*";
  }

  if (raw.indexOf(":") !== -1 && raw.indexOf(".") === -1) {
    halves = raw.split("::");
    if (halves.length > 2) return "***";

    left = halves[0] ? halves[0].split(":") : [];
    right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
    parts = left.concat(right);

    if (halves.length === 1 && parts.length !== 8) return "***";
    if (halves.length === 2 && parts.length >= 8) return "***";

    for (index = 0; index < parts.length; index += 1) {
      if (!/^[0-9a-f]{1,4}$/.test(parts[index])) return "***";
    }

    // Only retain leading network groups. Never pull host groups from the
    // right-hand side of a compressed address such as 2001:db8::dead:beef.
    prefix = left.slice(0, 3);
    if (halves.length === 1) prefix = parts.slice(0, 3);
    return prefix.length > 0 ? prefix.join(":") + ":*" : "***";
  }

  return "***";
}

function maskLoginMessage(value) {
  var lines = normalizeNewlines(value).split("\n");
  var firstLine = lines.length > 0 ? lines[0] : "";
  var addressStart;
  var locationStart;

  if (!CONFIG.MASK_IP || !firstLine) return lines.join("\n");

  addressStart = firstLine.indexOf(": ");
  locationStart = firstLine.indexOf(" (", addressStart + 2);
  if (addressStart === -1 || locationStart === -1) {
    lines[0] = "Login source: [masked]";
  } else {
    lines[0] = firstLine.substring(0, addressStart + 2) +
      "[masked]" + firstLine.substring(locationStart);
  }

  return lines.join("\n");
}

function isHttpUrl(value) {
  return /^https?:\/\//i.test(trimText(value));
}

function normalizeRoutePrefix(value) {
  var prefix = trimText(value);
  if (!prefix || prefix === "/") return "/";
  if (prefix.indexOf("?") !== -1 || prefix.indexOf("#") !== -1 ||
      prefix.indexOf("..") !== -1) return "";
  return "/" + prefix.replace(/^\/+|\/+$/g, "") + "/";
}

function getDashboardUrl(client) {
  var base;
  var routePrefix;
  var uuid;

  if (!CONFIG.SHOW_DASHBOARD_BUTTON) return "";
  if (!client || typeof client !== "object") return "";

  uuid = trimText(client.uuid);
  base = trimText(CONFIG.BASE_URL).replace(/\/+$/, "");
  routePrefix = normalizeRoutePrefix(CONFIG.DASHBOARD_NODE_PATH);

  if (!uuid || !routePrefix || !isHttpUrl(base) ||
      /example\.invalid/i.test(base) || base.indexOf("REPLACE_") !== -1 ||
      base.indexOf("?") !== -1 || base.indexOf("#") !== -1) return "";
  return base + routePrefix + encodeURIComponent(uuid);
}

function getClientName(client) {
  if (!client || typeof client !== "object") return "Unknown";
  return trimText(client.name) || trimText(client.uuid) || "Unknown";
}

function getStatusInfo(eventType, fallbackEmoji) {
  var type = trimText(eventType) || "Unknown";
  var map = {
    Offline: ["🔴", "Server Offline"],
    Online: ["🟢", "Server Online"],
    Alert: ["⚠️", "System Alert"],
    Traffic: ["📊", "Traffic Alert"],
    DReport: ["📅", "Daily Traffic Report"],
    WReport: ["📅", "Weekly Traffic Report"],
    MReport: ["📅", "Monthly Traffic Report"],
    Renew: ["✅", "Auto Renewal"],
    Expire: ["⏰", "Expiry Warning"],
    Login: ["🔐", "User Login"],
    Test: ["🧪", "Test Message"]
  };

  if (map[type]) {
    return { icon: map[type][0], title: map[type][1] };
  }

  return {
    icon: trimText(fallbackEmoji),
    title: type
  };
}

function buildHeader(status) {
  var icon = trimText(status && status.icon);
  var title = escapeHtml(status && status.title ? status.title : "Notification");
  var titleLine = icon ? escapeHtml(icon) + " " + title : title;
  return "<b>" + escapeHtml(CONFIG.BRAND_NAME || "Komari") + "</b>\n" +
    "<b>" + titleLine + "</b>";
}

function buildClientBlock(client, eventType, eventTime) {
  var item = client && typeof client === "object" ? client : {};
  var lines = [];
  var region = trimText(item.region);
  var name = getClientName(item);
  var osParts = [];
  var specs = [];
  var cpuName;
  var logicalCores;
  var physicalCores;
  var memTotal;
  var diskTotal;
  var ip;
  var timeText;
  var price;
  var cycle;

  lines.push("<b>" + (region ? escapeHtml(region) + " " : "") + escapeHtml(name) + "</b>");

  if (trimText(item.os)) osParts.push(truncate(trimText(item.os), 80));
  if (trimText(item.kernel_version)) osParts.push(truncate(trimText(item.kernel_version), 80));
  if (trimText(item.arch)) osParts.push(truncate(trimText(item.arch), 40));
  if (osParts.length > 0) {
    lines.push("OS: <code>" + escapeHtml(osParts.join(" ")) + "</code>");
  }

  if (trimText(item.version)) {
    lines.push("Agent: <code>" + escapeHtml(truncate(trimText(item.version), 80)) + "</code>");
  }

  if (trimText(item.cpu_name)) {
    cpuName = trimText(item.cpu_name).replace(/\s+/g, " ");
    lines.push("CPU: <code>" + escapeHtml(truncate(cpuName, 180)) + "</code>");
  }

  if (trimText(item.gpu_name)) {
    lines.push("GPU: <code>" + escapeHtml(truncate(trimText(item.gpu_name), 180)) + "</code>");
  }

  if (trimText(item.virtualization)) {
    lines.push("Virt: <code>" + escapeHtml(truncate(trimText(item.virtualization), 80)) + "</code>");
  }

  logicalCores = toNumber(item.cpu_cores);
  physicalCores = toNumber(item.cpu_physical_cores);
  memTotal = toNumber(item.mem_total);
  diskTotal = toNumber(item.disk_total);

  if (physicalCores !== null && physicalCores > 0 && logicalCores !== null && logicalCores > 0) {
    specs.push(Math.floor(physicalCores) + "P/" + Math.floor(logicalCores) + "T");
  } else if (logicalCores !== null && logicalCores > 0) {
    specs.push(Math.floor(logicalCores) + "C");
  }

  if (memTotal !== null && memTotal > 0) specs.push(formatBytes(memTotal, 0));
  if (diskTotal !== null && diskTotal > 0) specs.push(formatBytes(diskTotal, 0));
  if (specs.length > 0) {
    lines.push("Specs: <code>" + escapeHtml(specs.join(" / ")) + "</code>");
  }

  ip = maskIP(item.ipv4 || item.ipv6);
  if (ip) lines.push("IP: <code>" + escapeHtml(ip) + "</code>");

  if (eventType === "Offline" && item.updated_at) {
    timeText = formatTime(item.updated_at, false);
    if (timeText) {
      lines.push("Last Seen: <code>" + escapeHtml(timeText) + "</code>");
    }
  } else if (eventType === "Online") {
    timeText = formatTime(eventTime, false);
    if (timeText) {
      lines.push("Recovered: <code>" + escapeHtml(timeText) + "</code>");
    }
  }

  if (eventType === "Renew" || eventType === "Expire") {
    price = toNumber(item.price);
    cycle = toNumber(item.billing_cycle);
    timeText = formatTime(item.expired_at, false);

    if (price !== null || cycle !== null || timeText || eventType === "Renew") {
      lines.push("");
      lines.push("<b>Billing Info</b>");
      if (price !== null) {
        lines.push("Price: " + escapeHtml(trimText(item.currency) || "$") + escapeHtml(String(price)));
      }
      if (cycle !== null && cycle > 0) {
        lines.push("Cycle: " + Math.floor(cycle) + (Math.floor(cycle) === 1 ? " day" : " days"));
      }
      if (timeText) lines.push("Expires: <code>" + escapeHtml(timeText) + "</code>");
      if (eventType === "Renew") lines.push("Status: Renewed successfully");
    }
  }

  return "<blockquote>" + lines.join("\n") + "</blockquote>";
}

function makeDashboardButton(client) {
  var url = getDashboardUrl(client);
  if (!url) return null;
  return {
    text: truncate(trimText(CONFIG.DASHBOARD_BUTTON_TEXT) || "View Dashboard", 64),
    url: url
  };
}

// -----------------------------------------------------------------------------
// Message chunking
// -----------------------------------------------------------------------------

function splitPlainText(value, maxLength) {
  var remaining = trimText(normalizeNewlines(value));
  var chunks = [];
  var limit = Number(maxLength) || 1800;
  var cut;
  var newlineAt;
  var spaceAt;
  var chunk;

  while (remaining.length > 0) {
    if (remaining.length <= limit) {
      chunks.push(remaining);
      break;
    }

    cut = limit;
    newlineAt = remaining.lastIndexOf("\n", cut);
    spaceAt = remaining.lastIndexOf(" ", cut);

    if (newlineAt > limit - 300) cut = newlineAt + 1;
    else if (spaceAt > limit - 300) cut = spaceAt + 1;

    chunk = trimText(remaining.substring(0, cut));
    if (chunk) chunks.push(chunk);
    remaining = trimText(remaining.substring(cut));
  }

  return chunks;
}

function pushPackedMessage(output, header, bodyParts, footer, buttonRows) {
  var sections = [header];
  if (bodyParts.length > 0) sections.push(bodyParts.join("\n\n"));
  if (footer) sections.push(footer);
  output.push({ html: sections.join("\n\n"), buttons: buttonRows.slice(0) });
}

function packEventMessages(header, blocks, footer) {
  var output = [];
  var bodyParts = [];
  var buttonRows = [];
  var maxLength = Number(CONFIG.MAX_MESSAGE_LENGTH) || 3700;
  var maxButtons = Number(CONFIG.MAX_BUTTONS_PER_MESSAGE) || 8;
  var index;
  var block;
  var candidate;

  for (index = 0; index < blocks.length; index += 1) {
    block = blocks[index];
    candidate = header + "\n\n" + bodyParts.concat([block.html]).join("\n\n") + "\n\n" + footer;

    if (bodyParts.length > 0 &&
        (candidate.length > maxLength || (block.button && buttonRows.length >= maxButtons))) {
      pushPackedMessage(output, header, bodyParts, footer, buttonRows);
      bodyParts = [];
      buttonRows = [];
    }

    bodyParts.push(block.html);
    if (block.button) buttonRows.push([block.button]);
  }

  if (bodyParts.length > 0) {
    pushPackedMessage(output, header, bodyParts, footer, buttonRows);
  }

  if (output.length === 0) {
    output.push({
      html: header + "\n\n<blockquote>No additional details.</blockquote>\n\n" + footer,
      buttons: []
    });
  }

  return output;
}

// -----------------------------------------------------------------------------
// Telegram transport: synchronous XHR only
// -----------------------------------------------------------------------------

// Komari retries the entire sendEvent/sendMessage call. Keep a small,
// short-lived in-memory cursor so a failure in a later chunk resumes at that
// chunk instead of immediately duplicating chunks that Telegram accepted.
var DELIVERY_STATE = {};
var DELIVERY_STATE_ORDER = [];
var DELIVERY_STATE_LIMIT = 32;
var DELIVERY_STATE_TTL_MS = 120000;

function isPlaceholder(value) {
  var text = trimText(value);
  return !text || /^x+$/i.test(text) || /REPLACE_/i.test(text);
}

function configurationIsValid() {
  var token = trimText(CONFIG.TOKEN);
  var chatId = trimText(CONFIG.CHAT_ID);

  if (isPlaceholder(token)) {
    console.error("Telegram configuration error: TOKEN is not configured.");
    return false;
  }
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) {
    console.error("Telegram configuration error: TOKEN has an invalid format.");
    return false;
  }
  if (isPlaceholder(chatId)) {
    console.error("Telegram configuration error: CHAT_ID is not configured.");
    return false;
  }
  if (!/^-?\d+$/.test(chatId) && !/^@[A-Za-z][A-Za-z0-9_]{4,31}$/.test(chatId)) {
    console.error("Telegram configuration error: CHAT_ID has an invalid format.");
    return false;
  }
  return true;
}

function deliveryFingerprint(messages) {
  var hash = 2166136261;
  var length = 0;
  var index;
  var charIndex;
  var part;

  for (index = 0; index < messages.length; index += 1) {
    part = toText(messages[index].html) + "\u0000" +
      JSON.stringify(messages[index].buttons || []);
    length += part.length;
    for (charIndex = 0; charIndex < part.length; charIndex += 1) {
      hash ^= part.charCodeAt(charIndex);
      hash = (hash * 16777619) >>> 0;
    }
  }

  return messages.length + ":" + length + ":" + (hash >>> 0).toString(16);
}

function removeDeliveryState(key) {
  var index;
  delete DELIVERY_STATE[key];
  for (index = DELIVERY_STATE_ORDER.length - 1; index >= 0; index -= 1) {
    if (DELIVERY_STATE_ORDER[index] === key) DELIVERY_STATE_ORDER.splice(index, 1);
  }
}

function saveDeliveryState(key, nextIndex, total) {
  var oldest;

  if (!DELIVERY_STATE[key]) DELIVERY_STATE_ORDER.push(key);
  DELIVERY_STATE[key] = {
    nextIndex: nextIndex,
    total: total,
    updatedAt: (new Date()).getTime()
  };

  while (DELIVERY_STATE_ORDER.length > DELIVERY_STATE_LIMIT) {
    oldest = DELIVERY_STATE_ORDER.shift();
    if (oldest !== key) delete DELIVERY_STATE[oldest];
  }
}

function getDeliveryStartIndex(key, total) {
  var state = DELIVERY_STATE[key];
  var now = (new Date()).getTime();

  if (!state || state.total !== total || now - state.updatedAt > DELIVERY_STATE_TTL_MS) {
    if (state) removeDeliveryState(key);
    return 0;
  }
  if (state.nextIndex < 0 || state.nextIndex >= total) {
    removeDeliveryState(key);
    return 0;
  }
  return state.nextIndex;
}

function normalizeButtons(rows) {
  var output = [];
  var rowIndex;
  var buttonIndex;
  var row;
  var normalizedRow;
  var button;
  var text;
  var url;

  if (!Array.isArray(rows)) return output;

  for (rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
    row = rows[rowIndex];
    if (!Array.isArray(row)) continue;

    normalizedRow = [];
    for (buttonIndex = 0; buttonIndex < row.length; buttonIndex += 1) {
      button = row[buttonIndex];
      if (!button || typeof button !== "object") continue;

      text = truncate(trimText(button.text), 64);
      url = trimText(button.url);
      if (text && isHttpUrl(url)) normalizedRow.push({ text: text, url: url });
    }

    if (normalizedRow.length > 0) output.push(normalizedRow);
  }

  return output;
}

function telegramSendSync(htmlMessage, buttonRows) {
  var token;
  var url;
  var payload;
  var topicId;
  var buttons;
  var xhr;
  var responseText;
  var responseData;
  var description;

  if (!configurationIsValid()) return false;

  token = trimText(CONFIG.TOKEN);
  url = "https://api.telegram.org/bot" + token + "/sendMessage";
  payload = {
    chat_id: trimText(CONFIG.CHAT_ID),
    text: toText(htmlMessage),
    parse_mode: "HTML",
    disable_web_page_preview: true
  };

  if (!isNil(CONFIG.TOPIC_ID) && trimText(CONFIG.TOPIC_ID) !== "") {
    topicId = toNumber(CONFIG.TOPIC_ID);
    if (topicId !== null && topicId > 0) {
      payload.message_thread_id = Math.floor(topicId);
    } else {
      console.error("Telegram configuration warning: invalid TOPIC_ID was ignored.");
    }
  }

  buttons = normalizeButtons(buttonRows);
  if (buttons.length > 0) {
    payload.reply_markup = { inline_keyboard: buttons };
  }

  try {
    xhr = new XMLHttpRequest();
    xhr.open("POST", url, false);
    xhr.setRequestHeader("Content-Type", "application/json");
    xhr.send(JSON.stringify(payload));

    responseText = toText(xhr.responseText);
    responseData = null;

    try {
      responseData = responseText ? JSON.parse(responseText) : null;
    } catch (parseError) {
      responseData = null;
    }

    if (xhr.status < 200 || xhr.status >= 300 || !responseData || responseData.ok !== true) {
      description = responseData && responseData.description
        ? toText(responseData.description)
        : responseText || toText(xhr.statusText) || "Unknown Telegram API error";
      console.error("Telegram API error: HTTP " + xhr.status + " - " + description);
      return false;
    }

    debugLog("Telegram message sent successfully.");
    return true;
  } catch (error) {
    console.error("Telegram request error: " + safeErrorText(error));
    return false;
  }
}

function sendAll(messages) {
  var index;
  var deliveryKey;
  var startIndex;
  if (!Array.isArray(messages) || messages.length === 0) return false;

  deliveryKey = deliveryFingerprint(messages);
  startIndex = getDeliveryStartIndex(deliveryKey, messages.length);
  if (startIndex > 0) {
    debugLog("Resuming Telegram delivery at chunk " + (startIndex + 1) + "/" + messages.length + ".");
  }

  for (index = startIndex; index < messages.length; index += 1) {
    if (!telegramSendSync(messages[index].html, messages[index].buttons)) {
      saveDeliveryState(deliveryKey, index, messages.length);
      return false;
    }
  }

  removeDeliveryState(deliveryKey);
  return true;
}

// -----------------------------------------------------------------------------
// Komari required interface
// -----------------------------------------------------------------------------

function sendMessage(message, title) {
  var rawMessage;
  var safeTitle;
  var chunks;
  var messages = [];
  var index;
  var titleLine;

  try {
    rawMessage = trimText(normalizeNewlines(message)) || "(empty message)";
    safeTitle = trimText(title);
    chunks = splitPlainText(rawMessage, 3000);
    if (chunks.length === 0) chunks = [rawMessage];

    for (index = 0; index < chunks.length; index += 1) {
      titleLine = safeTitle
        ? "<b>" + escapeHtml(safeTitle + (chunks.length > 1 ? " " + (index + 1) + "/" + chunks.length : "")) + "</b>\n\n"
        : "";
      messages.push({ html: titleLine + escapeHtml(chunks[index]), buttons: [] });
    }

    return sendAll(messages);
  } catch (error) {
    // Do not send another Telegram error message here; that can create error spam.
    console.error("sendMessage rendering error: " + safeErrorText(error));
    return false;
  }
}

// -----------------------------------------------------------------------------
// Komari structured interface
// -----------------------------------------------------------------------------

function sendEvent(event) {
  var source;
  var eventType;
  var status;
  var header;
  var footer;
  var clients;
  var blocks = [];
  var index;
  var button;
  var noteChunks;
  var noteIndex;
  var noteTitle;
  var noteText;
  var packed;

  try {
    source = event && typeof event === "object" ? event : {};
    eventType = trimText(source.event) || "Unknown";
    status = getStatusInfo(eventType, source.emoji);
    header = buildHeader(status);
    footer = "<code>" + escapeHtml(formatTime(source.time, true)) + "</code>";
    clients = Array.isArray(source.clients) ? source.clients : [];

    for (index = 0; index < clients.length; index += 1) {
      button = makeDashboardButton(clients[index]);
      blocks.push({
        html: buildClientBlock(clients[index], eventType, source.time),
        button: button
      });
    }

    noteText = eventType === "Login" ? maskLoginMessage(source.message) : source.message;
    noteChunks = splitPlainText(noteText, 2200);
    for (noteIndex = 0; noteIndex < noteChunks.length; noteIndex += 1) {
      noteTitle = noteChunks.length > 1
        ? "Note " + (noteIndex + 1) + "/" + noteChunks.length
        : "Note";
      blocks.push({
        html: "<b>" + noteTitle + "</b>\n<blockquote>" + escapeHtml(noteChunks[noteIndex]) + "</blockquote>",
        button: null
      });
    }

    packed = packEventMessages(header, blocks, footer);
    return sendAll(packed);
  } catch (error) {
    // Only log and return false. Komari will record the real failure and retry.
    console.error("sendEvent rendering error: " + safeErrorText(error));
    return false;
  }
}
