// ==UserScript==
// @name         Font Prepender - 自訂網頁與程式碼首選字型
// @name:zh-TW   Font Prepender - 自訂網頁與程式碼首選字型
// @namespace    https://greasyfork.org/zh-TW/users/1237813-abc0922001
// @version      1.2.1
// @description  將 Google Sans、Noto Sans CJK TC 與 Intel One Mono、Noto Sans Mono CJK TC 前置於網頁字型清單最前方，不破壞原始排版與圖示字型
// @description:zh-TW 將 Google Sans、Noto Sans CJK TC 與 Intel One Mono、Noto Sans Mono CJK TC 前置於網頁字型清單最前方，不破壞原始排版與圖示字型
// @author       abc0922001
// @match        *://*/*
// @exclude      *://term.ptt.cc/*
// @exclude      *://docs.google.com/*
// @exclude      *://fonts.google.com/*
// @exclude      *://91pu.com.tw/song/*
// @exclude      *://yuantabank.com/*
// @exclude      *://github.com/*
// @run-at       document-start
// @allFrames    true
// @grant        none
// @license      MIT
// ==/UserScript==

/**
 * FontPrepender
 * 
 * 核心功能與架構設計：
 * 1. 一般字型：前置 "Google Sans", "Noto Sans CJK TC"
 * 2. 等寬字型：前置 "Intel One Mono", "Noto Sans Mono CJK TC"
 * 3. 嚴格保護圖示字型 (Icon Fonts) 與專用區字型，避免符號破圖
 * 4. 跨域樣式表 (CORS) 雙重防護：同源改寫 + Fetch CDN 改寫注入 + 空閒期計算樣式抽樣修補
 * 5. 深度支援行內樣式 (Inline Style，含 !important) 自動掃描與動態屬性監聽
 * 6. 原型鏈深度攔截：CSSStyleSheet (insertRule, replaceSync) 與 CSSStyleDeclaration (setProperty)
 * 7. CSS 自訂變數 (--font-*) 智慧識別與前置
 * 8. 網頁程式碼編輯器 (Monaco, CodeMirror, Ace, xterm.js) 專屬樣式防護
 * 9. Shadow DOM (Web Components) 深度穿透與 adoptedStyleSheets 支援
 */
(() => {
  'use strict';

  // --- 字型配置常數 ---
  const SANS_FONTS = ['"Google Sans Flex"', '"Google Sans"', '"Noto Sans CJK TC"', '"Noto Sans TC"'];
  const MONO_FONTS = ['"Intel One Mono"', '"Noto Sans Mono CJK TC"'];

  const SANS_PREPEND_STR = `${SANS_FONTS.join(', ')}, `;
  const MONO_PREPEND_STR = `${MONO_FONTS.join(', ')}, `;

  // 基礎樣式注入字型鏈
  const BASE_SANS_STACK = `${SANS_FONTS.join(', ')}, sans-serif`;
  const BASE_MONO_STACK = `${MONO_FONTS.join(', ')}, monospace`;

  // 樣式元素識別 ID
  const BASE_STYLE_ID = 'font-prepender-base-style';
  const EDITOR_STYLE_ID = 'font-prepender-editor-style';
  const COMPUTED_STYLE_ID = 'font-prepender-computed-style';

  // --- 規則判斷正則表達式 ---
  // 等寬選擇器特徵
  const MONO_SELECTOR_REGEX = /(?:^|[,\s>+~])(?:code|pre|kbd|samp|tt|var|\.monospace|\.code|\.highlight|\.blob-code)(?:$|[,\s.#:[])/i;

  // 等寬字型關鍵字（ui-monospace 因連字號邊界已由 \bmonospace\b 完整涵蓋）
  const MONO_FONT_REGEX = /\b(?:monospace|consolas|monaco|menlo|courier|fira\s*code|jetbrains\s*mono|source\s*code\s*pro|sfmono-regular|cascadia|inconsolata|ubuntu\s*mono|roboto\s*mono)\b/i;

  // 排除圖示與特殊字型特徵（對 fa-/ri-/ti- 與 fa[srbltd]? 套用選擇器邊界斷言，避免誤殺 .multi-*、.noti-*、.safari-*、.sofa-*）
  const ICON_PATTERN_REGEX = /icon|fontawesome|(?:^|[\s.#,>+~[:="'])(?:fa|ri|ti)-|(?:^|[\s.#,>+~[:])fa[srbltd]?(?=$|[\s.#,>+~[:\]])|lucide|tabler|lumi|glyph|symbol|feather|icomoon|fontello|entypo|flowplayer/i;

  // 字型家族字串專用圖示特徵正則（對 fa-/ri-/ti- 與 fa[srbltd]? 套用字詞邊界，避免誤殺 Calibri-Bold、Safari-UI 等字型名）
  const ICON_FONT_FAMILY_REGEX = /icon|fontawesome|\b(?:fa|ri|ti)-|\bfa[srbltd]?\b|lucide|tabler|lumi|glyph|symbol|feather|icomoon|fontello|entypo|flowplayer/i;

  // 具體標準正文與中文字型特徵（依網頁出現頻率排序，涵蓋常見中英文系統與 Web 字型）
  const SPECIFIC_TEXT_FONT_REGEX = /arial|helvetica|roboto|system-ui|-apple-system|blinkmacsystemfont|segoe\s*ui|noto[\s-]*sans|noto[\s-]*serif|source[\s-]*han|pingfang|microsoft\s*jhenghei|微軟正黑體|思源黑體|蘋方|微軟雅黑|heiti|apple\s*lihei|\binter\b|open[\s-]*sans|\blato\b|\bgeorgia\b|titillium[\s-]*web|proxima[\s-]*nova|ubuntu|cantarell|meiryo/i;

  // CSS 保留系統關鍵字（含 Polymer ApplyShim 繼承標記）
  const CSS_SYSTEM_KEYWORDS_REGEX = /^(?:inherit|initial|unset|revert|revert-layer|apply-shim-inherit)$/i;
  // CSS font 簡寫系統字型與全域關鍵字（不可改寫）
  const FONT_SHORTHAND_SYSTEM_KEYWORDS_REGEX = /^(?:caption|icon|menu|message-box|small-caption|status-bar|inherit|initial|unset|revert|revert-layer)$/i;
  const FONT_PRE_SIZE_KEYWORD_REGEX = /^(?:normal|italic|oblique|small-caps|bold|bolder|lighter|ultra-condensed|extra-condensed|condensed|semi-condensed|semi-expanded|expanded|extra-expanded|ultra-expanded)$/i;
  const FONT_WEIGHT_NUM_REGEX = /^\d+(?:\.\d+)?$/;
  const FONT_ANGLE_REGEX = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:deg|rad|grad|turn)$/i;
  const FONT_SIZE_TOKEN_REGEX = /^(?:xx-small|x-small|small|medium|large|x-large|xx-large|xxx-large|smaller|larger|\+?(?:\d+(?:\.\d+)?|\.\d+)(?:%|px|em|rem|ex|ch|lh|rlh|vw|vh|vmin|vmax|vi|vb|svw|svh|lvw|lvh|dvw|dvh|pt|pc|in|cm|mm|q|cap|ic)|(?:calc|clamp|min|max|var)\([\s\S]*\))$/i;
  const SHEET_TEXT_FONT_TRIGGER_REGEX = /(?:^|[^\w-])font(?:-family)?\s*:|--[\w-]*(?:font|family)[\w-]*\s*:/i;

  // CSS 字型自訂變數特徵（涵蓋 --font-sans 前綴、--code-font 後綴與 --body-font-family 中綴命名）
  const CSS_VAR_FONT_REGEX = /^--.*(?:font|family)/i;
  // 非字型家族之排版或色彩自訂變數（同時涵蓋連字號、底線、駝峰與編號色彩命名，如 --fontSize、--fontWeight、--font1、--font-hover）
  const NON_FAMILY_FONT_VAR_REGEX = /(?:^|[-_a-z0-9])font[-_]?(?:size|weight|style|display|stretch|variant|feature|kerning|smoothing|scale|height|line|letter|spacing|color|colour|hover|active|focus|disabled|opacity|shadow|align|indent|decor|synthesis|optical|palette|variation|ratio|factor|width|url|src|path|\d+)/i;
  // 明顯非 font-family 的 CSS 變數值（純數字/長度/百分比、色彩值、數學/圖片函式與單一非字型關鍵字）
  const NON_FONT_FAMILY_VAR_VALUE_REGEX = /^(?:[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:%|px|em|rem|ex|ch|lh|rlh|vw|vh|vmin|vmax|vi|vb|svw|svh|lvw|lvh|dvw|dvh|pt|pc|in|cm|mm|q|cap|ic|deg|rad|grad|turn|ms|s|fr)?|#[0-9a-f]{3,8}|(?:calc|clamp|min|max|rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark|url|linear-gradient|radial-gradient)\([\s\S]*\)|normal|bold|bolder|lighter|italic|oblique|small-caps|none|auto|swap|block|fallback|optional|antialiased|grayscale|subpixel-antialiased|transparent|currentcolor|underline|overline|line-through|uppercase|lowercase|capitalize|nowrap|pre-wrap|pre-line|break-spaces|hidden|ellipsis|optimizelegibility|optimizespeed|geometricprecision)$/i;
  // 單一 var(--ref) 參考值擷取（用於過濾 --*-font: var(--text1) 等色彩別名變數）
  const PURE_VAR_REF_REGEX = /^var\(\s*(--[\w-]+)\s*(?:,[\s\S]*)?\)$/i;

  // 非文本節點子樹剪枝特徵（跳過完全不包含排版文本之大型節點）
  const PRUNE_TAG_REGEX = /^(?:SCRIPT|STYLE|SVG|PATH|NOSCRIPT|IFRAME|CANVAS|VIDEO|AUDIO|HEAD|META|LINK)$/i;

  // DOM 標籤角色位元遮罩查表（以單次 O(1) 查表取代全檔重複之大小寫標籤特判與剪枝集合；HEAD 同時具 Phase 1 辨識與 Phase 2 剪枝位元）
  const TAG_ROLE_STYLE = 1;
  const TAG_ROLE_LINK = 2;
  const TAG_ROLE_FONT = 4;
  const TAG_ROLE_PRUNE = 8;
  const TAG_ROLE_HEAD = 16;
  const TAG_ROLE_STYLESHEET_NODE = TAG_ROLE_STYLE | TAG_ROLE_LINK;
  const TAG_ROLE = Object.create(null);
  [
    ['STYLE', TAG_ROLE_STYLE],
    ['LINK', TAG_ROLE_LINK],
    ['FONT', TAG_ROLE_FONT],
    ['HEAD', TAG_ROLE_HEAD | TAG_ROLE_PRUNE],
    ['SCRIPT', TAG_ROLE_PRUNE],
    ['SVG', TAG_ROLE_PRUNE],
    ['PATH', TAG_ROLE_PRUNE],
    ['NOSCRIPT', TAG_ROLE_PRUNE],
    ['IFRAME', TAG_ROLE_PRUNE],
    ['CANVAS', TAG_ROLE_PRUNE],
    ['VIDEO', TAG_ROLE_PRUNE],
    ['AUDIO', TAG_ROLE_PRUNE],
    ['META', TAG_ROLE_PRUNE]
  ].forEach(([tag, role]) => {
    TAG_ROLE[tag] = role;
    TAG_ROLE[tag.toLowerCase()] = role;
  });

  // 自身注入與維護之 <style> ID 集合
  const OWN_STYLE_IDS_SET = new Set([BASE_STYLE_ID, EDITOR_STYLE_ID, COMPUTED_STYLE_ID]);

  // 跨域樣式表處理策略碼與無預算限制常數哨兵
  const CORS_SHEET_POLICY = { IGNORE: 0, FALLBACK: 1, FETCH: 2 };
  const ALWAYS_TRUE = () => true;

  // 跨域 CSS fetch 跳過主機（字型/圖示 CDN 與 gstatic，跳過 fetch 並保留空閒計算樣式修補備援）
  const SKIP_FETCH_HOST_REGEX = /(?:^|\.)(?:fonts\.googleapis\.com|fonts\.bunny\.net|(?:use|p)\.typekit\.net|(?:use|kit)\.fontawesome\.com|gstatic\.com)$/i;
  // 純第三方功能元件跨域 CSS 跳過主機（登入、驗證碼、廣告、金流、CMP，直接短路返回且不誤觸發全頁計算樣式掃描）
  const SKIP_THIRD_PARTY_FETCH_HOST_REGEX = /(?:^|\.)(?:accounts\.google\.com|recaptcha\.net|hcaptcha\.com|challenges\.cloudflare\.com|appleid\.cdn-apple\.com|googlesyndication\.com|doubleclick\.net|googleadservices\.com|fundingchoicesmessages\.google\.com|connect\.facebook\.net|js\.stripe\.com|cdn\.cookielaw\.org|consent\.cookiebot\.com)$/i;
  // 純第三方功能元件跨域 CSS 跳過路徑（共享主網域下之驗證碼等元件路徑）
  const SKIP_THIRD_PARTY_FETCH_URL_REGEX = /^https?:\/\/(?:[^/]+\.)?google\.com\/recaptcha\//i;
  // 第三方功能型 iframe 跳過主機（僅於子框架 self !== top 生效，避免干擾驗證碼、登入、廣告與金流框架）
  const SKIP_IFRAME_HOST_REGEX = /(?:^|\.)(?:accounts\.google\.com|apis\.google\.com|fundingchoicesmessages\.google\.com|recaptcha\.net|hcaptcha\.com|challenges\.cloudflare\.com|arkoselabs\.com|funcaptcha\.com|appleid\.apple\.com|login\.microsoftonline\.com|googlesyndication\.com|doubleclick\.net|googleadservices\.com|adnxs\.com|amazon-adsystem\.com|criteo\.(?:com|net)|js\.stripe\.com|hooks\.stripe\.com)$/i;
  // 第三方功能型 iframe 跳過路徑（保留主站與內嵌推文閱讀框，僅排除驗證碼與社群按鈕）
  const SKIP_IFRAME_URL_REGEX = /^https?:\/\/(?:[^/]+\.)?(?:google\.com\/recaptcha\/|platform\.twitter\.com\/widgets\/|facebook\.com\/plugins\/)/i;
  const MAX_FETCH_BYTES = 1000000; // 1 MB
  const MAX_FAILED_ORIGINS = 200;

  // Computed Style 與 CSSOM 規則批次讓出時間切片預算（毫秒）
  const SLICE_BUDGET_MS = 4.0;
  const RULE_SLICE_SIZE = 128;
  const YIELD_BUDGET_MS = 3.5;

  // 選擇器快速特徵篩選正則（自動合併圖示與等寬選擇器特徵，用於 O(1) 快取鍵狀態正規化）
  const SELECTOR_HINT_REGEX = new RegExp(`(?:${ICON_PATTERN_REGEX.source}|${MONO_SELECTOR_REGEX.source})`, 'i');

  // 等寬語意標籤名稱正則（用於 DOM 元素 tagName O(1) 快速判定）
  const MONO_TAG_REGEX = /^(?:code|pre|kbd|samp|tt|var)$/i;

  // 程式碼編輯器常見容器選擇器
  const EDITOR_CONTAINER_SELECTORS = [
    '.monaco-editor',
    '.cm-editor',
    '.CodeMirror',
    '.ace_editor',
    '.xterm',
    '.monaco-editor .view-lines',
    '.cm-content',
    '.CodeMirror-code',
    '.ace_line'
  ].join(', ');

  const BASE_CSS_TEXT = `
:where(#${BASE_STYLE_ID}, #${EDITOR_STYLE_ID}, #${COMPUTED_STYLE_ID}), style[data-prepended-source] { display: none !important; }
:where(html, body, :host) { font-family: ${BASE_SANS_STACK}; }
:where(code, pre, kbd, samp, tt, var) { font-family: ${BASE_MONO_STACK}; }
:where(h1, h2, h3, h4, h5, h6, p, blockquote, q, li, dt, dd, td, th, label, summary, details) { font-family: ${BASE_SANS_STACK}; }
:where(input, textarea, select, button, [contenteditable="true"]) { font-family: ${BASE_SANS_STACK}; }
`;
  const EDITOR_CSS_TEXT = `
:where(${EDITOR_CONTAINER_SELECTORS}) { font-family: ${BASE_MONO_STACK} !important; }
`;

  // 弱引用記錄集合（防止記憶體洩漏）
  const processedStyleSheets = new WeakSet();
  const processedShadowRoots = new WeakSet();
  const processedElements = new WeakSet();
  const styleToElementMap = new WeakMap();
  const fetchedStyleSheetUrls = new Set();
  const failedFetchOrigins = new Set();
  const observedRoots = new WeakSet();

  // 共用 Constructable Stylesheets 實例（Web Components ShadowRoot 資源共用）
  let sharedBaseSheet = null;
  let sharedEditorSheet = null;

  // Computed Style 專屬共用樣式表、規則寫入器與 data-fp 規則去重表（消除行內 style 屬性污染）
  let computedOverrideSheet = null;
  let computedOverrideStyleEl = null;
  let appendComputedRuleFn = null;
  const computedFontRuleMap = new Map();
  let nextComputedFontId = 1;

  // Computed Style 候選節點增量佇列、游標與捲動延遲狀態
  const COMPUTED_CANDIDATE_SELECTOR =
    'h1, h2, h3, h4, h5, h6, [class*="title"], [class*="heading"], [class*="card"] a, [class*="post"] a, main, article, section, header, p, code, pre, [class*="content"], [class*="editor"], time, [class*="date"], [class*="meta"], [class*="author"], [class*="byline"], [class*="time"], [class*="published"]';
  const CANDIDATE_TAG_SET = new Set([
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'MAIN', 'ARTICLE', 'SECTION', 'HEADER', 'P', 'CODE', 'PRE', 'TIME', 'A',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'main', 'article', 'section', 'header', 'p', 'code', 'pre', 'time', 'a'
  ]);
  const CANDIDATE_CLASS_FAST_REGEX = /title|heading|card|post|content|editor|date|meta|author|byline|time|published/i;
  let computedCandidates = [];
  let computedCandidateSet = new WeakSet();
  let computedCursor = 0;
  let pendingCandidateRoots = [];
  const pendingCandidateRootSet = new WeakSet();
  const rootToObserverMap = new WeakMap();
  let hasInitialComputedSeed = false;
  let isRunningScheduledPatch = false;
  let isUserScrolling = false;
  let hasDeferredIdlePatch = false;
  let scrollEndFallbackTimer = null;
  let isScrollGuardAttached = false;

  // 初始化與 Hook 狀態旗標（保證冪等性）
  let isInitialized = false;
  let isShadowDOMHooked = false;

  // 有界 FIFO 快取結構（依 4 種選擇器語意狀態分表，免除字串拼接配置）
  const MAX_CACHE_SIZE = 1000;
  const MAX_SELECTOR_CACHE_SIZE = 4096;
  const fontCaches = Array.from({ length: 4 }, () => new Map());
  const fontCache = fontCaches[0];
  const selectorStateCache = new Map();

  // 冪等性快速前綴判定正則（O(1) 時間，零字串拷貝與配置開銷）
  const ALREADY_SANS_REGEX = /^\s*['"]?\s*(?:google sans|noto sans cjk tc)/i;
  const ALREADY_MONO_REGEX = /^\s*['"]?\s*(?:intel one mono|noto sans mono cjk tc)/i;

  // 是否存在跨域樣式表標記
  let hasCorsSheets = false;
  let isIdlePatchScheduled = false;

  // 內部樣式寫入重入防護標記（避免內部 setProperty 觸發原型鏈攔截器二次解析）
  let isInternalStyleWrite = false;

  // CSSOM 批次規則切片佇列（搭配 scheduler.postTask 與 scheduler.yield 拆分主執行緒長任務）
  const pendingRuleSlices = [];
  let isRuleBatchScheduled = false;

  /**
   * 寫入有界 FIFO 快取（達上限時淘汰最舊單筆項目，保留熱點快取）
   * @param {Map} cacheMap 目標快取表
   * @param {number} maxSize 容量上限
   * @param {*} key 快取鍵
   * @param {*} val 快取值
   */
  function setBoundedCache(cacheMap, maxSize, key, val) {
    if (cacheMap.size >= maxSize) {
      cacheMap.delete(cacheMap.keys().next().value);
    }
    cacheMap.set(key, val);
  }

  /**
   * 取得選擇器語意狀態碼（0: 中性, 1: 等寬, 2: 全圖示, 3: 圖示且等寬）
   * 結合有界 FIFO 快取避免大型樣式表超過 1,000 條規則時觸發全量清空抖動
   * @param {string} selector 選擇器字串
   * @returns {number} 語意狀態碼 (0 | 1 | 2 | 3)
   */
  function getSelectorState(selector) {
    if (!selector) return 0;
    let state = selectorStateCache.get(selector);
    if (state !== undefined) return state;

    state = 0;
    if (SELECTOR_HINT_REGEX.test(selector)) {
      const selIcon = isAllSelectorPartsIcon(selector);
      const selMono = MONO_SELECTOR_REGEX.test(selector);
      state = selIcon ? (selMono ? 3 : 2) : selMono ? 1 : 0;
    }
    setBoundedCache(selectorStateCache, MAX_SELECTOR_CACHE_SIZE, selector, state);
    return state;
  }

  /**
   * 內部安全寫入 CSSStyleDeclaration 屬性（繞過原型鏈攔截器之重複前置計算）
   * @param {CSSStyleDeclaration} style 目標樣式宣告物件
   * @param {string} prop 屬性名稱
   * @param {string} val 屬性值
   * @param {string} [priority=''] 優先級（如 'important'）
   */
  function setStylePropertyInternal(style, prop, val, priority = '') {
    isInternalStyleWrite = true;
    try {
      style.setProperty(prop, val, priority);
    } finally {
      isInternalStyleWrite = false;
    }
  }

  /**
   * 檢測是否為 Chrome / Google 內建整頁翻譯動態注入之包裝節點（如 <font>）
   * 針對純翻譯包裝節點採取被動字型繼承，避免觸發子樹掃描、空閒修補排程與前端框架重繪
   * @param {Node|Element} node 目標 DOM 元素節點
   * @returns {boolean} 是否為純翻譯包裝節點
   */
  function isTranslationNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if ((TAG_ROLE[node.tagName] & TAG_ROLE_FONT) !== 0) {
      if (!node.style || typeof node.style.getPropertyValue !== 'function' || !node.style.getPropertyValue('font-family')) {
        return true;
      }
    }
    return false;
  }

  /**
   * 判斷 CSS 自訂屬性宣告是否為字型家族變數（排除字級、字重等非家族排版變數，並精確解析 Polymer ApplyShim `_-_` 展開變數）
   * @param {string} propName 自訂屬性名稱（含 -- 前綴）
   * @returns {boolean} 是否應前置字型
   */
  function isFontFamilyVarDecl(propName) {
    if (!CSS_VAR_FONT_REGEX.test(propName)) return false;
    const shimIdx = propName.lastIndexOf('_-_');
    if (shimIdx !== -1) {
      const subProp = propName.slice(shimIdx + 3).toLowerCase();
      return subProp === 'font-family' || subProp === 'font';
    }
    return !NON_FAMILY_FONT_VAR_REGEX.test(propName);
  }

  /**
   * 驗證並前置字型家族 CSS 自訂變數值（雙重護欄：變數名稱過濾 + 數值語意過濾）
   * 若變數名稱非字型家族（如 --fontSize、--fontWeight、--font1）或值為長度、色彩、關鍵字、非字型別名或 Polymer Mixin 區塊，回傳 null
   * @param {string} propName 自訂屬性名稱（含 -- 前綴）
   * @param {string} rawVal 原始變數值
   * @returns {string|null} 前置後之新值，無需改寫或應跳過時回傳 null
   */
  function rewriteFontFamilyVarValue(propName, rawVal) {
    if (!propName || !rawVal || !isFontFamilyVarDecl(propName)) return null;
    const trimmed = rawVal.trim();
    if (
      !trimmed ||
      trimmed.charCodeAt(0) === 123 ||
      trimmed.indexOf(';') !== -1 ||
      CSS_SYSTEM_KEYWORDS_REGEX.test(trimmed) ||
      NON_FONT_FAMILY_VAR_VALUE_REGEX.test(trimmed) ||
      isIconFont(propName, trimmed)
    ) {
      return null;
    }

    // 若變數值本身為 CSS font 簡寫（如 --body-font: 14px/1.5 Arial, sans-serif），僅改寫字型家族區段避免破壞語法
    const shorthand = splitFontShorthand(trimmed);
    if (shorthand) {
      const prependedFamily = prependFontFamily(shorthand.family, '');
      if (!prependedFamily || prependedFamily === shorthand.family) return null;
      return shorthand.prefix + prependedFamily;
    }

    // 若變數值為單一 var(--ref) 且宣告名稱未顯式包含 family，要求被參照變數亦為字型家族變數（過濾 --*-font: var(--text1) 等色彩別名）
    const varRefMatch = PURE_VAR_REF_REGEX.exec(trimmed);
    if (varRefMatch && !/family/i.test(propName) && !isFontFamilyVarDecl(varRefMatch[1])) {
      return null;
    }

    const isMonoVar = /mono|code/i.test(propName) || isMonospace('', trimmed, false);
    if (isAlreadyPrepended(trimmed, isMonoVar)) return null;
    return (isMonoVar ? MONO_PREPEND_STR : SANS_PREPEND_STR) + trimmed;
  }

  /**
   * 以零陣列配置方式檢查選擇器字串是否全數由圖示特徵選擇器組成
   * @param {string} selector 選擇器字串
   * @returns {boolean} 是否全為圖示選擇器
   */
  function isAllSelectorPartsIcon(selector) {
    if (!selector || !ICON_PATTERN_REGEX.test(selector)) return false;
    let commaIdx = selector.indexOf(',');
    if (commaIdx === -1) return true;

    let start = 0;
    const len = selector.length;
    while (start < len) {
      const end = commaIdx === -1 ? len : commaIdx;
      if (!ICON_PATTERN_REGEX.test(selector.slice(start, end))) {
        return false;
      }
      if (commaIdx === -1) break;
      start = commaIdx + 1;
      commaIdx = selector.indexOf(',', start);
    }
    return true;
  }

  /**
   * 檢查是否為圖示或特殊符號字型
   * @param {string} [selector=''] 選擇器文字
   * @param {string} [fontFamily=''] 字型字串
   * @param {boolean} [precomputedAllIcons] 預先計算之選擇器全圖示標記（省略重複掃描）
   * @returns {boolean} 是否為圖示字型
   */
  function isIconFont(selector = '', fontFamily = '', precomputedAllIcons) {
    let isSpecificText = false;

    if (fontFamily) {
      if (ICON_FONT_FAMILY_REGEX.test(fontFamily)) {
        // 僅在字型包含 segoe ui symbol 時執行正則替換排除，其餘情況零配置直接判斷
        if (/segoe\s+ui\s+symbol/i.test(fontFamily)) {
          const filteredFamily = fontFamily.replace(/['"]?segoe\s+ui\s+symbol['"]?/gi, '').trim();
          if (filteredFamily && ICON_FONT_FAMILY_REGEX.test(filteredFamily)) {
            return true;
          }
          if (SPECIFIC_TEXT_FONT_REGEX.test(filteredFamily)) {
            isSpecificText = true;
          }
        } else {
          return true;
        }
      } else {
        // 若已知選擇器非全圖示，無須再跑 SPECIFIC_TEXT_FONT_REGEX（省去每次非圖示規則之正則開銷）
        if (precomputedAllIcons === false) {
          return false;
        }
        if (SPECIFIC_TEXT_FONT_REGEX.test(fontFamily)) {
          isSpecificText = true;
        }
      }
    }

    // 2. 檢查選擇器特徵（若命中圖示特徵，群組選擇器需全數為圖示且無正文字型鏈）
    if (!isSpecificText) {
      const allAreIcons = precomputedAllIcons !== undefined
        ? precomputedAllIcons
        : isAllSelectorPartsIcon(selector);
      if (allAreIcons) {
        return true;
      }
    }

    return false;
  }

  /**
   * 判斷是否應歸類為等寬程式碼字型
   * @param {string} [selector=''] 選擇器文字
   * @param {string} [fontFamily=''] 字型字串
   * @param {boolean} [precomputedMonoSelector] 預先計算之等寬選擇器標記
   * @returns {boolean} 是否為等寬字型
   */
  function isMonospace(selector = '', fontFamily = '', precomputedMonoSelector) {
    const isSelectorMono = precomputedMonoSelector !== undefined
      ? precomputedMonoSelector
      : Boolean(selector && MONO_SELECTOR_REGEX.test(selector));
    if (isSelectorMono) {
      return true;
    }
    if (fontFamily && (MONO_FONT_REGEX.test(fontFamily) || (fontFamily.includes('var(') && /var\([^)]*(?:mono|code)/i.test(fontFamily)))) {
      return true;
    }
    return false;
  }

  /**
   * 檢查字型字串是否已包含目標前置字型（冪等性防重複檢查）
   * 以錨定正規表示式進行 O(1) 前綴匹配，免除全字串替換與轉小寫之記憶體配置
   * @param {string} fontFamily 原始字型字串
   * @param {boolean} isMono 是否為等寬字型
   * @returns {boolean} 是否已前置
   */
  function isAlreadyPrepended(fontFamily, isMono) {
    return Boolean(fontFamily) && (isMono ? ALREADY_MONO_REGEX.test(fontFamily) : ALREADY_SANS_REGEX.test(fontFamily));
  }

  /**
   * 前置字型字串處理純函數（整合 4 態分表零配置快取）
   * 將任意選擇器降維映射至 4 種語意狀態（中性 / 等寬 / 圖示 / 雙重），跨規則快取命中率 > 99% 且零快取鍵字串拼接
   * @param {string} fontFamily 原始 font-family 值
   * @param {string} [selector=''] 對應的選擇器（輔助判斷）
   * @returns {string} 前置處理後的 font-family 值
   */
  function prependFontFamily(fontFamily, selector = '') {
    if (!fontFamily || typeof fontFamily !== 'string') {
      return fontFamily;
    }

    const selState = selector ? getSelectorState(selector) : 0;
    const targetCache = fontCaches[selState];

    const len = fontFamily.length;
    const hasEdgeSpace = fontFamily.charCodeAt(0) <= 32 || fontFamily.charCodeAt(len - 1) <= 32;
    if (!hasEdgeSpace) {
      const fastHit = targetCache.get(fontFamily);
      if (fastHit !== undefined) {
        return fastHit;
      }
    }

    const trimmed = hasEdgeSpace ? fontFamily.trim() : fontFamily;
    if (!trimmed) {
      return fontFamily;
    }

    if (hasEdgeSpace) {
      const trimmedHit = targetCache.get(trimmed);
      if (trimmedHit !== undefined) {
        return trimmedHit === trimmed ? fontFamily : trimmedHit;
      }
    }

    if (trimmed.length <= 18 && CSS_SYSTEM_KEYWORDS_REGEX.test(trimmed)) {
      if (!hasEdgeSpace) {
        setBoundedCache(targetCache, MAX_CACHE_SIZE, trimmed, fontFamily);
      }
      return fontFamily;
    }

    const selIcon = selState >= 2;

    // 特例一：圖示字型排除保護
    if (isIconFont(selector, trimmed, selIcon)) {
      const unchanged = hasEdgeSpace ? trimmed : fontFamily;
      setBoundedCache(targetCache, MAX_CACHE_SIZE, trimmed, unchanged);
      return fontFamily;
    }

    // 判斷是否為等寬字型（若 selState 已具等寬選擇器位元則直接短路為 true）
    const mono = (selState & 1) === 1 || isMonospace('', trimmed, false);

    // 冪等性防重複檢查
    if (isAlreadyPrepended(trimmed, mono)) {
      const unchanged = hasEdgeSpace ? trimmed : fontFamily;
      setBoundedCache(targetCache, MAX_CACHE_SIZE, trimmed, unchanged);
      return fontFamily;
    }

    // 特例三：若含有 CSS 變數 var(...)，在其前方前置依然是合法 CSS 語法
    const result = (mono ? MONO_PREPEND_STR : SANS_PREPEND_STR) + trimmed;
    setBoundedCache(targetCache, MAX_CACHE_SIZE, trimmed, result);
    return result;
  }

  /**
   * 由指定 '{' 偏移位置逆向提取該區塊之選擇器或 @規則標頭
   * @param {string} cssText 原始 CSS 文字
   * @param {number} openBraceIdx '{' 索引位置
   * @returns {string} 清理後之標頭字串
   */
  function extractBlockHeaderBefore(cssText, openBraceIdx) {
    let s = openBraceIdx - 1;
    while (s >= 0) {
      const ch = cssText.charCodeAt(s);
      if (ch === 125 || ch === 123 || ch === 59) break;
      if (ch === 47 && s > 0 && cssText.charCodeAt(s - 1) === 42) {
        const openC = cssText.lastIndexOf('/*', s - 2);
        if (openC === -1) break;
        s = openC - 1;
        continue;
      }
      s--;
    }
    s++;
    let e = openBraceIdx;
    while (s < e && cssText.charCodeAt(s) <= 32) s++;
    while (e > s && cssText.charCodeAt(e - 1) <= 32) e--;
    if (s >= e) return '';
    const raw = cssText.slice(s, e);
    return raw.indexOf('/*') !== -1 ? raw.replace(/\/\*[\s\S]*?\*\//g, '').trim() : raw;
  }

  /**
   * 解析 CSS font 簡寫值，切出 <font-size>[/<line-height>] 前綴與後方 <font-family> 區段
   * 若為系統關鍵字（caption/icon/menu/message-box/small-caption/status-bar）、全域關鍵字或非可改寫語法，回傳 null
   * @param {string} rawVal font 簡寫原始值（不含 !important）
   * @returns {{ prefix: string, family: string } | null}
   */
  function splitFontShorthand(rawVal) {
    if (!rawVal || typeof rawVal !== 'string') return null;
    const len = rawVal.length;
    let i = 0;
    while (i < len && rawVal.charCodeAt(i) <= 32) i++;
    if (i >= len) return null;
    const trimmed = i === 0 && rawVal.charCodeAt(len - 1) > 32 ? rawVal : rawVal.trim();
    if (!trimmed || FONT_SHORTHAND_SYSTEM_KEYWORDS_REGEX.test(trimmed)) {
      return null;
    }

    const readToken = (start, stopAtSlash) => {
      let p = start;
      let depth = 0;
      while (p < len) {
        const c = rawVal.charCodeAt(p);
        if (c === 40) depth++;
        else if (c === 41 && depth > 0) depth--;
        else if (depth === 0 && (c <= 32 || (stopAtSlash && c === 47))) break;
        p++;
      }
      return p;
    };

    while (i < len) {
      while (i < len && rawVal.charCodeAt(i) <= 32) i++;
      if (i >= len) return null;
      const tokEnd = readToken(i, true);
      if (tokEnd === i) return null;
      const tok = rawVal.slice(i, tokEnd);

      let afterTok = tokEnd;
      while (afterTok < len && rawVal.charCodeAt(afterTok) <= 32) afterTok++;
      const hasSlash = afterTok < len && rawVal.charCodeAt(afterTok) === 47;

      if (!hasSlash && FONT_PRE_SIZE_KEYWORD_REGEX.test(tok)) {
        i = afterTok;
        if (tok.length === 7 && (tok === 'oblique' || tok.toLowerCase() === 'oblique')) {
          const angleEnd = readToken(i, false);
          if (angleEnd > i && FONT_ANGLE_REGEX.test(rawVal.slice(i, angleEnd))) {
            i = angleEnd;
          }
        }
        continue;
      }

      if (!hasSlash && FONT_WEIGHT_NUM_REGEX.test(tok)) {
        i = afterTok;
        continue;
      }

      if (FONT_SIZE_TOKEN_REGEX.test(tok) || (hasSlash && FONT_WEIGHT_NUM_REGEX.test(tok))) {
        let p = afterTok;
        if (hasSlash) {
          p = afterTok + 1;
          while (p < len && rawVal.charCodeAt(p) <= 32) p++;
          p = readToken(p, false);
          while (p < len && rawVal.charCodeAt(p) <= 32) p++;
        }
        if (p >= len) return null;
        const family = rawVal.slice(p).trim();
        if (!family) return null;
        return { prefix: rawVal.slice(0, p), family };
      }

      return null;
    }

    return null;
  }

  /**
   * 改寫 CSS font 簡寫值中之字型家族區段（保留前置樣式、字級與行高）
   * @param {string} rawVal 原始 font 簡寫值
   * @param {string} [selector=''] 選擇器上下文
   * @returns {string|null} 改寫後簡寫值，無變動或不可改寫時回傳 null
   */
  function rewriteFontShorthand(rawVal, selector = '') {
    const parts = splitFontShorthand(rawVal);
    if (!parts) return null;
    const prepended = prependFontFamily(parts.family, selector);
    if (!prepended || prepended === parts.family) return null;
    return parts.prefix + prepended;
  }

  /**
   * 共用單趟 CSS 字型掃描器：以原生 indexOf 跳躍字串、註解與大括號結構
   * 同時支援 font-family、font 簡寫與字型 CSS 自訂變數
   * @param {string} cssText 原始 CSS 文字
   * @param {boolean} extractOnly true 僅萃取最小字型/變數覆寫規則；false 就地改寫宣告並保留全文
   * @returns {string} 處理後的 CSS 文字
   */
  function transformCssFonts(cssText, extractOnly) {
    if (!cssText || typeof cssText !== 'string') return extractOnly ? '' : cssText;
    const hasLowerFont = cssText.indexOf('font') !== -1;
    let searchStr = '';
    if (hasLowerFont) {
      searchStr = /(?:^|[\s{;])(?:F[oO][nN][tT]|fO[nN][tT]|foN[tT]|fonT)(?:\s*:|-[fF][aA][mM][iI][lL][yY]\s*:)/.test(cssText)
        ? cssText.toLowerCase()
        : cssText;
    } else if (/font/i.test(cssText)) {
      searchStr = cssText.toLowerCase();
    }
    const varRegex = cssText.indexOf('--') !== -1 ? /--[\w-]*(?:font|family)[\w-]*(?=\s*:)/gi : null;
    let varMatch = varRegex ? varRegex.exec(cssText) : null;
    let fontIdx = searchStr ? searchStr.indexOf('font', 0) : -1;
    if (fontIdx === -1 && varMatch === null) return extractOnly ? '' : cssText;

    const len = cssText.length;
    const braceStack = [];
    const headerCache = new Map();
    const skipHeaderRegex = /^@(?:-[a-z]+-)?(?:font-face|font-palette-values|font-feature-values|keyframes|property|counter-style|page)\b/i;

    // 單調前進之結構字元掃描游標（-1 代表尚未查詢，len 作為統一 EOF 哨兵消除全部 !== -1 邊界分支）
    let cursor = 0;
    let nextOpen = -1;
    let nextClose = -1;
    let nextDq = -1;
    let nextSq = -1;
    let nextComment = -1;
    let nextNewline = -1;
    const findNext = (needle, from) => {
      const found = cssText.indexOf(needle, from);
      return found === -1 ? len : found;
    };

    const advanceTo = (toIdx) => {
      while (cursor < toIdx) {
        if (nextOpen < cursor) nextOpen = findNext('{', cursor);
        if (nextClose < cursor) nextClose = findNext('}', cursor);
        if (nextDq < cursor) nextDq = findNext('"', cursor);
        if (nextSq < cursor) nextSq = findNext("'", cursor);
        if (nextComment < cursor) nextComment = findNext('/*', cursor);

        let pos = toIdx;
        let kind = 0;
        if (nextOpen < pos) { pos = nextOpen; kind = 1; }
        if (nextClose < pos) { pos = nextClose; kind = 2; }
        if (nextDq < pos) { pos = nextDq; kind = 3; }
        if (nextSq < pos) { pos = nextSq; kind = 3; }
        if (nextComment < pos) { pos = nextComment; kind = 4; }

        if (kind === 0) {
          cursor = toIdx;
        } else if (kind === 1) {
          braceStack.push(pos);
          cursor = pos + 1;
        } else if (kind === 2) {
          if (braceStack.length > 0) braceStack.pop();
          cursor = pos + 1;
        } else if (kind === 4) {
          const closeIdx = cssText.indexOf('*/', pos + 2);
          cursor = closeIdx === -1 ? len : closeIdx + 2;
        } else {
          const quote = cssText.charAt(pos);
          if (nextNewline <= pos) nextNewline = findNext('\n', pos + 1);
          let searchFrom = pos + 1;
          for (;;) {
            const endQ = cssText.indexOf(quote, searchFrom);
            if (endQ === -1 || nextNewline < endQ) {
              cursor = nextNewline < len ? nextNewline + 1 : len;
              break;
            }
            let backslashes = 0;
            let k = endQ - 1;
            while (k > pos && cssText.charCodeAt(k) === 92) {
              backslashes++;
              k--;
            }
            if ((backslashes & 1) === 0) {
              cursor = endQ + 1;
              break;
            }
            searchFrom = endQ + 1;
          }
        }
      }
    };

    const getHeader = (braceIdx) => {
      let h = headerCache.get(braceIdx);
      if (h === undefined) {
        h = extractBlockHeaderBefore(cssText, braceIdx);
        headerCache.set(braceIdx, h);
      }
      return h;
    };

    let out = '';
    let lastPos = 0;
    const emitBlock = (declStr) => {
      if (!declStr || braceStack.length === 0) return;
      let prefix = '';
      let suffix = '';
      for (let k = 0; k < braceStack.length; k++) {
        const hdr = getHeader(braceStack[k]);
        if (!hdr || (hdr.charCodeAt(0) === 64 && skipHeaderRegex.test(hdr))) return;
        prefix += hdr + '{';
        suffix += '}';
      }
      out += prefix + declStr + suffix + '\n';
    };

    let declValStart = 0;
    let declValEnd = 0;
    let declEnd = 0;
    let declImportant = false;
    // 於入口一次性選定輸出策略（萃取最小覆寫規則 vs 就地改寫），消除迴圈內 3 類宣告 × 2 模式共 6 處分支
    const emit = extractOnly
      ? (_startIdx, prop, val) => {
          emitBlock(prop + ':' + val + (declImportant ? '!important;' : ';'));
        }
      : (startIdx, prop, val, shorthandPrefix = '') => {
          const outProp = shorthandPrefix ? 'font' : prop;
          out += cssText.slice(lastPos, startIdx) + outProp + ': ' + shorthandPrefix + val + (declImportant ? ' !important' : '');
          lastPos = declEnd;
        };
    const parseDeclValue = (afterColon) => {
      let p = afterColon;
      while (p < len && cssText.charCodeAt(p) <= 32) p++;
      const valStart = p;
      let endIdx = p;
      let bangIdx = -1;
      while (endIdx < len) {
        const c = cssText.charCodeAt(endIdx);
        if (c === 59 || c === 125 || c === 123) break;
        if (c === 34 || c === 39) {
          endIdx++;
          while (endIdx < len) {
            const sc = cssText.charCodeAt(endIdx);
            if (sc === 92) {
              endIdx += 2;
              continue;
            }
            endIdx++;
            if (sc === c) break;
          }
          continue;
        }
        if (c === 33 && bangIdx === -1) bangIdx = endIdx;
        endIdx++;
      }
      let valEnd = bangIdx !== -1 ? bangIdx : endIdx;
      let hasImportant = false;
      if (bangIdx !== -1) {
        let bStart = bangIdx + 1;
        let bEnd = endIdx;
        while (bStart < bEnd && cssText.charCodeAt(bStart) <= 32) bStart++;
        while (bEnd > bStart && cssText.charCodeAt(bEnd - 1) <= 32) bEnd--;
        if (bEnd - bStart === 9 && (cssText.startsWith('important', bStart) || /^important$/i.test(cssText.slice(bStart, bEnd)))) {
          hasImportant = true;
        } else {
          valEnd = endIdx;
        }
      }
      if (endIdx < len && cssText.charCodeAt(endIdx) === 123) {
        declValStart = valStart;
        declValEnd = valStart;
        declEnd = endIdx;
        declImportant = false;
        return;
      }
      while (valEnd > valStart && cssText.charCodeAt(valEnd - 1) <= 32) valEnd--;
      declValStart = valStart;
      declValEnd = valEnd;
      declEnd = endIdx;
      declImportant = hasImportant;
    };

    const inspectContext = () => {
      let selector = '';
      let shouldSkip = false;
      for (let k = braceStack.length - 1; k >= 0; k--) {
        const hdr = getHeader(braceStack[k]);
        if (!hdr) continue;
        if (hdr.charCodeAt(0) === 64) {
          if (skipHeaderRegex.test(hdr)) {
            shouldSkip = true;
            break;
          }
        } else if (!selector) {
          selector = hdr;
        }
      }
      return { selector, shouldSkip };
    };

    while (fontIdx !== -1 || varMatch !== null) {
      if (varMatch !== null && (fontIdx === -1 || varMatch.index < fontIdx)) {
        const propName = varMatch[0];
        const varIdx = varMatch.index;
        if (!isFontFamilyVarDecl(propName)) {
          varMatch = varRegex.exec(cssText);
          continue;
        }
        advanceTo(varIdx);
        if (cursor > varIdx) {
          varRegex.lastIndex = cursor;
          varMatch = varRegex.exec(cssText);
          continue;
        }
        let p = varIdx + propName.length;
        while (p < len && cssText.charCodeAt(p) <= 32) p++;
        parseDeclValue(p + 1);
        if (declValEnd > declValStart && (braceStack.length > 0 || !extractOnly)) {
          const { shouldSkip } = inspectContext();
          if (!shouldSkip) {
            const rawVal = cssText.slice(declValStart, declValEnd);
            const prependedVar = rewriteFontFamilyVarValue(propName, rawVal);
            if (prependedVar) {
              emit(varIdx, propName, prependedVar);
            }
          }
        }
        if (varRegex.lastIndex < declEnd) varRegex.lastIndex = declEnd;
        varMatch = varRegex.exec(cssText);
        if (fontIdx !== -1 && fontIdx < declEnd) {
          fontIdx = searchStr.indexOf('font', declEnd);
        }
        continue;
      }

      const idx = fontIdx;
      const prevCh = idx > 0 ? cssText.charCodeAt(idx - 1) : 0;
      const isValidPropStart =
        prevCh !== 45 &&
        prevCh !== 95 &&
        !(prevCh >= 97 && prevCh <= 122) &&
        !(prevCh >= 65 && prevCh <= 90) &&
        !(prevCh >= 48 && prevCh <= 57);

      if (!isValidPropStart) {
        fontIdx = searchStr.indexOf('font', idx + 4);
        continue;
      }

      const afterCh = idx + 4 < len ? searchStr.charCodeAt(idx + 4) : 0;
      let isShorthand = false;
      let p = 0;
      if (afterCh === 45) {
        if (!searchStr.startsWith('family', idx + 5)) {
          fontIdx = searchStr.indexOf('font', idx + 4);
          continue;
        }
        p = idx + 11;
      } else if (afterCh === 58 || afterCh <= 32) {
        isShorthand = true;
        p = idx + 4;
      } else {
        fontIdx = searchStr.indexOf('font', idx + 4);
        continue;
      }

      while (p < len && cssText.charCodeAt(p) <= 32) p++;
      if (p >= len || cssText.charCodeAt(p) !== 58) {
        fontIdx = searchStr.indexOf('font', p);
        continue;
      }

      advanceTo(idx);
      if (cursor > idx) {
        fontIdx = searchStr.indexOf('font', cursor);
        continue;
      }

      parseDeclValue(p + 1);
      if (declValEnd > declValStart && (braceStack.length > 0 || !extractOnly)) {
        const { selector, shouldSkip } = inspectContext();
        if (!shouldSkip) {
          const rawVal = cssText.slice(declValStart, declValEnd);
          if (!isShorthand) {
            const prepended = prependFontFamily(rawVal, selector);
            if (prepended && prepended !== rawVal) {
              emit(idx, 'font-family', prepended);
            }
          } else {
            const parts = splitFontShorthand(rawVal);
            if (parts) {
              const prepended = prependFontFamily(parts.family, selector);
              if (prepended && prepended !== parts.family) {
                emit(idx, 'font-family', prepended, parts.prefix);
              }
            }
          }
        }
      }
      fontIdx = searchStr.indexOf('font', declEnd);
      if (varMatch !== null && varMatch.index < declEnd) {
        varRegex.lastIndex = declEnd;
        varMatch = varRegex.exec(cssText);
      }
    }

    if (extractOnly) return out;
    return lastPos > 0 ? out + cssText.slice(lastPos) : cssText;
  }

  /**
   * 就地改寫文字版 CSS 中的 font-family 宣告（供 insertRule / replaceSync / replace 使用）
   * @param {string} cssText 原始 CSS 文字
   * @returns {string} 改寫後的 CSS 文字
   */
  function rewriteCssContent(cssText) {
    return transformCssFonts(cssText, false);
  }

  /**
   * 自跨域樣式表原始文字中僅萃取有異動 font-family 或字型變數之最小規則集合
   * @param {string} cssText 原始 CSS 文字
   * @returns {string} 僅包含字型覆寫規則之精簡 CSS 文字
   */
  function extractFontOverrideCss(cssText) {
    return transformCssFonts(cssText, true);
  }

  /**
   * 初始化共用 Constructable Stylesheets（供 ShadowRoot 高效共用，免除重複注入 <style>）
   */
  function initSharedConstructableStyles() {
    if (sharedBaseSheet !== null) return;
    try {
      if (typeof CSSStyleSheet === 'function' && 'replaceSync' in CSSStyleSheet.prototype) {
        sharedBaseSheet = new CSSStyleSheet();
        sharedBaseSheet.replaceSync(BASE_CSS_TEXT);
        processedStyleSheets.add(sharedBaseSheet);

        sharedEditorSheet = new CSSStyleSheet();
        sharedEditorSheet.replaceSync(EDITOR_CSS_TEXT);
        processedStyleSheets.add(sharedEditorSheet);
      }
    } catch {
      sharedBaseSheet = null;
      sharedEditorSheet = null;
    }
  }

  /**
   * 注入基礎層降級樣式與編輯器專屬樣式
   * @param {Document|ShadowRoot} targetRoot 注入目標根節點
   */
  function injectBaseStyles(targetRoot = document) {
    // Web Components: 若目標為 ShadowRoot 且支援 adoptedStyleSheets，共用預編譯之 Constructable Stylesheet
    if (targetRoot && targetRoot.adoptedStyleSheets && sharedBaseSheet && sharedEditorSheet) {
      const adopted = targetRoot.adoptedStyleSheets;
      if (!adopted.includes(sharedBaseSheet)) {
        try {
          targetRoot.adoptedStyleSheets = [...adopted, sharedBaseSheet, sharedEditorSheet];
          return;
        } catch {
          // 若寫入失敗則平滑退回傳統 <style> 注入
        }
      } else {
        return;
      }
    }

    const parent = targetRoot.head || targetRoot.documentElement || targetRoot;
    if (!parent || !parent.appendChild) return;

    const ownerDoc = targetRoot.nodeType === 9 ? targetRoot : (targetRoot.ownerDocument || document);
    const styleDefs = [
      [BASE_STYLE_ID, BASE_CSS_TEXT],
      [EDITOR_STYLE_ID, EDITOR_CSS_TEXT]
    ];
    for (let i = 0; i < styleDefs.length; i++) {
      const [id, cssText] = styleDefs[i];
      if (parent.querySelector && parent.querySelector(`#${id}`)) continue;
      const styleEl = ownerDoc.createElement('style');
      styleEl.id = id;
      styleEl.textContent = cssText;
      try {
        parent.appendChild(styleEl);
        if (styleEl.sheet) {
          processedStyleSheets.add(styleEl.sheet);
        }
      } catch {
        // 容錯防禦
      }
    }
  }

  /**
   * 遞迴處理 CSS 規則列表（支援媒體查詢、容器查詢、CSS 變數與分片讓出主執行緒）
   * 同步呼叫時保留完整同步行為；透過批次排程呼叫時支援指定規則區間與延遲大群組入列
   * @param {CSSRuleList} rules 規則列表
   * @param {boolean} [hasFontVars=true] 樣式表是否可能含有字型相關 CSS 自訂變數
   * @param {number} [startIdx=0] 起始規則索引
   * @param {number} [endIdx=-1] 結束規則索引（-1 代表走訪至尾端）
   * @param {Array|null} [deferredNestedQueue=null] 批次讓出模式下用於延遲大型巢狀群組之佇列
   */
  function processRules(rules, hasFontVars = true, startIdx = 0, endIdx = -1, deferredNestedQueue = null) {
    if (!rules) return;
    const len = rules.length;
    const limit = endIdx < 0 || endIdx > len ? len : endIdx;
    if (startIdx >= limit) return;

    const prevInternal = isInternalStyleWrite;
    isInternalStyleWrite = true;
    try {
      for (let i = startIdx; i < limit; i++) {
        const rule = rules[i];
        if (!rule) continue;

        const rType = rule.type;
        // 快速跳過 @font-face(5)、@keyframes(7)、@keyframe(8)，避免誤改字型註冊或動畫影格
        if (rType === 5 || rType === 7 || rType === 8) continue;

        // 標準樣式規則 (CSSStyleRule)
        if (rType === 1 || rType === undefined) {
          const style = rule.style;
          if (style) {
            // A. 單次讀取 style.fontFamily，僅在非字串環境（如測試替身）才回退 getPropertyValue
            const rawFont = style.fontFamily;
            const currentFont = typeof rawFont === 'string'
              ? rawFont
              : (typeof style.getPropertyValue === 'function' ? style.getPropertyValue('font-family') : '');
            // 僅於確定存在字型宣告時才讀取 rule.selectorText，消除 ~95% 無字型規則之 Blink C++ 選擇器序列化
            if (currentFont) {
              const sel = rule.selectorText;
              if (sel) {
                const newFont = prependFontFamily(currentFont, sel);
                if (newFont !== currentFont) {
                  const priority = style.getPropertyPriority('font-family');
                  style.setProperty('font-family', newFont, priority);
                }
              }
            }

            // B. 特例三：處理 CSS Custom Properties（若僅含單一 font-family 屬性則直接短路）
            const styleLen = style.length;
            if (hasFontVars && styleLen > (currentFont ? 1 : 0)) {
              for (let p = 0; p < styleLen; p++) {
                const propName = style[p];
                if (propName && propName.charCodeAt(0) === 45 && propName.charCodeAt(1) === 45 && isFontFamilyVarDecl(propName)) {
                  const varVal = style.getPropertyValue(propName);
                  const newVarVal = rewriteFontFamilyVarValue(propName, varVal);
                  if (newVarVal) {
                    const varPriority = style.getPropertyPriority(propName);
                    style.setProperty(propName, newVarVal, varPriority);
                  }
                }
              }
            }
          }
        }

        // 巢狀群組規則（例如 @media, @supports, @container, @layer, CSS Nesting）
        const nested = rule.cssRules;
        if (nested && nested.length > 0) {
          if (deferredNestedQueue !== null && nested.length > RULE_SLICE_SIZE) {
            deferredNestedQueue.push({ rules: nested, hasFontVars, idx: 0 });
          } else {
            processRules(nested, hasFontVars, 0, -1, deferredNestedQueue);
          }
        }

        // @import 匯入之子樣式表 (CSSImportRule)
        if ((rType === 3 || rType === undefined) && rule.styleSheet) {
          if (deferredNestedQueue !== null) {
            enqueueStyleSheetForBatch(rule.styleSheet);
          } else {
            processStyleSheet(rule.styleSheet);
          }
        }
      }
    } finally {
      isInternalStyleWrite = prevInternal;
    }
  }

  /**
   * 啟用跨域計算樣式空閒修補備援（統一收斂所有 CORS 降級入口）
   */
  function enableComputedFallback() {
    hasCorsSheets = true;
    scheduleIdleComputedStylePatch();
  }

  /**
   * 依跨域樣式表 URL 分級處理策略（單次解析 URL 並回傳 origin 供失敗熔斷復用）
   * - 空 href 或無效 URL 回傳 FALLBACK（確保退回計算樣式備援，不誤丟棄）
   * - 非 http(s) 與純第三方功能元件回傳 IGNORE（不抓檔、不誤設 hasCorsSheets）
   * - 字型/圖示 CDN 與已熔斷 origin 回傳 FALLBACK（略過 fetch，直接啟用計算樣式備援）
   * @param {string|null|undefined} href 樣式表 URL
   * @returns {{ policy: number, origin: string|null }}
   */
  function classifyCorsSheetUrl(href) {
    if (!href) {
      return { policy: CORS_SHEET_POLICY.FALLBACK, origin: null };
    }
    const UrlCtor = typeof URL === 'function'
      ? URL
      : (typeof window !== 'undefined' && typeof window.URL === 'function' ? window.URL : null);
    if (!UrlCtor) {
      return { policy: CORS_SHEET_POLICY.FALLBACK, origin: null };
    }
    let parsedUrl;
    try {
      parsedUrl = new UrlCtor(href);
    } catch {
      return { policy: CORS_SHEET_POLICY.FALLBACK, origin: null };
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      return { policy: CORS_SHEET_POLICY.IGNORE, origin: null };
    }
    const host = parsedUrl.hostname;
    if (SKIP_THIRD_PARTY_FETCH_HOST_REGEX.test(host) || SKIP_THIRD_PARTY_FETCH_URL_REGEX.test(href)) {
      return { policy: CORS_SHEET_POLICY.IGNORE, origin: null };
    }
    if (SKIP_FETCH_HOST_REGEX.test(host) || failedFetchOrigins.has(parsedUrl.origin)) {
      return { policy: CORS_SHEET_POLICY.FALLBACK, origin: parsedUrl.origin };
    }
    return { policy: CORS_SHEET_POLICY.FETCH, origin: parsedUrl.origin };
  }

  /**
   * 安全讀取 CSSStyleSheet.cssRules（隔離 try-catch 避免 V8 TurboFan 內聯受阻）
   * @param {CSSStyleSheet} sheet 目標樣式表
   * @returns {CSSRuleList|null} 規則列表或 null（跨域安全例外）
   */
  function getSheetRulesSafe(sheet) {
    try {
      return sheet.cssRules;
    } catch {
      return null;
    }
  }

  /**
   * 處理單一樣式表（CSSOM）
   * @param {CSSStyleSheet} sheet 樣式表物件
   * @param {Array|null} [deferredQueue=null] 批次讓出排程佇列（非空時將規則切片推入佇列而非同步掃描）
   */
  function processStyleSheet(sheet, deferredQueue = null) {
    if (!sheet || processedStyleSheets.has(sheet)) {
      return;
    }

    const owner = sheet.ownerNode;
    // 自身樣式表防護：若為腳本自身注入的基礎樣式、編輯器樣式或計算樣式覆寫表，直接加入已處理集合並跳過
    if (owner && isOwnManagedStyleNode(owner)) {
      processedStyleSheets.add(sheet);
      return;
    }

    // 列印專用樣式表不影響螢幕排版：不論同源或跨域皆直接略過且不加入 processedStyleSheets，
    // 確保 media="print" 切回 all/screen 時可正常掃描（且不誤觸發 CORS fetch 與 hasCorsSheets）
    const mediaText = sheet.media && typeof sheet.media.mediaText === 'string'
      ? sheet.media.mediaText.trim().toLowerCase()
      : (owner && typeof owner.getAttribute === 'function' ? (owner.getAttribute('media') || '').trim().toLowerCase() : '');
    if (mediaText === 'print') {
      return;
    }

    // 樣式表層級預篩：若為內嵌 <style> 標籤且內容完全不含字型關鍵字，O(1) 短路跳過 cssRules 走訪
    let hasFontVars = true;
    if (owner && (TAG_ROLE[owner.tagName] & TAG_ROLE_STYLE) !== 0 && typeof owner.textContent === 'string') {
      const sheetText = owner.textContent;
      if (!/font|family|@import/i.test(sheetText)) {
        processedStyleSheets.add(sheet);
        return;
      }
      hasFontVars = /--[\w-]*(?:font|family)/i.test(sheetText);
    }

    const rules = getSheetRulesSafe(sheet);
    if (!rules) {
      // 特例二：跨域樣式表存取拋出 SecurityError，依宣告式策略碼分派 IGNORE / FALLBACK / FETCH
      processedStyleSheets.add(sheet);
      const href = sheet.href;
      const { policy, origin } = classifyCorsSheetUrl(href);
      if (policy === CORS_SHEET_POLICY.IGNORE) return;

      const fetchFn = policy === CORS_SHEET_POLICY.FETCH
        ? (typeof fetch === 'function'
            ? fetch
            : (typeof window !== 'undefined' && typeof window.fetch === 'function' ? window.fetch.bind(window) : null))
        : null;
      if (!fetchFn || fetchedStyleSheetUrls.has(href)) {
        enableComputedFallback();
        return;
      }

      fetchedStyleSheetUrls.add(href);
      fetchFn(href, { cache: 'force-cache' })
        .then((res) => {
          const cl = res && res.headers && res.headers.get('content-length');
          if (!res || !res.ok || (cl && parseInt(cl, 10) > MAX_FETCH_BYTES)) {
            enableComputedFallback();
            return null;
          }
          return res.text();
        })
        .then((cssText) => {
          if (!cssText || (cssText.indexOf('font') === -1 && cssText.indexOf('--') === -1 && !/font/i.test(cssText))) return;
          const rewritten = extractFontOverrideCss(cssText);
          if (rewritten) {
            const style = document.createElement('style');
            style.setAttribute('data-prepended-source', href);
            style.textContent = rewritten;

            if (owner && owner.parentNode) {
              owner.parentNode.insertBefore(style, owner.nextSibling);
            } else {
              const parent = document.head || document.documentElement;
              if (parent) parent.appendChild(style);
            }

            if (style.sheet) {
              processedStyleSheets.add(style.sheet);
            }
          }
        })
        .catch(() => {
          // 同 origin 失敗熔斷：復用已解析之 origin，排除 opaque origin ("null") 字串碰撞
          if (origin && origin !== 'null' && failedFetchOrigins.size < MAX_FAILED_ORIGINS) {
            failedFetchOrigins.add(origin);
          }
          enableComputedFallback();
        });
      return;
    }

    processedStyleSheets.add(sheet);
    if (deferredQueue !== null) {
      if (rules.length > 0) {
        deferredQueue.push({ rules, hasFontVars, idx: 0 });
      }
      return;
    }
    processRules(rules, hasFontVars);
  }

  function getSchedulerApi() {
    if (typeof scheduler !== 'undefined' && scheduler) return scheduler;
    if (typeof window !== 'undefined' && 'scheduler' in window && window.scheduler) return window.scheduler;
    return null;
  }

  /**
   * 以漸進增強特性檢測讓出主執行緒控制權（優先使用 scheduler.yield()，不支援時退回 setTimeout）
   * @returns {Promise<void>}
   */
  function yieldToMain() {
    const sched = getSchedulerApi();
    if (sched && typeof sched.yield === 'function') {
      return sched.yield();
    }
    return new Promise((resolve) => {
      if (typeof setTimeout === 'function') {
        setTimeout(resolve, 0);
      } else {
        resolve();
      }
    });
  }

  /**
   * 依任務優先級排程執行非阻塞背景任務（優先使用 scheduler.postTask()，不支援時退回 setTimeout）
   * @param {Function} callback 目標回呼函式
   * @param {'user-blocking'|'user-visible'|'background'} [priority='user-visible'] 任務優先級
   * @returns {Promise<*>}
   */
  function scheduleTaskByPriority(callback, priority = 'user-visible') {
    const sched = getSchedulerApi();
    if (sched && typeof sched.postTask === 'function') {
      return sched.postTask(callback, { priority });
    }
    return new Promise((resolve, reject) => {
      if (typeof setTimeout === 'function') {
        setTimeout(() => {
          try {
            resolve(callback());
          } catch (err) {
            reject(err);
          }
        }, 0);
      } else {
        try {
          resolve(callback());
        } catch (err) {
          reject(err);
        }
      }
    });
  }

  /**
   * 非同步分片消化待處理之 CSSOM 規則佇列，超過時間預算即透過 yieldToMain() 讓出主執行緒
   * @returns {Promise<void>}
   */
  async function drainPendingRuleSlices() {
    const nowFn = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());
    let deadline = nowFn() + YIELD_BUDGET_MS;
    try {
      while (pendingRuleSlices.length > 0) {
        const task = pendingRuleSlices[0];
        const total = task.rules.length;
        if (task.idx >= total) {
          pendingRuleSlices.shift();
          continue;
        }
        const nextEnd = task.idx + RULE_SLICE_SIZE < total ? task.idx + RULE_SLICE_SIZE : total;
        const prevIdx = task.idx;
        task.idx = nextEnd;
        if (nextEnd >= total) {
          pendingRuleSlices.shift();
        }
        processRules(task.rules, task.hasFontVars, prevIdx, nextEnd, pendingRuleSlices);

        if (pendingRuleSlices.length > 0 && nowFn() >= deadline) {
          await yieldToMain();
          deadline = nowFn() + YIELD_BUDGET_MS;
        }
      }
    } finally {
      isRuleBatchScheduled = false;
      if (pendingRuleSlices.length > 0) {
        scheduleRuleSliceDrain('user-visible');
      }
    }
  }

  /**
   * 觸發規則佇列分片排程（確保同時間僅存在單一排程任務，並於 postTask 內承繼優先級讓出）
   * @param {'user-blocking'|'user-visible'|'background'} [priority='user-visible'] 任務優先級
   */
  function scheduleRuleSliceDrain(priority = 'user-visible') {
    if (isRuleBatchScheduled || pendingRuleSlices.length === 0) return;
    isRuleBatchScheduled = true;
    let started = false;
    try {
      Promise.resolve(
        scheduleTaskByPriority(() => {
          started = true;
          return drainPendingRuleSlices();
        }, priority)
      ).catch(() => {
        if (!started) isRuleBatchScheduled = false;
      });
    } catch {
      if (!started) isRuleBatchScheduled = false;
    }
  }

  /**
   * 將單一動態載入之樣式表加入非同步分片佇列
   * @param {CSSStyleSheet} sheet 樣式表物件
   * @param {'user-blocking'|'user-visible'|'background'} [priority='user-visible'] 任務優先級
   */
  function enqueueStyleSheetForBatch(sheet, priority = 'user-visible') {
    processStyleSheet(sheet, pendingRuleSlices);
    scheduleRuleSliceDrain(priority);
  }

  /**
   * 以優先級排程與分片讓出機制批次掃描文件內所有樣式表與 adoptedStyleSheets
   * @param {Document|ShadowRoot} [docOrRoot=document] 根節點
   * @param {'user-blocking'|'user-visible'|'background'} [priority='user-visible'] 任務優先級
   */
  function scheduleStylesheetBatchScan(docOrRoot = document, priority = 'user-visible') {
    if (!docOrRoot) return;
    const enqueueAll = () => {
      scanAndPatchStyleSheets(docOrRoot, pendingRuleSlices);
      if (pendingRuleSlices.length > 0 && !isRuleBatchScheduled) {
        isRuleBatchScheduled = true;
        return drainPendingRuleSlices();
      }
    };
    try {
      Promise.resolve(scheduleTaskByPriority(enqueueAll, priority)).catch(() => {});
    } catch {
      // 忽略排程器同步拒絕例外
    }
  }

  /**
   * 掃描處理目前所有可讀取的樣式表與 adoptedStyleSheets（同時支援同步與批次佇列模式）
   * @param {Document|ShadowRoot} [docOrRoot=document] 根節點
   * @param {Array|null} [deferredQueue=null] 批次讓出佇列（null 為同步掃描）
   */
  function scanAndPatchStyleSheets(docOrRoot = document, deferredQueue = null) {
    if (!docOrRoot) return;
    // 1. 標準 styleSheets
    const sheets = docOrRoot.styleSheets;
    if (sheets) {
      const count = sheets.length;
      for (let i = 0; i < count; i++) {
        processStyleSheet(sheets[i], deferredQueue);
      }
    }

    // 2. 特例五：adoptedStyleSheets (Constructable Stylesheets)
    const adopted = docOrRoot.adoptedStyleSheets;
    if (adopted && adopted.length) {
      for (let i = 0; i < adopted.length; i++) {
        processStyleSheet(adopted[i], deferredQueue);
      }
    }
  }

  /**
   * 取得 DOM 元素的選擇器提示字串（若命中圖示或等寬特徵則組裝提示，否則回傳空字串）
   * @param {Element|HTMLElement} el 目標 DOM 元素
   * @returns {string} 選擇器提示字串
   */
  function getElementSelectorHint(el) {
    if (!el) return '';
    const idStr = el.id || '';
    const classStr = el.className && typeof el.className === 'string' ? el.className : '';
    const tagStr = el.tagName || '';

    if (
      (idStr && SELECTOR_HINT_REGEX.test(idStr)) ||
      (classStr && SELECTOR_HINT_REGEX.test(classStr)) ||
      (tagStr && MONO_TAG_REGEX.test(tagStr))
    ) {
      return (idStr ? `#${idStr}` : '') + (classStr ? `.${classStr.trim().replace(/\s+/g, '.')}` : '') || tagStr.toLowerCase();
    }
    return '';
  }

  /**
   * 取得 CSSStyleDeclaration 物件對應的選擇器上下文（關聯之 DOM 元素或父 CSS 規則）
   * @param {CSSStyleDeclaration} styleDecl 目標樣式宣告物件
   * @returns {string} 選擇器上下文
   */
  function getStyleContextSelector(styleDecl) {
    if (!styleDecl) return '';
    const ownerEl = styleToElementMap.get(styleDecl);
    if (ownerEl) {
      return getElementSelectorHint(ownerEl);
    }
    if (styleDecl.parentRule && styleDecl.parentRule.selectorText) {
      return styleDecl.parentRule.selectorText;
    }
    return '';
  }

  /**
   * 以單次字串屬性讀取快速預篩元素之行內 style 是否可能含有 font / family 宣告或字型變數
   * 避免對 transform / opacity / vertical-align 等無關行內樣式觸發 CSSStyleDeclaration 與 WeakMap 開銷
   * @param {Element|HTMLElement} el 目標 DOM 元素
   * @returns {boolean} 是否可能含有字型屬性
   */
  function hasFontInStyleAttr(el) {
    if (!el) return false;
    if (typeof el.getAttribute === 'function') {
      const raw = el.getAttribute('style');
      if (!raw) return false;
      return raw.indexOf('font') !== -1 || raw.indexOf('family') !== -1 || /font|family/i.test(raw);
    }
    return typeof el.hasAttribute !== 'function' || el.hasAttribute('style');
  }

  /**
   * 處理單一 DOM 元素的行內樣式 font-family 與字型 CSS 變數（支援 !important 優先級保留）
   * 解決 UNIKO's Hardware 等 CMS 文章標題與連結直接嵌入 style="font-family: ... !important;" 或行內 --font-* 變數的問題
   * @param {HTMLElement} el 目標 DOM 元素
   * @returns {boolean} 是否實際寫入並變更了行內樣式
   */
  function patchElementInlineStyle(el) {
    if (!el || !el.style || typeof el.style.getPropertyValue !== 'function') return false;

    const style = el.style;
    if (!styleToElementMap.has(style)) {
      styleToElementMap.set(style, el);
    }

    let mutated = false;
    const rawInlineFont = style.fontFamily;
    const inlineFont = typeof rawInlineFont === 'string' ? rawInlineFont : style.getPropertyValue('font-family');
    if (inlineFont && !isAlreadyPrepended(inlineFont, false) && !isAlreadyPrepended(inlineFont, true)) {
      const selectorHint = getElementSelectorHint(el);
      const newFont = prependFontFamily(inlineFont, selectorHint);
      if (newFont !== inlineFont) {
        const priority = style.getPropertyPriority('font-family');
        if (isInternalStyleWrite) {
          style.setProperty('font-family', newFont, priority);
        } else {
          setStylePropertyInternal(style, 'font-family', newFont, priority);
        }
        mutated = true;
      }
    }

    const rawStyleAttr = typeof el.getAttribute === 'function' ? el.getAttribute('style') : (typeof style.cssText === 'string' ? style.cssText : null);
    if (rawStyleAttr && rawStyleAttr.indexOf('--') !== -1) {
      const propLen = style.length;
      for (let i = 0; i < propLen; i++) {
        const propName = style[i];
        if (!propName || propName.charCodeAt(0) !== 45 || propName.charCodeAt(1) !== 45) continue;
        if (!isFontFamilyVarDecl(propName)) continue;
        const varVal = style.getPropertyValue(propName);
        const newVarVal = rewriteFontFamilyVarValue(propName, varVal);
        if (!newVarVal) continue;
        const priority = style.getPropertyPriority(propName);
        if (isInternalStyleWrite) {
          style.setProperty(propName, newVarVal, priority);
        } else {
          setStylePropertyInternal(style, propName, newVarVal, priority);
        }
        mutated = true;
      }
    }

    return mutated;
  }

  /**
   * 掃描並改寫目標根節點或局部子樹內帶有行內字型樣式或字型變數之元素
   * 對無子元素之葉節點以 firstElementChild O(1) 短路，避免無謂的 querySelectorAll 呼叫
   * @param {Document|Element|ShadowRoot} root 根節點或局部元素
   */
  function scanAndPatchInlineStyles(root = document) {
    if (!root) return;
    if (root.nodeType === 1 && (isTranslationNode(root) || PRUNE_TAG_REGEX.test(root.tagName))) return;

    if (root.nodeType === 1) {
      if (hasFontInStyleAttr(root)) {
        patchElementInlineStyle(root);
      }
      // 葉節點 O(1) 短路：無任何子元素時直接返回
      if ('firstElementChild' in root && !root.firstElementChild) {
        return;
      }
    } else if (root.style && root.style.getPropertyValue && root.style.getPropertyValue('font-family')) {
      patchElementInlineStyle(root);
    }

    if (typeof root.querySelectorAll !== 'function') return;

    try {
      const inlineElements = root.querySelectorAll('[style*="font" i], [style*="family" i]');
      const len = inlineElements.length;
      for (let i = 0; i < len; i++) {
        patchElementInlineStyle(inlineElements[i]);
      }
    } catch {
      try {
        const fallbackEls = root.querySelectorAll('[style]');
        const len = fallbackEls.length;
        for (let i = 0; i < len; i++) {
          patchElementInlineStyle(fallbackEls[i]);
        }
      } catch {
        // 容錯防禦
      }
    }
  }

  /**
   * 將單一 DOM 元素去重後加入 Computed Style 候選佇列
   * @param {Element} el 候選元素
   * @returns {boolean} 是否成功加入
   */
  function enqueueComputedCandidate(el) {
    if (!el || processedElements.has(el) || computedCandidateSet.has(el) || isTranslationNode(el)) {
      return false;
    }
    computedCandidateSet.add(el);
    computedCandidates.push(el);
    return true;
  }

  /**
   * 於 MutationObserver 階段以 O(1) 預篩將新增節點加入待展開計算樣式根節點佇列
   * @param {Element} node 新增元素節點
   * @returns {boolean} 是否可能含有候選元素
   */
  function queueAddedCandidateRoot(node) {
    if (!node || processedElements.has(node) || pendingCandidateRootSet.has(node) || isTranslationNode(node)) {
      return false;
    }
    if (!node.firstElementChild) {
      const cls = node.className;
      const isCandidateLeaf =
        CANDIDATE_TAG_SET.has(node.tagName) ||
        (typeof cls === 'string' && cls.length > 0 && CANDIDATE_CLASS_FAST_REGEX.test(cls));
      if (!isCandidateLeaf) {
        return false;
      }
    }
    pendingCandidateRootSet.add(node);
    pendingCandidateRoots.push(node);
    return true;
  }

  /**
   * 消化增量新增之待展開根節點，僅針對新增子樹補入候選佇列（避免全頁重掃）
   */
  function drainPendingCandidateRoots() {
    if (pendingCandidateRoots.length === 0) return;
    const roots = pendingCandidateRoots;
    pendingCandidateRoots = [];
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i];
      if (!root || root.isConnected === false) continue;
      if (typeof root.matches === 'function' && root.matches(COMPUTED_CANDIDATE_SELECTOR)) {
        enqueueComputedCandidate(root);
      }
      if (root.firstElementChild && typeof root.querySelectorAll === 'function') {
        try {
          const matches = root.querySelectorAll(COMPUTED_CANDIDATE_SELECTOR);
          for (let j = 0; j < matches.length; j++) {
            enqueueComputedCandidate(matches[j]);
          }
        } catch {
          // 容錯防禦
        }
      }
    }
  }

  /**
   * 捲動結束後恢復空閒計算樣式修補排程
   */
  function onScrollSettled() {
    isUserScrolling = false;
    if (hasDeferredIdlePatch) {
      hasDeferredIdlePatch = false;
      scheduleIdleComputedStylePatch();
    }
  }

  /**
   * 掛載被動式捲動守衛（優先使用原生 scrollend，搭配 180ms 防抖降級）
   */
  function ensureScrollGuard() {
    if (isScrollGuardAttached || typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
      return;
    }
    isScrollGuardAttached = true;

    const hasNativeScrollEnd = 'onscrollend' in window;
    window.addEventListener('scroll', () => {
      isUserScrolling = true;
      if (!hasNativeScrollEnd && typeof setTimeout === 'function') {
        if (scrollEndFallbackTimer !== null && typeof clearTimeout === 'function') {
          clearTimeout(scrollEndFallbackTimer);
        }
        scrollEndFallbackTimer = setTimeout(() => {
          scrollEndFallbackTimer = null;
          onScrollSettled();
        }, 180);
      }
    }, { passive: true });

    if (hasNativeScrollEnd) {
      window.addEventListener('scrollend', onScrollSettled, { passive: true });
    }
  }

  /**
   * 取得或初始化 Computed Style 專屬共用樣式表（優先掛載 Constructable StyleSheet 至 document.adoptedStyleSheets，
   * 不支援時降級為 <style id="font-prepender-computed-style">）
   * @returns {CSSStyleSheet|null} 共用樣式表實例
   */
  function ensureComputedOverrideSheet() {
    if (computedOverrideSheet) return computedOverrideSheet;
    if (typeof document === 'undefined') return null;

    if (
      typeof CSSStyleSheet === 'function' &&
      'replaceSync' in CSSStyleSheet.prototype &&
      'adoptedStyleSheets' in document &&
      document.adoptedStyleSheets &&
      typeof document.adoptedStyleSheets[Symbol.iterator] === 'function'
    ) {
      try {
        const sheet = new CSSStyleSheet();
        processedStyleSheets.add(sheet);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        computedOverrideSheet = sheet;
        return sheet;
      } catch {
        // 若不支援或無法寫入 adoptedStyleSheets 則降級至傳統 <style>
      }
    }

    let styleEl = computedOverrideStyleEl || (typeof document.getElementById === 'function' ? document.getElementById(COMPUTED_STYLE_ID) : null);
    if (!styleEl && typeof document.createElement === 'function') {
      styleEl = document.createElement('style');
      styleEl.id = COMPUTED_STYLE_ID;
      const parent = document.head || document.documentElement;
      if (parent && parent.appendChild) {
        parent.appendChild(styleEl);
      }
    }
    computedOverrideStyleEl = styleEl;
    if (styleEl && styleEl.sheet) {
      processedStyleSheets.add(styleEl.sheet);
      computedOverrideSheet = styleEl.sheet;
      return computedOverrideSheet;
    }
    return null;
  }

  /**
   * 取得統一規則寫入器（封裝 Constructable Sheet insertRule 與 <style> 降級寫入）
   * DOM 尚未就緒時回傳 null 且不快取，確保後續呼叫可自動重試
   * @returns {((ruleText: string) => void)|null}
   */
  function resolveComputedRuleWriter() {
    if (appendComputedRuleFn) return appendComputedRuleFn;
    const sheet = ensureComputedOverrideSheet();
    const appendToStyleEl = (ruleText) => {
      if (!computedOverrideStyleEl) return;
      try {
        computedOverrideStyleEl.appendChild(document.createTextNode(ruleText + '\n'));
      } catch {
        // 容錯防禦
      }
    };
    if (sheet && typeof sheet.insertRule === 'function') {
      appendComputedRuleFn = (ruleText) => {
        try {
          const idx = sheet.cssRules ? sheet.cssRules.length : 0;
          sheet.insertRule(ruleText, idx);
        } catch {
          appendToStyleEl(ruleText);
        }
      };
      return appendComputedRuleFn;
    }
    if (computedOverrideStyleEl) {
      appendComputedRuleFn = appendToStyleEl;
      return appendComputedRuleFn;
    }
    return null;
  }

  /**
   * 取得或註冊去重後之 data-fp 短整數規則 ID，每種唯一字型鏈僅插一次 [data-fp="<id>"] 規則
   * @param {string} targetFont 前置完成之目標字型鏈
   * @returns {string|null} 短整數 ID 字串；寫入器尚未就緒時回傳 null（不半提交 ID）
   */
  function getOrRegisterComputedFontId(targetFont) {
    let id = computedFontRuleMap.get(targetFont);
    if (id !== undefined) return id;

    const writeRule = resolveComputedRuleWriter();
    if (!writeRule) return null;

    id = String(nextComputedFontId++);
    computedFontRuleMap.set(targetFont, id);

    const ruleText = `[data-fp="${id}"] { font-family: ${targetFont} !important; }`;
    const prevInternal = isInternalStyleWrite;
    isInternalStyleWrite = true;
    try {
      writeRule(ruleText);
    } finally {
      isInternalStyleWrite = prevInternal;
    }

    return id;
  }

  /**
   * 讀取單一元素之計算字型並判斷是否需透過 data-fp 覆寫（已前置、系統關鍵字或圖示回傳 null）
   * @param {Element} el 目標 DOM 元素
   * @returns {string|null} 目標前置字型鏈或 null
   */
  function resolveElementComputedTargetFont(el) {
    const computed = window.getComputedStyle(el);
    const computedFont = computed ? computed.fontFamily : '';
    if (!computedFont || CSS_SYSTEM_KEYWORDS_REGEX.test(computedFont)) {
      return null;
    }

    const isMono = el.matches ? (
      el.matches('code, pre, kbd, samp, tt, var, .monospace, .code, .xterm') ||
      MONO_FONT_REGEX.test(computedFont)
    ) : false;

    // 優先以 O(1) 前綴檢查是否已前置（含自然繼承自 Root-First 已掛載 data-fp 之 html/body）
    if (isAlreadyPrepended(computedFont, isMono)) {
      return null;
    }

    const idStr = el.id || '';
    const classStr = el.className && typeof el.className === 'string' ? el.className : '';
    let selectorHint = '';
    if ((idStr && ICON_PATTERN_REGEX.test(idStr)) || (classStr && ICON_PATTERN_REGEX.test(classStr))) {
      selectorHint = (idStr ? `#${idStr}` : '') + (classStr ? `.${classStr.trim().replace(/\s+/g, '.')}` : '');
    }

    if (isIconFont(selectorHint, computedFont)) {
      return null;
    }

    return `${isMono ? MONO_PREPEND_STR : SANS_PREPEND_STR}${computedFont}`;
  }

  /**
   * 特例二：針對含有跨域樣式表的頁面，在主執行緒空閒時進行計算樣式抽樣修補
   * 採用「Root-First 繼承剪枝 + 共用樣式表 data-fp 短屬性 + 4ms 時間切片 + 兩階段讀寫分離」
   * 徹底消除行內 style 屬性污染與 Style Thrashing
   * @param {IdleDeadline} [deadline] 瀏覽器傳入之 IdleDeadline 物件
   */
  function patchComputedStyles(deadline) {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;

    // Root-First 繼承剪枝：先檢查並修補 <html> 與 <body>，立即掛上 data-fp 讓純繼承子孫在後續 Batch Read 自然略過
    const rootTargets = [document.documentElement, document.body];
    for (let r = 0; r < rootTargets.length; r++) {
      const rootEl = rootTargets[r];
      if (!rootEl || processedElements.has(rootEl)) continue;
      processedElements.add(rootEl);
      try {
        const rootTargetFont = resolveElementComputedTargetFont(rootEl);
        if (rootTargetFont && typeof rootEl.setAttribute === 'function') {
          const fpId = getOrRegisterComputedFontId(rootTargetFont);
          if (fpId) rootEl.setAttribute('data-fp', fpId);
        }
      } catch {
        // 容錯防禦
      }
    }

    if (pendingCandidateRoots.length > 0) {
      drainPendingCandidateRoots();
    }

    // 外部直接呼叫（如測試或手動觸發）且佇列已空時保留全頁 fallback；排程模式僅於初次載入進行單次全頁種子建置
    if (!isRunningScheduledPatch && (computedCandidates.length === 0 || computedCursor >= computedCandidates.length)) {
      const sampleTargets = document.querySelectorAll(COMPUTED_CANDIDATE_SELECTOR);
      computedCandidates = [];
      computedCursor = 0;
      for (let i = 0; i < sampleTargets.length; i++) {
        enqueueComputedCandidate(sampleTargets[i]);
      }
    } else if (isRunningScheduledPatch && !hasInitialComputedSeed && document.readyState !== 'loading') {
      hasInitialComputedSeed = true;
      const sampleTargets = document.querySelectorAll(COMPUTED_CANDIDATE_SELECTOR);
      for (let i = 0; i < sampleTargets.length; i++) {
        enqueueComputedCandidate(sampleTargets[i]);
      }
    }

    const totalLen = computedCandidates.length;
    if (computedCursor >= totalLen) {
      computedCandidates = [];
      computedCursor = 0;
      return;
    }

    const pendingWrites = [];
    const isSliceMode = Boolean(deadline || isIdlePatchScheduled || isRunningScheduledPatch);
    const hasIdleDeadline = Boolean(deadline && typeof deadline.timeRemaining === 'function');
    const nowFn = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
    const sliceStart = isSliceMode && !hasIdleDeadline ? nowFn() : 0;
    // 迴圈前一次性決定時間預算檢查函式（非切片模式直接為 ALWAYS_TRUE 哨兵，消除迴圈內巢狀分支）
    const hasBudget = !isSliceMode
      ? ALWAYS_TRUE
      : hasIdleDeadline
        ? () => deadline.timeRemaining() > 1.0
        : () => nowFn() - sliceStart < SLICE_BUDGET_MS;

    // 第一階段（Batch Read）：純讀取 getComputedStyle 並收集被外部 CSS 覆寫字型的源頭節點
    while (computedCursor < totalLen && hasBudget()) {

      const el = computedCandidates[computedCursor++];
      if (!el || processedElements.has(el)) continue;
      processedElements.add(el);

      try {
        const targetFont = resolveElementComputedTargetFont(el);
        if (targetFont) {
          pendingWrites.push({ el, targetFont });

          // 若父容器為標題或元數據容器且需掛載 data-fp，檢查其 a/span/time 子節點：排除圖示與純翻譯標籤，且僅在計算字型尚未前置時標記
          const isContainer = el.matches ? el.matches('h1, h2, h3, h4, h5, h6, [class*="title"], [class*="heading"], [class*="card"], [class*="post"], [class*="meta"], [class*="byline"]') : true;
          if (isContainer) {
            const childElements = el.querySelectorAll ? el.querySelectorAll('a, span, time') : null;
            if (childElements && childElements.length) {
              for (let c = 0; c < childElements.length; c++) {
                const child = childElements[c];
                if (child && !processedElements.has(child)) {
                  if (isTranslationNode(child)) {
                    continue;
                  }
                  processedElements.add(child);
                  const childId = child.id || '';
                  const childClass = child.className && typeof child.className === 'string' ? child.className : '';
                  if ((childId && ICON_PATTERN_REGEX.test(childId)) || (childClass && ICON_PATTERN_REGEX.test(childClass))) {
                    continue;
                  }
                  const childTargetFont = resolveElementComputedTargetFont(child);
                  if (childTargetFont) {
                    pendingWrites.push({ el: child, targetFont: childTargetFont });
                  }
                }
              }
            }
          }
        }
      } catch {
        // 容錯防禦
      }
    }

    // 第二階段（Batch Write）：去重寫入共用樣式表規則並批次標記 data-fp 短屬性（零行內 style 污染與 MutationObserver 回音）
    const writeLen = pendingWrites.length;
    if (writeLen > 0) {
      for (let i = 0; i < writeLen; i++) {
        const item = pendingWrites[i];
        if (item.el && typeof item.el.setAttribute === 'function') {
          const fpId = getOrRegisterComputedFontId(item.targetFont);
          if (fpId) item.el.setAttribute('data-fp', fpId);
        }
      }
    }

    // 自動續排：若本輪切片時間用盡但佇列尚未消化完畢，自動排程下一次空閒批次推進
    if (computedCursor < computedCandidates.length || pendingCandidateRoots.length > 0) {
      scheduleIdleComputedStylePatch();
    } else {
      computedCandidates = [];
      computedCursor = 0;
    }
  }

  /**
   * 排程空閒時間執行計算樣式修補（僅在存在無法同源改寫之跨域樣式表且非捲動期間啟動）
   */
  function scheduleIdleComputedStylePatch() {
    if (!hasCorsSheets || isIdlePatchScheduled || typeof window === 'undefined') return;
    ensureScrollGuard();
    if (isUserScrolling) {
      hasDeferredIdlePatch = true;
      return;
    }
    isIdlePatchScheduled = true;

    const runner = (deadline) => {
      isIdlePatchScheduled = false;
      if (isUserScrolling) {
        hasDeferredIdlePatch = true;
        return;
      }
      isRunningScheduledPatch = true;
      try {
        patchComputedStyles(deadline);
      } finally {
        isRunningScheduledPatch = false;
      }
    };

    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(runner, { timeout: 1500 });
    } else if (typeof setTimeout === 'function') {
      setTimeout(runner, 60);
    } else {
      runner();
    }
  }

  /**
   * 判斷目標節點所屬視窗是否啟用 ShadyDOM 合成 Shadow DOM Polyfill
   * 啟用時所有元件節點與樣式表皆位於主 Document Light DOM，無獨立 Shadow 邊界
   * @param {Document|Element|ShadowRoot|null} root 目標節點
   * @returns {boolean}
   */
  function isShadyDomActive(root) {
    const ownerDoc = root && (root.nodeType === 9 ? root : root.ownerDocument || (root.host && root.host.ownerDocument));
    const win = (ownerDoc && ownerDoc.defaultView) || (typeof window !== 'undefined' ? window : null);
    return Boolean(win && win.ShadyDOM && win.ShadyDOM.inUse);
  }

  /**
   * 判斷是否為真實 ShadowRoot（排除 Polymer / webcomponents-sd.js 之 ShadyRoot 等合成物件）
   * 避免對無獨立邊界之 ShadyRoot 降級注入 <style> 而被攤平至元件 Light DOM 破壞版面
   * @param {*} root 待檢驗之 shadowRoot 物件
   * @returns {boolean}
   */
  function isNativeShadowRoot(root) {
    if (!root || typeof root !== 'object' || root.nodeType !== 11 || !root.host) {
      return false;
    }
    const ownerDoc = root.ownerDocument || root.host.ownerDocument;
    const win = (ownerDoc && ownerDoc.defaultView) || (typeof window !== 'undefined' ? window : null);
    const shady = win && win.ShadyDOM;
    if (shady && (typeof shady.isShadyRoot === 'function' ? shady.isShadyRoot(root) : Boolean(shady.inUse))) {
      return false;
    }
    const DocFrag = (win && win.DocumentFragment) || (typeof DocumentFragment === 'function' ? DocumentFragment : null);
    return !DocFrag || root instanceof DocFrag;
  }

  /**
   * 處理單一 ShadowRoot（注入基礎樣式、掃描既有樣式表與行內樣式，並掛載監聽器）
   * @param {ShadowRoot} shadowRoot 目標 ShadowRoot 節點
   */
  function processShadowRoot(shadowRoot) {
    if (!isNativeShadowRoot(shadowRoot) || processedShadowRoots.has(shadowRoot)) return;
    processedShadowRoots.add(shadowRoot);
    try {
      injectBaseStyles(shadowRoot);
      scanAndPatchStyleSheets(shadowRoot);
      scanAndPatchInlineStyles(shadowRoot);
      observeStyleSheets(shadowRoot);
      scanAndPatchShadowRoots(shadowRoot);
    } catch {
      // 防禦性容錯
    }
  }

  /**
   * 穿透掃描目標節點或子樹內包含之 Declarative Shadow DOM 與既有 ShadowRoot
   * @param {Document|Element|ShadowRoot} root 目標根節點
   */
  function scanAndPatchShadowRoots(root = document) {
    if (!root || isShadyDomActive(root)) return;
    if (root.shadowRoot) {
      processShadowRoot(root.shadowRoot);
    }
    if (typeof root.querySelectorAll !== 'function') return;
    try {
      const hosts = root.querySelectorAll('*');
      const len = hosts.length;
      for (let i = 0; i < len; i++) {
        const el = hosts[i];
        if (el && el.shadowRoot) {
          processShadowRoot(el.shadowRoot);
        }
      }
    } catch {
      // 容錯防禦
    }
  }

  /**
   * 特例五：攔截 Element.prototype.attachShadow 支援 Web Components
   */
  function hookShadowDOM() {
    if (isShadowDOMHooked || typeof Element === 'undefined' || !Element.prototype || !Element.prototype.attachShadow) {
      return;
    }
    isShadowDOMHooked = true;

    const originalAttachShadow = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function(initOptions) {
      const shadowRoot = originalAttachShadow.call(this, initOptions);
      if (shadowRoot) {
        processShadowRoot(shadowRoot);
      }
      return shadowRoot;
    };
  }

  /**
   * 原型鏈 API 攔截層：攔截動態 insertRule, replaceSync, replace 與 CSSStyleDeclaration.setProperty
   * 確保 CSS-in-JS 與動態腳本產生的字型樣式第一時間被前置（以 _fpHooked 標記防止重複包裝）
   */
  function hookCSSPrototypes() {
    // 0. 攔截 HTMLElement.prototype.style getter 以建立 style 物件與 DOM 元素的弱引用關聯
    try {
      const proto = (typeof HTMLElement !== 'undefined' && HTMLElement.prototype) ||
                    (typeof window !== 'undefined' && window.HTMLElement && window.HTMLElement.prototype) ||
                    (typeof Element !== 'undefined' && Element.prototype);
      if (proto) {
        const desc = Object.getOwnPropertyDescriptor(proto, 'style');
        if (desc && desc.get && !desc.get._fpHooked) {
          const origStyleGet = desc.get;
          const hookedStyleGet = function() {
            const s = origStyleGet.call(this);
            if (s && typeof s === 'object' && !styleToElementMap.has(s)) {
              styleToElementMap.set(s, this);
            }
            return s;
          };
          hookedStyleGet._fpHooked = true;
          Object.defineProperty(proto, 'style', {
            get: hookedStyleGet,
            configurable: true,
            enumerable: true
          });
        }
      }
    } catch {
      // 容錯防禦
    }

    // 1. 攔截 CSSStyleDeclaration.prototype.setProperty
    try {
      if (typeof CSSStyleDeclaration !== 'undefined' && CSSStyleDeclaration.prototype.setProperty) {
        const origSetProperty = CSSStyleDeclaration.prototype.setProperty;
        if (!origSetProperty._fpHooked) {
          const hookedSetProperty = function(prop, val, priority) {
            if (!isInternalStyleWrite && typeof prop === 'string' && typeof val === 'string' && val) {
              const c0 = prop.charCodeAt(0);
              if (c0 === 102 || c0 === 70) {
                const propLen = prop.length;
                if (propLen === 11 && (prop === 'font-family' || prop.toLowerCase() === 'font-family')) {
                  const selectorContext = getStyleContextSelector(this);
                  const prepended = prependFontFamily(val, selectorContext);
                  if (prepended) val = prepended;
                } else if (propLen === 4 && (prop === 'font' || prop.toLowerCase() === 'font')) {
                  const selectorContext = getStyleContextSelector(this);
                  const rewritten = rewriteFontShorthand(val, selectorContext);
                  if (rewritten) val = rewritten;
                }
              } else if (c0 === 45 && prop.charCodeAt(1) === 45 && isFontFamilyVarDecl(prop)) {
                const newVarVal = rewriteFontFamilyVarValue(prop, val);
                if (newVarVal) val = newVarVal;
              }
            }
            return origSetProperty.call(this, prop, val, priority);
          };
          hookedSetProperty._fpHooked = true;
          CSSStyleDeclaration.prototype.setProperty = hookedSetProperty;
        }
      }
    } catch {
      // 容錯防禦
    }

    // 2. 攔截 CSSStyleDeclaration.prototype.fontFamily setter
    try {
      let styleProto = typeof CSSStyleDeclaration !== 'undefined' ? CSSStyleDeclaration.prototype : null;
      if (typeof document !== 'undefined' && document.createElement) {
        const dummy = document.createElement('div');
        if (dummy.style) {
          let curr = Object.getPrototypeOf(dummy.style);
          while (curr && curr !== Object.prototype) {
            if (Object.getOwnPropertyDescriptor(curr, 'fontFamily')) {
              styleProto = curr;
              break;
            }
            curr = Object.getPrototypeOf(curr);
          }
        }
      }

      if (styleProto) {
        const desc = Object.getOwnPropertyDescriptor(styleProto, 'fontFamily');
        if (desc && desc.set && !desc.set._fpHooked) {
          const origSet = desc.set;
          const hookedSet = function(val) {
            if (!isInternalStyleWrite && typeof val === 'string' && val) {
              const selectorContext = getStyleContextSelector(this);
              const prepended = prependFontFamily(val, selectorContext);
              if (prepended) val = prepended;
            }
            return origSet.call(this, val);
          };
          hookedSet._fpHooked = true;
          Object.defineProperty(styleProto, 'fontFamily', {
            get: desc.get,
            set: hookedSet,
            configurable: true,
            enumerable: true
          });
        }
      }
    } catch {
      // 容錯防禦
    }

    // 3-5. 攔截 CSSStyleSheet.prototype.insertRule / replaceSync / replace
    if (typeof CSSStyleSheet !== 'undefined' && CSSStyleSheet.prototype) {
      const sheetMethods = ['insertRule', 'replaceSync', 'replace'];
      for (let i = 0; i < sheetMethods.length; i++) {
        const methodName = sheetMethods[i];
        try {
          const origMethod = CSSStyleSheet.prototype[methodName];
          if (typeof origMethod === 'function' && !origMethod._fpHooked) {
            const hookedMethod = function(text, ...rest) {
              if (
                !isInternalStyleWrite &&
                typeof text === 'string' &&
                (text.indexOf('font') !== -1 || text.indexOf('--') !== -1 || /font|family/i.test(text)) &&
                SHEET_TEXT_FONT_TRIGGER_REGEX.test(text)
              ) {
                try {
                  text = rewriteCssContent(text);
                } catch {
                  // 容錯防禦
                }
              }
              return origMethod.call(this, text, ...rest);
            };
            hookedMethod._fpHooked = true;
            CSSStyleSheet.prototype[methodName] = hookedMethod;
          }
        } catch {
          // 容錯防禦
        }
      }
    }
  }

  /**
   * 判斷是否為 FontPrepender 自身注入與維護之 <style> 節點（避免重複重掃或自觸發迴圈）
   * @param {Element|null} node 目標節點
   * @returns {boolean}
   */
  function isOwnManagedStyleNode(node) {
    if (!node) return false;
    if (OWN_STYLE_IDS_SET.has(node.id)) return true;
    return typeof node.hasAttribute === 'function' && node.hasAttribute('data-prepended-source');
  }

  /**
   * 檢查節點自身或其任一祖先是否存在於目標容器集合中（供批次祖先去重複用）
   * @param {Node|null} startNode 起始檢查節點
   * @param {Set<Node>} ancestorSet 容器集合
   * @returns {boolean}
   */
  function hasAncestorInSet(startNode, ancestorSet) {
    let cur = startNode;
    while (cur) {
      if (ancestorSet.has(cur)) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  /**
   * 去重重掃文字子節點遭異動之既有外部 <style> 節點
   * @param {Set<Element>} styleSet 待重掃之 <style> 元素集合
   * @returns {boolean} 是否需於批次尾端補掃全頁樣式表
   */
  function rescanMutatedStyleElements(styleSet) {
    let needsFallbackScan = false;
    styleSet.forEach((styleEl) => {
      if (styleEl.sheet) {
        processedStyleSheets.delete(styleEl.sheet);
        processStyleSheet(styleEl.sheet);
      } else {
        needsFallbackScan = true;
      }
    });
    return needsFallbackScan;
  }

  /**
   * 處理動態新增之 <style> 或 <link rel="stylesheet"> 節點（供 Phase 1 與 Phase 2 共用）
   * @param {Element} node 樣式或連結元素
   * @param {boolean} [deferLink=false] 是否將外部樣式表交由優先級分片佇列處理
   * @returns {boolean} 是否需於批次尾端觸發全頁樣式表補掃（僅當 <style> 尚未掛載 sheet 時）
   */
  function handleAddedStyleOrLinkNode(node, deferLink = false) {
    const role = TAG_ROLE[node.tagName] || 0;
    if ((role & TAG_ROLE_STYLE) !== 0) {
      if (isOwnManagedStyleNode(node)) return false;
      if (node.sheet) {
        processStyleSheet(node.sheet);
        return false;
      }
      return true;
    }
    if ((role & TAG_ROLE_LINK) !== 0 && typeof node.rel === 'string' && node.rel.toLowerCase() === 'stylesheet') {
      if (node.sheet) {
        if (deferLink) enqueueStyleSheetForBatch(node.sheet, 'user-visible');
        else processStyleSheet(node.sheet);
      } else if (typeof node.addEventListener === 'function') {
        node.addEventListener('load', () => {
          if (node.sheet) enqueueStyleSheetForBatch(node.sheet, 'user-visible');
        }, { once: true });
      }
    }
    return false;
  }

  /**
   * 建立並啟動第二階段（互動與 SPA 執行期）全域增量監聽器
   * 支援單趟原地走訪、容器感知祖先去重、O(1) 標籤剪枝與重複 style 屬性變更合併
   * @param {Document|ShadowRoot} targetDoc 目標文件或 ShadowRoot
   * @param {Node} targetNode 監聽掛載根節點
   */
  function startPhase2Observer(targetDoc, targetNode) {
    if (!targetNode || typeof MutationObserver === 'undefined') {
      return;
    }

    const observer = new MutationObserver((mutations) => {
      let shouldScanStylesheets = false;
      let hasNewComputedCandidates = false;
      let didMutateStyle = false;
      let modifiedStyleTargets = null;
      let modifiedLinkTargets = null;
      let mutatedStyleElements = null;
      let containerSet = null;

      const prevInternal = isInternalStyleWrite;
      isInternalStyleWrite = true;

      try {
        const mutLen = mutations.length;
        let totalAddedCount = 0;

        // 第一趟：收集屬性變更（style 及 <link> 的 rel/media 切換）與既有 <style> 文字異動，並為具子元素容器建立祖先去重集合
        for (let i = 0; i < mutLen; i++) {
          const mutation = mutations[i];
          if (mutation.type === 'attributes') {
            const attrName = mutation.attributeName;
            const targetEl = mutation.target;
            if (attrName === 'style') {
              if (!prevInternal && targetEl && !isTranslationNode(targetEl)) {
                if (!modifiedStyleTargets) modifiedStyleTargets = new Set();
                modifiedStyleTargets.add(targetEl);
              }
            } else if (targetEl && (TAG_ROLE[targetEl.tagName] & TAG_ROLE_LINK) !== 0) {
              if (!modifiedLinkTargets) modifiedLinkTargets = new Set();
              modifiedLinkTargets.add(targetEl);
            }
          } else if (mutation.type === 'childList') {
            const mutTarget = mutation.target;
            if (
              mutTarget &&
              (TAG_ROLE[mutTarget.tagName] & TAG_ROLE_STYLE) !== 0 &&
              !isOwnManagedStyleNode(mutTarget)
            ) {
              if (!mutatedStyleElements) mutatedStyleElements = new Set();
              mutatedStyleElements.add(mutTarget);
            }
            const added = mutation.addedNodes;
            const addedLen = added.length;
            totalAddedCount += addedLen;
            for (let j = 0; j < addedLen; j++) {
              const node = added[j];
              if (node && node.nodeType === 1 && node.firstElementChild && !isTranslationNode(node)) {
                if (!containerSet) containerSet = new Set();
                containerSet.add(node);
              }
            }
          }
        }

        // 執行屬性變更批次處理（先以 style 字串預篩，每元素保證僅執行一次樣式檢查）
        if (modifiedStyleTargets) {
          modifiedStyleTargets.forEach((el) => {
            if (hasFontInStyleAttr(el) && patchElementInlineStyle(el)) {
              didMutateStyle = true;
            }
          });
        }
        if (modifiedLinkTargets) {
          modifiedLinkTargets.forEach((linkEl) => {
            handleAddedStyleOrLinkNode(linkEl, true);
          });
        }
        if (mutatedStyleElements && rescanMutatedStyleElements(mutatedStyleElements)) {
          shouldScanStylesheets = true;
        }

        // 第二趟：直接原地走訪 addedNodes，並將祖先去重自每個節點提升至每個 MutationRecord (O(R*D))
        if (totalAddedCount > 0) {
          const needAncestorCheck = containerSet !== null && totalAddedCount > 1;
          let lastCheckedTarget = null;
          let lastTargetCovered = false;

          for (let i = 0; i < mutLen; i++) {
            const mutation = mutations[i];
            if (mutation.type !== 'childList') continue;
            const added = mutation.addedNodes;
            const addedLen = added.length;
            if (addedLen === 0) continue;

            const mutTarget = mutation.target || null;
            if (needAncestorCheck && mutTarget && mutTarget !== lastCheckedTarget) {
              lastCheckedTarget = mutTarget;
              lastTargetCovered = hasAncestorInSet(mutTarget, containerSet);
            }

            for (let j = 0; j < addedLen; j++) {
              const node = added[j];
              if (!node || node.nodeType !== 1) continue;
              const role = TAG_ROLE[node.tagName] || 0;
              if ((role & TAG_ROLE_FONT) !== 0 && !hasFontInStyleAttr(node)) {
                continue;
              }

              if (needAncestorCheck) {
                const covered = mutTarget && node.parentNode === mutTarget
                  ? lastTargetCovered
                  : hasAncestorInSet(node.parentNode, containerSet);
                if (covered) continue;
              }

              // O(1) 位元遮罩剪枝：跳過純腳本、向量圖與非排版標籤（含 HEAD）
              if ((role & TAG_ROLE_PRUNE) !== 0) {
                continue;
              }

              if (hasCorsSheets && queueAddedCandidateRoot(node)) {
                hasNewComputedCandidates = true;
              }

              if (node.shadowRoot) {
                processShadowRoot(node.shadowRoot);
              }

              if ((role & TAG_ROLE_STYLESHEET_NODE) !== 0) {
                if (handleAddedStyleOrLinkNode(node, true)) {
                  shouldScanStylesheets = true;
                }
              } else {
                // 檢查節點自身行內樣式
                if (hasFontInStyleAttr(node) && patchElementInlineStyle(node)) {
                  didMutateStyle = true;
                }

                // 僅對具子元素之容器執行單次原生子樹查詢（葉節點維持 firstElementChild O(1) 短路）
                if (node.firstElementChild && typeof node.querySelectorAll === 'function') {
                  try {
                    const subItems = node.querySelectorAll('[style], style, link[rel="stylesheet"]');
                    const subLen = subItems.length;
                    for (let k = 0; k < subLen; k++) {
                      const subNode = subItems[k];
                      if ((TAG_ROLE[subNode.tagName] & TAG_ROLE_STYLESHEET_NODE) !== 0) {
                        if (handleAddedStyleOrLinkNode(subNode, true)) {
                          shouldScanStylesheets = true;
                        }
                      } else if (hasFontInStyleAttr(subNode) && patchElementInlineStyle(subNode)) {
                        didMutateStyle = true;
                      }
                    }
                  } catch {
                    // 容錯防禦
                  }
                }
              }
            }
          }
        }
        // 僅於本輪實際改寫過樣式時才同步排空 MutationRecord 回音，消除零寫入批次的無效 takeRecords() 呼叫
        if (didMutateStyle && typeof observer.takeRecords === 'function') {
          observer.takeRecords();
        }
      } finally {
        isInternalStyleWrite = prevInternal;
      }

      if (shouldScanStylesheets) {
        scanAndPatchStyleSheets(targetDoc);
      }
      if (hasCorsSheets && (hasNewComputedCandidates || !hasInitialComputedSeed || computedCursor < computedCandidates.length)) {
        scheduleIdleComputedStylePatch();
      }
    });

    rootToObserverMap.set(targetDoc, observer);
    observer.observe(targetNode, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'rel', 'media']
    });
  }

  /**
   * 兩階段監聽樣式表動態插入、載入事件與行內樣式變更（Issue #5）
   * - 第一階段（HTML Streaming 解析期，readyState === 'loading'）：僅輕量監聽 <html> 直接子節點與 <head> 內樣式表，
   *   完全隔離 <body> 串流解析數千節點時產生的 MutationRecord 風暴；待 DOMContentLoaded 完成全頁批次補齊後無縫升級。
   * - 第二階段（互動與 SPA 執行期，及所有 ShadowRoot）：掛載完整 childList + subtree + attributes(style) 增量監聽。
   * @param {Document|ShadowRoot} targetDoc 目標文件或根節點
   */
  function observeStyleSheets(targetDoc = document) {
    if (observedRoots.has(targetDoc)) {
      return;
    }
    observedRoots.add(targetDoc);

    const targetNode = targetDoc.documentElement || targetDoc;
    if (!targetNode || typeof MutationObserver === 'undefined') {
      return;
    }

    // 若目標為已完成解析之 Document 或為 ShadowRoot，直接進入第二階段全域監聽
    if (targetDoc.readyState !== 'loading' || typeof targetDoc.addEventListener !== 'function') {
      startPhase2Observer(targetDoc, targetNode);
      return;
    }

    // 第一階段（Phase 1）：HTML 串流解析期輕量 <head> 專用監聽器（零 <body> 子樹監聽開銷，涵蓋 <link> rel/media 切換與 <style> 內容更新）
    let observedHead = null;
    const headObserveOpts = { childList: true, subtree: true, attributes: true, attributeFilter: ['rel', 'media'] };
    const phase1Observer = new MutationObserver((mutations) => {
      let shouldScanStylesheets = false;
      let mutatedStyleElements = null;
      let modifiedLinkTargets = null;
      const mutLen = mutations.length;

      for (let i = 0; i < mutLen; i++) {
        const mutation = mutations[i];
        if (mutation.type === 'attributes') {
          const targetEl = mutation.target;
          if (targetEl && (TAG_ROLE[targetEl.tagName] & TAG_ROLE_LINK) !== 0) {
            if (!modifiedLinkTargets) modifiedLinkTargets = new Set();
            modifiedLinkTargets.add(targetEl);
          }
          continue;
        }

        const mutTarget = mutation.target;
        if (
          mutTarget &&
          (TAG_ROLE[mutTarget.tagName] & TAG_ROLE_STYLE) !== 0 &&
          !isOwnManagedStyleNode(mutTarget)
        ) {
          if (!mutatedStyleElements) mutatedStyleElements = new Set();
          mutatedStyleElements.add(mutTarget);
        }

        const added = mutation.addedNodes;
        const addedLen = added.length;
        for (let j = 0; j < addedLen; j++) {
          const node = added[j];
          if (!node || node.nodeType !== 1) continue;

          if ((TAG_ROLE[node.tagName] & TAG_ROLE_HEAD) !== 0) {
            if (node !== observedHead) {
              observedHead = node;
              phase1Observer.observe(node, headObserveOpts);
            }
            if (node.firstElementChild && typeof node.querySelectorAll === 'function') {
              try {
                const headItems = node.querySelectorAll('style, link[rel="stylesheet"]');
                for (let k = 0; k < headItems.length; k++) {
                  if (handleAddedStyleOrLinkNode(headItems[k], true)) {
                    shouldScanStylesheets = true;
                  }
                }
              } catch {
                // 容錯防禦
              }
            }
          } else if (handleAddedStyleOrLinkNode(node, true)) {
            shouldScanStylesheets = true;
          }
        }
      }

      if (modifiedLinkTargets) {
        modifiedLinkTargets.forEach((linkEl) => {
          handleAddedStyleOrLinkNode(linkEl, true);
        });
      }
      if (mutatedStyleElements && rescanMutatedStyleElements(mutatedStyleElements)) {
        shouldScanStylesheets = true;
      }
      if (shouldScanStylesheets) {
        scanAndPatchStyleSheets(targetDoc);
      }
    });

    // 非遞迴監聽 <html> 直接子節點（捕捉極早期 <head> 建立與直接附加至 documentElement 之樣式，不觸及 <body> 內部）
    phase1Observer.observe(targetNode, { childList: true, subtree: false });

    // 若 <head> 已存在，立即監聽 <head> 內部樣式表串流插入與 <link> 屬性切換
    if (targetDoc.head) {
      observedHead = targetDoc.head;
      phase1Observer.observe(observedHead, headObserveOpts);
    }

    // DOMContentLoaded 階段切換：先卸載 Phase 1、完成一次性行內樣式與 Shadow DOM 補齊，將大批量 CSSOM 交由優先級分片排程執行
    targetDoc.addEventListener('DOMContentLoaded', () => {
      phase1Observer.disconnect();
      injectBaseStyles(targetDoc);
      scheduleStylesheetBatchScan(targetDoc, 'user-visible');
      scanAndPatchInlineStyles(targetDoc);
      scanAndPatchShadowRoots(targetDoc);
      if (hasCorsSheets) {
        scheduleIdleComputedStylePatch();
      }
      const currentRoot = targetDoc.documentElement || targetDoc;
      if (currentRoot) {
        startPhase2Observer(targetDoc, currentRoot);
      }
    }, { once: true });
  }

  /**
   * 判斷當前執行視窗是否為應提早退出的第三方功能型 iframe（驗證碼、第三方登入、廣告、金流等）
   * 僅於子框架（self !== top）生效，保留頂層頁面與閱讀型 iframe 之字型覆寫能力
   * @param {Window|null} [win] 目標視窗物件
   * @returns {boolean} 是否應跳過初始化
   */
  function shouldSkipCurrentFrame(win = typeof window !== 'undefined' ? window : null) {
    if (!win) return false;

    let isSubFrame = false;
    try {
      isSubFrame = win.self !== win.top;
    } catch {
      isSubFrame = true;
    }
    if (!isSubFrame) return false;

    const loc = win.location;
    if (!loc) return false;

    const host = typeof loc.hostname === 'string' ? loc.hostname : '';
    const href = typeof loc.href === 'string' ? loc.href : '';
    if (host && SKIP_IFRAME_HOST_REGEX.test(host)) {
      return true;
    }
    if (href && SKIP_IFRAME_URL_REGEX.test(href)) {
      return true;
    }
    return false;
  }

  // --- 初始化流程 ---
  function init() {
    if (typeof document === 'undefined' || isInitialized) return;
    if (shouldSkipCurrentFrame()) return;
    isInitialized = true;

    // 0. 初始化共用 Constructable Stylesheets
    initSharedConstructableStyles();

    // 1. 原型鏈深度攔截
    hookCSSPrototypes();

    // 2. 攔截 Shadow DOM
    hookShadowDOM();

    // 3. 注入基礎降級層與程式碼編輯器樣式
    injectBaseStyles(document);

    // 4. 靜態同源 CSSOM 掃描
    scanAndPatchStyleSheets(document);

    // 5. 若頁面已超過 loading 階段，立即掃描行內樣式與 Declarative Shadow DOM（loading 期間由 observeStyleSheets 於 DOMContentLoaded 統一補齊）
    if (document.readyState !== 'loading') {
      scanAndPatchInlineStyles(document);
      scanAndPatchShadowRoots(document);
    }

    // 6. 啟動兩階段動態樣式與行內樣式監聽
    observeStyleSheets(document);

    // 7. window load 完成後以 background 優先級掃描晚載入樣式表，並在存在跨域樣式表時啟動 computed style patch
    if (typeof window !== 'undefined') {
      window.addEventListener('load', () => {
        scheduleStylesheetBatchScan(document, 'background');
        if (hasCorsSheets && (!hasInitialComputedSeed || pendingCandidateRoots.length > 0 || computedCursor < computedCandidates.length)) {
          scheduleIdleComputedStylePatch();
        }
      }, { once: true });
    }
  }

  if (typeof document !== 'undefined') {
    init();
  }

  // --- 供單元測試獨立引用（不污染 Userscript 瀏覽器環境）---
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      SANS_FONTS,
      MONO_FONTS,
      SANS_PREPEND_STR,
      MONO_PREPEND_STR,
      BASE_SANS_STACK,
      BASE_MONO_STACK,
      MAX_CACHE_SIZE,
      SLICE_BUDGET_MS,
      PRUNE_TAG_REGEX,
      SKIP_FETCH_HOST_REGEX,
      SKIP_THIRD_PARTY_FETCH_HOST_REGEX,
      SKIP_THIRD_PARTY_FETCH_URL_REGEX,
      SKIP_IFRAME_HOST_REGEX,
      SKIP_IFRAME_URL_REGEX,
      MAX_FETCH_BYTES,
      MAX_FAILED_ORIGINS,
      failedFetchOrigins,
      fontCache,
      selectorStateCache,
      processedStyleSheets,
      observedRoots,
      shouldSkipCurrentFrame,
      isIconFont,
      isMonospace,
      isAlreadyPrepended,
      isTranslationNode,
      prependFontFamily,
      rewriteCssContent,
      extractFontOverrideCss,
      injectBaseStyles,
      processStyleSheet,
      processRules,
      scanAndPatchStyleSheets,
      scheduleTaskByPriority,
      scheduleStylesheetBatchScan,
      patchElementInlineStyle,
      scanAndPatchInlineStyles,
      patchComputedStyles,
      scheduleIdleComputedStylePatch,
      getHasCorsSheets: () => hasCorsSheets,
      hookShadowDOM,
      isNativeShadowRoot,
      processShadowRoot,
      scanAndPatchShadowRoots,
      hookCSSPrototypes,
      observeStyleSheets,
      initSharedConstructableStyles,
      getSharedBaseSheet: () => sharedBaseSheet,
      getSharedEditorSheet: () => sharedEditorSheet,
      getComputedOverrideSheet: () => computedOverrideSheet,
      computedFontRuleMap,
      getIsInitialized: () => isInitialized,
      init
    };
  }
})();
