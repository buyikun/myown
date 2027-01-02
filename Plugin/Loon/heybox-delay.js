// 小黑盒签到随机延时包装: 每天 08:20 起每 4 分钟一个时段(共 8 个, 至 08:48),
// 按日期伪随机只执行其中一个时段, 时段内再随机等 0-180 秒, 然后加载上游签到脚本。
// 避免长 setTimeout 在 iOS 后台被杀导致漏签。
(function () {
  var arg = typeof $argument === "string" ? $argument : "";
  var m = arg.match(/slot=(\d+)/);
  var slot = m ? parseInt(m[1], 10) : 0;
  var now = new Date();
  var key = now.getFullYear() + "-" + (now.getMonth() + 1) + "-" + now.getDate();
  var h = 0;
  for (var i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  h ^= h << 13; h ^= h >>> 17; h ^= h << 5; h >>>= 0;
  var chosen = h % 8;
  if (slot !== chosen) { $done(); return; }
  var delay = Math.floor(Math.random() * 180) * 1000;
  console.log("[heybox-delay] slot " + slot + ", delay " + delay / 1000 + "s");
  setTimeout(function () {
    $httpClient.get("https://raw.githubusercontent.com/MaYIHEI/paperclip/refs/heads/main/app/heybox/heybox.js", function (err, resp, data) {
      if (err || !data) {
        $notification.post("小黑盒签到", "加载签到脚本失败", String(err || "empty"));
        $done();
        return;
      }
      try { $argument = "merge=false"; } catch (e) {}
      eval(data);
    });
  }, delay);
})();
