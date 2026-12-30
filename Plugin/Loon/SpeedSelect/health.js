// 节点下载速度选优（手动触发）
// 参数 $argument: {"groups":"香港 | Hong Kong,美国 | America","top":5,"bytes":3000000,"dry":false}
var CFG = { mode: "health", groups: "香港 | Hong Kong,美国 | America", top: 5, bytes: 3000000, dry: false };
try { if (typeof $argument !== "undefined" && $argument) { var a = typeof $argument === "string" ? JSON.parse($argument) : $argument; for (var k in a) CFG[k] = a[k]; if (CFG.mb) CFG.bytes = CFG.mb * 1000000; } } catch (e) {}
var LAT_URL = "https://www.gstatic.com/generate_204";
var DL_URL = "https://speed.cloudflare.com/__down?bytes=" + CFG.bytes;

function req(url, node, timeout) {
  return new Promise(function (resolve) {
    var t0 = Date.now();
    $httpClient.get({ url: url, node: node, timeout: timeout, headers: { "User-Agent": "Mozilla/5.0" } }, function (err, resp, data) {
      resolve({ err: err ? String(err) : null, status: resp && resp.status, ms: Date.now() - t0, len: data ? String(data).length : 0 });
    });
  });
}
function subPolicies(group) {
  return new Promise(function (resolve) {
    try { $config.getSubPolicys(group, function (a) { try { resolve(typeof a === "string" ? JSON.parse(a) : a); } catch (e) { resolve([]); } }); }
    catch (e) { resolve([]); }
  });
}
async function runGroup(group) {
  var subs = await subPolicies(group);
  var nodes = subs.filter(function (s) { return s.type === "node"; }).map(function (s) { return s.name; });
  console.log("[选优] " + group + " 共 " + nodes.length + " 个节点，延迟预筛中");
  var lat = [];
  for (var i = 0; i < nodes.length; i += 4) {
    var batch = nodes.slice(i, i + 4);
    var rs = await Promise.all(batch.map(function (n) { return req(LAT_URL, n, 5000); }));
    rs.forEach(function (r, k) {
      if (!r.err && r.status) lat.push({ name: batch[k], ms: r.ms });
      else console.log("[选优] 延迟失败 " + batch[k] + " " + (r.err || r.status));
    });
  }
  lat.sort(function (a, b) { return a.ms - b.ms; });
  var cand = lat.slice(0, CFG.top);
  console.log("[选优] " + group + " 延迟前" + cand.length + ": " + cand.map(function (c) { return c.name + " " + c.ms + "ms"; }).join(" / "));
  var cur = null;
  try { cur = $config.getPolicy(group); } catch (e) {}
  if (cur && !cand.some(function (c) { return c.name === cur; })) cand.push({ name: cur, ms: -1 });
  var results = [];
  for (var j = 0; j < cand.length; j++) {
    var d = await req(DL_URL, cand[j].name, 25000);
    var mbps = (!d.err && d.status === 200 && d.ms > 0) ? (CFG.bytes / 1048576) / (d.ms / 1000) : 0;
    results.push({ name: cand[j].name, lat: cand[j].ms, mbps: mbps, ms: d.ms, err: d.err || (d.status !== 200 ? "HTTP" + d.status : null) });
    console.log("[选优] 下载 " + cand[j].name + " " + (mbps ? mbps.toFixed(2) + " MB/s" : "失败 " + results[j].err));
  }
  results.sort(function (a, b) { return b.mbps - a.mbps; });
  var best = results[0];
  if (!best || !best.mbps) { console.log("[选优] " + group + " 全部测速失败，不切换"); return group + ": 全部失败"; }
  var curRes = results.filter(function (r) { return r.name === cur; })[0];
  var target = best.name, note = "切换";
  if (curRes && curRes.mbps && best.name !== cur && best.mbps < curRes.mbps * 1.3) { target = cur; note = "保持（差距<30%）"; }
  if (target === cur) note = "保持";
  var ok = true;
  if (!CFG.dry && target !== cur) { try { ok = $config.setSelectPolicy(group, target); } catch (e) { ok = false; } }
  console.log("[选优] " + group + " 当前=" + cur + " 最快=" + best.name + " " + best.mbps.toFixed(2) + "MB/s -> " + note + " " + target + (CFG.dry ? " (dry)" : ok ? "" : " 切换失败"));
  return group + ": " + target + " " + (target === best.name ? best.mbps : curRes.mbps).toFixed(2) + "MB/s";
}
(async function () {
  var groups = String(CFG.groups).split(",").map(function (s) { return s.trim(); }).filter(Boolean);
  var lines = [];
  for (var i = 0; i < groups.length; i++) {
    if (CFG.mode === "health") {
      var cur = null; try { cur = $config.getPolicy(groups[i]); } catch (e) {}
      if (cur) {
        var h1 = await req(LAT_URL, cur, 5000);
        if (!h1.err && h1.status) { console.log("[选优] 健康检查 " + groups[i] + " " + cur + " 正常 " + h1.ms + "ms"); continue; }
        var h2 = await req(LAT_URL, cur, 5000);
        if (!h2.err && h2.status) { console.log("[选优] 健康检查 " + groups[i] + " " + cur + " 复检正常"); continue; }
        console.log("[选优] 健康检查 " + groups[i] + " " + cur + " 已失效，触发选优");
      }
    }
    lines.push(await runGroup(groups[i]));
  }
  if (!lines.length) { $done({}); return; }
  try { $notification.post("节点选优完成", lines.join("\n"), ""); } catch (e) {}
  $done({});
})();
