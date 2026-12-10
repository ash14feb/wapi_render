/* UnifyLead website chat widget — embed with:
 * <script src="https://<api-host>/widget.js" data-site-key="wsk_..." async></script>
 */
(function () {
  "use strict";
  if (window.__unifyleadWidgetLoaded) return;
  window.__unifyleadWidgetLoaded = true;

  var script = document.currentScript;
  if (!script) {
    var scripts = document.getElementsByTagName("script");
    for (var i = scripts.length - 1; i >= 0; i--) {
      if (scripts[i].src && scripts[i].src.indexOf("/widget.js") !== -1) {
        script = scripts[i];
        break;
      }
    }
  }
  if (!script) return;

  var siteKey = script.getAttribute("data-site-key");
  if (!siteKey) return;

  var apiOrigin;
  try {
    apiOrigin = new URL(script.src).origin;
  } catch (e) {
    apiOrigin = window.location.origin;
  }

  var POLL_MS = 3000;
  var STORAGE_KEY = "ul_webchat_visitor_" + siteKey;

  function getVisitorId() {
    try {
      var existing = window.localStorage.getItem(STORAGE_KEY);
      if (existing) return existing;
      var id =
        window.crypto && typeof window.crypto.randomUUID === "function"
          ? window.crypto.randomUUID()
          : "v" + Math.random().toString(36).slice(2) + Date.now().toString(36);
      window.localStorage.setItem(STORAGE_KEY, id);
      return id;
    } catch (e) {
      return "v" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    }
  }

  var visitorId = getVisitorId();

  function request(path, options) {
    var opts = options || {};
    var headers = { "X-Site-Key": siteKey };
    if (opts.body) headers["Content-Type"] = "application/json";
    return fetch(apiOrigin + path + (path.indexOf("?") === -1 ? "?" : "&") + "key=" + encodeURIComponent(siteKey), {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      credentials: "omit",
    }).then(function (res) {
      return res.json().catch(function () {
        return null;
      }).then(function (json) {
        if (!res.ok || !json || json.success === false) {
          var message = (json && json.error && json.error.message) || "Request failed";
          throw new Error(message);
        }
        return json.data;
      });
    });
  }

  // ---- UI ----------------------------------------------------------------
  var host = document.createElement("div");
  host.setAttribute("data-unifylead-widget", siteKey);
  host.style.cssText = "position:fixed;z-index:2147483000;right:20px;bottom:20px;width:0;height:0;";
  var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;

  var style = document.createElement("style");
  style.textContent = [
    ":host{all:initial}",
    "*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif}",
    ".bubble{position:fixed;right:20px;bottom:20px;width:58px;height:58px;border-radius:50%;border:none;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 12px 28px rgba(15,23,42,.28);transition:transform .15s ease,opacity .15s ease}",
    ".bubble:hover{transform:translateY(-2px)}",
    ".panel{position:fixed;right:20px;bottom:20px;width:360px;max-width:calc(100vw - 24px);height:520px;max-height:calc(100vh - 40px);border-radius:18px;overflow:hidden;display:none;flex-direction:column;background:#fff;box-shadow:0 24px 60px rgba(15,23,42,.32)}",
    ".panel.open{display:flex}",
    ".head{display:flex;align-items:center;gap:10px;padding:16px 18px;color:var(--ul-accent-text,#fff);flex:0 0 auto}",
    ".head-dot{width:34px;height:34px;border-radius:10px;background:rgba(255,255,255,.22);display:flex;align-items:center;justify-content:center;font-weight:800;font-size:15px}",
    ".head-title{font-size:15px;font-weight:700;line-height:1.2}",
    ".head-sub{font-size:11px;opacity:.85;margin-top:2px}",
    ".close{margin-left:auto;background:transparent;border:none;color:var(--ul-accent-text,#fff);cursor:pointer;font-size:20px;line-height:1;padding:4px 6px;border-radius:8px}",
    ".close:hover{background:rgba(255,255,255,.16)}",
    ".log{flex:1 1 auto;overflow-y:auto;padding:16px 14px;display:flex;flex-direction:column;gap:8px;background:#f7f8fa}",
    ".msg{max-width:82%;padding:9px 12px;border-radius:14px;font-size:13.5px;line-height:1.4;white-space:pre-wrap;word-break:break-word;color:#0f172a;background:#fff;border:1px solid #e6e9ef;align-self:flex-start;border-bottom-left-radius:5px}",
    ".msg.me{align-self:flex-end;background:var(--ul-accent,#128c7e);color:var(--ul-accent-text,#fff);border:none;border-bottom-left-radius:14px;border-bottom-right-radius:5px}",
    ".hint{font-size:12px;color:#7b8494;text-align:center;padding:2px 8px}",
    ".err{font-size:12px;color:#b42318;text-align:center;padding:2px 8px}",
    ".form{display:flex;gap:8px;padding:12px;background:#fff;border-top:1px solid #eceef2;flex:0 0 auto}",
    ".form input{flex:1;border:1px solid #dfe3ea;border-radius:10px;padding:10px 12px;font-size:13.5px;outline:none;color:#0f172a}",
    ".form input:focus{border-color:#94a3b8}",
    ".send{border:none;border-radius:10px;padding:0 16px;font-size:13.5px;font-weight:700;cursor:pointer;color:#fff;transition:opacity .15s ease}",
    ".send:disabled{opacity:.5;cursor:default}",
    ".brand{font-size:10px;color:#98a1b0;text-align:center;padding:0 0 10px;background:#fff}",
  ].join("\n");
  root.appendChild(style);

  var bubble = document.createElement("button");
  bubble.className = "bubble";
  bubble.setAttribute("aria-label", "Open chat");
  bubble.innerHTML =
    '<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"></path></svg>';

  var panel = document.createElement("div");
  panel.className = "panel";
  panel.innerHTML =
    '<div class="head"><div class="head-dot"></div><div><div class="head-title"></div><div class="head-sub">We typically reply in a few minutes</div></div><button class="close" aria-label="Close chat">&times;</button></div>' +
    '<div class="log" role="log" aria-live="polite"></div>' +
    '<form class="form"><input type="text" maxlength="2000" placeholder="Type your message…" aria-label="Message" /><button class="send" type="submit" aria-label="Send">Send</button></form>' +
    '<div class="brand">Powered by UnifyLead</div>';
  root.appendChild(bubble);
  root.appendChild(panel);
  document.documentElement.appendChild(host);

  var head = panel.querySelector(".head");
  var headTitle = panel.querySelector(".head-title");
  var log = panel.querySelector(".log");
  var form = panel.querySelector(".form");
  var input = panel.querySelector(".form input");
  var sendBtn = panel.querySelector(".send");
  var closeBtn = panel.querySelector(".close");

  var opened = false;
  var conversationId = null;
  var lastCreatedAt = null;
  var pollTimer = null;
  var sending = false;
  var welcomed = false;

  function contrastText(color) {
    var match = /^#([0-9a-f]{6})$/i.exec(color || "");
    if (!match) return "#ffffff";
    var value = parseInt(match[1], 16);
    var r = (value >> 16) & 255;
    var g = (value >> 8) & 255;
    var b = value & 255;
    var luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.6 ? "#111827" : "#ffffff";
  }

  function setColor(color) {
    var text = contrastText(color);
    host.style.setProperty("--ul-accent", color);
    host.style.setProperty("--ul-accent-text", text);
    bubble.style.background = color;
    head.style.background = color;
    sendBtn.style.background = color;
    sendBtn.style.color = text;
    var icon = bubble.querySelector("svg");
    if (icon) {
      icon.setAttribute("stroke", text);
    }
  }

  function appendMessage(m) {
    var el = document.createElement("div");
    el.className = "msg" + (m.direction === "OUTBOUND" ? " me" : "");
    el.textContent = m.textContent || "";
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
    if (m.createdAt) lastCreatedAt = m.createdAt;
  }

  function showHint(text) {
    var el = document.createElement("div");
    el.className = "hint";
    el.textContent = text;
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
  }

  function showError(text) {
    var el = document.createElement("div");
    el.className = "err";
    el.textContent = text;
    log.appendChild(el);
    log.scrollTop = log.scrollHeight;
  }

  function poll() {
    if (!opened || !conversationId) return;
    var q = "/api/public/widget/messages?visitorId=" + encodeURIComponent(visitorId);
    if (lastCreatedAt) q += "&since=" + encodeURIComponent(lastCreatedAt);
    request(q)
      .then(function (data) {
        if (!data || !data.messages) return;
        data.messages.forEach(appendMessage);
      })
      .catch(function () {
        /* transient network errors are retried by the next tick */
      });
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = window.setInterval(poll, POLL_MS);
  }

  function open() {
    opened = true;
    panel.classList.add("open");
    bubble.style.display = "none";
    if (!conversationId) {
      request("/api/public/widget/session", {
        method: "POST",
        body: { visitorId: visitorId, pageUrl: window.location.href },
      })
        .then(function (data) {
          conversationId = data.conversationId;
          if (data.welcomeMessage && !welcomed) {
            welcomed = true;
            showHint(data.welcomeMessage);
          }
          return request("/api/public/widget/messages?visitorId=" + encodeURIComponent(visitorId));
        })
        .then(function (data) {
          if (data && data.messages && data.messages.length) {
            data.messages.forEach(appendMessage);
          }
          startPolling();
        })
        .catch(function () {
          showError("Chat is unavailable right now. Please try again later.");
        });
    } else {
      startPolling();
    }
    window.setTimeout(function () {
      input.focus();
    }, 60);
  }

  function close() {
    opened = false;
    panel.classList.remove("open");
    bubble.style.display = "flex";
    if (pollTimer) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  bubble.addEventListener("click", open);
  closeBtn.addEventListener("click", close);
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && opened) close();
  });

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var text = input.value.trim();
    if (!text || sending) return;
    sending = true;
    sendBtn.disabled = true;
    request("/api/public/widget/messages", {
      method: "POST",
      body: { visitorId: visitorId, text: text, pageUrl: window.location.href },
    })
      .then(function (data) {
        input.value = "";
        if (data && data.message) appendMessage(data.message);
        if (!conversationId && data && data.conversationId) {
          conversationId = data.conversationId;
          startPolling();
        }
      })
      .catch(function (err) {
        showError(err && err.message ? err.message : "Could not send your message.");
      })
      .then(function () {
        sending = false;
        sendBtn.disabled = false;
        input.focus();
      });
  });

  request("/api/public/widget/config")
    .then(function (config) {
      setColor(config.primaryColor || "#19b89a");
      headTitle.textContent = config.agentName || config.name || "Chat with us";
    })
    .catch(function (err) {
      /* Channel disabled, wrong origins, or wrong script URL: stay hidden. */
      if (window.console && console.warn) {
        console.warn("[UnifyLead] chat widget could not start:", err && err.message ? err.message : err);
      }
      host.remove();
    });
})();
