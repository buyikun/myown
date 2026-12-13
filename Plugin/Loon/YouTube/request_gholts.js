// YouTube 请求处理（ad_break/initplayback/videoplayback/log_event）（自托管版）
// 原作者：Maasea / gholts，RuCu6 移植版脚本，内容未作逻辑改动，仅加此头注；
// 自托管于 buyikun/myown 仓库，供自有 Loon 插件 youtube.lpx 调用。
// Build: bun run build youtube
(() => {
  const CONFIG_KEY = "YouTubeConfig";
  const QUALITY_KEY = "YouTubeQuality";
  function readConfig(key = CONFIG_KEY, limit = Infinity) {
    // Propagate read errors; do not treat them as empty config.
    const stored = $persistentStore.read(key);
    if (typeof stored === "string" && stored.length > limit) return {};
    try {
      const value = JSON.parse(stored || "{}");
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  }
  function writeConfig(config) {
    return $persistentStore.write(JSON.stringify(config), CONFIG_KEY);
  }

  function concatBytes(chunks) {
    const result = new Uint8Array(chunks.reduce((n, b) => n + b.length, 0));
    let offset = 0;
    for (const bytes of chunks) {
      result.set(bytes, offset);
      offset += bytes.length;
    }
    return result;
  }
  function sameBytes(a, b) {
    return a === b || (a.length === b.length && a.every((value, i) => value === b[i]));
  }
  function varint(value) {
    const bytes = [];
    do {
      bytes.push((value % 128) | (value > 127 ? 128 : 0));
      value = Math.floor(value / 128);
    } while (value);
    return new Uint8Array(bytes);
  }

  function wireFields(bytes, fieldNumber) {
    const fields = [];
    let offset = 0;
    function read() {
      let value = 0,
        scale = 1;
      for (let i = 0; i < 5; i++) {
        if (offset >= bytes.length) throw new Error("Truncated protobuf varint");
        const byte = bytes[offset++];
        value += (byte & 127) * scale;
        if (!(byte & 128)) {
          if (value > 0xffffffff) throw new Error("Protobuf length/tag overflow");
          return value;
        }
        scale *= 128;
      }
      throw new Error("Invalid protobuf varint");
    }
    while (offset < bytes.length) {
      const start = offset,
        tag = read(),
        no = Math.floor(tag / 8),
        wire = tag % 8;
      if (!no) throw new Error("Invalid protobuf field");
      let payloadStart = offset;
      if (wire === 2) {
        const length = read();
        payloadStart = offset;
        offset += length;
      } else if (wire === 1) offset += 8;
      else if (wire === 5) offset += 4;
      else if (wire === 0) {
        let count = 0,
          byte;
        do {
          if (offset >= bytes.length || count++ === 10) throw new Error("Invalid protobuf integer");
          byte = bytes[offset++];
          if (count === 10 && byte > 1) throw new Error("Protobuf integer overflow");
        } while (byte & 128);
      } else throw new Error("Unsupported protobuf wire type " + wire);
      if (offset > bytes.length) throw new Error("Truncated protobuf field");
      if (fieldNumber !== undefined && no !== fieldNumber) continue;
      fields.push({
        no,
        wire,
        data: bytes.subarray(payloadStart, offset),
        raw: bytes.subarray(start, offset),
      });
    }
    return fields;
  }

  function readInteger(bytes) {
    let value = 0,
      scale = 1;
    for (const byte of bytes) {
      value += (byte & 127) * scale;
      scale *= 128;
    }
    return value;
  }

  function readOptions(defaults = {}) {
    return { ...defaults, ...parseArguments() };
  }
  // $argument is a string in Surge (JSON or key=value), an object in Loon ($argument.xxx).
  function parseArguments() {
    if (typeof $argument === "string") {
      const raw = $argument.trim();
      if (!raw) return {};
      if (raw.startsWith("{")) {
        if (raw.includes("{{{")) return {};
        try {
          return coerceValues(JSON.parse(raw));
        } catch {
          return {};
        }
      }
      const parsed = {};
      for (const part of raw.split("&")) {
        const eq = part.indexOf("=");
        if (eq <= 0) continue;
        const key = part.slice(0, eq).trim();
        const value = part.slice(eq + 1).trim();
        if (!key || value.includes("{{{")) continue;
        if (value === "true") parsed[key] = true;
        else if (value === "false") parsed[key] = false;
      }
      return parsed;
    }
    if ($argument && typeof $argument === "object") return coerceValues({ ...$argument });
    return {};
  }
  // Loon passes every value as a string; "false" must not stay truthy.
  function coerceValues(values) {
    const result = {};
    for (const [key, value] of Object.entries(values)) {
      if (typeof value !== "string") {
        result[key] = value;
        continue;
      }
      const text = value.trim().toLowerCase();
      if (text === "true") result[key] = true;
      else if (text === "false") result[key] = false;
      else if (text !== "" && !Number.isNaN(Number(text))) result[key] = Number(text);
      else result[key] = value;
    }
    return result;
  }

  function platformKey(request) {
    return Object.entries(request.headers ?? {}).some(
      ([name, value]) => name.toLowerCase() === "user-agent" && /music/i.test(value),
    )
      ? "youtubeMusic"
      : "youtube";
  }

  function keyCandidates(stored) {
    if (!stored) return [];
    return [stored, ...(Array.isArray(stored.previous) ? stored.previous.slice(0, 3) : [])].filter(
      (pair) =>
        pair &&
        typeof pair.clientKey === "string" &&
        typeof pair.encryptKey === "string" &&
        pair.clientKey.length > 0 &&
        pair.clientKey.length <= 5500 &&
        pair.encryptKey.length > 0 &&
        pair.encryptKey.length <= 5500,
    );
  }
  function clearKeys(platform, expected, purge = false) {
    if (platform === undefined || expected === undefined) return;
    const config = readConfig();
    if (!Object.hasOwn(config, platform)) return;
    if (JSON.stringify(config[platform]) === JSON.stringify(expected)) {
      const current = expected;
      const previous = purge
        ? []
        : keyCandidates(current)
            .slice(0, 3)
            .map(({ clientKey, encryptKey }) => ({
              clientKey,
              encryptKey,
            }));
      if (previous.length) {
        if (current.clientKey === undefined && current.encryptKey === undefined) return;
        config[platform] = { previous };
      } else delete config[platform];
      return writeConfig(config);
    }
  }

  function bytesField(bytes, number, unique = false) {
    let first;
    for (const field of wireFields(bytes, number)) {
      if (field.wire !== 2) continue;
      if (!unique) return field.data;
      if (first) return;
      first = field.data;
    }
    return first;
  }
  // Follow unique length-delimited fields; undefined if any hop is absent or repeated.
  function binaryAt(bytes, path) {
    let current = bytes;
    for (const no of path) {
      current = bytesField(current, no, true);
      if (!current) return;
    }
    return current;
  }

  function decodeBase64(value) {
    const normalized = value.replace(/[-_\s=]/g, (character) => (character === "-" ? "+" : character === "_" ? "/" : ""));
    // Validate the final character even when its six bits are ignored.
    const partial = normalized.length % 4 === 1;
    const bytes = Uint8Array.fromBase64(partial ? normalized + "A" : normalized);
    return partial ? bytes.subarray(0, -1) : bytes;
  }

  const QUALITY_LIMIT = 64 * 1024;
  function validQuality(value) {
    const record = value;
    return !!(
      record &&
      typeof record === "object" &&
      !Array.isArray(record) &&
      Number.isInteger(record.height) &&
      record.height > 0 &&
      record.height <= 0x7fffffff &&
      Array.isArray(record.itags) &&
      record.itags.length > 0 &&
      record.itags.length <= 256 &&
      record.itags.every((itag) => Number.isInteger(itag) && itag > 0 && itag <= 0xffffffff) &&
      new Set(record.itags).size === record.itags.length &&
      (record.premiumItags === undefined ||
        (Array.isArray(record.premiumItags) &&
          record.premiumItags.length <= record.itags.length &&
          new Set(record.premiumItags).size === record.premiumItags.length &&
          record.premiumItags.every((itag) => record.itags.includes(itag))))
    );
  }

  function setQuality(bytes, fields, quality) {
    // Manual selection + sticky resolution prevent ABR downgrades.
    // Without a matching catalogue, keep the higher-quality preference.
    const values = new Map(
        quality
          ? [
              [13, 0],
              [14, 2],
              [16, quality.height],
              [21, quality.height],
              [26, 3],
              [30, 0],
            ]
          : [
              [16, 4320],
              [26, 1],
              [30, 0],
            ],
      ),
      seen = new Set(),
      chunks = [];
    let changed = false;
    for (const field of fields) {
      const value = field.wire === 0 ? values.get(field.no) : undefined;
      if (value !== undefined) {
        if (readInteger(field.data) === value) chunks.push(field.raw);
        else {
          chunks.push(varint(field.no * 8), varint(value));
          changed = true;
        }
        seen.add(field.no);
      } else chunks.push(field.raw);
    }
    for (const [no, value] of values)
      if (!seen.has(no)) {
        chunks.push(varint(no * 8), varint(value));
        changed = true;
      }
    return changed ? concatBytes(chunks) : bytes;
  }
  function shouldPreserveQuality(fields) {
    for (const field of fields) {
      if (field.wire !== 0) continue;
      // Field 40: enabledTrackTypesBitfield (bit 1 = video; 1 = audio-only).
      if (field.no === 40 && (readInteger(field.data) & 2) === 0) return true;
      // Field 34: visibility (5 = muted inline feed preview).
      if (field.no === 34 && readInteger(field.data) === 5) return true;
    }
    return false;
  }
  function preferInitialQuality(bytes) {
    // Edit ClientAbrState (field 2); preserve encrypted data and signed config.
    const fields = wireFields(bytes);
    const states = fields.filter((field) => field.no === 2);
    const state = states[0];
    if (states.length !== 1 || state.wire !== 2) return bytes;
    const abr = wireFields(state.data);
    if (shouldPreserveQuality(abr)) return bytes;
    const output = setQuality(state.data, abr, undefined);
    return output === state.data
      ? bytes
      : concatBytes(
          fields.map((field) => (field === state ? concatBytes([varint(18), varint(output.length), output]) : field.raw)),
        );
  }
  function selectQuality(fields, url) {
    try {
      const match = /[?&]id=([^&]+)/.exec(url);
      if (!match) return;
      const config = fields.find((field) => field.no === 5 && field.wire === 2);
      if (!config) return;
      const quality = readConfig(QUALITY_KEY, QUALITY_LIMIT)[decodeURIComponent(match[1])];
      if (!validQuality(quality)) return;
      const signed = bytesField(config.data, 1, true);
      if (!signed?.length) return;
      // Copy complete allowed IDs; preserve signed config.
      const formats = [],
        premium = [];
      for (const field of wireFields(signed, 6)) {
        if (field.wire !== 2) continue;
        const itag = wireFields(field.data, 1).find((f) => f.wire === 0);
        if (!itag) continue;
        const id = readInteger(itag.data);
        if (!quality.itags.includes(id)) continue;
        formats.push(field.data);
        if (quality.premiumItags?.includes(id)) premium.push(field.data);
      }
      return formats.length
        ? {
            height: quality.height,
            formats: premium.length ? premium : formats,
          }
        : undefined;
    } catch {
      return undefined;
    }
  }
  function forceHighestQuality(bytes, url) {
    const fields = wireFields(bytes);
    // Respect explicit manual quality picks on the active video.
    if (fields.some((field) => field.no === 17 && field.wire === 2)) return bytes;
    const states = fields.filter((field) => field.no === 1);
    const state = states[0];
    if (states.length > 1 || (state && state.wire !== 2)) return bytes;
    const stateBytes = state?.data ?? new Uint8Array();
    const abr = wireFields(stateBytes);
    if (shouldPreserveQuality(abr)) return bytes;
    const quality = selectQuality(fields, url);
    const output = setQuality(stateBytes, abr, quality);
    if (!quality && output === stateBytes) return bytes;
    const chunks = [];
    for (const field of fields) {
      if (field === state && output !== stateBytes) chunks.push(varint(10), varint(output.length), output);
      else chunks.push(field.raw);
    }
    if (!state) chunks.push(varint(10), varint(output.length), output);
    if (quality) for (const format of quality.formats) chunks.push(varint(17 * 8 + 2), varint(format.length), format);
    return concatBytes(chunks);
  }

  function requestMain() {
    try {
      const path = $request.url.split("?")[0];
      let result;
      if (path.endsWith("/player/ad_break")) result = emptyPlayback();
      else if (path.endsWith("/log_event")) result = prepareLogEvent($request);
      else if (path.endsWith("/initplayback")) {
        // Redirect discovery uses bodyless GETs.
        if ($request.method !== "GET" && $request.method !== "HEAD") {
          const body = binaryRequestBody($request);
          const encrypted = body?.length ? bytesField(body, 3) : undefined;
          const encryptKey = encrypted && bytesField(encrypted, 5);
          if (body?.length && encryptKey?.length) {
            checkPlaybackKey(encryptKey, platformKey($request));
            if (readOptions().autoHd !== false) {
              const output = preferInitialQuality(body);
              if (output !== body) result = { body: output };
            }
          }
        }
      } else if (path.endsWith("/videoplayback")) {
        const options = readOptions();
        const body = options.autoHd === false ? undefined : binaryRequestBody($request);
        if (body?.length) {
          const output = forceHighestQuality(body, $request.url);
          if (output !== body) result = { body: output };
        }
      }
      $done(result ?? {});
    } catch (error) {
      console.log("YouTube request: " + error);
      $done();
    }
  }
  function binaryRequestBody(request) {
    const body = request.body;
    // JSC byte views may use another Uint8Array constructor.
    if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
    if (body instanceof ArrayBuffer || Object.prototype.toString.call(body) === "[object ArrayBuffer]")
      return new Uint8Array(body);
    if (typeof body === "string" && body.length) throw new Error("YouTube requires binary-body-mode for request bodies");
    if (body != null && typeof body.length === "number" && body.length > 0)
      throw new Error("YouTube unsupported request body type: " + Object.prototype.toString.call(body));
    const length = Object.entries(request.headers ?? {}).find(([name]) => name.toLowerCase() === "content-length")?.[1];
    if (Number(length) > 0)
      throw new Error("YouTube request body unavailable; requires-body must be enabled (body=" + typeof body + ")");
  }
  function emptyPlayback() {
    return {
      response: {
        status: 200,
        headers: { "Content-Type": "application/x-protobuf" },
        body: new Uint8Array(),
      },
    };
  }
  function prepareLogEvent(request) {
    const names = Object.keys(request.headers ?? {}).filter((name) => name.toLowerCase() === "x-youtube-hot-hash-data");
    if (!names.length || readConfig()[platformKey(request)]?.clientKey) return;
    const headers = { ...request.headers };
    for (const name of names) delete headers[name];
    return { headers };
  }
  function checkPlaybackKey(encryptKey, platform) {
    const expected = readConfig()[platform];
    for (const pair of keyCandidates(expected)) {
      try {
        if (sameBytes(encryptKey, decodeBase64(pair.encryptKey))) return true;
      } catch {
        // Keep other in-flight keys when one entry is malformed.
      }
    }
    clearKeys(platform, expected);
    return false;
  }

  requestMain();
})();
