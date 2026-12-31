.pragma library

// Everything the panel decides, kept out of QML so node can test it
// (tests/model.test.mjs). Input is the snapshot of layer/contract; every
// value in it is treated as untrusted text. `tr` is { t(key), tn(key, count),
// num(value, decimals) }.

var CONTRACT = 1
var STALE_MS = 45000
var MAX_BYTES = 1048576

// ------------------------------------------------------------- reading

function str(value, max) {
  if (typeof value !== "string") return null
  // Control characters and bidirectional overrides never reach the screen.
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, " ").slice(0, max)
}

function int(value) {
  return typeof value === "number" && isFinite(value) && value >= 0 ? Math.floor(value) : null
}

function bool(value) {
  return typeof value === "boolean" ? value : null
}

function ident(value) {
  return typeof value === "string" && /^[A-Za-z0-9._-]{1,80}$/.test(value) ? value : ""
}

function safeUrl(value) {
  return typeof value === "string" && value.length <= 400 && /^https?:\/\/[^\s\u0000-\u001f]+$/.test(value) ? value : ""
}

function obj(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {}
}

function list(value, max) {
  return Array.isArray(value) ? value.slice(0, max).map(obj) : []
}

function computer(c) {
  return {
    id: ident(c.id), name: str(c.name, 64) || "", here: c.here === true,
    os: str(c.os, 20), cpus: int(c.cpus), mem: int(c.mem_gb), link: str(c.link, 40)
  }
}

function root(r) {
  var off = r.reachable !== true || r.state === "off"
  var questions = list(r.questions, 5)
  var total = int(r.questions_total)
  if (total === null && questions.length > 0) total = questions.length
  var oldest = int(r.oldest_question_at)
  if (oldest === null) {
    var asked = questions.map(function(q) { return int(q.asked_at) }).filter(function(at) { return at !== null })
    if (asked.length > 0) oldest = Math.min.apply(null, asked)
  }
  return {
    id: ident(r.id), name: str(r.name, 64) || ident(r.id), home: r.home === true,
    computer: ident(r.computer), off: off,
    // Only shown for a root that is off, where it also stands still.
    seenAt: off ? int(r.seen_at) : null, offReason: str(r.off_reason, 200), working: int(r.working),
    questions: total, oldestAt: oldest, release: str(r.release, 80), behind: bool(r.behind),
    network: str(r.network, 80), world: str(r.world, 40), models: int(r.models),
    url: safeUrl(r.url), mainUrl: safeUrl(r.main_url)
  }
}

// Where "open" leads: the root's own MAIN; its page while the home root knows no MAIN of it.
function rootUrl(r) {
  return r.mainUrl || r.url
}

function clean(raw) {
  var counts = obj(raw.counts)
  var tokens = raw.tokens ? obj(raw.tokens) : null
  var links = obj(raw.links)
  var health = obj(raw.health)
  var panel = list(health.checks, 16).filter(function(c) { return c.id === "panel" })[0]
  return {
    at: int(raw.at),
    counts: {
      roots: int(counts.roots), answering: int(counts.answering),
      working: int(counts.working), asking: int(counts.asking), askingUnknown: int(counts.asking_unknown)
    },
    computers: list(raw.computers, 32).map(computer),
    roots: list(raw.roots, 64).map(root).filter(function(r) { return r.id !== "" }),
    tokensToday: tokens ? int(tokens.today) : null,
    tokensAt: tokens ? int(tokens.at) : null,
    tokensPartial: !!tokens && list(tokens.computers, 32).some(function(c) { return int(c.today) === null }),
    links: { page: safeUrl(links.page), trunk: safeUrl(links.trunk) },
    health: {
      ok: int(health.ok), total: int(health.total),
      paused: Array.isArray(health.paused) && health.paused.indexOf("panel") !== -1,
      pausedNote: panel ? str(panel.note, 200) || "" : ""
    }
  }
}

// { status: "ok" | "nodata" | "mismatch", doc, contract }
function parse(text) {
  var none = { status: "nodata", doc: null, contract: null }
  if (!text || text.length > MAX_BYTES) return none
  var raw
  try { raw = JSON.parse(text) } catch (e) { return none }
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !("contract" in raw)) return none
  if (raw.contract !== CONTRACT) {
    return { status: "mismatch", doc: null, contract: str(String(raw.contract), 12) }
  }
  if (int(raw.at) === null || !Array.isArray(raw.roots) || !Array.isArray(raw.computers)) return none
  var doc = clean(raw)
  if (doc.counts.roots === null || doc.counts.answering === null) return none
  return { status: "ok", doc: doc, contract: CONTRACT }
}

// ---------------------------------------------------------------- state

function isStale(doc, now) {
  return now - doc.at > STALE_MS
}

// Milliseconds until a fresh snapshot turns stale.
function staleIn(doc, now) {
  return Math.max(0, doc.at + STALE_MS - now)
}

// "ok" | "stale" | "paused" | "mismatch" | "nodata"
function mode(parsed, now) {
  if (parsed.status !== "ok") return parsed.status
  if (parsed.doc.health.paused) return "paused"
  return isStale(parsed.doc, now) ? "stale" : "ok"
}

// The bar mark: what it says, whether it warns, dots or dims.
function bar(parsed, now) {
  if (mode(parsed, now) !== "ok") return { warn: true, text: "⚠ v" + CONTRACT, dot: false, dim: false }
  var c = parsed.doc.counts
  var asking = c.asking > 0
  return {
    warn: false,
    text: c.answering + "/" + c.roots + (c.working > 0 ? " · " + c.working : ""),
    dot: asking,
    // calm only when nothing asks and nothing is unknown
    dim: c.asking === 0 && c.askingUnknown === 0 && c.working === 0 && c.answering === c.roots
  }
}

// ---------------------------------------------------------------- words

function fill(text) {
  var args = arguments
  return String(text).replace(/%([1-9])/g, function(match, i) { return args[i] === undefined ? match : String(args[i]) })
}

function count(tr, key, n, second) {
  return fill(tr.tn(key, n), tr.num(n, 0), second)
}

function age(ms, tr) {
  if (ms === null) return tr.t("age.unknown")
  var s = Math.floor(Math.max(0, ms) / 1000)
  if (s < 1) return tr.t("age.now")
  if (s < 60) return fill(tr.t("age.s"), tr.num(s, 0))
  if (s < 3600) return fill(tr.t("age.min"), tr.num(Math.floor(s / 60), 0))
  if (s < 86400) return fill(tr.t("age.h"), tr.num(Math.floor(s / 3600), 0))
  return fill(tr.t("age.d"), tr.num(Math.floor(s / 86400), 0))
}

function since(at, now, tr) {
  return age(at === null ? null : now - at, tr)
}

function tokens(n, tr) {
  if (n < 1000) return tr.num(n, 0)
  if (n < 999950) return tr.num(n / 1000, 1) + "k"
  if (n < 999950000) return tr.num(n / 1000000, 1) + "M"
  return tr.num(n / 1000000000, 1) + "B"
}

function tooltip(parsed, now, tr) {
  var m = mode(parsed, now)
  var head = tr.t("tip.name")
  if (m === "stale") return head + "\n" + fill(tr.t("tip.stale"), since(parsed.doc.at, now, tr))
  if (m !== "ok") return head + "\n" + tr.t("tip." + m)
  var c = parsed.doc.counts
  var lines = [head, fill(tr.t("tip.roots"), tr.num(c.answering, 0), tr.num(c.roots, 0))]
  lines.push(c.working === null ? tr.t("tip.working.unknown") : count(tr, "tip.working", c.working))
  if (c.asking > 0) lines.push(count(tr, "tip.asking", c.asking))
  if (c.askingUnknown > 0) lines.push(count(tr, "tip.asking.unknown", c.askingUnknown))
  return lines.join("\n")
}

function pill(doc, now, time, tr) {
  if (isStale(doc, now)) return fill(tr.t("pill.stale"), since(doc.at, now, tr))
  if (doc.counts.working === null) return fill(tr.t("pill.working.unknown"), time)
  return count(tr, "pill.working", doc.counts.working, time)
}

// ----------------------------------------------------------------- list

// Computers with roots, this one first; each computer's home root first.
function groups(doc) {
  var computers = doc.computers.slice().sort(function(a, b) { return (b.here ? 1 : 0) - (a.here ? 1 : 0) })
  var known = {}
  computers.forEach(function(c) { known[c.id] = true })
  computers.push({ id: "", name: "", here: false, os: null, cpus: null, mem: null, link: null, unknown: true })
  return computers.map(function(c) {
    var roots = doc.roots.filter(function(r) { return c.unknown ? !known[r.computer] : r.computer === c.id })
    roots.sort(function(a, b) { return (b.home ? 1 : 0) - (a.home ? 1 : 0) })
    return { computer: c, roots: roots }
  }).filter(function(g) { return g.roots.length > 0 })
}

function order(list_) {
  var ids = []
  list_.forEach(function(g) { g.roots.forEach(function(r) { ids.push(r.id) }) })
  return ids
}

// The cursor after `delta` steps, held at both ends.
function move(ids, current, delta) {
  if (ids.length === 0) return ""
  var at = ids.indexOf(current)
  if (at < 0) return ids[0]
  return ids[Math.max(0, Math.min(ids.length - 1, at + delta))]
}

// Keys 1-9.
function pick(ids, key, current) {
  var n = "123456789".indexOf(key)
  return key.length === 1 && n >= 0 && n < ids.length ? ids[n] : current
}

function computerName(c, tr) {
  if (c.unknown) return tr.t("group.unknown")
  return c.here ? tr.t("group.here") : c.name
}

function hardware(c, tr) {
  var parts = []
  if (c.cpus !== null) parts.push(count(tr, "group.cores", c.cpus))
  if (c.link && !c.here) parts.push(c.link)
  else if (c.mem !== null) parts.push(fill(tr.t("group.mem"), tr.num(c.mem, 0)))
  return parts.join(" · ")
}

function asks(r) {
  return r.questions > 0
}

// "working" | "quiet" | "off" | "unknown"
function rootState(r) {
  if (r.off) return "off"
  if (r.working === null) return "unknown"
  return r.working > 0 ? "working" : "quiet"
}

function stateWord(r, tr) {
  var s = rootState(r)
  return s === "working" ? count(tr, "state.working", r.working) : tr.t("state." + s)
}

// The one line under a root's name.
function line(r, now, tr) {
  if (r.off) {
    var seen = r.seenAt === null ? tr.t("line.seen.unknown") : fill(tr.t("line.seen"), since(r.seenAt, now, tr))
    return seen + " · " + (r.offReason || tr.t("line.reason.none"))
  }
  var parts = []
  if (r.home) parts.push(tr.t("line.home"))
  else if (r.behind === true) parts.push(tr.t("line.behind"))
  if (r.questions === null) parts.push(tr.t("line.ask.unknown"))
  else if (r.questions === 1) parts.push(fill(tr.t("line.ask.one"), since(r.oldestAt, now, tr)))
  else if (r.questions > 1) parts.push(count(tr, "line.ask.many", r.questions, since(r.oldestAt, now, tr)))
  if (parts.length === 0) parts.push(tr.t(r.behind === false ? "line.current" : "line.release.unknown"))
  return parts.join(" · ")
}

// Label and value rows of an opened root; `c` is its computer, or null.
function details(r, c, now, tr) {
  var unknown = tr.t("detail.unknown")
  var machine = unknown
  if (c && !c.unknown) {
    var parts = [computerName(c, tr), c.os]
    if (c.cpus !== null) parts.push(count(tr, "group.cores", c.cpus))
    if (c.mem !== null) parts.push(fill(tr.t("group.mem"), tr.num(c.mem, 0)))
    machine = parts.filter(function(p) { return !!p }).join(", ")
  }
  var release = r.release || unknown
  if (r.behind === true) release = fill(tr.t("detail.behind"), release)
  var questions = unknown
  if (r.questions === 0) questions = tr.t("detail.questions.none")
  else if (r.questions > 0) questions = count(tr, "detail.questions.waiting", r.questions, since(r.oldestAt, now, tr))
  return [
    { label: tr.t("detail.computer"), value: machine },
    { label: tr.t("detail.release"), value: release },
    { label: tr.t("detail.network"), value: r.network || unknown },
    { label: tr.t("detail.world"), value: r.world || unknown },
    { label: tr.t("detail.models"), value: r.models === null ? unknown : tr.num(r.models, 0) },
    { label: tr.t("detail.questions"), value: questions }
  ]
}

// --------------------------------------------------------------- footer

function tokenLine(doc, now, tr) {
  var at = doc.tokensAt
  // a count from another day says nothing about today
  if (at !== null && new Date(at).toDateString() !== new Date(now).toDateString()) return tr.t("foot.tokens.notyet")
  if (doc.tokensToday === null) return tr.t("foot.tokens.unknown")
  var line = fill(tr.t(doc.tokensPartial ? "foot.tokens.partial" : "foot.tokens"), tokens(doc.tokensToday, tr))
  return at !== null && now - at > 3600000 ? line + " · " + fill(tr.t("foot.tokens.counted"), since(at, now, tr)) : line
}

function healthLine(doc, now, tr) {
  var h = doc.health
  var n = function(v) { return v === null ? "?" : tr.num(v, 0) }
  return {
    text: fill(tr.t(isStale(doc, now) ? "foot.stale" : "foot.fresh"), since(doc.at, now, tr), n(h.ok), n(h.total)),
    good: !isStale(doc, now) && h.ok !== null && h.ok === h.total
  }
}

// ----------------------------------------------------------------- look

function snapshotPath(setting, stateHome, home) {
  var path = typeof setting === "string" ? setting : ""
  if (path === "") return (stateHome || home + "/.local/state") + "/yggdrasil/layer/v1.json"
  return path.indexOf("~/") === 0 ? home + path.slice(1) : path
}

function homeFile(setting, home) {
  var path = typeof setting === "string" ? setting : ""
  return path.indexOf("~/") === 0 ? home + path.slice(1) : path
}

function svgUrl(svg, color) {
  if (!svg || svg.length > 65536 || svg.indexOf("<svg") < 0) return ""
  return "data:image/svg+xml;utf8," + encodeURIComponent(svg.split("currentColor").join(color))
}

// The amber of "asks you": the theme's caution color when it is an amber. Some
// themes keep a green there (Osaka Jade does), which would read as "fine".
function amber(warning, background) {
  var w = rgb(warning)
  var max = Math.max(w[0], w[1], w[2]), spread = max - Math.min(w[0], w[1], w[2])
  // Amber hues (20° to 64°) all have red as the strongest channel, or nearly.
  if (spread > 0.35 * max) {
    var hue = 60 * (max === w[0] ? (w[1] - w[2]) / spread : max === w[1] ? (w[2] - w[0]) / spread + 2 : (w[0] - w[1]) / spread + 4)
    if (hue >= 20 && hue <= 64) return warning
  }
  var b = rgb(background)
  return 0.299 * b[0] + 0.587 * b[1] + 0.114 * b[2] > 128 ? "#9a6208" : "#e5c736"
}

function rgb(color) {
  var hex = String(color).slice(-6)
  return [0, 2, 4].map(function(i) { return parseInt(hex.slice(i, i + 2), 16) || 0 })
}
