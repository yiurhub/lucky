/** Build the lucky-brand client plugin bundle.
 *  Reads favicon.ico and inlines it as a base64 data-URI (image/x-icon,
 *  supported by Chromium). Emits client.js in the window.__ModuleLoader__.load
 *  handoff format. Zero runtime dependencies. */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, "..", "..");
const faviconPath = join(repoRoot, "public", "favicon.ico");
const outPath = join(__dirname, "client.js");

const icoBuf = await readFile(faviconPath);
const icoBase64 = icoBuf.toString("base64");
const dataUrl = `data:image/x-icon;base64,${icoBase64}`;

const clientJs = `window.__ModuleLoader__.load({
\tid: "@lucky/dsh-client-brand",
\tfactory: (require) => {
\t\tvar module = { exports: {} };
\t\tvar exports = module.exports;
\t\tObject.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
\t\tvar LUCKY_ICON = "${dataUrl}";

\t\tfunction applyBrand() {
\t\t\tif (document.getElementById("lucky-brand-override")) return;
\t\t\t// 注入品牌覆盖样式
\t\t\tvar style = document.createElement("style");
\t\t\tstyle.id = "lucky-brand-override";
\t\t\tstyle.textContent =
\t\t\t\t/* 隐藏 dsh 词标 (展开态顶部 logo 文字) */
\t\t\t\t"svg[viewBox=\\"0 0 182 24\\"] { display: none !important; }" +
\t\t\t\t/* 隐藏 dsh 鲸标 (折叠态 toggle 按钮图标) */
\t\t\t\t"svg[viewBox=\\"0 0 23.16 17.04\\"] { display: none !important; }";
\t\t\tdocument.head.appendChild(style);

\t\t\t// 展开态 brand: 在 dsh 词标位置插入 Lucky 图标 + 文字
\t\t\t// 折叠态 toggle: 在鲸标位置插入同尺寸 Lucky 图标, 不改变按钮布局
\t\t\tvar observer = new MutationObserver(function () {
\t\t\t\tinjectExpandedBrand();
\t\t\t\tinjectCollapsedToggle();
\t\t\t});

\t\t\tfunction injectExpandedBrand() {
\t\t\t\tvar wordmark = document.querySelector('svg[viewBox="0 0 182 24"]');
\t\t\t\tif (!wordmark) return;
\t\t\t\tvar parent = wordmark.parentElement;
\t\t\t\tif (!parent || parent.querySelector(".lucky-brand-expanded")) return;

\t\t\t\tvar wrapper = document.createElement("div");
\t\t\t\twrapper.className = "lucky-brand-expanded";
\t\t\t\twrapper.style.cssText = "display:flex;align-items:center;gap:8px;pointer-events:none;";

\t\t\t\tvar img = document.createElement("img");
\t\t\t\timg.src = LUCKY_ICON;
\t\t\t\timg.style.cssText = "width:24px;height:24px;object-fit:contain;";

\t\t\t\tvar text = document.createElement("span");
\t\t\t\ttext.textContent = "Lucky";
\t\t\t\ttext.style.cssText = "font-size:16px;font-weight:600;letter-spacing:-0.01em;";

\t\t\t\twrapper.appendChild(img);
\t\t\t\twrapper.appendChild(text);

\t\t\t\tparent.insertBefore(wrapper, wordmark);
\t\t\t}

\t\t\tfunction injectCollapsedToggle() {
\t\t\t\tvar whale = document.querySelector('svg[viewBox="0 0 23.16 17.04"]');
\t\t\t\tif (!whale) return;
\t\t\t\tvar parent = whale.parentElement;
\t\t\t\tif (!parent || parent.querySelector(".lucky-brand-collapsed")) return;

\t\t\t\tvar img = document.createElement("img");
\t\t\t\timg.className = "lucky-brand-collapsed";
\t\t\t\timg.src = LUCKY_ICON;
\t\t\t\timg.style.cssText = "width:23.16px;height:17.04px;object-fit:contain;pointer-events:none;";
\t\t\t\tparent.insertBefore(img, whale);
\t\t\t}

\t\t\tobserver.observe(document.body, { childList: true, subtree: true });
\t\t\tinjectExpandedBrand();
\t\t\tinjectCollapsedToggle();
\t\t}

\t\tif (document.readyState === "loading") {
\t\t\tdocument.addEventListener("DOMContentLoaded", applyBrand, { once: true });
\t\t} else {
\t\t\tapplyBrand();
\t\t}

\t\t// The loader applies every entry's exports as a cordis plugin — the
\t\t// module shape MUST carry apply (an empty exports object fails with
\t\t// "invalid plugin ... expect function or object with an apply method").
\t\tmodule.exports = {
\t\t\tname: "lucky-brand",
\t\t\tapply: function () { /* browser-side brand injection ran above */ }
\t\t};
\t\treturn module.exports;
\t},
});
`;

await writeFile(outPath, clientJs);
console.log(`Built ${outPath} (${clientJs.length} bytes, ICO ${icoBuf.length} bytes)`);
