/*
* 构建 1204-16（2026-12-04）
* 弹幕本地优先 · B 站 + 腾讯视频 + 优酷源本地移植 + danmu_api v1.22.1 自动匹配核心逻辑移植
* 返回形态逐字段与原项目 danmu_api 对齐；本地标题格式：标题(年份)【类型】from 本地·来源。
* 搜索合并本地与所填弹幕服务的结果（本地在前，可在插件参数里关闭）；未命中放行回原服务。
* 每源 直连/代理/关闭 三段选择 + 全局代理策略名；优酷弹幕经 postForm 表单 POST（mtop 协议）。
*/

/**
 * Loon 弹幕插件 - Bilibili (B站) PGC 弹幕源模块
 * 移植自 danmu_api (sources/bilibili.js + utils/codec-util.js)
 * 纯原生 JS (ES2019)，零依赖，无 import/require
 */

function createBilibiliSource(net, options) {
  if (!net || typeof net.fetchJson !== 'function' || typeof net.fetchBase64 !== 'function') {
    throw new Error('createBilibiliSource(net, options): net.fetchJson and net.fetchBase64 are required');
  }

  var opts = options || {};
  var limit = (typeof opts.limit === 'number' && opts.limit > 0) ? Math.floor(opts.limit) : 8000;
  var cookie = typeof opts.cookie === 'string' ? opts.cookie : '';

  var WBI_MIXIN_KEY_TABLE = [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
    33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
    61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
    36, 20, 34, 44, 52
  ];
  var WBI_FALLBACK_KEY = 'dba4a5925b345b4598b7452c75070bca';
  var WBI_CACHE_TTL = 3600;
  var wbiCache = { key: null, timestamp: 0 };

  var DEFAULT_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    'Referer': 'https://www.bilibili.com/'
  };

  function buildHeaders(extra) {
    var h = {};
    var k;
    for (k in DEFAULT_HEADERS) {
      if (Object.prototype.hasOwnProperty.call(DEFAULT_HEADERS, k)) {
        h[k] = DEFAULT_HEADERS[k];
      }
    }
    if (cookie) {
      h['Cookie'] = cookie;
    }
    if (extra) {
      for (k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) {
          h[k] = extra[k];
        }
      }
    }
    return h;
  }

  // ===================== 编解码工具 (ES2019 兼容) =====================

  function md5(message) {
    function toUtf8(str) {
      var utf8 = '';
      for (var i = 0; i < str.length; i++) {
        var charCode = str.charCodeAt(i);
        if (charCode < 0x80) {
          utf8 += String.fromCharCode(charCode);
        } else if (charCode < 0x800) {
          utf8 += String.fromCharCode(0xc0 | (charCode >> 6));
          utf8 += String.fromCharCode(0x80 | (charCode & 0x3f));
        } else if (charCode < 0xd800 || charCode >= 0xe000) {
          utf8 += String.fromCharCode(0xe0 | (charCode >> 12));
          utf8 += String.fromCharCode(0x80 | ((charCode >> 6) & 0x3f));
          utf8 += String.fromCharCode(0x80 | (charCode & 0x3f));
        } else {
          var codePoint = 0x10000 + (((charCode & 0x3ff) << 10) | (str.charCodeAt(++i) & 0x3ff));
          utf8 += String.fromCharCode(0xf0 | (codePoint >> 18));
          utf8 += String.fromCharCode(0x80 | ((codePoint >> 12) & 0x3f));
          utf8 += String.fromCharCode(0x80 | ((codePoint >> 6) & 0x3f));
          utf8 += String.fromCharCode(0x80 | (codePoint & 0x3f));
        }
      }
      return utf8;
    }

    var msgStr = toUtf8(String(message));

    function rotateLeft(lValue, iShiftBits) {
      return (lValue << iShiftBits) | (lValue >>> (32 - iShiftBits));
    }

    function addUnsigned(lX, lY) {
      var lX4 = lX & 0x40000000;
      var lY4 = lY & 0x40000000;
      var lX8 = lX & 0x80000000;
      var lY8 = lY & 0x80000000;
      var lResult = (lX & 0x3FFFFFFF) + (lY & 0x3FFFFFFF);
      if (lX4 & lY4) return lResult ^ 0x80000000 ^ lX8 ^ lY8;
      if (lX4 | lY4) {
        if (lResult & 0x40000000) return lResult ^ 0xC0000000 ^ lX8 ^ lY8;
        return lResult ^ 0x40000000 ^ lX8 ^ lY8;
      }
      return lResult ^ lX8 ^ lY8;
    }

    function F(x, y, z) { return (x & y) | (~x & z); }
    function G(x, y, z) { return (x & z) | (y & ~z); }
    function H(x, y, z) { return x ^ y ^ z; }
    function I(x, y, z) { return y ^ (x | ~z); }

    function FF(a, b, c, d, x, s, ac) {
      a = addUnsigned(a, addUnsigned(addUnsigned(F(b, c, d), x), ac));
      return addUnsigned(rotateLeft(a, s), b);
    }
    function GG(a, b, c, d, x, s, ac) {
      a = addUnsigned(a, addUnsigned(addUnsigned(G(b, c, d), x), ac));
      return addUnsigned(rotateLeft(a, s), b);
    }
    function HH(a, b, c, d, x, s, ac) {
      a = addUnsigned(a, addUnsigned(addUnsigned(H(b, c, d), x), ac));
      return addUnsigned(rotateLeft(a, s), b);
    }
    function II(a, b, c, d, x, s, ac) {
      a = addUnsigned(a, addUnsigned(addUnsigned(I(b, c, d), x), ac));
      return addUnsigned(rotateLeft(a, s), b);
    }

    function convertToWordArray(str) {
      var lMessageLength = str.length;
      var lNumberOfWords = (((lMessageLength + 8) >>> 6) + 1) * 16;
      var lWordArray = new Array(lNumberOfWords);
      var i;
      for (i = 0; i < lNumberOfWords; i++) lWordArray[i] = 0;
      for (i = 0; i < lMessageLength; i++) {
        lWordArray[i >> 2] |= str.charCodeAt(i) << ((i % 4) * 8);
      }
      lWordArray[lMessageLength >> 2] |= 0x80 << ((lMessageLength % 4) * 8);
      lWordArray[lNumberOfWords - 2] = lMessageLength * 8;
      return lWordArray;
    }

    function wordToHex(lValue) {
      var wordToHexValue = '';
      for (var lCount = 0; lCount <= 3; lCount++) {
        var lByte = (lValue >>> (lCount * 8)) & 255;
        var wordToHexValueTemp = '0' + lByte.toString(16);
        wordToHexValue += wordToHexValueTemp.substr(wordToHexValueTemp.length - 2, 2);
      }
      return wordToHexValue;
    }

    var x = convertToWordArray(msgStr);
    var a = 0x67452301;
    var b = 0xEFCDAB89;
    var c = 0x98BADCFE;
    var d = 0x10325476;

    for (var k = 0; k < x.length; k += 16) {
      var AA = a, BB = b, CC = c, DD = d;

      a = FF(a, b, c, d, x[k + 0], 7, 0xD76AA478);
      d = FF(d, a, b, c, x[k + 1], 12, 0xE8C7B756);
      c = FF(c, d, a, b, x[k + 2], 17, 0x242070DB);
      b = FF(b, c, d, a, x[k + 3], 22, 0xC1BDCEEE);
      a = FF(a, b, c, d, x[k + 4], 7, 0xF57C0FAF);
      d = FF(d, a, b, c, x[k + 5], 12, 0x4787C62A);
      c = FF(c, d, a, b, x[k + 6], 17, 0xA8304613);
      b = FF(b, c, d, a, x[k + 7], 22, 0xFD469501);
      a = FF(a, b, c, d, x[k + 8], 7, 0x698098D8);
      d = FF(d, a, b, c, x[k + 9], 12, 0x8B44F7AF);
      c = FF(c, d, a, b, x[k + 10], 17, 0xFFFF5BB1);
      b = FF(b, c, d, a, x[k + 11], 22, 0x895CD7BE);
      a = FF(a, b, c, d, x[k + 12], 7, 0x6B901122);
      d = FF(d, a, b, c, x[k + 13], 12, 0xFD987193);
      c = FF(c, d, a, b, x[k + 14], 17, 0xA679438E);
      b = FF(b, c, d, a, x[k + 15], 22, 0x49B40821);

      a = GG(a, b, c, d, x[k + 1], 5, 0xF61E2562);
      d = GG(d, a, b, c, x[k + 6], 9, 0xC040B340);
      c = GG(c, d, a, b, x[k + 11], 14, 0x265E5A51);
      b = GG(b, c, d, a, x[k + 0], 20, 0xE9B6C7AA);
      a = GG(a, b, c, d, x[k + 5], 5, 0xD62F105D);
      d = GG(d, a, b, c, x[k + 10], 9, 0x02441453);
      c = GG(c, d, a, b, x[k + 15], 14, 0xD8A1E681);
      b = GG(b, c, d, a, x[k + 4], 20, 0xE7D3FBC8);
      a = GG(a, b, c, d, x[k + 9], 5, 0x21E1CDE6);
      d = GG(d, a, b, c, x[k + 14], 9, 0xC33707D6);
      c = GG(c, d, a, b, x[k + 3], 14, 0xF4D50D87);
      b = GG(b, c, d, a, x[k + 8], 20, 0x455A14ED);
      a = GG(a, b, c, d, x[k + 13], 5, 0xA9E3E905);
      d = GG(d, a, b, c, x[k + 2], 9, 0xFCEFA3F8);
      c = GG(c, d, a, b, x[k + 7], 14, 0x676F02D9);
      b = GG(b, c, d, a, x[k + 12], 20, 0x8D2A4C8A);

      a = HH(a, b, c, d, x[k + 5], 4, 0xFFFA3942);
      d = HH(d, a, b, c, x[k + 8], 11, 0x8771F681);
      c = HH(c, d, a, b, x[k + 11], 16, 0x6D9D6122);
      b = HH(b, c, d, a, x[k + 14], 23, 0xFDE5380C);
      a = HH(a, b, c, d, x[k + 1], 4, 0xA4BEEA44);
      d = HH(d, a, b, c, x[k + 4], 11, 0x4BDECFA9);
      c = HH(c, d, a, b, x[k + 7], 16, 0xF6BB4B60);
      b = HH(b, c, d, a, x[k + 10], 23, 0xBEBFBC70);
      a = HH(a, b, c, d, x[k + 13], 4, 0x289B7EC6);
      d = HH(d, a, b, c, x[k + 0], 11, 0xEAA127FA);
      c = HH(c, d, a, b, x[k + 3], 16, 0xD4EF3085);
      b = HH(b, c, d, a, x[k + 6], 23, 0x04881D05);
      a = HH(a, b, c, d, x[k + 9], 4, 0xD9D4D039);
      d = HH(d, a, b, c, x[k + 12], 11, 0xE6DB99E5);
      c = HH(c, d, a, b, x[k + 15], 16, 0x1FA27CF8);
      b = HH(b, c, d, a, x[k + 2], 23, 0xC4AC5665);

      a = II(a, b, c, d, x[k + 0], 6, 0xF4292244);
      d = II(d, a, b, c, x[k + 7], 10, 0x432AFF97);
      c = II(c, d, a, b, x[k + 14], 15, 0xAB9423A7);
      b = II(b, c, d, a, x[k + 5], 21, 0xFC93A039);
      a = II(a, b, c, d, x[k + 12], 6, 0x655B59C3);
      d = II(d, a, b, c, x[k + 3], 10, 0x8F0CCC92);
      c = II(c, d, a, b, x[k + 10], 15, 0xFFEFF47D);
      b = II(b, c, d, a, x[k + 1], 21, 0x85845DD1);
      a = II(a, b, c, d, x[k + 8], 6, 0x6FA87E4F);
      d = II(d, a, b, c, x[k + 15], 10, 0xFE2CE6E0);
      c = II(c, d, a, b, x[k + 6], 15, 0xA3014314);
      b = II(b, c, d, a, x[k + 13], 21, 0x4E0811A1);
      a = II(a, b, c, d, x[k + 4], 6, 0xF7537E82);
      d = II(d, a, b, c, x[k + 11], 10, 0xBD3AF235);
      c = II(c, d, a, b, x[k + 2], 15, 0x2AD7D2BB);
      b = II(b, c, d, a, x[k + 9], 21, 0xEB86D391);

      a = addUnsigned(a, AA);
      b = addUnsigned(b, BB);
      c = addUnsigned(c, CC);
      d = addUnsigned(d, DD);
    }

    return (wordToHex(a) + wordToHex(b) + wordToHex(c) + wordToHex(d)).toLowerCase();
  }

  function base64ToBytes(b64) {
    if (!b64) return new Uint8Array(0);
    var clean = String(b64).replace(/[\r\n\s]/g, '');
    var binaryString;
    if (typeof atob === 'function') {
      binaryString = atob(clean);
    } else {
      var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=';
      var str = '';
      var buffer = 0;
      var bits = 0;
      for (var i = 0; i < clean.length; i++) {
        var ch = clean.charAt(i);
        if (ch === '=') break;
        var val = chars.indexOf(ch);
        if (val < 0) continue;
        buffer = (buffer << 6) | val;
        bits += 6;
        if (bits >= 8) {
          bits -= 8;
          str += String.fromCharCode((buffer >> bits) & 0xFF);
        }
      }
      binaryString = str;
    }
    var len = binaryString.length;
    var bytes = new Uint8Array(len);
    for (var j = 0; j < len; j++) {
      bytes[j] = binaryString.charCodeAt(j);
    }
    return bytes;
  }

  function utf8BytesToString(bytes) {
    var str = '';
    var i = 0;
    while (i < bytes.length) {
      var b1 = bytes[i++];
      if (b1 < 0x80) {
        str += String.fromCharCode(b1);
      } else if (b1 >= 0xc0 && b1 < 0xe0) {
        var b2 = bytes[i++];
        str += String.fromCharCode(((b1 & 0x1f) << 6) | (b2 & 0x3f));
      } else if (b1 >= 0xe0 && b1 < 0xf0) {
        var c2 = bytes[i++];
        var c3 = bytes[i++];
        str += String.fromCharCode(((b1 & 0x0f) << 12) | ((c2 & 0x3f) << 6) | (c3 & 0x3f));
      } else if (b1 >= 0xf0) {
        var d2 = bytes[i++];
        var d3 = bytes[i++];
        var d4 = bytes[i++];
        var codepoint = ((b1 & 0x07) << 18) |
                          ((d2 & 0x3f) << 12) |
                          ((d3 & 0x3f) << 6) |
                          (d4 & 0x3f);
        var cp = codepoint - 0x10000;
        str += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
      }
    }
    return str;
  }

  // 纯 ES2019 varint 读取（不依赖 BigInt，使用高低位算术支持 >32 位整数）
  function readVarint(bytes, offset) {
    var lo = 0;
    var hi = 0;
    var pos = offset;
    var shift = 0;
    while (pos < bytes.length) {
      var b = bytes[pos++];
      var lowBits = b & 0x7f;
      if (shift < 28) {
        lo |= lowBits << shift;
      } else if (shift === 28) {
        lo |= (lowBits & 0x0f) << 28;
        hi |= lowBits >>> 4;
      } else {
        hi |= lowBits << (shift - 32);
      }
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    var val = (hi >>> 0) * 4294967296 + (lo >>> 0);
    return [val, pos];
  }

  function readLengthDelimited(bytes, offset) {
    var res = readVarint(bytes, offset);
    var length = res[0];
    var start = res[1];
    var end = start + length;
    return [bytes.slice(start, end), end];
  }

  function skipField(bytes, offset, wireType) {
    if (wireType === 0) return readVarint(bytes, offset)[1];
    if (wireType === 1) return offset + 8;
    if (wireType === 2) return readLengthDelimited(bytes, offset)[1];
    if (wireType === 5) return offset + 4;
    return -1;
  }

  function parseDanmakuBase64(base64) {
    var bytes = base64ToBytes(base64);
    var elems = [];
    var offset = 0;

    while (offset < bytes.length) {
      var keyRes = readVarint(bytes, offset);
      var key = keyRes[0];
      offset = keyRes[1];
      var fieldNumber = key >>> 3;
      var wireType = key & 0x07;

      if (fieldNumber !== 1 || wireType !== 2) {
        var skipped = skipField(bytes, offset, wireType);
        if (skipped <= offset) break;
        offset = skipped;
        continue;
      }

      var msgRes = readLengthDelimited(bytes, offset);
      var msgBytes = msgRes[0];
      offset = msgRes[1];

      var innerOffset = 0;
      var elem = {};

      while (innerOffset < msgBytes.length) {
        var tagRes = readVarint(msgBytes, innerOffset);
        var tag = tagRes[0];
        innerOffset = tagRes[1];
        var fNum = tag >>> 3;
        var wType = tag & 0x07;

        if (wType === 0) {
          var vRes = readVarint(msgBytes, innerOffset);
          var val = vRes[0];
          innerOffset = vRes[1];
          if (fNum === 1) elem.id = val;
          else if (fNum === 2) elem.progress = val;
          else if (fNum === 3) elem.mode = val;
          else if (fNum === 4) elem.fontsize = val;
          else if (fNum === 5) elem.color = val;
          else if (fNum === 8) elem.ctime = val;
          else if (fNum === 9) elem.weight = val;
          else if (fNum === 11) elem.pool = val;
          else if (fNum === 13) elem.attr = val;
          else if (fNum === 15) elem.like_num = val;
          else if (fNum === 17) elem.dm_type_v2 = val;
        } else if (wType === 2) {
          var bRes = readLengthDelimited(msgBytes, innerOffset);
          var valBytes = bRes[0];
          innerOffset = bRes[1];
          if (fNum === 6) elem.midHash = utf8BytesToString(valBytes);
          else if (fNum === 7) elem.content = utf8BytesToString(valBytes);
          else if (fNum === 10) elem.action = utf8BytesToString(valBytes);
          else if (fNum === 12) elem.idStr = utf8BytesToString(valBytes);
          else if (fNum === 14) elem.animation = utf8BytesToString(valBytes);
          else if (fNum === 16) elem.color_v2 = utf8BytesToString(valBytes);
        } else {
          var innerSkipped = skipField(msgBytes, innerOffset, wType);
          if (innerSkipped <= innerOffset) break;
          innerOffset = innerSkipped;
        }
      }

      elems.push(elem);
    }

    return elems;
  }

  // 解析 dm/web/view 的 protobuf 响应，提取分段总数 dm_sge.total（field 4 -> sub-field 2）
  function parseDmViewSegmentTotal(base64) {
    var bytes = base64ToBytes(base64);
    var offset = 0;
    while (offset < bytes.length) {
      var keyRes = readVarint(bytes, offset);
      var key = keyRes[0];
      offset = keyRes[1];
      var fieldNumber = key >>> 3;
      var wireType = key & 0x07;

      if (fieldNumber === 4 && wireType === 2) {
        var subRes = readLengthDelimited(bytes, offset);
        var subBytes = subRes[0];
        offset = subRes[1];
        var subOffset = 0;
        while (subOffset < subBytes.length) {
          var sTagRes = readVarint(subBytes, subOffset);
          var sTag = sTagRes[0];
          subOffset = sTagRes[1];
          var sNum = sTag >>> 3;
          var sType = sTag & 0x07;
          if (sType === 0) {
            var svRes = readVarint(subBytes, subOffset);
            subOffset = svRes[1];
            if (sNum === 2) return svRes[0];
          } else {
            var sSkip = skipField(subBytes, subOffset, sType);
            if (sSkip <= subOffset) break;
            subOffset = sSkip;
          }
        }
      } else {
        var skipped = skipField(bytes, offset, wireType);
        if (skipped <= offset) break;
        offset = skipped;
      }
    }
    return 0;
  }

  function decodeHtmlEntities(str) {
    if (!str) return str;
    var namedEntities = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&apos;': "'" };
    function fromCp(codePoint) {
      if (codePoint <= 0xFFFF) return String.fromCharCode(codePoint);
      codePoint -= 0x10000;
      return String.fromCharCode((codePoint >> 10) + 0xD800, (codePoint & 0x3FF) + 0xDC00);
    }
    return str
      .replace(/&[a-zA-Z]+;/g, function (match) {
        return namedEntities[match] || match;
      })
      .replace(/&#(\d+);/g, function (_, num) {
        return fromCp(parseInt(num, 10));
      })
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, hex) {
        return fromCp(parseInt(hex, 16));
      });
  }

  // ===================== WBI 签名 =====================

  function getWbiMixinKey() {
    var now = Math.floor(Date.now() / 1000);
    if (wbiCache.key && (now - wbiCache.timestamp < WBI_CACHE_TTL)) {
      return Promise.resolve(wbiCache.key);
    }

    return net.fetchJson('https://api.bilibili.com/x/web-interface/nav', buildHeaders())
      .then(function (data) {
        var wbiImg = data && data.data && data.data.wbi_img;
        if (!wbiImg || !wbiImg.img_url || !wbiImg.sub_url) {
          return WBI_FALLBACK_KEY;
        }
        var imgPart = wbiImg.img_url.split('/').pop() || '';
        var subPart = wbiImg.sub_url.split('/').pop() || '';
        var imgKey = imgPart.split('.')[0] || '';
        var subKey = subPart.split('.')[0] || '';
        var combined = imgKey + subKey;
        if (!combined) return WBI_FALLBACK_KEY;

        var chars = [];
        for (var i = 0; i < WBI_MIXIN_KEY_TABLE.length; i++) {
          chars.push(combined.charAt(WBI_MIXIN_KEY_TABLE[i]));
        }
        var mixinKey = chars.join('').substring(0, 32);
        wbiCache.key = mixinKey;
        wbiCache.timestamp = now;
        return mixinKey;
      })
      .catch(function () {
        return WBI_FALLBACK_KEY;
      });
  }

  function signWbiParams(params, mixinKey) {
    var signed = {};
    var k;
    for (k in params) {
      if (Object.prototype.hasOwnProperty.call(params, k)) {
        signed[k] = params[k];
      }
    }
    signed.wts = Math.floor(Date.now() / 1000);

    var keys = Object.keys(signed).sort();
    var parts = [];
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var val = signed[key] === undefined || signed[key] === null ? '' : signed[key];
      parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(val));
    }
    var query = parts.join('&');
    var wRid = md5(query + mixinKey);
    return query + '&w_rid=' + wRid;
  }

  // ===================== 搜索与分集 =====================

  function extractMediaType(seasonTypeName) {
    var typeName = (seasonTypeName || '').toLowerCase();
    if (typeName.indexOf('电影') !== -1 || typeName.indexOf('movie') !== -1) return '电影';
    if (typeName.indexOf('番剧') !== -1 || typeName.indexOf('国创') !== -1 ||
        typeName.indexOf('动漫') !== -1 || typeName.indexOf('anime') !== -1) return '动漫';
    if (typeName.indexOf('纪录片') !== -1 || typeName.indexOf('documentary') !== -1) return '纪录片';
    if (typeName.indexOf('综艺') !== -1 || typeName.indexOf('variety') !== -1) return '综艺';
    return '电视剧';
  }

  function formatEpisodeTitle(ep, index) {
    if (ep.show_title) return String(ep.show_title).trim();
    var epIndex = ep.title ? String(ep.title) : String(index + 1);
    var longTitle = ep.long_title ? String(ep.long_title) : '';
    var display = /^\d+(\.\d+)?$/.test(epIndex) ? ('第' + epIndex + '话') : epIndex;
    if (longTitle && longTitle !== epIndex) {
      display += ' ' + longTitle;
    }
    return display.trim();
  }

  function encodeEpisodeId(seasonId, ep) {
    // 格式: ss{seasonId}|ep{epId}|cid{cid}|aid{aid}|dur{durationSec}
    var epId = ep.id || 0;
    var cid = ep.cid || 0;
    var aid = ep.aid || 0;
    var durSec = ep.duration ? Math.ceil(ep.duration / 1000) : 0;
    return 'ss' + seasonId + '|ep' + epId + '|cid' + cid + '|aid' + aid + '|dur' + durSec;
  }

  function decodeEpisodeId(episodeId) {
    var str = String(episodeId || '');
    var res = { seasonId: '', epId: '', cid: '', aid: '', duration: 0 };
    var parts = str.split('|');
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p.indexOf('ss') === 0) res.seasonId = p.slice(2);
      else if (p.indexOf('ep') === 0) res.epId = p.slice(2);
      else if (p.indexOf('cid') === 0) res.cid = p.slice(3);
      else if (p.indexOf('aid') === 0) res.aid = p.slice(3);
      else if (p.indexOf('dur') === 0) res.duration = parseFloat(p.slice(3)) || 0;
    }
    return res;
  }

  function getPgcEpisodes(seasonId) {
    var url = 'https://api.bilibili.com/pgc/view/web/season?season_id=' + encodeURIComponent(seasonId);
    return net.fetchJson(url, buildHeaders())
      .then(function (data) {
        if (!data || data.code !== 0 || !data.result) return [];
        var rawEps = (data.result.main_section && data.result.main_section.episodes) || data.result.episodes || [];
        var episodes = [];
        for (var i = 0; i < rawEps.length; i++) {
          var ep = rawEps[i];
          if (!ep || !ep.cid) continue;
          episodes.push({
            episodeId: encodeEpisodeId(seasonId, ep),
            episodeTitle: formatEpisodeTitle(ep, i)
          });
        }
        return episodes;
      })
      .catch(function () {
        return [];
      });
  }

  function searchByType(keyword, searchType, mixinKey) {
    var qs = signWbiParams({ keyword: keyword, search_type: searchType }, mixinKey);
    var url = 'https://api.bilibili.com/x/web-interface/wbi/search/type?' + qs;
    return net.fetchJson(url, buildHeaders())
      .then(function (data) {
        if (!data || data.code !== 0 || !data.data || !Array.isArray(data.data.result)) {
          return [];
        }
        return data.data.result;
      })
      .catch(function () {
        return [];
      });
  }

  function search(keyword) {
    if (!keyword || !String(keyword).trim()) {
      return Promise.resolve([]);
    }
    var kw = String(keyword).trim();

    return getWbiMixinKey().then(function (mixinKey) {
      return Promise.all([
        searchByType(kw, 'media_bangumi', mixinKey),
        searchByType(kw, 'media_ft', mixinKey)
      ]);
    }).then(function (pair) {
      var rawList = pair[0].concat(pair[1]);
      var seenSeason = {};
      var items = [];

      for (var i = 0; i < rawList.length; i++) {
        var item = rawList[i];
        if (!item || !item.season_id) continue;
        var sid = String(item.season_id);
        if (seenSeason[sid]) continue;
        seenSeason[sid] = true;

        var title = decodeHtmlEntities(String(item.title || '').replace(/<[^>]+>/g, ''))
          .replace(/:/g, '：')
          .trim();

        var yr = null;
        if (item.pubdate) {
          if (typeof item.pubdate === 'number') yr = new Date(item.pubdate * 1000).getFullYear();
          else if (typeof item.pubdate === 'string' && item.pubdate.length >= 4) yr = parseInt(item.pubdate.substring(0, 4), 10) || null;
        }
        if (!yr && item.pubtime) yr = new Date(item.pubtime * 1000).getFullYear();

        items.push({
          animeId: 'ss' + sid,
          seasonId: sid,
          animeTitle: title,
          imageUrl: item.cover || '',
          year: yr,
          type: extractMediaType(item.season_type_name)
        });
      }

      return Promise.all(items.map(function (entry) {
        return getPgcEpisodes(entry.seasonId).then(function (episodes) {
          return {
            animeId: entry.animeId,
            animeTitle: entry.animeTitle,
            imageUrl: entry.imageUrl || '',
            year: entry.year || null,
            type: entry.type,
            episodes: episodes
          };
        });
      }));
    }).then(function (animes) {
      return animes.filter(function (a) {
        return a.episodes && a.episodes.length > 0;
      });
    });
  }

  // ===================== 弹幕获取与抽样 =====================

  function resolveEpisodeMeta(episodeId) {
    var parsed = decodeEpisodeId(episodeId);
    if (parsed.cid) {
      return Promise.resolve(parsed);
    }
    var query = parsed.epId
      ? ('ep_id=' + encodeURIComponent(parsed.epId))
      : (parsed.seasonId ? ('season_id=' + encodeURIComponent(parsed.seasonId)) : '');
    if (!query) return Promise.resolve(null);

    return net.fetchJson('https://api.bilibili.com/pgc/view/web/season?' + query, buildHeaders())
      .then(function (data) {
        if (!data || data.code !== 0 || !data.result) return null;
        var eps = (data.result.main_section && data.result.main_section.episodes) || data.result.episodes || [];
        var target = null;
        if (parsed.epId) {
          for (var i = 0; i < eps.length; i++) {
            if (String(eps[i].id) === String(parsed.epId)) {
              target = eps[i];
              break;
            }
          }
        } else if (eps.length > 0) {
          target = eps[0];
        }
        if (!target || !target.cid) return null;
        return {
          seasonId: parsed.seasonId || String(data.result.season_id || ''),
          epId: String(target.id || ''),
          cid: String(target.cid),
          aid: String(target.aid || ''),
          duration: target.duration ? Math.ceil(target.duration / 1000) : 0
        };
      })
      .catch(function () {
        return null;
      });
  }

  function getSegmentTotal(meta) {
    var viewUrl = 'https://api.bilibili.com/x/v2/dm/web/view?type=1&oid=' + encodeURIComponent(meta.cid);
    if (meta.aid) viewUrl += '&pid=' + encodeURIComponent(meta.aid);

    return net.fetchBase64(viewUrl, buildHeaders())
      .then(function (b64) {
        var total = parseDmViewSegmentTotal(b64);
        if (total > 0) return total;
        return meta.duration > 0 ? Math.ceil(meta.duration / 360) : 36;
      })
      .catch(function () {
        return meta.duration > 0 ? Math.ceil(meta.duration / 360) : 36;
      });
  }

  function formatDanmakuElem(elem) {
    var timeSec = (typeof elem.progress === 'number' ? elem.progress / 1000 : 0).toFixed(2);
    var mode = elem.mode || 1;
    var color = elem.color !== undefined ? elem.color : 16777215;
    var midHash = elem.midHash || '';
    var fontsize = elem.fontsize || 25;
    var ctime = elem.ctime || 0;
    var pool = elem.pool || 0;
    var idStr = elem.idStr || (elem.id !== undefined ? String(elem.id) : '0');
    var p = [timeSec, mode, color, midHash, fontsize, ctime, pool, idStr].join(',');
    return {
      p: p,
      m: elem.content || ''
    };
  }

  function uniformSample(list, maxCount) {
    if (list.length <= maxCount) return list;
    var sampled = new Array(maxCount);
    var step = list.length / maxCount;
    for (var i = 0; i < maxCount; i++) {
      sampled[i] = list[Math.floor(i * step)];
    }
    return sampled;
  }

  function getComments(episodeId) {
    return resolveEpisodeMeta(episodeId).then(function (meta) {
      if (!meta || !meta.cid) return [];

      return getSegmentTotal(meta).then(function (totalSegments) {
        var segUrls = [];
        for (var i = 1; i <= totalSegments; i++) {
          var u = 'https://api.bilibili.com/x/v2/dm/web/seg.so?type=1&oid=' + encodeURIComponent(meta.cid);
          if (meta.aid) u += '&pid=' + encodeURIComponent(meta.aid);
          u += '&segment_index=' + i;
          segUrls.push(u);
        }

        var BATCH_SIZE = 6;
        var allComments = [];
        var idx = 0;

        function nextBatch() {
          if (idx >= segUrls.length) {
            return Promise.resolve(uniformSample(allComments, limit));
          }
          var batch = segUrls.slice(idx, idx + BATCH_SIZE);
          idx += BATCH_SIZE;

          return Promise.all(batch.map(function (segUrl) {
            return net.fetchBase64(segUrl, buildHeaders())
              .then(function (b64) {
                return { ok: true, elems: parseDanmakuBase64(b64) };
              })
              .catch(function () {
                return { ok: false, elems: [] };
              });
          })).then(function (results) {
            var stop = false;
            for (var j = 0; j < results.length; j++) {
              if (results[j].ok) {
                var elems = results[j].elems;
                for (var k = 0; k < elems.length; k++) {
                  if (elems[k] && elems[k].content) {
                    allComments.push(formatDanmakuElem(elems[k]));
                  }
                }
              } else {
                stop = true;
              }
            }
            if (stop) {
              return uniformSample(allComments, limit);
            }
            return nextBatch();
          });
        }

        return nextBatch();
      });
    });
  }

  return {
    search: search,
    getComments: getComments
  };
}
function createTencentSource(net, options) {
  var limit = options && Number(options.limit) > 0 ? Math.floor(Number(options.limit)) : 8000;
  var searchUrl = "https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch?vplatform=2";
  var episodesUrl = "https://pbaccess.video.qq.com/trpc.universal_backend_service.page_server_rpc.PageServer/GetPageData?video_appid=3000010&vversion_name=8.2.96&vversion_platform=2";
  var searchHeaders = { 'Content-Type':'application/json', 'Origin':'https://v.qq.com', 'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36', 'Accept':'application/json, text/plain, */*', 'Accept-Language':'zh-CN,zh;q=0.9,en;q=0.8', 'H38':'220496a1fb1498325e9be6d938', 'H42':'335a00a80ab9bbbef56793d8e7a97e87b9341dee34ebd83d61afc0cdb303214caaece3', 'Uk':'8e91af25d3af99d0f0640327e7307666', 'Cookie':'tvfe_boss_uuid=ee8f05103d59226f; pgv_pvid=3155633511; video_platform=2; ptag=v_qq_com; main_login=qq' };
  var episodeHeaders = { 'Content-Type':'application/json', 'Origin':'https://v.qq.com', 'User-Agent':'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1', 'Accept':'application/json', 'Accept-Language':'zh-CN,zh;q=0.9' };
  var danmuHeaders = { 'Content-Type':'application/json', 'User-Agent':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36' };
  function clean(value) { return String(value || '').replace(/<\/?em>/g, '').replace(/<[^>]+>/g, '').trim(); }
  function json(value) { return typeof value === 'string' ? JSON.parse(value) : value; }
  function payload(cid, context) { return { has_cache:1, page_params:{ req_from:'web_vsite', page_id:'vsite_episode_list', page_type:'detail_operation', id_type:'1', page_size:'', cid:cid, vid:'', lid:'', page_num:'', page_context:context, detail_page_type:'1' } }; }
  function episodeName(p) {
    var title = String(p.play_title || '').trim(), subtitle = String(p.video_subtitle || '').trim();
    if (!title) { var union = String(p.union_title || p.title || '').trim(), match = union.match(/^(.*?)_0*(\d+)$/); title = match && match[1] ? match[1] + ' 第' + Number(match[2]) + '集' : union; if (/^\d+$/.test(title)) title = '第' + Number(title) + '集'; }
    title = title.replace(/第0+(\d+)([集话回期])/g, '第$1$2');
    return subtitle && title.indexOf(subtitle) < 0 ? title + ' ' + subtitle : title;
  }
  function extract(data) {
    var out = [], modules = data && data.data && data.data.module_list_datas || [];
    for (var i=0;i<modules.length;i++) { var md=modules[i].module_datas || []; for (var j=0;j<md.length;j++) { var items=md[j].item_data_lists && md[j].item_data_lists.item_datas || []; for (var k=0;k<items.length;k++) { var p=items[k].item_params; if (p && p.vid && p.is_trailer !== '1') out.push({ episodeId:p.vid, episodeTitle:episodeName(p) || p.vid }); } } }
    return out;
  }
  async function getEpisodes(cid) {
    var headers=Object.assign({}, episodeHeaders, { Referer:'https://v.qq.com/x/cover/'+cid+'.html' });
    var data=json(await net.postJson(episodesUrl,payload(cid,'cid='+cid+'&detail_page_type=1&req_from=web_vsite&req_from_second_type=&req_type=0'),headers));
    if (!data || data.ret !== 0 || !data.data) throw new Error('Tencent GetPageData API response: '+JSON.stringify(data));
    var tabs=[], modules=data.data.module_list_datas || [];
    for (var i=0;i<modules.length && !tabs.length;i++) { var md=modules[i].module_datas || []; for (var j=0;j<md.length && !tabs.length;j++) { var raw=md[j].module_params && md[j].module_params.tabs; if(raw) { try { tabs=JSON.parse(raw); } catch(e) { tabs=[]; } } } }
    var eps=[];
    if (!tabs.length) eps=extract(data);
    else for (var t=0;t<tabs.length;t++) if(tabs[t].page_context) { var page=json(await net.postJson(episodesUrl,payload(cid,tabs[t].page_context),headers)); if(page && page.ret===0) eps=eps.concat(extract(page)); }
    var seen={}; return eps.filter(function(ep){if(seen[ep.episodeId]) return false; seen[ep.episodeId]=true; return true;});
  }
  function getRows(data, keyword) {
    var rows=[], area=data.data && data.data.areaBoxList || [];
    for(var i=0;i<area.length;i++) if(area[i].boxId==='MainNeed' && Array.isArray(area[i].itemList)){rows=area[i].itemList;break;}
    if(!rows.length && data.data && data.data.normalList && data.data.normalList.itemList) rows=data.data.normalList.itemList;
    var seen={}; for(var j=0;j<rows.length;j++) if(rows[j] && rows[j].doc && rows[j].doc.id) seen[rows[j].doc.id]=true;
    var q=String(keyword).replace(/\s/g,'').toLowerCase();
    for(var b=0;b<area.length;b++) { var box=area[b], titles=box.boxTitle && box.boxTitle.boxTitles || []; var related=titles.some(function(x){var v=clean(x).replace(/\s/g,'');return v.indexOf('相关影视')>=0 || /^与.*相关$/.test(v) || (q && v.toLowerCase()===q);}); if(!related) continue;
      var items=box.itemList || []; for(var k=0;k<items.length;k++){var item=items[k], title=clean(item.videoInfo && item.videoInfo.title).replace(/\s/g,'').toLowerCase(), id=item.doc && item.doc.id; if(id && !seen[id] && title.indexOf(q)>=0){rows.push(item);seen[id]=true;}}
    }
    return rows;
  }
  async function search(keyword) {
    var headers=Object.assign({},searchHeaders,{Referer:'https://v.qq.com/x/search/?q='+encodeURIComponent(keyword)+'&stag=&smartbox_ab='});
    var req={version:'25071701',clientType:1,filterValue:'',uuid:'0379274D-05A0-4EB6-A89C-878C9A460426',query:keyword,retry:0,pagenum:0,isPrefetch:true,pagesize:30,queryFrom:0,searchDatakey:'',transInfo:'',isneedQc:true,preQid:'',adClientInfo:'',extraInfo:{multi_terminal_pc:'1',themeType:'1',sugRelatedIds:'{}',appVersion:''}};
    var data=json(await net.postJson(searchUrl,req,headers)); if(!data || data.ret!==0) throw new Error('Tencent MbSearch API response: '+JSON.stringify(data));
    var rows=getRows(data,keyword), results=[], seen={}; var allowed=['电视剧','动漫','电影','纪录片','综艺','综艺节目'];
    var rejected=['花絮','彩蛋','幕后','独家','解说','特辑','探班','拍摄','制作','导演','记录','回顾','盘点','混剪','解析','抢先'];
    for(var i=0;i<rows.length;i++) { var item=rows[i] || {}, info=item.videoInfo || {}, cid=item.doc && item.doc.id, title=clean(info.title), type=info.typeName || '';
      if(!cid || !title || !info.year || allowed.indexOf(type)<0 || type.indexOf('短剧')>=0 || info.subTitle==='全网搜' || info.playFlag===2 || (type==='电影' && rejected.some(function(w){return title.indexOf(w)>=0;}))) continue;
      var sites=(info.playSites || []).concat(info.episodeSites || []); if(sites.length && !sites.some(function(s){return s.enName==='qq';})) continue; if(seen[cid]) continue; seen[cid]=true;
      var episodes=await getEpisodes(cid); if(!episodes.length) continue;
      var cover=info.coverDoc || {}, tags=(cover.richTags || []).map(function(x){return x && x.text || '';}).concat(cover.tags || []), mediaType=tags.some(function(x){return String(x).indexOf('3D')>=0;})?'3D'+type:(tags.some(function(x){return String(x).indexOf('2D')>=0;})?'2D'+type:type);
      results.push({animeId:'tx'+cid,animeTitle:title,year:Number(info.year)||null,imageUrl:info.imgUrl||'',type:mediaType,episodes:episodes.map(function(ep){return {episodeId:cid+'|'+ep.episodeId,episodeTitle:ep.episodeTitle};})});
    }
    return results;
  }
  async function getComments(episodeId) {
    var p=String(episodeId||'').split('|'); if(p.length!==2 || !p[0] || !p[1]) throw new Error('Invalid Tencent episodeId; expected cid|vid');
    var cid=p[0], vid=p[1];
    var infoHeaders={ 'Content-Type':'application/json', 'Origin':'https://v.qq.com', 'Referer':'https://v.qq.com/x/cover/'+vid+'.html', 'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' };
    var infoUrl='https://vv.video.qq.com/getinfo?vids='+encodeURIComponent(vid)+'&platform=101001&charge=0&otype=json&defn=shd&defaultfmt=auto&defnpayver=0&spsrt=1';
    try { await net.fetchText(infoUrl,infoHeaders); } catch(e) { /* duration is optional in the original source */ }
    var base=json(await net.fetchJson('https://dm.video.qq.com/barrage/base/'+encodeURIComponent(vid),danmuHeaders));
    var index=base && base.segment_index || {}, segments=Object.keys(index).map(function(key){var x=index[key];return {url:'https://dm.video.qq.com/barrage/segment/'+encodeURIComponent(vid)+'/'+x.segment_name};});
    var comments=[];
    for(var i=0;i<segments.length;i++){var data=json(await net.fetchJson(segments[i].url,danmuHeaders)), list=data && data.barrage_list || []; for(var j=0;j<list.length;j++){var item=list[j], style={}; if(item.content_style){try{style=JSON.parse(item.content_style);}catch(e){style={};}} var color=16777215; if(style.gradient_colors && style.gradient_colors.length) color=parseInt(String(style.gradient_colors[0]).replace('#',''),16); else if(style.color && style.color!=='ffffff') color=parseInt(String(style.color).replace('#',''),16); if(!Number.isFinite(color)) color=16777215; var mode=style.position===2?5:(style.position===3?4:1), time=(Number(item.time_offset)||0)/1000; comments.push({time:time,p:time+','+mode+','+color+',[qq]',m:String(item.content||'')});}}
    comments.sort(function(a,b){return a.time-b.time;});
    if(comments.length>limit){var sampled=[]; for(var n=0;n<limit;n++) sampled.push(comments[Math.floor(n*comments.length/limit)]); comments=sampled;}
    return comments.map(function(x){return {p:x.p,m:x.m};});
  }
  return {search:search,getComments:getComments};
}
if(typeof module!=='undefined' && module.exports) module.exports=createTencentSource;
const SEARCH_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36';
const DANMU_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.88 Safari/537.36';
const CLIENT_ID = '53e6cc67237fc59a';
const APP_KEY = '24679788';

function md5(string) {
  function rotateLeft(x, c) { return (x << c) | (x >>> (32 - c)); }
  function add(x, y) { return (x + y) | 0; }
  function utf8(s) {
    let out = '';
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c < 128) out += String.fromCharCode(c);
      else if (c < 2048) out += String.fromCharCode(192 | (c >> 6), 128 | (c & 63));
      else if (c >= 0xd800 && c <= 0xdbff) {
        const cp = 0x10000 + ((c & 1023) << 10) + (s.charCodeAt(++i) & 1023);
        out += String.fromCharCode(240 | (cp >> 18), 128 | ((cp >> 12) & 63), 128 | ((cp >> 6) & 63), 128 | (cp & 63));
      } else out += String.fromCharCode(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63));
    }
    return out;
  }
  const input = utf8(string), words = [];
  for (let i = 0; i < input.length; i++) words[i >> 2] = (words[i >> 2] || 0) | (input.charCodeAt(i) << ((i % 4) * 8));
  const bitLength = input.length * 8;
  words[bitLength >> 5] = (words[bitLength >> 5] || 0) | (0x80 << (bitLength % 32));
  words[(((bitLength + 64) >>> 9) << 4) + 14] = bitLength;
  let a0 = 0x67452301, b0 = -0x10325477, c0 = -0x67452302, d0 = 0x10325476;
  const shifts = [7,12,17,22,5,9,14,20,4,11,16,23,6,10,15,21];
  const constants = [];
  for (let i = 0; i < 64; i++) constants[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
  for (let offset = 0; offset < words.length; offset += 16) {
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f, g, shift;
      if (i < 16) { f = (b & c) | (~b & d); g = i; shift = shifts[i % 4]; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; shift = shifts[4 + i % 4]; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; shift = shifts[8 + i % 4]; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; shift = shifts[12 + i % 4]; }
      const next = d; d = c; c = b;
      b = add(b, rotateLeft(add(add(a, f), add(constants[i], words[offset + g] || 0)), shift)); a = next;
    }
    a0 = add(a0, a); b0 = add(b0, b); c0 = add(c0, c); d0 = add(d0, d);
  }
  return [a0,b0,c0,d0].map(n => { let s = ''; for (let i=0;i<4;i++) s += ('0' + ((n >>> (i*8)) & 255).toString(16)).slice(-2); return s; }).join('');
}
function parseJson(value) {
  return typeof value === 'string' ? JSON.parse(value) : value;
}
function headersOf(value) { return value && (value.headers || (value.data && value.data.headers)) || {}; }
function query(values) { return Object.keys(values).map(k => encodeURIComponent(k) + '=' + encodeURIComponent(String(values[k]))).join('&'); }
function base64(input) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'; let out = '', bits = 0, value = 0;
  for (let i=0;i<input.length;i++) { value = (value << 8) | input.charCodeAt(i); bits += 8; while(bits >= 6) { out += chars[(value >>> (bits-6)) & 63]; bits -= 6; } }
  if (bits) out += chars[(value << (6-bits)) & 63]; while(out.length % 4) out += '='; return out;
}
function sample(items, limit) {
  if (items.length <= limit) return items;
  if (limit <= 0) return [];
  if (limit === 1) return [items[0]];
  const out = []; for (let i=0;i<limit;i++) out.push(items[Math.floor(i*(items.length-1)/(limit-1))]); return out;
}

function createYoukuSource(net, options) {
  options = options || {};
  const limit = options.limit == null ? 8000 : Math.max(0, Number(options.limit) || 0);
  async function fetchEpisodes(showId) {
    const url = page => 'https://openapi.youku.com/v2/shows/videos.json?client_id=' + CLIENT_ID + '&package=com.huawei.hwvplayer.youku&ext=show&show_id=' + encodeURIComponent(showId) + '&page=' + page + '&count=100';
    const first = parseJson(await net.fetchJson(url(1), { 'User-Agent': SEARCH_UA }));
    if (!first || !Array.isArray(first.videos)) return [];
    const videos = first.videos.slice();
    const pages = Math.ceil((Number(first.total) || videos.length) / 100);
    for (let page=2;page<=pages;page++) {
      const next = parseJson(await net.fetchJson(url(page), { 'User-Agent': SEARCH_UA }));
      if (next && Array.isArray(next.videos)) videos.push.apply(videos, next.videos);
    }
    return videos;
  }
  async function search(keyword) {
    const url = 'https://search.youku.com/api/search?keyword=' + encodeURIComponent(keyword) + '&userAgent=' + encodeURIComponent(SEARCH_UA) + '&site=1&categories=0&ftype=0&ob=0&pg=1';
    const data = parseJson(await net.fetchJson(url, { 'User-Agent': SEARCH_UA, Accept: 'application/json', Referer: 'https://www.youku.com/' }));
    if (!data || !Array.isArray(data.pageComponentList)) return [];
    const results = [];
    for (const component of data.pageComponentList) {
      const common = component && component.commonData;
      if (!common || !common.titleDTO || (common.isYouku !== 1 && common.hasYouku !== 1)) continue;
      const title = common.titleDTO.displayName || '';
      if (['中配版','抢先看','非正片','解读','揭秘','赏析','《'].some(k => title.includes(k)) || common.showId == null) continue;
      const videos = await fetchEpisodes(String(common.showId));
      const episodes = videos.filter(ep => ep && ep.id != null).map((ep, index) => {
        let name = ep.displayName || ep.title || '';
        name = name.replace(/^(?:\d{2,4}-\d{2}-\d{2}|\d{2}-\d{2})\s*(?=(?:第\d+期))|^(?:\d{2,4}-\d{2}-\d{2}|\d{2}-\d{2})\s*:\s*/, '').trim();
        if (common.cats && /电影|movie/i.test(common.cats)) return { episodeId: String(common.showId)+'|'+ep.id, episodeTitle: name };
        if (!/^第\d+集/.test(name)) name = '第' + (/^\d+$/.test(String(ep.seq || '')) ? Number(ep.seq) : index+1) + '集 ' + name;
        return { episodeId: String(common.showId)+'|'+ep.id, episodeTitle: name };
      });
      if (!episodes.length) continue;
      let type = '电视剧'; const cats = String(common.cats || '').toLowerCase(), feature = String(common.feature || '').toLowerCase();
      if (cats.includes('动漫') || cats.includes('anime') || feature.includes('动漫')) type = '动漫';
      else if (cats.includes('电影') || cats.includes('movie') || feature.includes('电影')) type = '电影';
      else if (cats.includes('综艺') || cats.includes('variety') || feature.includes('综艺')) type = '综艺';
      const year = String(common.feature || '').match(/[12][890][0-9][0-9]/);
      results.push({ animeId: 'yk'+common.showId, animeTitle: title.replace(/<[^>]+>/g,'').replace(/【.+?】/g,'').trim().replace(/:/g,'：'), year: year ? Number(year[0]) : null, imageUrl: common.posterDTO && common.posterDTO.vThumbUrl || '', type: type, episodes: episodes });
    }
    return results;
  }
  async function getComments(episodeId) {
    const ids = String(episodeId).split('|'); if (ids.length !== 2) throw new Error('Invalid Youku episodeId');
    const vid = ids[1];
    const info = parseJson(await net.fetchJson('https://openapi.youku.com/v2/videos/show.json?client_id='+CLIENT_ID+'&video_id='+encodeURIComponent(vid)+'&package=com.huawei.hwvplayer.youku&ext=show', { 'Content-Type':'application/json', 'User-Agent':DANMU_UA }));
    if (!info || !(Number(info.duration)>0)) return [];
    let cna = '';
    try { const text = await net.fetchText('https://log.mmstat.com/eg.js', { 'Content-Type':'application/json', 'User-Agent':DANMU_UA }); const match = String(text).match(/etag\s*[:=]\s*["']?([^"'\s]+)/i); if(match)cna=match[1]; } catch (_) {}
    if (!cna) {
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
      for (let i = 0; i < 24; i++) cna += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    let cookies = '';
    if (typeof net.fetchRaw === 'function') {
      const raw = await net.fetchRaw('https://acs.youku.com/h5/mtop.com.youku.aplatform.weakget/1.0/?jsv=2.5.1&appKey=24679788', { 'Content-Type':'application/json', 'User-Agent':DANMU_UA });
      const rh = (raw && raw.headers) || {};
      for (const k in rh) { if (String(k).toLowerCase() === 'set-cookie') { cookies = rh[k]; break; } }
    } else {
      const tokenResponse = await net.fetchText('https://acs.youku.com/h5/mtop.com.youku.aplatform.weakget/1.0/?jsv=2.5.1&appKey=24679788', { 'Content-Type':'application/json', 'User-Agent':DANMU_UA });
      const h = headersOf(tokenResponse); cookies = h['set-cookie'] || h['Set-Cookie'] || '';
    }
    const cookie = (Array.isArray(cookies)?cookies.join(';'):String(cookies));
    const tk = cookie.match(/_m_h5_tk=([^;]+)/), enc = cookie.match(/_m_h5_tk_enc=([^;]+)/);
    if (!tk || !enc) throw new Error('Youku mtop token missing from response headers');
    const comments = [];
    for (let mat=0;mat<=Math.floor(Number(info.duration)/60);mat++) {
      const message = { ctime:Date.now(), ctype:10004, cver:'v1.0', guid:cna, mat:mat, mcount:1, pid:0, sver:'3.1.0', type:1, vid:vid };
      const encoded = base64(unescape(encodeURIComponent(JSON.stringify(message))));
      message.msg = encoded; message.sign = md5(encoded+'MkmC9SoIw6xCkSKHhJ7b5D2r51kBiREr');
      const body = JSON.stringify(message), timestamp = Date.now();
      const params = { jsv:'2.5.6', appKey:APP_KEY, t:timestamp, sign:md5([tk[1].slice(0,32),timestamp,APP_KEY,body].join('&')), api:'mopen.youku.danmu.list', v:'1.0', type:'originaljson', dataType:'jsonp', timeout:'20000', jsonpIncPrefix:'utility' };
      const url = 'https://acs.youku.com/h5/mopen.youku.danmu.list/1.0/?'+query(params);
      const formBody = 'data=' + encodeURIComponent(body);
      const danmuHeaders = { Cookie:'_m_h5_tk='+tk[1]+';_m_h5_tk_enc='+enc[1]+';', Referer:'https://v.youku.com', 'Content-Type':'application/x-www-form-urlencoded', 'User-Agent':DANMU_UA };
      const response = parseJson(typeof net.postForm === 'function' ? await net.postForm(url, formBody, danmuHeaders) : await net.postJson(url, { data:body }, danmuHeaders));
      if (response && Array.isArray(response.ret) && response.ret.length && !/^SUCCESS/.test(String(response.ret[0]))) throw new Error('Youku danmaku API: ' + response.ret.join('; '));
      const result = response && response.data && response.data.result; if (!result) continue;
      const parsed = typeof result==='string' ? JSON.parse(result) : result;
      if (String(parsed.code)==='-1' || !parsed.data || !Array.isArray(parsed.data.result)) continue;
      for (const item of parsed.data.result) {
        let prop={}; try { prop=item.propertis ? JSON.parse(item.propertis) : {}; } catch (_) {}
        const position=Number(prop.pos), mode=position===1?5:position===2?4:1;
        const time=Number(item.playat)/1000||0, color=prop.color==null?16777215:(typeof prop.color==='string'?parseInt(prop.color,10):prop.color);
        if(typeof item.content==='string') comments.push({ time:time, p:time+','+mode+','+color+',[youku]', m:item.content });
      }
    }
    comments.sort((a,b)=>a.time-b.time);
    return sample(comments.map(item=>({p:item.p,m:item.m})), limit);
  }
  return { search:search, getComments:getComments };
}

if (typeof module !== 'undefined' && module.exports) module.exports = createYoukuSource;
/*
* match-core.js — danmu_api v1.22.1 自动匹配核心逻辑的忠实移植
* 来源：danmu_api/apis/dandan-api.js + utils/common-util.js + configs/envs.js 默认值
* 移植范围（决定匹配对错的确定性核心）：
*   parseFileName / extractTitleSeasonEpisode(+cleanSeriesFileTitle)
*   normalizeTitleForMatch / matchYear / matchSeason / convertChineseNumber
*   filterEpisodesByTitle（EPISODE_TITLE_FILTER 上游默认正则，逐字提取）
*   filterSameEpisodeTitle / findEpisodeByNumber / matchAniAndEp 主循环
* 未移植（服务端层，本地命中不了时放行回源由真 danmu_api 处理）：
*   缓存、AI 匹配、映射表、跨季顺延、平台偏好评分（SenPlayer 不传平台偏好，
*   本地也只有 B 站一个源，platform 恒为 null，与上游同条件下的路径一致）
* 繁转简：上游用 opencc 全字典，本地用常用字子集（标题比对场景足够）。
*/

var T2S_MAP = {"來":"来","個":"个","們":"们","備":"备","傳":"传","劇":"剧","劍":"剑","動":"动","參":"参","叢":"丛","嚴":"严","囑":"嘱","國":"国","圍":"围","圓":"圆","圖":"图","團":"团","執":"执","堅":"坚","堯":"尧","報":"报","場":"场","塊":"块","塗":"涂","塚":"冢","塵":"尘","塹":"堑","墊":"垫","墜":"坠","墮":"堕","墳":"坟","墾":"垦","壇":"坛","壓":"压","壘":"垒","壞":"坏","壟":"垄","壩":"坝","壯":"壮","壺":"壶","壽":"寿","夠":"够","夢":"梦","夾":"夹","奐":"奂","奧":"奥","奪":"夺","奮":"奋","妝":"妆","姦":"奸","姪":"侄","娛":"娱","婦":"妇","媽":"妈","嫻":"娴","嬰":"婴","嬸":"婶","孫":"孙","學":"学","孿":"孪","實":"实","寧":"宁","寵":"宠","寶":"宝","將":"将","專":"专","尋":"寻","對":"对","導":"导","尷":"尴","屆":"届","屍":"尸","屢":"屡","層":"层","屨":"屦","屬":"属","岡":"冈","峽":"峡","崍":"崃","崑":"昆","崙":"仑","崢":"峥","嶄":"崭","嶇":"岖","嶺":"岭","嶼":"屿","嶽":"岳","巋":"岿","巒":"峦","巔":"巅","巖":"岩","帀":"匝","帥":"帅","師":"师","帳":"帐","帶":"带","幀":"帧","幃":"帏","幗":"帼","幘":"帻","幙":"幕","幟":"帜","幣":"币","幫":"帮","幬":"帱","幹":"干","幾":"几","庒":"庄","庫":"库","廁":"厕","廂":"厢","廄":"厩","廈":"厦","廐":"厩","廕":"荫","廚":"厨","廝":"厮","廟":"庙","廠":"厂","廡":"庑","廩":"廪","廬":"庐","廳":"厅","廸":"迪","廻":"回","弒":"弑","弔":"吊","強":"强","彆":"别","彌":"弥","彎":"弯","彙":"汇","彚":"汇","彥":"彦","後":"后","徑":"径","從":"从","徠":"徕","復":"复","徵":"征","徹":"彻","恆":"恒","恥":"耻","悅":"悦","悵":"怅","悶":"闷","悽":"凄","惱":"恼","惲":"恽","惻":"恻","愜":"惬","愴":"怆","愷":"恺","愾":"忾","慄":"栗","慍":"愠","慘":"惨","慚":"惭","慟":"恸","慪":"怄","慫":"怂","慳":"悭","慼":"戚","慽":"戚","慾":"欲","憂":"忧","憊":"惫","憐":"怜","憑":"凭","憚":"惮","憤":"愤","憫":"悯","憮":"抚","懇":"恳","懌":"怿","懍":"懔","懟":"怼","懲":"惩","懶":"懒","懷":"怀","懸":"悬","懺":"忏","懼":"惧","懾":"慑","戀":"恋","戰":"战","戶":"户","拋":"抛","拏":"拿","挾":"挟","捫":"扪","掃":"扫","掙":"挣","時":"时","會":"会","東":"东","樂":"乐","歡":"欢","歲":"岁","歷":"历","殺":"杀","沒":"没","為":"为","爾":"尔","牆":"墙","獨":"独","獵":"猎","獸":"兽","現":"现","瑪":"玛","環":"环","產":"产","畫":"画","當":"当","瘋":"疯","療":"疗","發":"发","監":"监","盤":"盘","眾":"众","禍":"祸","種":"种","稱":"称","競":"竞","筆":"笔","簡":"简","紀":"纪","約":"约","紅":"红","納":"纳","純":"纯","級":"级","紛":"纷","紹":"绍","終":"终","組":"组","結":"结","絕":"绝","絡":"络","給":"给","統":"统","絲":"丝","經":"经","綠":"绿","維":"维","綱":"纲","網":"网","綿":"绵","緣":"缘","編":"编","緩":"缓","緯":"纬","練":"练","縫":"缝","縮":"缩","縱":"纵","總":"总","績":"绩","織":"织","繩":"绳","繪":"绘","繼":"继","繽":"缤","續":"续","纏":"缠","纖":"纤","聖":"圣","聲":"声","與":"与","萬":"万","處":"处","術":"术","視":"视","話":"话","語":"语","變":"变","讓":"让","讚":"赞","負":"负","財":"财","貢":"贡","貧":"贫","貨":"货","販":"贩","貪":"贪","貫":"贯","責":"责","貴":"贵","買":"买","貸":"贷","費":"费","貼":"贴","貿":"贸","賀":"贺","資":"资","賊":"贼","賤":"贱","賦":"赋","賬":"账","賭":"赌","賺":"赚","購":"购","賽":"赛","贈":"赠","贏":"赢","贓":"赃","贖":"赎","贛":"赣","趕":"赶","趙":"赵","趨":"趋","跡":"迹","踐":"践","蹤":"踪","躍":"跃","軟":"软","較":"较","輕":"轻","輛":"辆","輝":"辉","輸":"输","輻":"辐","輾":"辗","輿":"舆","轄":"辖","轅":"辕","轉":"转","轍":"辙","轟":"轰","這":"这","連":"连","進":"进","運":"运","過":"过","遠":"远","還":"还","邊":"边","錄":"录","長":"长","門":"门","開":"开","間":"间","關":"关","際":"际","離":"离","雲":"云","電":"电","靈":"灵","須":"须","頗":"颇","領":"领","頭":"头","頸":"颈","頻":"频","顫":"颤","顴":"颧","風":"风","颯":"飒","颶":"飓","飄":"飘","飆":"飙","飛":"飞","飢":"饥","飯":"饭","飲":"饮","飼":"饲","飽":"饱","飾":"饰","餉":"饷","餌":"饵","餒":"馁","餘":"余","餛":"馄","餡":"馅","館":"馆","餿":"馊","饅":"馒","饉":"馑","饋":"馈","饌":"馔","饒":"饶","饞":"馋","饢":"馕","馬":"马","魚":"鱼","鳥":"鸟","鳳":"凤","麼":"么","點":"点","齊":"齐","龍":"龙"};

function simplizedStr(value) {
  if (!value) return value;
  var out = "";
  var s = String(value);
  for (var i = 0; i < s.length; i++) {
    var ch = s.charAt(i);
    out += T2S_MAP[ch] || ch;
  }
  return out;
}

function stripNonTitleChars(str) {
  if (!str) return "";
  return String(str).replace(/[^一-龥㐀-䶿\u{20000}-\u{2EE5F}\u{30000}-\u{323AF}ぁ-ヿ･-ﾟ가-퟿a-zA-Z0-9０-９Ａ-Ｚａ-ｚⅠ-ⅿЀ-ӿÀ-ɏͰ-Ͽ]/gu, "");
}

function normalizeTitleForMatch(str) {
  if (!str) return "";
  return stripNonTitleChars(simplizedStr(String(str)));
}

function convertChineseNumber(chineseNumber) {
  if (/^\d+$/.test(chineseNumber)) return Number(chineseNumber);
  var digits = { "零":0,"一":1,"二":2,"三":3,"四":4,"五":5,"六":6,"七":7,"八":8,"九":9,"壹":1,"貳":2,"參":3,"肆":4,"伍":5,"陸":6,"柒":7,"捌":8,"玖":9 };
  var units = { "十":10,"百":100,"千":1000,"拾":10,"佰":100,"仟":1000 };
  var result = 0, current = 0, lastUnit = 1;
  for (var i = 0; i < chineseNumber.length; i++) {
    var ch = chineseNumber.charAt(i);
    if (digits[ch] !== undefined) {
      current = digits[ch];
    } else if (units[ch] !== undefined) {
      var unit = units[ch];
      if (current === 0) current = 1;
      if (unit >= lastUnit) result = current * unit;
      else result += current * unit;
      lastUnit = unit;
      current = 0;
    }
  }
  if (current > 0) result += current;
  return result;
}

function extractYearFromTitle(animeTitle) {
  var m = String(animeTitle || "").match(/\((\d{4})\)/);
  return m ? parseInt(m[1], 10) : null;
}

function matchYear(anime, queryYear) {
  if (!queryYear) return true;
  var animeYear = extractYearFromTitle(anime.animeTitle);
  if (!animeYear) return true;
  return animeYear === queryYear;
}

function matchSeason(anime, queryTitle, season) {
  var m = anime.animeTitle.match(/^(.*?)\(\d{4}\)/);
  var originalTitle = m ? m[1].trim() : anime.animeTitle.split("(")[0].trim();
  var normalizedAnimeTitle = normalizeTitleForMatch(originalTitle);
  var normalizedQueryTitle = normalizeTitleForMatch(queryTitle);
  if (normalizedAnimeTitle.includes(normalizedQueryTitle)) {
    if (normalizedAnimeTitle.startsWith(normalizedQueryTitle)) {
      var afterTitle = normalizedAnimeTitle.substring(normalizedQueryTitle.length).trim();
      if (afterTitle === "" && season === 1) return true;
      var seasonIndex = afterTitle.match(/\d+/);
      if (seasonIndex && seasonIndex[0] === season.toString()) return true;
      var chineseNumber = afterTitle.match(/[一二三四五六七八九十壹贰叁肆伍陆柒捌玖拾]+/);
      if (chineseNumber && convertChineseNumber(chineseNumber[0]) === season) return true;
    }
    return false;
  }
  return false;
}

var EPISODE_TITLE_FILTER = null;
try {
  EPISODE_TITLE_FILTER = new RegExp("^(.*?)(?:" + "(\u7279\u522b|\u60ca\u559c|\u7eb3\u51c9)?\u4f01\u5212(?!(\u4e66|\u6848|\u90e8))|\u5408\u4f19\u4eba\u624b\u8bb0|\u8d85\u524d(\u8425\u4e1a|vlog)?|\u901f\u89c8|vlog|(?<!(Chain|Chemical|Nuclear|\u8fde\u9501|\u5316\u5b66|\u6838|\u751f\u5316|\u751f\u7406|\u5e94\u6fc0))reaction|(?<!(\u5355))\u7eaf\u4eab|\u52a0\u66f4(\u7248|\u7bc7)?|\u62a2\u5148(\u770b|\u7248|\u96c6|\u7bc7)?|(?<!(\u88ab|\u4e89|\u8c01))\u62a2[\u5148\u9c9c](?!(\u4e00\u6b65|\u624b|\u653b|\u4e86|\u544a|\u8a00|\u673a|\u8bdd))|\u62a2\u9c9c|\u9884\u544a(?!(\u51fd|\u4fe1|\u4e66|\u72af))|(?<!(\u6b7b\u4ea1|\u6050\u6016|\u7075\u5f02|\u602a\u8c08))\u82b1\u7d6e(\u72ec\u5bb6)?|(?<!(\u4e00|\u76f4))\u76f4\u62cd|(\u5236\u4f5c|\u62cd\u6444|\u5e55\u540e|\u82b1\u7d6e|\u672a\u64ad|\u72ec\u5bb6|\u6f14\u5458|\u5bfc\u6f14|\u4e3b\u521b|\u6740\u9752|\u63a2\u73ed|\u6536\u5b98|\u5f00\u64ad|\u5148\u5bfc|\u5f69\u86cb|NG|\u56de\u987e|\u9ad8\u5149|\u4e2a\u4eba|\u4e3b\u521b)\u7279\u8f91|(?<!(\u884c\u52a8|\u8ba1\u5212|\u6e38\u620f|\u4efb\u52a1|\u5371\u673a|\u795e\u79d8|\u9ec4\u91d1))\u5f69\u86cb|(?<!(\u5acc\u7591\u4eba|\u8bc1\u4eba|\u5bb6\u5c5e|\u5f8b\u5e08|\u8b66\u65b9|\u51f6\u624b|\u6b7b\u8005))\u4e13\u8bbf|(?<!(\u8bc1\u4eba))\u91c7\u8bbf(?!(\u5438\u8840\u9b3c|\u9b3c))|(\u6b63\u5f0f|\u89d2\u8272|\u5148\u5bfc|\u6982\u5ff5|\u9996\u66dd|\u5b9a\u6863|\u5267\u60c5|\u52a8\u753b|\u5ba3\u4f20|\u4e3b\u9898\u66f2|\u5370\u8c61)[\\s\\.]*[Pp\uff30\uff50][Vv\uff36\uff56]|(?<!(\u9e26|\u96ea|\u7eb8|\u76f8|\u7167|\u56fe|\u540d|\u5927))\u7247\u82b1|(?<!(\u9000\u5c45|\u56de\u5f52|\u8d70\u5411|\u8f6c\u6218|\u9690\u8eab|\u85cf\u8eab|\u7684))\u5e55\u540e(?!(\u4e3b\u8c0b|\u4e3b\u4f7f|\u9ed1\u624b|\u771f\u51f6|\u73a9\u5bb6|\u8001\u677f|\u91d1\u4e3b|\u82f1\u96c4|\u529f\u81e3|\u63a8\u624b|\u5927\u4f6c|\u64cd\u7eb5|\u4ea4\u6613|\u7b56\u5212|\u535a\u5f08|BOSS|\u771f\u76f8))(\u6545\u4e8b|\u82b1\u7d6e|\u72ec\u5bb6)?|\u884d\u751f(?!(\u54c1|\u7269|\u517d))|\u756a\u5916(?!(\u5730|\u4eba))|\u76f4\u64ad(\u966a\u770b|\u56de\u987e)|\u672a\u64ad(\u7247\u6bb5)?|\u4f1a\u5458(\u4e13\u4eab|\u52a0\u957f|\u5c0a\u4eab|\u4e13\u5c5e|\u7248)?|(?<!(\u63d0\u53d6|\u5438\u6536|\u751f\u547d|\u9b54\u6cd5|\u4fee\u62a4|\u7f8e\u767d))\u7cbe\u534e|\u770b\u70b9|\u901f\u770b|\u89e3\u8bfb(?!.*(\u5bc6\u6587|\u5bc6\u7801|\u5bc6\u7535|\u7535\u62a5|\u6863\u6848|\u4e66\u4fe1|\u9057\u4e66|\u7891\u6587|\u4ee3\u7801|\u4fe1\u53f7|\u6697\u53f7|\u8baf\u606f|\u8c1c\u9898|\u4eba\u5fc3|\u5507\u8bed|\u771f\u76f8|\u8c1c\u56e2|\u68a6\u5883))|(?<!(\u6848\u60c5|\u4eba\u751f|\u6b7b\u524d|\u5386\u53f2|\u4e16\u7eaa))\u56de\u987e|\u5f71\u8bc4|\u89e3\u8bf4|(?<!(\u66f4|\u4f1a|\u80fd|\u6765|\u7684|\u6bd4|\u9002\u5408|\u64c5\u957f|\u6bd4\u8d77))\u5410\u69fd(?!.*(\u827a\u4eba|\u5f79|\u5927\u4f1a|\u62c5\u5f53))|(?<!(\u5e74\u7ec8|\u5b63\u5ea6|\u5e93\u5b58|\u8d44\u4ea7|\u7269\u8d44|\u8d22\u52a1|\u6536\u83b7|\u6218\u5229))\u76d8\u70b9|\u62cd\u6444\u82b1\u7d6e|\u5236\u4f5c\u82b1\u7d6e|\u5e55\u540e\u82b1\u7d6e|\u672a\u64ad\u82b1\u7d6e|\u72ec\u5bb6\u82b1\u7d6e|\u82b1\u7d6e\u7279\u8f91|\u5148\u5bfc\u9884\u544a|\u7ec8\u6781\u9884\u544a|\u6b63\u5f0f\u9884\u544a|\u5b98\u65b9\u9884\u544a|\u5f69\u86cb\u7247\u6bb5|\u5220\u51cf\u7247\u6bb5|\u672a\u64ad\u7247\u6bb5|\u756a\u5916\u5f69\u86cb|\u7cbe\u5f69\u7247\u6bb5|\u7cbe\u5f69\u770b\u70b9|\u7cbe\u5f69\u96c6\u9526|\u770b\u70b9\u89e3\u6790|\u770b\u70b9\u9884\u544a|NG\u955c\u5934|NG\u82b1\u7d6e|\u756a\u5916\u7bc7|\u756a\u5916\u7279\u8f91|\u5236\u4f5c\u7279\u8f91|\u62cd\u6444\u7279\u8f91|\u5e55\u540e\u7279\u8f91|\u5bfc\u6f14\u7279\u8f91|\u6f14\u5458\u7279\u8f91|\u7247\u5c3e\u66f2|(?<!(\u751f\u547d|\u751f\u6d3b|\u60c5\u611f|\u7231\u60c5|\u4e00\u6bb5|\u5c0f|\u610f\u5916))\u63d2\u66f2|\u9ad8\u5149\u56de\u987e|\u80cc\u666f\u97f3\u4e50|OST|\u97f3\u4e50MV|\u6b4c\u66f2MV|\u524d\u5b63\u56de\u987e|\u5267\u60c5\u56de\u987e|\u5f80\u671f\u56de\u987e|\u5185\u5bb9\u603b\u7ed3|\u5267\u60c5\u76d8\u70b9|\u7cbe\u9009\u5408\u96c6|\u526a\u8f91\u5408\u96c6|\u6df7\u526a\u89c6\u9891|\u72ec\u5bb6\u4e13\u8bbf|\u6f14\u5458\u8bbf\u8c08|\u5bfc\u6f14\u8bbf\u8c08|\u4e3b\u521b\u8bbf\u8c08|\u5a92\u4f53\u91c7\u8bbf|\u53d1\u5e03\u4f1a\u91c7\u8bbf|\u966a\u770b(\u8bb0)?|\u8bd5\u770b\u7248|\u77ed\u5267|\u7cbe\u7f16|(?<!(Love|Disney|One|C|Note|S\\d+|\\+|&|\\s))Plus|\u72ec\u5bb6\u7248|(?<!(\u5bfc\u6f14|\u52a0\u957f|\u5468\u5e74))\u7279\u522b\u7248(?!(\u56fe|\u753b))|\u77ed\u7247|(?<!(\u65b0\u95fb|\u7d27\u6025|\u4e34\u65f6|\u53ec\u5f00|\u7834\u574f|\u5927\u95f9|\u6f84\u6e05|\u9053\u6b49|\u65b0\u54c1|\u4ea7\u54c1|\u4e8b\u6545))\u53d1\u5e03\u4f1a|\u89e3\u5fe7\u5c40|\u8d70\u5fc3\u5c40|\u706b\u9505\u5c40|\u5dc5\u5cf0\u65f6\u523b|\u575e\u91cc\u90fd\u77e5\u9053|\u798f\u6301\u76ee\u6807\u575e\u6c11|\u798f\u5229(?!(\u9662|\u4f1a|\u4e3b\u4e49|\u8bfe))\u7bc7|(\u798f\u5229|\u52a0\u66f4|\u756a\u5916|\u5f69\u86cb|\u884d\u751f|\u7279\u522b|\u6536\u5b98|\u6e38\u620f|\u6574\u86ca|\u65e5\u5e38)\u7bc7|\u72ec\u5bb6(?!(\u8bb0\u5fc6|\u8bd5\u7231|\u62a5\u9053|\u79d8\u65b9|\u5360\u6709|\u5ba0\u7231|\u6069\u5ba0))|.{2,}(?<!(\u5e02|\u5206|\u8b66|\u603b|\u7701|\u536b|\u836f|\u653f|\u76d1|\u7ed3|\u5927|\u5f00|\u7834|\u5e03|\u50f5|\u56f0|\u9a97|\u8d4c|\u80dc|\u8d25|\u5b9a|\u4e71|\u5371|\u8ff7|\u8c1c|\u5165|\u6405|\u8bbe|\u4e2d|\u6b8b|\u5e73|\u548c|\u7ec8|\u53d8|\u5bf9|\u5b89|\u505a|\u4e66|\u753b|\u5bdf|\u52a1|\u6848|\u901a|\u4fe1|\u80b2|\u5546|\u8c61|\u6e90|\u4e1a|\u51b0|\u90ae))\u5c40(?!(\u957f|\u5ea7|\u52bf|\u9762|\u90e8|\u5185|\u5916|\u4e2d|\u9650|\u4fc3|\u6c14))|(?<!(\u91cd\u75c7|\u9694\u79bb|\u5b9e\u9a8c|\u5fc3\u7406|\u5ba1\u8baf|\u5355\u5411|\u672f\u540e))\u89c2\u5bdf\u5ba4|\u4e0a\u73ed\u90a3\u70b9\u4e8b\u513f|\u5468top|\u8d5b\u6bb5|VLOG|(?<!(\u5927\u6848|\u8981\u6848|\u5211\u4fa6|\u4fa6\u67e5|\u7834\u6848|\u6863\u6848|\u98ce\u4e91|\u5386\u53f2|\u6218\u4e89|\u63a2\u6848|\u81ea\u7136|\u4eba\u6587|\u79d1\u5b66|\u533b\u5b66|\u5730\u7406|\u5b87\u5b99|\u8d5b\u4e8b|\u4e16\u754c\u676f|\u5965\u8fd0))\u5168\u7eaa\u5f55|\u5f00\u64ad|\u5148\u5bfc|\u603b\u5ba3|\u5c55\u6f14|\u96c6\u9526|\u65c5\u884c\u65e5\u8bb0|\u7cbe\u5f69\u5206\u4eab|\u5267\u60c5\u63ed\u79d8(?!(\u8005|\u4eba))|(?:^|\u3011\\s*|\\]\\s*)(?:[SC]|SP|OP|ED|PV)\\d+(?:[\\s:\uff1a\\.\\-]|$)" + ")(.*?)$", "i");
} catch (e) {
  EPISODE_TITLE_FILTER = /预告|花絮|特辑|番外|访谈|幕后|先导|彩蛋|片花|集锦|回顾|解说|纯享|抢先|速看|直拍|未播|删减|精彩片段|PV|CM/i;
}
function filterEpisodesByTitle(episodes) {
  return episodes.filter(function (episode) { return !EPISODE_TITLE_FILTER.test(episode.episodeTitle ?? episode.title ?? ""); });
}

function extractEpisodeNumberFromTitle(episodeTitle, ordinalOnly) {
  if (!episodeTitle) return null;
  var chineseMatch = episodeTitle.match(/第(\d+)[集话回]/);
  if (chineseMatch) return parseInt(chineseMatch[1], 10);
  var epMatch = episodeTitle.match(/[Ee][Pp]?(\d+)/);
  if (epMatch) return parseInt(epMatch[1], 10);
  var numberMatch = episodeTitle.match(/(?:^|\s)(\d+)(?:\s|$)/);
  if (numberMatch) return parseInt(numberMatch[1], 10);
  return null;
}

function filterSameEpisodeTitle(filteredTmpEpisodes) {
  var deduped = filteredTmpEpisodes.filter(function (episode, index, episodes) {
    return !episodes.slice(0, index).some(function (prev) { return prev.episodeTitle === episode.episodeTitle; });
  });
  var selectedByNumber = new Map();
  for (var i = 0; i < deduped.length; i++) {
    var num = extractEpisodeNumberFromTitle(deduped[i].episodeTitle);
    if (num === null) continue;
    if (!selectedByNumber.has(num)) selectedByNumber.set(num, deduped[i]);
  }
  return deduped.filter(function (ep) {
    var num = extractEpisodeNumberFromTitle(ep.episodeTitle);
    if (num === null) return true;
    return selectedByNumber.get(num) === ep;
  });
}

function findEpisodeByNumber(filteredEpisodes, episode, targetEpisode) {
  if (!filteredEpisodes || filteredEpisodes.length === 0) return null;
  var i, ep, extractedNumber;
  for (i = 0; i < filteredEpisodes.length; i++) {
    ep = filteredEpisodes[i];
    extractedNumber = extractEpisodeNumberFromTitle(ep.episodeTitle);
    if (episode === targetEpisode && extractedNumber === targetEpisode) return ep;
  }
  var hasExplicitEpisodeNumbers = filteredEpisodes.some(function (e) { return extractEpisodeNumberFromTitle(e.episodeTitle) !== null; });
  var canUsePositionalFallback = episode !== targetEpisode || !hasExplicitEpisodeNumbers;
  if (canUsePositionalFallback) {
    if (targetEpisode > 0 && filteredEpisodes.length >= targetEpisode) {
      var fallbackEp = filteredEpisodes[targetEpisode - 1];
      if (fallbackEp) return fallbackEp;
    }
    for (i = 0; i < filteredEpisodes.length; i++) {
      ep = filteredEpisodes[i];
      if (ep.episodeNumber && parseInt(ep.episodeNumber, 10) === targetEpisode) return ep;
    }
  }
  return null;
}

function isMovieMatchCandidate(anime) {
  var type = (anime && anime.type ? anime.type : "") + " " + (anime && anime.typeDescription ? anime.typeDescription : "");
  return /(电影|剧场版|movie|film)/i.test(type);
}

function getMatchEpisodeCount(anime, episodes) {
  if (isMovieMatchCandidate(anime)) return 1;
  var filtered = Array.isArray(episodes) ? filterSameEpisodeTitle(filterEpisodesByTitle(episodes)) : [];
  var declaredCount = Number(anime && anime.episodeCount) || 0;
  return Math.max(filtered.length, declaredCount);
}

function isSingleEpisodeMatchCandidate(anime, episodes) {
  return getMatchEpisodeCount(anime, episodes) <= 1;
}

function withEpisodeNumbers(episodes) {
  return (episodes || []).map(function (ep, i) {
    var copy = {};
    for (var k in ep) copy[k] = ep[k];
    if (copy.episodeNumber == null) copy.episodeNumber = String(i + 1);
    return copy;
  });
}

function matchAniAndEpCore(season, episode, year, animes, title) {
  var bestRes = { anime: null, episode: null, score: -9999 };
  var normalizedTitle = normalizeTitleForMatch(title);
  var hasMultiEpisodeCandidate = !!(season && episode && animes.some(function (candidate) {
    return getMatchEpisodeCount(candidate, candidate.episodes || []) > 1;
  }));

  for (var ai = 0; ai < animes.length; ai++) {
    var anime = animes[ai];
    var episodes = withEpisodeNumbers(anime.episodes || []);
    var isMatch = false;

    var candidateTitles = [anime.animeTitle];
    if (anime.aliases && Array.isArray(anime.aliases)) candidateTitles = candidateTitles.concat(anime.aliases);

    for (var ci = 0; ci < candidateTitles.length; ci++) {
      var candTitle = candidateTitles[ci];
      if (!candTitle) continue;
      if (season && episode) {
        if (normalizeTitleForMatch(candTitle).includes(normalizedTitle)) {
          if (!matchYear(anime, year)) continue;
          var tempAnime = {};
          for (var kk in anime) tempAnime[kk] = anime[kk];
          tempAnime.animeTitle = candTitle;
          if (matchSeason(tempAnime, title, season)) { isMatch = true; break; }
        }
      } else {
        var cleanCand = candTitle.split("(")[0].trim();
        if (normalizeTitleForMatch(cleanCand) === normalizedTitle) {
          if (!matchYear(anime, year)) continue;
          isMatch = true;
          break;
        }
      }
    }
    if (!isMatch) continue;
    if (!episodes.length) continue;

    if (hasMultiEpisodeCandidate && isSingleEpisodeMatchCandidate(anime, episodes)) continue;

    var matchedEpisode = null;
    if (season && episode) {
      var filtered = filterSameEpisodeTitle(filterEpisodesByTitle(episodes));
      matchedEpisode = findEpisodeByNumber(filtered, episode, episode);
    } else {
      matchedEpisode = episodes[0];
    }
    if (!matchedEpisode) continue;

    var currentScore = 1;
    var single = !!(season && episode && isSingleEpisodeMatchCandidate(anime, episodes));
    if (single) currentScore -= 100;
    else if (season && episode) currentScore += 100;

    if (currentScore > bestRes.score) {
      bestRes = { anime: anime, episode: matchedEpisode, score: currentScore };
    }
    if (!single) break;
  }

  if (!bestRes.episode) return null;
  return bestRes;
}

function cleanSeriesFileTitle(title, year) {
  var withoutSeparator = title.replace(/\s+-\s*$/, "").trim();
  var yearSuffix = withoutSeparator.match(/(?:\((19\d{2}|20\d{2})\)|（(19\d{2}|20\d{2})）)$/);
  if (!yearSuffix || Number(yearSuffix[1] || yearSuffix[2]) !== year) return withoutSeparator || title;
  var base = withoutSeparator.slice(0, yearSuffix.index).trim();
  if (/[（(](?:19|20)\d{2}[)）]/.test(base)) return withoutSeparator || title;
  return base || title;
}

function extractTitleSeasonEpisode(cleanFileName) {
  var regex = /^(.+?)[.\s]+S(\d+)E(\d+)/i;
  var match = cleanFileName.match(regex);
  var title, season, episode, year;
  if (match) {
    title = match[1].trim();
    season = parseInt(match[2], 10);
    episode = parseInt(match[3], 10);
    var yearMatch = cleanFileName.match(/(?:\.|\(|（)((?:19|20)\d{2})(?:\)|）|\.|$)/);
    if (yearMatch) year = parseInt(yearMatch[1], 10);
    var chineseStart = title.match(/^[一-龥·]+[^.\r\n]*/);
    if (chineseStart) {
      title = chineseStart[0];
    } else if (/^[A-Za-z0-9]/.test(title)) {
      var engMatch = title.match(/^([A-Za-z0-9.&\s]+?)(?=\.\d{4}|$)/);
      if (engMatch) title = engMatch[1].trim().replace(/[._]/g, " ");
    } else {
      var beforeYear = title.split(/\.(?:19|20)\d{2}|2160p|1080p|720p|H265|iPhone/)[0];
      var chineseInMixed = beforeYear.match(/^[一-龥·]+/);
      title = chineseInMixed ? chineseInMixed[0] : beforeYear.trim();
    }
    title = title.replace(/\.\d{4}$/i, "").trim();
  } else {
    var titleRegex = /^([^.\s]+(?:[.\s][^.\s]+)*?)(?:[.\s](?:\d{4}|(?:19|20)\d{2}|\d{3,4}p|S\d+|E\d+|WEB|BluRay|Blu-ray|HDTV|DVDRip|BDRip|x264|x265|H\.?264|H\.?265|AAC|AC3|DDP|TrueHD|DTS|10bit|HDR|60FPS))/i;
    var titleMatch = cleanFileName.match(titleRegex);
    title = titleMatch ? titleMatch[1].replace(/[._]/g, " ").trim() : cleanFileName;
    season = null;
    episode = null;
    var yearMatch2 = cleanFileName.match(/(?:\.|\(|（)((?:19|20)\d{2})(?:\)|）|\.|$)/);
    if (yearMatch2) year = parseInt(yearMatch2[1], 10);
  }
  if (match) {
    title = cleanSeriesFileTitle(title, year);
  }
  // 剧名杂音清理（上游 TITLE_NOISE_FILTER 默认值）
  title = title.replace(/[（(\[［](?:臻彩|真彩|高清|标清|超清|国配|中配|日配|粤语|原声|台配|无修|未删减|完整版|日语版|国语版|英语版|中字|字幕|助听|原版)[\])）］]/g, "").trim();
  return { title: title, season: season, episode: episode, year: year };
}

function parseFileName(fileName) {
  if (!fileName || typeof fileName !== "string") return { cleanFileName: "", preferredPlatform: "" };
  var atIndex = fileName.indexOf("@");
  if (atIndex === -1) return { cleanFileName: fileName.trim(), preferredPlatform: "" };
  var beforeAt = fileName.substring(0, atIndex).trim();
  var afterAt = fileName.substring(atIndex + 1).trim();
  var seMatch = afterAt.match(/^([\w&＆]+)\s+(S\d+E\d+)$/);
  if (seMatch) return { cleanFileName: beforeAt + " " + seMatch[2], preferredPlatform: seMatch[1] };
  var beforeMatch = beforeAt.match(/^(.+?)\s+(S\d+E\d+)$/);
  if (beforeMatch) return { cleanFileName: beforeMatch[1] + " " + beforeMatch[2], preferredPlatform: afterAt };
  return { cleanFileName: beforeAt, preferredPlatform: afterAt };
}

/* ============================================================
* 宿主层：Loon $httpClient 网络注入 + 请求拦截 + 源路由
* 本地源：Bilibili + 腾讯视频 + 优酷（手机本地直取，每源 直连/代理/关闭 三段选择） -> 弹弹play 中转（海外，慢则跳过） -> 放行回源
* episodeId 对外保持数字：本地映射表把数字 ID 换回 B 站的 ss|ep|cid 编码
* ============================================================ */
function b64encodeBytes(bytes) {
var table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
var out = "";
var i = 0;
for (; i + 2 < bytes.length; i += 3) {
var n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
out += table[(n >> 18) & 63] + table[(n >> 12) & 63] + table[(n >> 6) & 63] + table[n & 63];
}
if (i < bytes.length) {
var n2 = bytes[i] << 16;
var has2 = i + 1 < bytes.length;
if (has2) n2 |= bytes[i + 1] << 8;
out += table[(n2 >> 18) & 63] + table[(n2 >> 12) & 63] + (has2? table[(n2 >> 6) & 63]: "=") + "=";
}
return out;
}

function httpGetRaw(url, headers, dataType, timeoutSec, policy) {
return new Promise(function (resolve, reject) {
var opts = { url: url, headers: headers || {}, timeout: timeoutSec || 15000, node: policy || "DIRECT", policy: policy || "DIRECT"};
if (dataType) opts["data-type"] = dataType;
$httpClient.get(opts, function (err, resp, data) {
if (err) reject(new Error(String(err)));
else resolve({ status: resp && resp.status, headers: resp && resp.headers, data: data});
});
});
}

function makeNet(policy) {
var net = {
fetchText: function (url, headers) {
return httpGetRaw(url, headers, null, 15000, policy).then(function (r) {
if (r.status!== 200) throw new Error("HTTP " + r.status + " " + url);
return typeof r.data === "string"? r.data: String(r.data || "");
});
},
fetchJson: function (url, headers) {
return net.fetchText(url, headers).then(function (t) { return JSON.parse(t);});
},
fetchRaw: function (url, headers) {
return httpGetRaw(url, headers, null, 15000, policy).then(function (r) {
return { status: r.status, headers: r.headers || {}, text: typeof r.data === "string"? r.data: String(r.data || "") };
});
},
postJson: function (url, bodyObj, headers) {
return new Promise(function (resolve, reject) {
$httpClient.post({ url: url, headers: headers || {}, body: JSON.stringify(bodyObj), timeout: 15000, node: policy, policy: policy }, function (err, resp, data) {
if (err) reject(new Error(String(err)));
else if (resp && resp.status !== 200) reject(new Error("HTTP " + resp.status + " " + url));
else { try { resolve(JSON.parse(data)); } catch (e) { reject(new Error("JSON 解析失败 " + url)); } }
});
});
},
postForm: function (url, formString, headers) {
return new Promise(function (resolve, reject) {
$httpClient.post({ url: url, headers: headers || {}, body: formString, timeout: 15000, node: policy, policy: policy }, function (err, resp, data) {
if (err) reject(new Error(String(err)));
else if (resp && resp.status !== 200) reject(new Error("HTTP " + resp.status + " " + url));
else { try { resolve(JSON.parse(data)); } catch (e) { resolve(String(data || "")); } }
});
});
},
fetchBase64: function (url, headers) {
return httpGetRaw(url, headers, "arraybuffer", 20000, policy).then(function (r) {
if (r.status!== 200) throw new Error("HTTP " + r.status + " " + url);
var d = r.data;
if (typeof d === "string") {
var bytes = new Uint8Array(d.length);
for (var i = 0; i < d.length; i++) bytes[i] = d.charCodeAt(i) & 255;
return b64encodeBytes(bytes);
}
return b64encodeBytes(new Uint8Array(d));
});
}
};
return net;
}

function srcMode(v, dft) {
var m = String(v === undefined || v === null || v === "" ? dft : v);
if (m === "代理" || m === "关闭") return m;
return "直连";
}

var biliNet = makeNet("DIRECT");

var IDMAP_KEY = "danmu_bili_idmap_v1";
function loadIdMap() {
try { return JSON.parse($persistentStore.read(IDMAP_KEY) || "{}");} catch (e) { return {};}
}
function mintEpisodeId(map, biliEpisodeId) {
var keys = Object.keys(map);
var next = 900000001;
if (keys.length) {
var max = 900000000;
keys.forEach(function (k) { var n = parseInt(k, 10); if (n > max) max = n;});
next = max + 1;
}
map[String(next)] = biliEpisodeId;
// 只保留最近 2000 条
var ks = Object.keys(map).sort(function (a, b) { return Number(a) - Number(b);});
while (ks.length > 2000) { delete map[ks.shift()];}
$persistentStore.write(JSON.stringify(map), IDMAP_KEY);
return next;
}

var ANIME_IDMAP_KEY = "danmu_anime_idmap_v1";
function loadAnimeIdMap() {
try { return JSON.parse($persistentStore.read(ANIME_IDMAP_KEY) || "{}");} catch (e) { return {};}
}
function mintAnimeId(map, srcId) {
if (map[srcId]) return map[srcId];
var max = 800000000;
Object.keys(map).forEach(function (k) { var n = map[k]; if (n > max) max = n;});
var id = max + 1;
map[srcId] = id;
var ks = Object.keys(map);
while (ks.length > 500) { delete map[ks.shift()]; }
$persistentStore.write(JSON.stringify(map), ANIME_IDMAP_KEY);
return id;
}

var ANIMES_KEY = "danmu_bili_animes_v1";
function loadAnimeRegistry() {
try { return JSON.parse($persistentStore.read(ANIMES_KEY) || "{}");} catch (e) { return {};}
}
function saveAnimeRegistry(animes) {
var reg = loadAnimeRegistry();
animes.forEach(function (a) {
reg[String(a.animeId)] = { animeTitle: a.animeTitle, type: a.type, typeDescription: a.typeDescription, imageUrl: a.imageUrl || "", episodes: a.episodes, t: Date.now()};
});
var keys = Object.keys(reg).sort(function (x, y) { return (reg[x].t || 0) - (reg[y].t || 0);});
while (keys.length > 20) { delete reg[keys.shift()];}
$persistentStore.write(JSON.stringify(reg), ANIMES_KEY);
}

var RELAY = "https://api.danmaku.weeblify.app/ddp/v1?path=";
function fetchRelay(relayPath, timeoutSec) {
return new Promise(function (resolve, reject) {
$httpClient.get({ url: RELAY + relayPath, timeout: timeoutSec || 10000, node: "DIRECT", policy: "DIRECT"}, function (err, resp, data) {
if (err) reject(new Error(String(err)));
else {
try { resolve(JSON.parse(data));}
catch (e) { reject(new Error("通道返回无法解析"));}
}
});
});
}

function doneJSON(obj) {
$done({
response: {
status: 200,
headers: { "Content-Type": "application/json; charset=utf-8"},
body: JSON.stringify(obj)
}
});
}
function passThrough() { $done({});}

function cleanTitle(name) {
var t = String(name || "");
t = t.replace(/\.[A-Za-z0-9]{2,4}$/, "");
t = t.replace(/[\[\(（]*[\]\)）】]/g, " ");
t = t.replace(/[Ss]\d{1,2}[Ee]\d{1,3}/g, " ");
t = t.replace(/\b(19|20)\d{2}\b/g, " ");
t = t.replace(/(720|1080|2160)p?/gi, " ");
t = t.replace(/(HEVC|AVC|x264|x265|H\.?264|H\.?265|AAC|FLAC|WEB[-]?DL|BluRay|BDRip|Remux)/gi, " ");
t = t.replace(/[-_.]+/g, " ").replace(/\s+/g, " ").trim();
return t;
}

(function main() {
var args = (typeof $argument!== "undefined" && $argument) || {};
function argOn(v, dft) {
if (v === undefined || v === null || v === "") return dft;
if (typeof v === "boolean") return v;
return String(v).toLowerCase() === "true" || String(v) === "1";
}
var enabled = argOn(args.Enable, true);
var markerOn = argOn(args.Marker, true);
var mergeOn = argOn(args.MergeServer, true);
var biliMode = srcMode(args.BiliMode, "\u76f4\u8fde");
var tencentMode = srcMode(args.TencentMode, "\u76f4\u8fde");
var youkuMode = srcMode(args.YoukuMode, "\u76f4\u8fde");
var proxyPolicy = String(args.ProxyPolicy || "").trim() || "DIRECT";
// 校验手填的策略组名：不存在时在日志里明确报错并列出可用策略组，避免静默走错出口
try {
  if (proxyPolicy !== "DIRECT" && typeof $config !== "undefined" && $config.getConfig) {
    var _groups = (JSON.parse($config.getConfig() || "{}").all_policy_groups) || [];
    if (_groups.length && _groups.indexOf(proxyPolicy) < 0) console.log("[danmu] 警告：代理策略名「" + proxyPolicy + "」不在当前配置的策略组里，可用：" + _groups.join("、"));
  }
} catch (e) {}
function policyFor(mode) { return mode === "\u4ee3\u7406" ? proxyPolicy : "DIRECT"; }
var base = String(args.ApiBase || "https://danmu.joll.cc.cd/654321").replace(/\/+$/, "");
var url = ($request && $request.url) || "";
console.log("[本地弹幕] 构建 1204-16 | 脚本已触发: " + url + " | 配置地址=" + base + " 启用=" + enabled);
if (!enabled || url.indexOf(base)!== 0) {
if (enabled) console.log("[本地弹幕] 地址未对上，放行");
passThrough();
return;
}
var rest = url.slice(base.length);
var bili = biliMode === "\u5173\u95ed" ? null : createBilibiliSource(makeNet(policyFor(biliMode)), { limit: 8000});
var tencent = tencentMode === "\u5173\u95ed" ? null : createTencentSource(makeNet(policyFor(tencentMode)), { limit: 8000});
var youku = youkuMode === "\u5173\u95ed" ? null : createYoukuSource(makeNet(policyFor(youkuMode)), { limit: 8000});

function emitSearch(animes, sourceName, light) {
console.log("[本地弹幕] 搜索(" + sourceName + ")命中 " + animes.length + " 条");
var out = animes.map(function (a) {
if (!a.__local) return a;
var c = {};
for (var k in a) { if (k !== "__local" && k !== "cleanTitle") c[k] = a[k]; }
if (!light) return c;
return {
animeId: c.animeId, bangumiId: String(c.animeId), animeTitle: c.animeTitle,
aliases: c.aliases || [], type: c.type, typeDescription: c.typeDescription,
imageUrl: c.imageUrl || "", startDate: "", episodeCount: (c.episodes || []).length,
rating: 0, isFavorited: false, source: c.source || "bilibili"
};
});
doneJSON({ errorCode: 0, success: true, errorMessage: "", animes: out});
}

function biliSearch(keyword) {
if (!bili) return Promise.resolve(null);
return bili.search(keyword).then(function (results) {
if (!results ||!results.length) return null;
var map = loadIdMap();
console.log("[本地弹幕] B站结果: " + results.map(function (x) { return x.animeTitle; }).join(" / "));
var animes = results.slice(0, 10).map(function (a, idx) {
return {
__local: 1,
source: "bilibili",
animeId: (function () { var n = parseInt(String(a.animeId || "").replace(/\D/g, ""), 10); return n || (900000 + idx); })(),
cleanTitle: a.animeTitle,
animeTitle: a.animeTitle + "(" + (a.year || "N/A") + ")\u3010" + (a.type || "\u52a8\u6f2b") + "\u3011from " + (markerOn ? "\u672c\u5730\u00b7B\u7ad9" : "bilibili"),
type: a.type || "tvseries",
typeDescription: a.type || "tvseries",
imageUrl: a.imageUrl || "",
episodes: (a.episodes || []).map(function (ep) {
var epm = String(ep.episodeId || "").match(/\|ep(\d+)\|/);
return { episodeId: mintEpisodeId(map, ep.episodeId), episodeTitle: ep.episodeTitle, url: epm ? "https://www.bilibili.com/bangumi/play/ep" + epm[1] : ""};
})
};
});
saveAnimeRegistry(animes);
return animes;
}).catch(function (e) {
console.log("[本地弹幕] B站搜索失败: " + (e && e.message? e.message: e));
return null;
});
}

function tencentSearch(keyword) {
if (!tencent) return Promise.resolve(null);
return tencent.search(keyword).then(function (results) {
if (!results ||!results.length) return null;
var map = loadIdMap();
var amap = loadAnimeIdMap();
console.log("[本地弹幕] 腾讯结果: " + results.map(function (x) { return x.animeTitle; }).join(" / "));
var animes = results.slice(0, 10).map(function (a) {
var normType = String(a.type || "tvseries").replace(/^[23]D/, "");
return {
__local: 1,
source: "tencent",
animeId: mintAnimeId(amap, a.animeId),
cleanTitle: a.animeTitle,
animeTitle: a.animeTitle + "(" + (a.year || "N/A") + ")\u3010" + (normType || "\u52a8\u6f2b") + "\u3011from " + (markerOn ? "\u672c\u5730\u00b7\u817e\u8baf" : "tencent"),
type: normType || "tvseries",
typeDescription: normType || "tvseries",
imageUrl: a.imageUrl || "",
episodes: (a.episodes || []).map(function (ep) {
var parts = String(ep.episodeId || "").split("|");
var url = parts.length === 2 ? "https://v.qq.com/x/cover/" + parts[0] + "/" + parts[1] + ".html" : "";
return { episodeId: mintEpisodeId(map, "tx:" + ep.episodeId), episodeTitle: "\u3010qq\u3011" + ep.episodeTitle, url: url };
})
};
});
saveAnimeRegistry(animes);
return animes;
}).catch(function (e) {
console.log("[本地弹幕] 腾讯搜索失败: " + (e && e.message? e.message: e));
return null;
});
}

function youkuSearch(keyword) {
if (!youku) return Promise.resolve(null);
return youku.search(keyword).then(function (results) {
if (!results ||!results.length) return null;
var map = loadIdMap();
var amap = loadAnimeIdMap();
console.log("[本地弹幕] 优酷结果: " + results.map(function (x) { return x.animeTitle; }).join(" / "));
var animes = results.slice(0, 10).map(function (a) {
var m = String(a.animeTitle || "").match(/^(.+?)[\(\uff08]\u522b\u540d\uff1a(.+?)[\)\uff09]\s*$/);
var clean = m ? m[1] : a.animeTitle;
var aliases = m ? [m[2]] : [];
return {
__local: 1,
source: "youku",
animeId: mintAnimeId(amap, a.animeId),
cleanTitle: clean,
aliases: aliases,
animeTitle: clean + "(" + (a.year || "N/A") + ")\u3010" + (a.type || "\u52a8\u6f2b") + "\u3011from " + (markerOn ? "\u672c\u5730\u00b7\u4f18\u9177" : "youku"),
type: a.type || "tvseries",
typeDescription: a.type || "tvseries",
imageUrl: a.imageUrl || "",
episodes: (a.episodes || []).map(function (ep) {
var parts = String(ep.episodeId || "").split("|");
var url = parts.length === 2 ? "https://v.youku.com/v_show/id_" + parts[1] + ".html" : "";
return { episodeId: mintEpisodeId(map, "yk:" + ep.episodeId), episodeTitle: "\u3010youku\u3011" + ep.episodeTitle, url: url };
})
};
});
saveAnimeRegistry(animes);
return animes;
}).catch(function (e) {
console.log("[本地弹幕] 优酷搜索失败: " + (e && e.message? e.message: e));
return null;
});
}

function relaySearch(keyword) {
var p = "/v2/search/episodes?anime=" + encodeURIComponent(keyword);
return fetchRelay(encodeURIComponent(p), 8000).then(function (j) {
if (j && j.success && j.animes && j.animes.length) {
if (markerOn) {
j.animes.forEach(function (a) { a.animeTitle = "\u3010\u672c\u5730\u3011" + a.animeTitle;});
}
return j.animes;
}
return null;
}).catch(function () { return null;});
}

var REMOTE_KEY = "danmu_remote_ids_v1";
function loadRemoteIds() {
try { return JSON.parse($persistentStore.read(REMOTE_KEY) || "{}");} catch (e) { return {};}
}
function saveRemoteIds(animes, withEpisodes) {
var reg = loadRemoteIds();
reg.animes = reg.animes || {};
reg.episodes = reg.episodes || {};
animes.forEach(function (a) {
if (a.animeId) reg.animes[String(a.animeId)] = 1;
if (withEpisodes) (a.episodes || []).forEach(function (ep) { if (ep.episodeId) reg.episodes[String(ep.episodeId)] = 1; });
});
["animes", "episodes"].forEach(function (k) {
var ks = Object.keys(reg[k]);
while (ks.length > 3000) { delete reg[k][ks.shift()]; }
});
$persistentStore.write(JSON.stringify(reg), REMOTE_KEY);
}
function fetchServerSearch() {
return new Promise(function (resolve) {
$httpClient.get({ url: url, timeout: 4000, node: "DIRECT", policy: "DIRECT" }, function (err, resp, data) {
if (err || !data) { resolve(null); return; }
try {
var body = JSON.parse(data);
resolve(body && body.animes && body.animes.length ? body.animes : null);
} catch (e) { resolve(null); }
});
});
}

function doSearch(keyword, light) {
Promise.all([biliSearch(keyword), tencentSearch(keyword), youkuSearch(keyword), mergeOn ? fetchServerSearch() : Promise.resolve(null)]).then(function (quad) {
var localB = quad[0], localT = quad[1], localY = quad[2], remote = quad[3];
var local = null;
if (localB || localT || localY) local = (localB || []).concat(localT || []).concat(localY || []);
if (local || remote) {
var out = [];
if (local) out = out.concat(local);
if (remote) { saveRemoteIds(remote, !light); out = out.concat(remote); }
var label = (localB ? "bilibili" : "") + (localT ? (localB ? "+tencent" : "tencent") : "") + (localY ? ((localB || localT) ? "+youku" : "youku") : "") + (remote ? (local ? "+server" : "server") : "");
emitSearch(out, label || "server", light);
return;
}
relaySearch(keyword).then(function (animes2) {
if (animes2) { emitSearch(animes2, "弹弹play"); return;}
console.log("[本地弹幕] 本地无结果，放行回源");
passThrough();
});
});
}

var mSearch = rest.match(/^\/api\/v2\/search\/episodes\?(.+)$/);
  var mSearchAnime = rest.match(/^\/api\/v2\/search\/anime\?(.+)$/);
var mComment = rest.match(/^\/api\/v2\/comment\/(\d+)/);
var mMatch = rest.match(/^\/api\/v2\/match/);
var mBangumi = rest.match(/^\/api\/v2\/bangumi\/([0-9A-Za-z]+)/);

if (mSearch || mSearchAnime) {
var qs = (mSearch || mSearchAnime)[1];
var kw = "";
qs.split("&").forEach(function (kv) {
var p = kv.split("=");
if (p[0] === "anime" || p[0] === "keyword") kw = decodeURIComponent(p.slice(1).join("=") || "");
});
kw = kw.replace(/\u3010\u672c\u5730\u3011/g, "")
  .replace(/\((?:19|20)\d{2}\)|\(N\/A\)/g, "")
  .replace(/\u3010[^\u3011]*\u3011\s*from\s+\S+\s*$/i, "")
  .replace(/\s*from\s+\S+\s*$/i, "")
  .trim();
if (!kw) { passThrough(); return;}
doSearch(kw, !!mSearchAnime);
return;
}

if (mComment) {
var numId = mComment[1];
var remoteIds = loadRemoteIds();
if (remoteIds.episodes && remoteIds.episodes[numId]) { passThrough(); return;}
var map = loadIdMap();
var localEp = map[numId];
if (localEp) {
var src = null, srcName = "";
if (localEp.indexOf("ss") === 0) { src = bili; srcName = "B站"; }
else if (localEp.indexOf("yk:") === 0) { src = youku; localEp = localEp.slice(3); srcName = "优酷"; }
else if (localEp.indexOf("tx:") === 0) { src = tencent; localEp = localEp.slice(3); srcName = "腾讯"; }
else if (localEp.indexOf("|") > 0) { src = tencent; srcName = "腾讯"; }
if (!src) { passThrough(); return; }
src.getComments(localEp).then(function (list) {
var comments = (list || []).map(function (c, i) {
var f = String(c.p || "").split(",");
var t = parseFloat(f[0]) || 0;
return { cid: i + 1, p: t.toFixed(2) + "," + (f[1] || "1") + "," + (f[2] || "16777215") + "," + (f[3] || "[bilibili]"), m: c.m, t: t};
});
console.log("[本地弹幕] " + srcName + "弹幕返回 " + comments.length + " 条");
doneJSON({ errorCode: 0, success: true, errorMessage: "", count: comments.length, comments: comments});
}).catch(function (e) {
console.log("[本地弹幕] 本地弹幕失败，放行: " + (e && e.message? e.message: e));
passThrough();
});
return;
}
// 不是本地 ID：试弹弹play 中转（阶段一通道），失败放行
var cpath = "/v2/comment/" + numId + "?from=0&withRelated=true&chConvert=0";
fetchRelay(encodeURIComponent(cpath), 8000).then(function (j) {
if (j && j.success && j.comments) {
doneJSON({ errorCode: 0, success: true, errorMessage: "", count: j.count || j.comments.length, comments: j.comments});
} else passThrough();
}).catch(function () { passThrough();});
return;
}

if (mBangumi) {
var reg = loadAnimeRegistry();
var entry = reg[mBangumi[1]];
if (entry && entry.episodes && entry.episodes.length) {
var aidNum = parseInt(mBangumi[1], 10);
var aid = aidNum ? aidNum : mBangumi[1];
console.log("[本地弹幕] 本地 bangumi: " + entry.animeTitle + " 共" + entry.episodes.length + "集");
doneJSON({
errorCode: 0, success: true, errorMessage: "",
bangumi: {
animeId: aid, bangumiId: mBangumi[1], animeTitle: entry.animeTitle,
imageUrl: entry.imageUrl || "", isOnAir: true, airDay: 1, isFavorited: false, rating: 0,
type: entry.type, typeDescription: entry.typeDescription,
seasons: [{ id: "season-" + aid, airDate: "", name: "Season 1", episodeCount: entry.episodes.length }],
episodes: entry.episodes.map(function (ep, i) {
return { seasonId: "season-" + aid, episodeId: ep.episodeId, episodeTitle: ep.episodeTitle, episodeNumber: String(i + 1), airDate: "", url: ep.url || "" };
})
}
});
} else passThrough();
return;
}

if (mMatch) {
var body = {};
try { body = JSON.parse($request.body || "{}");} catch (e) { body = {};}
var rawName = body.fileName || body.animeTitle || "";
var pf = parseFileName(rawName);
if (pf.preferredPlatform && !/bilibili/i.test(pf.preferredPlatform)) { passThrough(); return;}
var parsed = extractTitleSeasonEpisode(pf.cleanFileName);
var title = parsed.title;
if (!title) { passThrough(); return;}
Promise.all([biliSearch(title), tencentSearch(title), youkuSearch(title)]).then(function (triple) {
var animes = (triple[0] || []).concat(triple[1] || []).concat(triple[2] || []);
var cleanAnimes = (animes || []).map(function (a) {
var c = {};
for (var k in a) c[k] = a[k];
c.animeTitle = a.cleanTitle || String(a.animeTitle || "");
return c;
});
var res = matchAniAndEpCore(parsed.season, parsed.episode, parsed.year, cleanAnimes, title);
if (res) {
var hit = res.anime, ep = res.episode;
console.log("[本地弹幕] 本地匹配(danmu_api逻辑): " + hit.animeTitle + " -> " + ep.episodeTitle);
doneJSON({
errorCode: 0, success: true, errorMessage: "", isMatched: true,
matches: [{
episodeId: ep.episodeId, animeId: hit.animeId,
animeTitle: (function () { var full = (animes || []).filter(function (x) { return x.animeId === hit.animeId; })[0]; return full ? full.animeTitle : hit.animeTitle; })(), episodeTitle: ep.episodeTitle,
type: hit.type, typeDescription: hit.typeDescription, shift: 0, imageUrl: hit.imageUrl || "", url: ep.url || ""
}]
});
return;
}
console.log("[本地弹幕] 本地核心匹配未命中，放行回源");
passThrough();
});
return;
}

passThrough();
})();
