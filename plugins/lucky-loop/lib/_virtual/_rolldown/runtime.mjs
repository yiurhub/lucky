import { createRequire } from "node:module";
//#region \0rolldown/runtime.js
var __esmMin = (fn, res, err) => () => {
	if (err) throw err[0];
	try {
		return fn && (res = fn(fn = 0)), res;
	} catch (e) {
		throw err = [e], e;
	}
};
var __require = /* #__PURE__ */ (() => createRequire(import.meta.url))();
//#endregion
export { __esmMin, __require };
