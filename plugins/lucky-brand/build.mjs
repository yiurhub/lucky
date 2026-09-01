/** Build the lucky-brand client plugin bundle.
 *  Reads favicon.ico and inlines it as a base64 data-URI (image/x-icon,
 *  supported by Chromium). Emits client.js in the window.__ModuleLoader__.load
 *  handoff format.
 *
 *  Brand replacement goes through dsh's OWN slot seam — sidebar.brand.mark /
 *  sidebar.brand.name / conversation.hero.brand.mark are the documented
 *  extension points (ui-brand-official is the reference occupant). No DOM
 *  mutation, no CSS hiding of dsh marks: React owns its tree, we only occupy
 *  the slots it renders. react + ui-primitives are platform seed modules
 *  (PLATFORM_MODULES) so `require` resolves them from the module table. */
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..', '..');
const faviconPath = join(repoRoot, 'public', 'favicon.ico');
const outPath = join(__dirname, 'client.js');

const icoBuf = await readFile(faviconPath);
const icoBase64 = icoBuf.toString('base64');
const dataUrl = `data:image/x-icon;base64,${icoBase64}`;

// The factory body is emitted verbatim inside the loader handoff. JSX is not
// available in this hand-rolled bundle, so components use createElement.
const clientJs = `window.__ModuleLoader__.load({
\tid: "@lucky/dsh-client-brand",
\tfactory: (require) => {
\t\tvar module = { exports: {} };
\t\tvar exports = module.exports;
\t\tObject.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

\t\tvar LUCKY_ICON = ${JSON.stringify(dataUrl)};
\t\tvar react = require("react");
\t\tvar createElement = react.createElement;

\t\t/** Lucky brand mark occupying 'sidebar.brand.mark' and
\t\t *  'conversation.hero.brand.mark' ({size} mirrors FishLogo's owner
\t\t *  prop; className passes the host's layout class through). */
\t\tfunction LuckyBrandMark(props) {
\t\t\treturn createElement("img", {
\t\t\t\tsrc: LUCKY_ICON,
\t\t\t\twidth: props.size || 24,
\t\t\t\theight: props.size || 24,
\t\t\t\tclassName: props.className,
\t\t\t\talt: "Lucky",
\t\t\t\tdraggable: false,
\t\t\t\tstyle: { objectFit: "contain", display: "block" },
\t\t\t});
\t\t}

\t\t/** Lucky wordmark occupying 'sidebar.brand.name'. */
\t\tfunction LuckyBrandName() {
\t\t\treturn createElement("span", null, "Lucky");
\t\t}

\t\texports.inject = ["slots"];
\t\texports.apply = function apply(ctx) {
\t\t\tctx.slots.inject("sidebar.brand.mark", () =>
\t\t\t\tctx.slots.inject("sidebar.brand.name", () =>
\t\t\t\t\tctx.slots.inject("conversation.hero.brand.mark", function* () {
\t\t\t\t\t\tyield ctx.slots.register({ name: "sidebar.brand.mark", priority: -1 }, LuckyBrandMark);
\t\t\t\t\t\tyield ctx.slots.register({ name: "sidebar.brand.name", priority: -1 }, LuckyBrandName);
\t\t\t\t\t\tyield ctx.slots.register({ name: "conversation.hero.brand.mark", priority: -1 }, LuckyBrandMark);
\t\t\t\t\t})));
\t\t};

\t\treturn module.exports;
\t},
});
`;

await writeFile(outPath, clientJs);
console.log(`Built ${outPath} (${clientJs.length} bytes, ICO ${icoBuf.length} bytes)`);
