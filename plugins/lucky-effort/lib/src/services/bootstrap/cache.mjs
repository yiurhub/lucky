import { LRUCache } from "lru-cache";
new LRUCache({
	max: 256,
	ttl: 2e3
});
//#endregion
export {};
