/*
* 构建 1204-3（2026-12-04）
* 弹幕本地优先 · 第一阶段打通版
* 拦截发往「弹幕服务地址」的 dandanplay 协议请求（search/episodes、match、comment），
* 先在手机本地网络取数并直接应答；任何失败都放行回原服务器兜底。
* 测试源说明：本阶段借用 danmu_api 同款的公共中继通道验证管线，
* 后续阶段将替换为 B站/腾讯/爱奇艺/优酷 的本地直连适配器。
*/

const RELAY = "https://api.danmaku.weeblify.app/ddp/v1?path=";
const DEFAULT_BASE = "https://danmu.joll.cc.cd/654321";

function argVal(name, def) {
try {
const a = (typeof $argument!== "undefined")? $argument: null;
if (a && typeof a === "object" && a[name]!== undefined && a[name]!== null && a[name]!== "") return a[name];
} catch (e) {}
return def;
}
function argBool(name, def) {
const v = argVal(name, def);
if (typeof v === "boolean") return v;
if (typeof v === "string") return v === "true" || v === "1";
return!!v;
}

const ENABLE = argBool("Enable", true);
const MARKER = argBool("Marker", true);
const API_BASE = String(argVal("ApiBase", DEFAULT_BASE)).replace(/\/+$/, "");

function pass() { $done({});}
function reply(obj) {
$done({
response: {
status: 200,
headers: { "Content-Type": "application/json; charset=utf-8"},
body: JSON.stringify(obj)
}
});
}
function fail(msg) {
console.log("[本地弹幕] " + msg + "，放行回源");
pass();
}

function fetchRelay(path, ok) {
let tries = 0;
const attempt = function () {
tries++;
$httpClient.get({
url: RELAY + path,
headers: { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15" },
timeout: 25,
policy: "DIRECT"
}, function (err, resp, data) {
if (err || !resp || resp.status !== 200 || !data) {
if (tries < 2) {
console.log("[本地弹幕] 通道第 " + tries + " 次失败，重试");
return attempt();
}
return fail("通道请求失败 " + (err || (resp && resp.status)));
}
try { ok(JSON.parse(data)); } catch (e) { fail("通道返回解析失败"); }
});
};
attempt();
}

function cleanTitle(name) {
let s = String(name || "");
s = s.replace(/\.[a-z0-9]{2,4}$/i, "");
s = s.replace(/\[[^\]]*\]|\([^)]*\)|]*】/g, " ");
s = s.replace(/[Ss]\d{1,2}[Ee]\d{1,3}.*$/, "");
s = s.replace(/\b(2160p|1080p|720p|480p|4k|hdr|hevc|x264|x265|h\.?264|h\.?265|web-?dl|bluray|bdrip|aac|dts)\b/gi, " ");
return s.replace(/\s+/g, " ").trim();
}

(function main() {
const url = ($request && $request.url) || "";
console.log("[本地弹幕] 构建 1204-3 | 脚本已触发: " + url + " | 配置地址=" + API_BASE + " 启用=" + ENABLE);
if (!ENABLE) return pass();
if (!url.startsWith(API_BASE)) {
console.log("[本地弹幕] 地址未对上，放行");
return pass();
}
const rest = url.slice(API_BASE.length);

if (rest.indexOf("/api/v2/search/episodes") === 0) {
const m = rest.match(/[?&]anime=([^&]*)/);
const anime = m? decodeURIComponent(m[1]): "";
if (!anime) return pass();
return fetchRelay("/v2/search/episodes?anime=" + encodeURIComponent(anime), function (d) {
let animes = Array.isArray(d.animes)? d.animes: [];
if (MARKER) {
animes = animes.map(function (a) {
return Object.assign({}, a, { animeTitle: "" + a.animeTitle});
});
}
reply({ errorCode: 0, success: true, errorMessage: "", hasMore: false, animes: animes});
});
}

if (rest.indexOf("/api/v2/comment/") === 0) {
const id = rest.slice("/api/v2/comment/".length).split(/[/?#]/)[0];
if (!/^\d+$/.test(id)) return pass();
return fetchRelay("%2Fv2%2Fcomment%2F" + id + "%3Ffrom%3D0%26withRelated%3Dtrue%26chConvert%3D0", function (d) {
const comments = Array.isArray(d.comments)? d.comments: [];
reply({
errorCode: 0, success: true, errorMessage: "",
count: (typeof d.count === "number"? d.count: comments.length),
comments: comments
});
});
}

if (rest.indexOf("/api/v2/match") === 0) {
let title = "";
try {
const body = JSON.parse(($request && $request.body) || "{}");
title = cleanTitle(body.fileName || body.animeName || "");
} catch (e) {}
if (!title) return pass();
return fetchRelay("/v2/search/episodes?anime=" + encodeURIComponent(title), function (d) {
const a = (d.animes || [])[0];
const ep = a && (a.episodes || [])[0];
if (!a ||!ep) {
return reply({ errorCode: 0, success: true, errorMessage: "", isMatched: false, matches: []});
}
reply({
errorCode: 0, success: true, errorMessage: "", isMatched: true,
matches: [{
episodeId: ep.episodeId, animeId: a.animeId, animeTitle: a.animeTitle,
episodeTitle: ep.episodeTitle, type: a.type, typeDescription: a.typeDescription, shift: 0
}]
});
});
}

return pass();
})();
