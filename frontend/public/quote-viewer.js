/**
 * 頁內開啟個股頁（K 線、KD、MACD、大股東籌碼），供 PiNNCafe 各股市網站共用。
 *
 * 用法：
 *   <script src="https://majorsh.pages.dev/quote-viewer.js" defer></script>
 *   <a data-quote="2330" data-name="台積電" href="https://majorsh.pages.dev/quote/?code=2330" target="_blank" rel="noopener">台積電</a>
 *
 * - 「上一檔／下一檔」為同一個 tbody、ol、ul 或 [data-quote-list] 內的連結，依畫面順序。
 * - 深淺色跟隨 <html data-theme="dark|light">。
 * - Ctrl／⌘／中鍵點擊，或這支程式載入失敗時，連結照常開新分頁。
 */
(() => {
  "use strict";
  if (window.__quoteViewer) return;
  window.__quoteViewer = true;

  const BASE = new URL("/quote/", document.currentScript.src).href;
  const CSS = `
  .qv{--b:#d5dbe3;--s:#fff;--i:#18202b;--m:#5b6675;--g:#eef1f4;width:100vw;height:100vh;height:100dvh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:var(--g);color:var(--i);overflow:hidden;font-size:15px}
  .qv[data-dark]{--b:#27313d;--s:#171e27;--i:#e4e8ee;--m:#8e99a8;--g:#10151c}
  .qv[open]{display:flex;flex-direction:column}
  .qv-bar{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:8px;padding:8px clamp(8px,2vw,24px);border-bottom:1px solid var(--b);background:var(--s)}
  .qv-bar button,.qv-bar a{box-sizing:border-box;min-width:40px;height:40px;padding:0 12px;border:1px solid var(--b);border-radius:8px;background:transparent;color:var(--i);font:inherit;cursor:pointer;text-decoration:none;display:inline-flex;align-items:center;justify-content:center}
  .qv-bar button:hover:not(:disabled),.qv-bar a:hover{border-color:var(--m)}
  .qv-bar button:disabled{opacity:.35;cursor:default}
  .qv-bar [hidden]{display:none}
  .qv-back{justify-self:start;font-weight:700!important;white-space:nowrap}
  .qv-open{justify-self:end}
  .qv-nav{display:flex;align-items:center;gap:8px;min-width:0}
  .qv-nav strong{min-width:8em;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .qv-pos{color:var(--m);font-size:13px;white-space:nowrap}
  .qv-body{flex:1;min-height:0}
  .qv-body iframe{width:100%;height:100%;border:0;display:block}
  @media(max-width:640px){.qv-pos{display:none}.qv-nav strong{min-width:0;font-size:14px}.qv-bar button,.qv-bar a{padding:0 8px}}`;

  let ui = null, list = [], at = 0;

  function build() {
    const style = document.createElement("style");
    style.textContent = CSS;
    document.head.append(style);
    const d = document.createElement("dialog");
    d.className = "qv";
    d.setAttribute("aria-label", "個股資料");
    d.innerHTML = `<div class="qv-bar"><button type="button" class="qv-back">← 返回</button>
      <div class="qv-nav"><button type="button" class="qv-prev" aria-label="上一檔" title="上一檔（←）">‹</button><strong></strong><button type="button" class="qv-next" aria-label="下一檔" title="下一檔（→）">›</button><span class="qv-pos"></span></div>
      <a class="qv-open" target="_blank" rel="noopener" title="在新分頁開啟" aria-label="在新分頁開啟">↗</a></div><div class="qv-body"></div>`;
    document.body.append(d);
    const $ = (s) => d.querySelector(s);
    ui = { d, title: $("strong"), pos: $(".qv-pos"), prev: $(".qv-prev"), next: $(".qv-next"), open: $(".qv-open"), body: $(".qv-body") };
    // 返回鈕、Esc、瀏覽器「上一頁」都走同一條路，瀏覽紀錄才不會殘留
    const close = () => history.back();
    $(".qv-back").addEventListener("click", close);
    d.addEventListener("cancel", (e) => { e.preventDefault(); close(); });
    ui.prev.addEventListener("click", () => step(-1));
    ui.next.addEventListener("click", () => step(1));
    d.addEventListener("keydown", (e) => {
      e.stopPropagation(); // 不觸發外層網站的快捷鍵
      if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
      else return;
      e.preventDefault();
    });
    window.addEventListener("popstate", () => {
      if (!d.open) return;
      d.close();
      ui.body.replaceChildren();
    });
  }

  function show(i) {
    at = i;
    const { code, name } = list[i];
    const label = name && name !== code ? `${code} ${name}` : code;
    const theme = document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light";
    const url = `${BASE}?code=${encodeURIComponent(code)}`;
    ui.d.toggleAttribute("data-dark", theme === "dark");
    ui.title.textContent = label;
    ui.pos.textContent = `${i + 1} / ${list.length}`;
    ui.prev.hidden = ui.next.hidden = ui.pos.hidden = list.length < 2;
    ui.prev.disabled = i === 0;
    ui.next.disabled = i === list.length - 1;
    ui.open.href = url;
    // 每次換新的 iframe：改 src 會多留一筆瀏覽紀錄，「上一頁」就回不到原頁
    const f = document.createElement("iframe");
    f.title = `${label} 個股資料`;
    f.src = `${url}&embed=1&theme=${theme}`;
    ui.body.replaceChildren(f);
  }
  const step = (n) => { if (list[at + n]) show(at + n); };

  document.addEventListener("click", (e) => {
    const a = e.target.closest && e.target.closest("a[data-quote]");
    if (!a || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    const box = a.closest("tbody, ol, ul, [data-quote-list]");
    const links = box ? [...box.querySelectorAll("a[data-quote]")] : [a];
    list = links.map((x) => ({ code: x.dataset.quote, name: x.dataset.name || "" }));
    if (!ui) build();
    history.pushState({ quoteViewer: true }, "");
    ui.d.showModal();
    show(links.indexOf(a));
  });
})();
