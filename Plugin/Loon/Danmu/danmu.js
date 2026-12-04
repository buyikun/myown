/*
* 构建 1204-6（2026-12-04）
* 弹幕本地优先 · 第二阶段：B 站源本地移植（danmu_api bilibili 源）
* 拦截发往「弹幕服务地址」的 search/match/comment 请求，先用手机本地网络
* 从 B 站直取弹幕（国内直连、居民 IP），B 站没有再试弹弹play 通道，
* 全部失败自动放行回原服务，不会比原来更差。
* 自动匹配按文件名中的季/集号（SxxExx）对号入座选季选集，
* 没有对应季或集号超出时不硬塞，自动回源。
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

        items.push({
          animeId: 'ss' + sid,
          seasonId: sid,
          animeTitle: title,
          type: extractMediaType(item.season_type_name)
        });
      }

      return Promise.all(items.map(function (entry) {
        return getPgcEpisodes(entry.seasonId).then(function (episodes) {
          return {
            animeId: entry.animeId,
            animeTitle: entry.animeTitle,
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

/* ============================================================
* 宿主层：Loon $httpClient 网络注入 + 请求拦截 + 源路由
* 本地源顺序：Bilibili（国内直连） -> 弹弹play 中转（海外，慢则跳过） -> 放行回源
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

function httpGetRaw(url, headers, dataType, timeoutSec) {
return new Promise(function (resolve, reject) {
var opts = { url: url, headers: headers || {}, timeout: timeoutSec || 15000, policy: "DIRECT"};
if (dataType) opts["data-type"] = dataType;
$httpClient.get(opts, function (err, resp, data) {
if (err) reject(new Error(String(err)));
else resolve({ status: resp && resp.status, data: data});
});
});
}

var biliNet = {
fetchText: function (url, headers) {
return httpGetRaw(url, headers, null, 15000).then(function (r) {
if (r.status!== 200) throw new Error("HTTP " + r.status + " " + url);
return typeof r.data === "string"? r.data: String(r.data || "");
});
},
fetchJson: function (url, headers) {
return biliNet.fetchText(url, headers).then(function (t) { return JSON.parse(t);});
},
fetchBase64: function (url, headers) {
return httpGetRaw(url, headers, "arraybuffer", 20000).then(function (r) {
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

var RELAY = "https://api.danmaku.weeblify.app/ddp/v1?path=";
function fetchRelay(relayPath, timeoutSec) {
return new Promise(function (resolve, reject) {
$httpClient.get({ url: RELAY + relayPath, timeout: timeoutSec || 10000, policy: "DIRECT"}, function (err, resp, data) {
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
var base = String(args.ApiBase || "https://danmu.joll.cc.cd/654321").replace(/\/+$/, "");
var url = ($request && $request.url) || "";
console.log("[本地弹幕] 构建 1204-6 | 脚本已触发: " + url + " | 配置地址=" + base + " 启用=" + enabled);
if (!enabled || url.indexOf(base)!== 0) {
if (enabled) console.log("[本地弹幕] 地址未对上，放行");
passThrough();
return;
}
var rest = url.slice(base.length);
var bili = createBilibiliSource(biliNet, { limit: 8000});

function emitSearch(animes, sourceName) {
console.log("[本地弹幕] 本地搜索(" + sourceName + ")命中 " + animes.length + " 条");
doneJSON({ errorCode: 0, success: true, errorMessage: "", hasMore: false, animes: animes});
}

function biliSearch(keyword) {
return bili.search(keyword).then(function (results) {
if (!results ||!results.length) return null;
var map = loadIdMap();
var animes = results.slice(0, 10).map(function (a, idx) {
return {
animeId: 900000 + idx,
animeTitle: (markerOn ? "\u3010\u672c\u5730\u3011" : "") + a.animeTitle,
type: a.type || "tvseries",
typeDescription: a.type || "tvseries",
episodes: (a.episodes || []).map(function (ep) {
return { episodeId: mintEpisodeId(map, ep.episodeId), episodeTitle: ep.episodeTitle};
})
};
});
return animes;
}).catch(function (e) {
console.log("[本地弹幕] B站搜索失败: " + (e && e.message? e.message: e));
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

function cnNum(t) {
if (!t) return null;
if (/^\d+$/.test(t)) return parseInt(t, 10);
var map = { "\u4e00": 1, "\u4e8c": 2, "\u4e09": 3, "\u56db": 4, "\u4e94": 5, "\u516d": 6, "\u4e03": 7, "\u516b": 8, "\u4e5d": 9 };
if (t === "\u5341") return 10;
if (t.charAt(0) === "\u5341" && map[t.charAt(1)]) return 10 + map[t.charAt(1)];
if (map[t.charAt(0)] && t.charAt(1) === "\u5341") return map[t.charAt(0)] * 10;
return map[t] || null;
}
function seasonOfTitle(t) {
var m = String(t || "").match(/\u7b2c\s*([0-9\u4e00\u4e8c\u4e09\u56db\u4e94\u516d\u4e03\u516b\u4e5d\u5341]+)\s*\u5b63/);
if (m) return cnNum(m[1]) || 1;
return 1;
}
function parseSE(raw) {
var m = String(raw || "").match(/[Ss](\d{1,2})\s*[Ee](\d{1,3})/);
if (m) return { season: parseInt(m[1], 10), episode: parseInt(m[2], 10) };
return null;
}
function pickBiliMatch(animes, rawName) {
if (!animes || !animes.length) return null;
var se = parseSE(rawName);
var wantDub = /\u65e5\u8bed|\u65e5\u914d/.test(rawName || "");
var scored = animes.map(function (a, i) {
var season = seasonOfTitle(a.animeTitle);
var dub = /\u65e5\u8bed\u7248|\u65e5\u914d\u7248/.test(a.animeTitle || "");
var score = i;
if (se) score += (season === se.season ? 0 : 1000);
if (dub && !wantDub) score += 100;
return { a: a, score: score, season: season };
}).sort(function (x, y) { return x.score - y.score; });
var best = scored[0];
if (se && best.season !== se.season) return null;
var eps = best.a.episodes || [];
if (!eps.length) return null;
var idx = 0;
if (se && se.episode >= 1) {
if (se.episode > eps.length) return null;
idx = se.episode - 1;
}
return { anime: best.a, episode: eps[idx], index: idx };
}

function doSearch(keyword) {
biliSearch(keyword).then(function (animes) {
if (animes) { emitSearch(animes, "bilibili"); return;}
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

if (mSearch || mSearchAnime) {
var qs = (mSearch || mSearchAnime)[1];
var kw = "";
qs.split("&").forEach(function (kv) {
var p = kv.split("=");
if (p[0] === "anime" || p[0] === "keyword") kw = decodeURIComponent(p.slice(1).join("=") || "");
});
if (!kw) { passThrough(); return;}
doSearch(kw);
return;
}

if (mComment) {
var numId = mComment[1];
var map = loadIdMap();
var biliEp = map[numId];
if (biliEp) {
bili.getComments(biliEp).then(function (list) {
var comments = (list || []).map(function (c, i) {
return { cid: i + 1, p: c.p, m: c.m};
});
console.log("[本地弹幕] B站弹幕返回 " + comments.length + " 条");
doneJSON({ errorCode: 0, success: true, errorMessage: "", count: comments.length, comments: comments});
}).catch(function (e) {
console.log("[本地弹幕] B站弹幕失败，放行: " + (e && e.message? e.message: e));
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

if (mMatch) {
var body = {};
try { body = JSON.parse($request.body || "{}");} catch (e) { body = {};}
var title = cleanTitle(body.fileName || body.animeTitle || "");
if (!title) { passThrough(); return;}
biliSearch(title).then(function (animes) {
var picked = pickBiliMatch(animes, body.fileName || body.animeTitle || "");
var hit = picked? picked.anime: null;
if (hit) {
var ep = picked.episode;
console.log("[本地弹幕] 本地匹配: " + hit.animeTitle + " 第" + (picked.index + 1) + "集");
doneJSON({
errorCode: 0, success: true, errorMessage: "", isMatched: true,
matches: [{
episodeId: ep.episodeId, animeId: hit.animeId,
animeTitle: hit.animeTitle.replace("\u3010\u672c\u5730\u3011", ""), episodeTitle: ep.episodeTitle,
type: hit.type, typeDescription: hit.typeDescription, shift: 0
}]
});
return;
}
relaySearch(title).then(function (animes2) {
if (animes2 && animes2.length && animes2[0].episodes && animes2[0].episodes.length) {
var a0 = animes2[0], e0 = a0.episodes[0];
doneJSON({
errorCode: 0, success: true, errorMessage: "", isMatched: true,
matches: [{
episodeId: e0.episodeId, animeId: a0.animeId,
animeTitle: a0.animeTitle.replace("\u3010\u672c\u5730\u3011", ""), episodeTitle: e0.episodeTitle,
type: a0.type, typeDescription: a0.typeDescription, shift: 0
}]
});
} else passThrough();
});
});
return;
}

passThrough();
})();
