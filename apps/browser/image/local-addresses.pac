// Chrome's proxy script in the browser box (policies.json carries it as a data URL): an address that is, or whose name resolves to, a
// loopback, private, link-local or unspecified address goes to a proxy nothing listens on, which Chrome then refuses to load; every
// other address goes direct, as it would with no script. Chrome never asks this script about localhost, 127.0.0.0/8, 169.254.0.0/16,
// [::1] or fe80::/10 (its implicit bypass rules), so policies.json's URLBlocklist names the addresses there that matter.
var REFUSED = "PROXY 127.0.0.1:9";

function FindProxyForURL(url, host) {
  var name = String(host).toLowerCase();
  if (name.charAt(0) === "[") {
    name = name.slice(1, -1);
  }
  var addresses = ipv4(name) !== null || ipv6(name) !== null ? [name] : resolved(name);
  for (var i = 0; i < addresses.length; i++) {
    if (isLocal(addresses[i])) {
      return REFUSED;
    }
  }
  return "DIRECT";
}

// Every address the name resolves to, IPv6 included; none when it doesn't resolve, which the page's own lookup then reports.
function resolved(name) {
  var found;
  try {
    found = typeof dnsResolveEx === "function" ? dnsResolveEx(name) : dnsResolve(name);
  } catch (error) {
    found = "";
  }
  return found ? String(found).split(";") : [];
}

function isLocal(address) {
  var four = ipv4(address);
  if (four !== null) {
    return isLocal4(four);
  }
  var six = ipv6(address);
  return six === null ? false : isLocal6(six);
}

// 0.0.0.0/8, 10/8, 127/8, 169.254/16, 172.16/12 and 192.168/16.
function isLocal4(o) {
  return o[0] === 0 || o[0] === 10 || o[0] === 127 || (o[0] === 169 && o[1] === 254) || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
}

// :: and ::1, fc00::/7, fe80::/10 and the old fec0::/10, and an IPv4 address carried inside one (::ffff:0:0/96, ::/96, 64:ff9b::/96).
function isLocal6(h) {
  var zeros = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
  if (zeros && (h[5] === 0xffff || h[5] === 0)) {
    return h[5] === 0 && h[6] === 0 && h[7] <= 1 ? true : isLocal4(embedded(h));
  }
  if (h[0] === 0x64 && h[1] === 0xff9b && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) {
    return isLocal4(embedded(h));
  }
  return (h[0] & 0xfe00) === 0xfc00 || (h[0] & 0xffc0) === 0xfe80 || (h[0] & 0xffc0) === 0xfec0;
}

function embedded(h) {
  return [h[6] >> 8, h[6] & 0xff, h[7] >> 8, h[7] & 0xff];
}

// Four octets for a dotted IPv4 address, as Chrome writes a host; null for anything else.
function ipv4(text) {
  var parts = text.split(".");
  if (parts.length !== 4) {
    return null;
  }
  var octets = [];
  for (var i = 0; i < 4; i++) {
    if (!/^[0-9]{1,3}$/.test(parts[i]) || Number(parts[i]) > 255) {
      return null;
    }
    octets.push(Number(parts[i]));
  }
  return octets;
}

// Eight 16-bit groups for an IPv6 address, "::" and a trailing dotted IPv4 address read; null for anything else.
function ipv6(text) {
  if (text.indexOf(":") === -1 || !/^[0-9a-f:.]+$/.test(text)) {
    return null;
  }
  var tail = [];
  var head = text;
  if (text.indexOf(".") !== -1) {
    var last = text.lastIndexOf(":");
    var four = ipv4(text.slice(last + 1));
    if (four === null) {
      return null;
    }
    tail = [(four[0] << 8) | four[1], (four[2] << 8) | four[3]];
    head = text.slice(0, last + 1);
    if (head.slice(-2) !== "::") {
      head = head.slice(0, -1);
    }
  }
  var halves = head.split("::");
  if (halves.length > 2) {
    return null;
  }
  var left = groups(halves[0]);
  var right = halves.length === 2 ? groups(halves[1]) : [];
  var need = 8 - tail.length;
  if (left === null || right === null || (halves.length === 1 ? left.length !== need : left.length + right.length > need - 1)) {
    return null;
  }
  var all = left.slice();
  while (all.length + right.length < need) {
    all.push(0);
  }
  return all.concat(right, tail);
}

function groups(text) {
  if (text === "") {
    return [];
  }
  var parts = text.split(":");
  var out = [];
  for (var i = 0; i < parts.length; i++) {
    if (!/^[0-9a-f]{1,4}$/.test(parts[i])) {
      return null;
    }
    out.push(parseInt(parts[i], 16));
  }
  return out;
}
