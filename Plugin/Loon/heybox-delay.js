// 小黑盒签到随机延时包装: 每天 08:20 触发, 随机等 1-180 秒后加载上游签到脚本。
(function () {
  var delay = (1 + Math.floor(Math.random() * 180)) * 1000;
  console.log("[heybox-delay] delay " + delay / 1000 + "s");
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
