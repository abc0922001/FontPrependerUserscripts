import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import vm from 'node:vm';

function loadUserscript(sandbox = {}) {
  const code = fs.readFileSync(new URL('../src/FontPrepender.user.js', import.meta.url), 'utf8');
  const module = { exports: {} };
  const context = vm.createContext({
    module,
    exports: module.exports,
    console,
    ...sandbox
  });
  vm.runInContext(code, context);
  return module.exports;
}

const {
  prependFontFamily,
  rewriteCssContent,
  extractFontOverrideCss,
  isIconFont,
  isMonospace,
  isAlreadyPrepended,
  fontCache,
  MAX_CACHE_SIZE,
  SANS_PREPEND_STR,
  MONO_PREPEND_STR
} = loadUserscript();

describe('字型堆疊解析與前置引擎 (Font Stack Parser & Prepender)', () => {
  describe('1. 一般字型前置測試', () => {
    it('應正確前置一般無襯線首選字型至標準無襯線字型鏈', () => {
      const input = '"Arial", sans-serif';
      const expected = `${SANS_PREPEND_STR}"Arial", sans-serif`;
      expect(prependFontFamily(input)).toBe(expected);
    });

    it('應支援未加引號與單引號之字型名稱', () => {
      const input = "Helvetica, 'Microsoft JhengHei', sans-serif";
      const expected = `${SANS_PREPEND_STR}Helvetica, 'Microsoft JhengHei', sans-serif`;
      expect(prependFontFamily(input)).toBe(expected);
    });

    it('系統通用字型如 system-ui 應前置一般字型', () => {
      const input = 'system-ui, -apple-system, BlinkMacSystemFont';
      const expected = `${SANS_PREPEND_STR}system-ui, -apple-system, BlinkMacSystemFont`;
      expect(prependFontFamily(input)).toBe(expected);
    });
  });

  describe('2. 等寬與程式碼字型識別與前置測試', () => {
    it('若 font-family 包含 Fira Code, monospace 應前置等寬首選字型', () => {
      const input = '"Fira Code", monospace';
      const expected = `${MONO_PREPEND_STR}"Fira Code", monospace`;
      expect(prependFontFamily(input)).toBe(expected);
    });

    it('若 selector 符合 code 或 pre，即使字型未明示 monospace 也應前置等寬字型', () => {
      const input = 'sans-serif';
      const expected = `${MONO_PREPEND_STR}sans-serif`;
      expect(prependFontFamily(input, 'pre, code')).toBe(expected);
      expect(prependFontFamily(input, 'code')).toBe(expected);
      expect(prependFontFamily(input, '.blob-code')).toBe(expected);
      expect(prependFontFamily(input, '.highlight pre')).toBe(expected);
    });

    it('常見等寬字型（如 Consolas, JetBrains Mono, Cascadia Code）皆能被智慧識別', () => {
      const fonts = [
        'Consolas, "Courier New", monospace',
        '"JetBrains Mono", monospace',
        '"Source Code Pro", monospace',
        'Menlo, Monaco, "Courier New"',
        'ui-monospace, SFMono-Regular, Cascadia',
        '"Ubuntu Mono", monospace',
        '"Roboto Mono", monospace'
      ];

      for (const font of fonts) {
        const result = prependFontFamily(font);
        expect(result.startsWith(MONO_PREPEND_STR)).toBe(true);
      }
    });
  });

  describe('3. 冪等性測試 (Idempotency)', () => {
    it('對相同字型規則執行 2 次以上處理，結果必須完全相同，不得重複前置', () => {
      const input = '"Arial", sans-serif';
      const firstPass = prependFontFamily(input);
      const secondPass = prependFontFamily(firstPass);
      const thirdPass = prependFontFamily(secondPass);

      expect(firstPass).toBe(`${SANS_PREPEND_STR}"Arial", sans-serif`);
      expect(secondPass).toBe(firstPass);
      expect(thirdPass).toBe(firstPass);
    });

    it('等寬字型在重複前置時維持冪等性', () => {
      const input = 'Consolas, monospace';
      const firstPass = prependFontFamily(input);
      const secondPass = prependFontFamily(firstPass);

      expect(firstPass).toBe(`${MONO_PREPEND_STR}Consolas, monospace`);
      expect(secondPass).toBe(firstPass);
    });

    it('直接傳入已包含目標字型的字串應被 isAlreadyPrepended 正確識別', () => {
      expect(isAlreadyPrepended(`${SANS_PREPEND_STR}sans-serif`, false)).toBe(true);
      expect(isAlreadyPrepended(`${MONO_PREPEND_STR}monospace`, true)).toBe(true);
    });
  });

  describe('4. 圖示字型排除保護測試 (Icon Fonts Protection)', () => {
    it('命中 Font Awesome 特徵之規則應原封不動保留', () => {
      const input = '"Font Awesome 6 Free", "FontAwesome"';
      expect(prependFontFamily(input)).toBe(input);
      expect(prependFontFamily('sans-serif', '.fa-icon')).toBe('sans-serif');
      expect(prependFontFamily('sans-serif', 'i.fa')).toBe('sans-serif');
      expect(prependFontFamily('sans-serif', '.fas')).toBe('sans-serif');
      expect(prependFontFamily('sans-serif', '.far')).toBe('sans-serif');
      expect(prependFontFamily('sans-serif', '.fab')).toBe('sans-serif');
      expect(prependFontFamily('sans-serif', '.fal')).toBe('sans-serif');
    });

    it('不應誤將含有 fa/ri/ti 子字串之常規英文選擇器或字型名稱判定為圖示', () => {
      expect(prependFontFamily('sans-serif', '.fade')).toContain('Google Sans');
      expect(prependFontFamily('sans-serif', '.family-text')).toContain('Google Sans');
      expect(prependFontFamily('sans-serif', '.fast-loading')).toContain('Google Sans');
      expect(prependFontFamily('sans-serif', '.multi-column')).toBe(`${SANS_PREPEND_STR}sans-serif`);
      expect(prependFontFamily('sans-serif', '.noti-card')).toBe(`${SANS_PREPEND_STR}sans-serif`);
      expect(prependFontFamily('sans-serif', '.safari-fix')).toBe(`${SANS_PREPEND_STR}sans-serif`);
      expect(prependFontFamily('sans-serif', '.sofa-banner')).toBe(`${SANS_PREPEND_STR}sans-serif`);
      expect(prependFontFamily('"Calibri-Bold", sans-serif')).toBe(`${SANS_PREPEND_STR}"Calibri-Bold", sans-serif`);

      // 圖示前綴選擇器仍須受保護
      expect(prependFontFamily('sans-serif', '.fa-solid')).toBe('sans-serif');
      expect(prependFontFamily('sans-serif', '.ri-home')).toBe('sans-serif');
      expect(prependFontFamily('sans-serif', '.ti-check')).toBe('sans-serif');
      expect(prependFontFamily('sans-serif', '.icon-search')).toBe('sans-serif');
    });

    it('Polymer ApplyShim apply-shim-inherit 與 CSS Mixin / 非字型展開屬性不得被誤改', () => {
      expect(prependFontFamily('apply-shim-inherit')).toBe('apply-shim-inherit');
      expect(prependFontFamily('APPLY-SHIM-INHERIT')).toBe('APPLY-SHIM-INHERIT');

      const polymerCss = [
        ':root{--paper-font-subhead:{@apply --paper-font-common-base;font-size:16px;}}',
        'paper-item{--paper-font-common-nowrap_-_white-space:nowrap;--paper-font-common-nowrap_-_text-overflow:ellipsis;--paper-font-common-expensive-kerning_-_text-rendering:optimizeLegibility;--paper-font-common-base_-_font-family:"Roboto","Noto",sans-serif;--paper-font-common-code_-_font-family:"Roboto Mono",monospace;}'
      ].join('');
      const out = extractFontOverrideCss(polymerCss);
      expect(out).not.toContain('--paper-font-subhead');
      expect(out).not.toContain('white-space');
      expect(out).not.toContain('text-overflow');
      expect(out).not.toContain('text-rendering');
      expect(out).toContain(`--paper-font-common-base_-_font-family:${SANS_PREPEND_STR}"Roboto","Noto",sans-serif;`);
      expect(out).toContain(`--paper-font-common-code_-_font-family:${MONO_PREPEND_STR}"Roboto Mono",monospace;`);
    });

    it('主流中英文正文字型在圖示特徵選擇器下仍應正確識別為正文字型並前置', () => {
      const textFonts = [
        '"微軟正黑體", sans-serif',
        '"思源黑體", sans-serif',
        '"蘋方-繁", sans-serif',
        '"微軟雅黑", sans-serif',
        '"Noto Serif TC", serif',
        '"Source Han Sans TC", sans-serif',
        'Inter, sans-serif',
        '"Open Sans", sans-serif',
        'Lato, sans-serif',
        'Georgia, serif',
        '"Titillium Web", sans-serif',
        '"Proxima Nova", sans-serif'
      ];
      for (const font of textFonts) {
        expect(isIconFont('.icon-label', font)).toBe(false);
        expect(prependFontFamily(font, '.icon-label')).toBe(`${SANS_PREPEND_STR}${font}`);
      }
    });

    it('命中 Material Icons、Codicon、IcoMoon 等圖示庫字型應原樣保留', () => {
      const iconStacks = [
        'Material Icons',
        'Material Symbols Outlined',
        'mat-icon',
        'gem-icon',
        'lucide',
        'remixicon',
        'tabler',
        'devicon',
        'lumi',
        'codicon',
        'feather',
        'icomoon',
        'dashicons',
        'Octicons',
        'fontello'
      ];

      for (const iconFont of iconStacks) {
        expect(prependFontFamily(iconFont)).toBe(iconFont);
      }
    });

    it('isIconFont 能正確辨識圖示特徵選擇器與字型名稱', () => {
      expect(isIconFont('.btn-icon', 'sans-serif')).toBe(true);
      expect(isIconFont('', 'Material-Icons')).toBe(true);
      expect(isIconFont('.ri-search-line', 'sans-serif')).toBe(true);
      expect(isIconFont('.ti-arrow-right', 'sans-serif')).toBe(true);
      expect(isIconFont('.normal-text', 'Arial, sans-serif')).toBe(false);
    });
  });

  describe('5. 特殊語法與邊界條件容錯測試', () => {
    it('處理空字串或非字串輸入應安全退避', () => {
      expect(prependFontFamily('')).toBe('');
      expect(prependFontFamily('   ')).toBe('   ');
      expect(prependFontFamily(null)).toBe(null);
      expect(prependFontFamily(undefined)).toBe(undefined);
    });

    it('CSS 保留系統關鍵字 (inherit, initial, unset, revert) 不應被修改', () => {
      const keywords = ['inherit', 'initial', 'unset', 'revert', 'revert-layer'];
      for (const kw of keywords) {
        expect(prependFontFamily(kw)).toBe(kw);
        expect(prependFontFamily(kw.toUpperCase())).toBe(kw.toUpperCase());
      }
    });

    it('包含 var(--custom-font) 之 CSS 自訂變數應合法前置', () => {
      const sansVar = 'var(--font-sans)';
      expect(prependFontFamily(sansVar)).toBe(`${SANS_PREPEND_STR}${sansVar}`);

      const monoVar = 'var(--font-mono)';
      expect(prependFontFamily(monoVar)).toBe(`${MONO_PREPEND_STR}${monoVar}`);
    });

    it('rewriteCssContent 應逆向提取選擇器上下文，保護圖示選擇器並將 pre/code 識別為等寬', () => {
      const css = `
        .fa-icon { font-family: sans-serif; }
        pre.code-block { font-family: sans-serif !important; }
        @media (min-width: 768px) { .article-body { font-family: Arial, sans-serif; } }
      `;
      const rewritten = rewriteCssContent(css);
      expect(rewritten).toContain('.fa-icon { font-family: sans-serif; }');
      expect(rewritten).toContain(`pre.code-block { font-family: ${MONO_PREPEND_STR}sans-serif !important; }`);
      expect(rewritten).toContain(`.article-body { font-family: ${SANS_PREPEND_STR}Arial, sans-serif; }`);
    });

    it('rewriteCssContent 遇到 @font-face、@keyframes、註解與無關屬性應保持原樣不被誤改', () => {
      const fontFaceCss = `
        @font-face {
          font-family: 'CustomFont';
          src: url('custom.woff2') format('woff2');
        }
        @font-face {
          font-family: "My Icon Font";
          src: url('icons.woff') format('woff');
        }
        @keyframes fade { from { font-family: Arial; } to { font-family: Georgia; } }
        /* font-family: Arial; */
        .pseudo::before { content: "font-family: Arial;"; color: #333; }
        body { font-family: 'CustomFont', sans-serif; }
      `;
      const rewritten = rewriteCssContent(fontFaceCss);
      expect(rewritten).toContain("font-family: 'CustomFont';");
      expect(rewritten).toContain('font-family: "My Icon Font";');
      expect(rewritten).toContain('@keyframes fade { from { font-family: Arial; } to { font-family: Georgia; } }');
      expect(rewritten).toContain('/* font-family: Arial; */');
      expect(rewritten).toContain('content: "font-family: Arial;"');
      expect(rewritten).toContain(`font-family: ${SANS_PREPEND_STR}'CustomFont', sans-serif;`);
    });
  });

  // Issue #1 & #3: 快取 FIFO 淘汰機制
  describe('6. 快取 FIFO 淘汰與有界限記憶體防護 (Issue #1 & #3)', () => {
    it('快取達到上限時應採用 FIFO 淘汰最舊項目，而非全量清空 (Preserve Warm Cache)', () => {
      fontCache.clear();
      expect(fontCache.size).toBe(0);

      // 填入 1,000 筆獨立字型
      for (let i = 0; i < MAX_CACHE_SIZE; i++) {
        prependFontFamily(`"FontUnique-${i}", sans-serif`);
      }
      expect(fontCache.size).toBe(MAX_CACHE_SIZE);
      expect(fontCache.has('"FontUnique-0", sans-serif')).toBe(true);
      expect(fontCache.has('"FontUnique-999", sans-serif')).toBe(true);

      // 再新增第 1,001 筆，應淘汰第 0 筆，而第 1~999 筆熱點快取依然保留
      prependFontFamily('"FontUnique-1000", sans-serif');
      expect(fontCache.size).toBe(MAX_CACHE_SIZE);
      expect(fontCache.has('"FontUnique-0", sans-serif')).toBe(false); // 第 0 筆被淘汰
      expect(fontCache.has('"FontUnique-1", sans-serif')).toBe(true);  // 第 1 筆依然存在
      expect(fontCache.has('"FontUnique-1000", sans-serif')).toBe(true);
    });
  });

  // Round 5A: extractFontOverrideCss 字型變數命名判定與單趟掃描正確性
  describe('7. 跨域樣式表最小規則萃取 (extractFontOverrideCss)', () => {
    it('應擷取前綴、後綴與中綴命名之字型家族變數（--font-sans、--font-mono、--font-primary 等）', () => {
      const css = ':root{--font-sans:Inter,sans-serif;--font-mono:"Fira Code",monospace;--font-primary:"proxima-nova",sans-serif;--code-font:Menlo,monospace;--heading-font-family:Georgia,serif}';
      const out = extractFontOverrideCss(css);
      expect(out).toContain(`:root{--font-sans:${SANS_PREPEND_STR}Inter,sans-serif;}`);
      expect(out).toContain(`:root{--font-mono:${MONO_PREPEND_STR}"Fira Code",monospace;}`);
      expect(out).toContain(`:root{--font-primary:${SANS_PREPEND_STR}"proxima-nova",sans-serif;}`);
      expect(out).toContain(`:root{--code-font:${MONO_PREPEND_STR}Menlo,monospace;}`);
      expect(out).toContain(`:root{--heading-font-family:${SANS_PREPEND_STR}Georgia,serif;}`);
    });

    it('應排除字級、字重等非字型家族排版變數（含駝峰與色彩別名），避免破壞數值語意', () => {
      const css = [
        ':root{--font-size:16px;--font-size-lg:1.25rem;--font-weight:700;--font-style:italic;--font-stretch:condensed;--font-variant:small-caps;--font-feature-settings:"liga" 1;--font-kerning:normal;--font-smoothing:antialiased;--font-display:swap;--font-display-fallback:fallback;--heading-font-weight:600}',
        '.bili-dm{--fontSize:18.5745px;--fontWeight:bold;--fontStyle:italic;--fontScale:1.2;--fontColor:#ffffff;--bpx-dmsend-info-font:var(--text2);--bpx-aux-footer-font-hover:var(--text1);--bpx-aux-content-font1:var(--text1);--custom-font:#18191c;--line-font:24px}'
      ].join('');
      expect(extractFontOverrideCss(css)).toBe('');

      // 合法駝峰字型家族變數、字型別名變數與變數內 font 簡寫仍應正常改寫
      const validCss = '.bili-dm{--fontFamily:SimHei,sans-serif;--font-body:var(--font-sans);--shorthand-font:14px/1.5 Arial,sans-serif}';
      const out = extractFontOverrideCss(validCss);
      expect(out).toContain(`.bili-dm{--fontFamily:${SANS_PREPEND_STR}SimHei,sans-serif;}`);
      expect(out).toContain(`.bili-dm{--font-body:${SANS_PREPEND_STR}var(--font-sans);}`);
      expect(out).toContain(`.bili-dm{--shorthand-font:14px/1.5 ${SANS_PREPEND_STR}Arial,sans-serif;}`);
    });

    it('單趟掃描應保留 @media / @layer 巢狀、跳過 @font-face，並忽略字串與註解中的大括號', () => {
      const css = [
        '.a::before{content:"}{"}',
        '/* } { */',
        "@font-face{font-family:'X';src:url(x.woff2)}",
        '@media (min-width:1px){@layer base{.c{font-family:Roboto;--body-font:Lato,sans-serif !important}}}',
        '.d{font-family:Arial !important}',
        '.fa-icon{font-family:sans-serif}'
      ].join('');
      const out = extractFontOverrideCss(css);
      expect(out).toContain(`@media (min-width:1px){@layer base{.c{font-family:${SANS_PREPEND_STR}Roboto;}}}`);
      expect(out).toContain(`@media (min-width:1px){@layer base{.c{--body-font:${SANS_PREPEND_STR}Lato,sans-serif!important;}}}`);
      expect(out).toContain(`.d{font-family:${SANS_PREPEND_STR}Arial!important;}`);
      expect(out).not.toContain("'X'");
      expect(out).not.toContain('.fa-icon');
    });

    it('應忽略含分號與不含分號註解中的假宣告及 content 字串字面量，且不吞掉後方真實規則', () => {
      const css = [
        '/* font-family: Arial */ .real{font-family:Roboto}',
        '.box{/* font-family: Arial; */ color:red} .real2{font-family:Helvetica}',
        '/* --font-sans: Inter */ :root{--font-sans:Lato}',
        ':root{/* --font-mono: Courier; */ --font-mono:Consolas}',
        '.pseudo::before{content:"font-family: Arial;";color:#333}',
        ".pseudo2::after{content:'--font-sans: Inter;'}"
      ].join('');
      const out = extractFontOverrideCss(css);
      expect(out).toContain(`.real{font-family:${SANS_PREPEND_STR}Roboto;}`);
      expect(out).toContain(`.real2{font-family:${SANS_PREPEND_STR}Helvetica;}`);
      expect(out).toContain(`:root{--font-sans:${SANS_PREPEND_STR}Lato;}`);
      expect(out).toContain(`:root{--font-mono:${MONO_PREPEND_STR}Consolas;}`);
      expect(out).not.toContain('Arial');
      expect(out).not.toContain('Inter');
      expect(out).not.toContain('Courier');
    });

    it('transformCssFonts（extractFontOverrideCss 與 rewriteCssContent）應支援 CSS font 簡寫並排除系統關鍵字與非簡寫屬性', () => {
      const css = [
        'body { font: 13px/1.231 arial, helvetica, clean, sans-serif; }',
        '.hero { font: italic small-caps 700 1.25rem / 1.6 "Open Sans", sans-serif !important; }',
        '.code-note { font: 14px/1.5 "Fira Code", monospace; }',
        '.yui-pct { font: 99% arial, helvetica, clean, sans-serif; }',
        '.sys-menu { font: menu; }',
        '.sys-cap { font: caption; }',
        '.sys-icon { font: icon; }',
        '.sys-inherit { font: inherit; }',
        '.icon-btn { font: normal normal 400 14px/1 "Font Awesome 6 Free"; }',
        '.unrelated { font-size: 16px; -webkit-font-smoothing: antialiased; }',
        'font:hover { color: red; }'
      ].join('\n');

      // 萃取模式：僅輸出 font-family（保留 !important），不改寫字級與行高
      const extracted = extractFontOverrideCss(css);
      expect(extracted).toContain(`body{font-family:${SANS_PREPEND_STR}arial, helvetica, clean, sans-serif;}`);
      expect(extracted).toContain(`.hero{font-family:${SANS_PREPEND_STR}"Open Sans", sans-serif!important;}`);
      expect(extracted).toContain(`.code-note{font-family:${MONO_PREPEND_STR}"Fira Code", monospace;}`);
      expect(extracted).toContain(`.yui-pct{font-family:${SANS_PREPEND_STR}arial, helvetica, clean, sans-serif;}`);
      expect(extracted).not.toContain('.sys-menu');
      expect(extracted).not.toContain('.sys-cap');
      expect(extracted).not.toContain('.sys-icon');
      expect(extracted).not.toContain('.sys-inherit');
      expect(extracted).not.toContain('.icon-btn');
      expect(extracted).not.toContain('.unrelated');
      expect(extracted).not.toContain('font:hover');

      // 就地改寫模式：保留簡寫中的字級、行高、樣式與無關規則，僅前置字型家族區段
      const rewritten = rewriteCssContent(css);
      expect(rewritten).toContain(`body { font: 13px/1.231 ${SANS_PREPEND_STR}arial, helvetica, clean, sans-serif; }`);
      expect(rewritten).toContain(`.hero { font: italic small-caps 700 1.25rem / 1.6 ${SANS_PREPEND_STR}"Open Sans", sans-serif !important; }`);
      expect(rewritten).toContain(`.code-note { font: 14px/1.5 ${MONO_PREPEND_STR}"Fira Code", monospace; }`);
      expect(rewritten).toContain(`.yui-pct { font: 99% ${SANS_PREPEND_STR}arial, helvetica, clean, sans-serif; }`);
      expect(rewritten).toContain('.sys-menu { font: menu; }');
      expect(rewritten).toContain('.icon-btn { font: normal normal 400 14px/1 "Font Awesome 6 Free"; }');
      expect(rewritten).toContain('.unrelated { font-size: 16px; -webkit-font-smoothing: antialiased; }');
      expect(rewritten).toContain('font:hover { color: red; }');
    });
  });
});
