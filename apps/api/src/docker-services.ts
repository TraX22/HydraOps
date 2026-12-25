/**
 * docker-services.ts — Docker (or Podman) on this computer, and the services HydraOps runs on it.
 *
 * HydraOps drives the engine itself, through its command line with arguments written here; no
 * agent ever reaches it (whoever drives Docker drives the computer: any folder can be mounted,
 * any privilege asked for). An agent can only propose a service of the catalog, and the user
 * approves it on a card.
 *
 * A service is a recipe: one of the catalog (services/<id>/service.json) or one of the user's
 * own, kept here ("My services"). It names an image, the port it answers on, the files it
 * needs, whether it goes out to the web. The format has no field for a privilege, a folder of
 * this computer, the engine's socket or the host's network: a service cannot ask for them,
 * whoever wrote its recipe. What the format gains later is a named feature (`requires`), so a
 * version of HydraOps that does not have it refuses the recipe instead of half-installing it.
 *
 * Where a service lives:
 *   - on `hydraops-internal`, a Docker network made with --internal: nothing on it reaches
 *     the internet, this computer (not even host.docker.internal, through which a container
 *     would reach HydraOps' own API on 127.0.0.1) or the LAN;
 *   - a service that searches the web goes out through `hydraops-egress`, a small proxy of
 *     ours on that network and on Docker's bridge, which lets through only public addresses
 *     on ports 80 and 443;
 *   - HydraOps reaches it through a relay of ours, `hydraops-svc-<id>-relay`, which publishes
 *     one port on 127.0.0.1 of this computer only and passes it on to the service (Docker
 *     publishes no port of a container that is only on an internal network).
 * Every container HydraOps makes carries the label org.hydraops.managed=1; nothing without it
 * is ever started, stopped, read or removed here.
 */
import { spawn } from "node:child_process";
import { promises as dnsPromises } from "node:dns";
import { createHash, randomBytes, randomInt } from "node:crypto";
import net from "node:net";
import path from "node:path";
import { keyStoreDir, readStore, writeStore, isConnectionHeaderName, isConnectionHeaderValue, secretRefsIn } from "@hydraops/config";

// ── The engine ──

/** The image of HydraOps' own small containers (the proxy, the relays, the file writer). */
export const HELPER_IMAGE = "node@sha256:c20202e30389495313c0525dea9595a486ff2b09dda6bdf40bf95706e2498a54"; // node:24-alpine
export const NETWORK = "hydraops-internal";
export const EGRESS = "hydraops-egress";
/** A second internal network, with addresses HydraOps chooses, where the proxy answers names at a fixed one. */
export const DNS_NETWORK = "hydraops-dns";
const DNS_SUBNETS = ["172.31.253.0/24", "10.253.53.0/24", "192.168.253.0/24"];
/**
 * The part of that network the engine hands out by itself: its upper half. The filter's fixed
 * address is in the lower one, so no service is ever given it. Without this, when the engine
 * starts every container at boot, a service can be handed the filter's address first, and the
 * filter then does not start ("Address already in use"): every service that goes out to the
 * web keeps running and reaches nothing.
 */
const dnsRange = (subnet: string) => subnet.replace(/\.0\/24$/, ".128/25");
/** The gateway stays where the engine puts it on a network with no range of its own: at the first address. */
const dnsGateway = (subnet: string) => subnet.replace(/\.0\/24$/, ".1");
/** Changes when the proxy's code does: a proxy made by an earlier version is replaced. */
const EGRESS_VERSION = "2";
const LABEL = "org.hydraops.managed=1";
const PROXY_PORT = 3128;
const RELAY_PORT = 8080;
const STATE_FILE = path.join(keyStoreDir, "docker-services.json");

interface Exec { code: number | null; out: string; err: string; timedOut: boolean; missing: boolean }

let engineBin: string | null = null;

/** Runs the engine's command with these arguments; never through a shell. */
function engine(args: string[], opts: { timeoutMs?: number; input?: string; bin?: string } = {}): Promise<Exec> {
  return new Promise((resolve) => {
    let out = "", err = "", timedOut = false, done = false;
    let child: ReturnType<typeof spawn>;
    try { child = spawn(opts.bin ?? engineBin ?? "docker", args, { windowsHide: true, stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"] }); }
    catch { resolve({ code: null, out: "", err: "", timedOut: false, missing: true }); return; }
    const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch { /* gone */ } }, opts.timeoutMs ?? 30_000);
    const finish = (code: number | null, missing = false) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code, out: out.trim(), err: err.trim(), timedOut, missing });
    };
    child.stdout!.on("data", (c: Buffer) => { if (out.length < 2_000_000) out += c.toString("utf8"); });
    child.stderr!.on("data", (c: Buffer) => { if (err.length < 200_000) err += c.toString("utf8"); });
    child.on("error", (e: any) => finish(null, e?.code === "ENOENT"));
    child.on("close", (code) => finish(code));
    if (opts.input !== undefined) { child.stdin!.on("error", () => {}); child.stdin!.end(opts.input); }
  });
}

/** What failed, in one line: the engine's own message, without its noise. */
function why(r: Exec): string {
  if (r.missing) return "the engine's command is not installed";
  if (r.timedOut) return "the engine did not answer in time";
  return (r.err || r.out || `exit code ${r.code}`).split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 300);
}

async function must(args: string[], opts: { timeoutMs?: number; input?: string } = {}): Promise<string> {
  const r = await engine(args, opts);
  if (r.code !== 0) throw new Error(`${args[0]} ${args[1] ?? ""}: ${why(r)}`.trim());
  return r.out;
}

export interface EngineStatus {
  available: boolean;
  /** "docker" or "podman": the command HydraOps uses. */
  engine?: string;
  version?: string;
  /** Docker Desktop (Windows, macOS) rather than an engine of this computer's own. */
  desktop?: boolean;
  reason?: "not_installed" | "not_running";
  detail: string;
}

/** Which engine there is, and whether it answers. HYDRA_DOCKER_BIN names the command; otherwise docker, then podman. */
export async function engineStatus(): Promise<EngineStatus> {
  const candidates = process.env.HYDRA_DOCKER_BIN ? [process.env.HYDRA_DOCKER_BIN] : ["docker", "podman"];
  let installed: string | null = null;
  for (const bin of candidates) {
    const v = await engine(["version", "--format", "{{.Server.Version}}"], { bin, timeoutMs: 15_000 });
    if (v.missing) continue;
    installed ??= bin;
    if (v.code === 0 && v.out) {
      engineBin = bin;
      const name = path.basename(bin).replace(/\.exe$/i, "").toLowerCase();
      const os = await engine(["info", "--format", "{{.OperatingSystem}}"], { bin, timeoutMs: 15_000 });
      const desktop = /docker desktop/i.test(os.out);
      return { available: true, engine: name.includes("podman") ? "podman" : "docker", version: v.out.split("\n")[0].slice(0, 40), desktop, detail: `${desktop ? "Docker Desktop" : name.includes("podman") ? "Podman" : "Docker Engine"} ${v.out.split("\n")[0]}` };
    }
  }
  if (!installed) return { available: false, reason: "not_installed", detail: "Neither docker nor podman is installed on this computer." };
  engineBin = installed;
  return { available: false, engine: path.basename(installed).replace(/\.exe$/i, ""), reason: "not_running", detail: `${installed} is installed but its engine does not answer: start Docker Desktop, or the docker service.` };
}

async function needEngine(): Promise<void> {
  const st = await engineStatus();
  if (!st.available) throw new ServiceError("no_engine", st.detail);
}

export class ServiceError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

// ── The network, the egress proxy and the relays ──

// The hardening every container of ours gets; a service adds its own limits.
const HARDENED = ["--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--label", LABEL];

/**
 * The proxy: CONNECT and plain HTTP, only to public IPv4 addresses on ports 80 and 443.
 *
 * It also answers names (DNS over UDP, A records), for the programs that resolve a site's name
 * themselves before they go out through a proxy: a crawler that checks the address is public, a
 * browser. A name is answered only when every address of it is public; the names of the user's
 * network, of this computer and of the other containers are not. A service that goes out to the
 * web could already reach any public site through the proxy, so this opens no other way out.
 */
export const EGRESS_SRC = `
const http=require('http'),net=require('net'),dns=require('dns').promises;
process.on('uncaughtException',()=>{});
const priv=ip=>{if(net.isIPv6(ip))return true;const p=ip.split('.').map(Number);return p[0]===10||p[0]===127||p[0]===0||(p[0]===172&&p[1]>=16&&p[1]<=31)||(p[0]===192&&p[1]===168)||(p[0]===169&&p[1]===254)||(p[0]===100&&p[1]>=64&&p[1]<=127)||(p[0]===192&&p[1]===0&&p[2]===0)||(p[0]===198&&(p[1]===18||p[1]===19))||p[0]>=224;};
const pick=async(host,port)=>{if(![80,443].includes(Number(port)))throw new Error('port');const a=net.isIP(host)?[{address:host}]:await dns.lookup(host,{all:true,family:4});if(!a.length||a.some(x=>priv(x.address)))throw new Error('private address');return a[0].address;};
const s=http.createServer(async(req,res)=>{try{const u=new URL(req.url);const ip=await pick(u.hostname,u.port||80);const up=http.request({host:ip,port:u.port||80,method:req.method,path:u.pathname+u.search,headers:{...req.headers,host:u.host}},r=>{res.writeHead(r.statusCode,r.headers);r.pipe(res);});up.on('error',()=>{if(!res.headersSent)res.writeHead(502);res.end();});req.pipe(up);}catch(e){res.writeHead(403);res.end('blocked by HydraOps: '+e.message);}});
s.on('connect',async(req,sock)=>{sock.on('error',()=>{});try{const i=req.url.lastIndexOf(':');const ip=await pick(req.url.slice(0,i),req.url.slice(i+1));const up=net.connect(Number(req.url.slice(i+1)),ip,()=>{sock.write('HTTP/1.1 200 OK\\r\\n\\r\\n');up.pipe(sock);sock.pipe(up);});up.on('error',()=>sock.destroy());sock.on('error',()=>up.destroy());}catch(e){sock.end('HTTP/1.1 403 Forbidden\\r\\n\\r\\nblocked by HydraOps: '+e.message);}});
s.listen(${PROXY_PORT},'0.0.0.0');
const dg=require('dgram').createSocket('udp4');dg.on('error',()=>{});dg.on('message',async(q,r)=>{try{if(q.length<17||q.length>512||(q[2]&0x80)||q.readUInt16BE(4)!==1)return;let o=12;const name=[];for(;;){const l=q[o];if(l===undefined||l>63)return;o++;if(!l)break;name.push(q.toString('latin1',o,o+l));o+=l;}if(o+4>q.length)return;const type=q.readUInt16BE(o),cls=q.readUInt16BE(o+2);o+=4;let ips=[],rcode=0;if(type===1&&cls===1){try{const a=await dns.lookup(name.join('.'),{all:true,family:4});if(!a.length||a.some(x=>priv(x.address)))rcode=3;else ips=a.map(x=>x.address).slice(0,8);}catch(e){rcode=e&&e.code==='ENOTFOUND'?3:2;}}const h=Buffer.alloc(12);h.writeUInt16BE(q.readUInt16BE(0),0);h.writeUInt16BE(0x8080|(q[2]&1?0x100:0)|rcode,2);h.writeUInt16BE(1,4);h.writeUInt16BE(ips.length,6);const parts=[h,q.subarray(12,o)];for(const ip of ips){const a=Buffer.alloc(16);a.writeUInt16BE(0xc00c,0);a.writeUInt16BE(1,2);a.writeUInt16BE(1,4);a.writeUInt32BE(30,6);a.writeUInt16BE(4,10);ip.split('.').forEach((n,i)=>{a[12+i]=Number(n);});parts.push(a);}dg.send(Buffer.concat(parts),r.port,r.address);}catch(e){}});dg.bind(53,'0.0.0.0');`;

/** A relay: TCP from its own port to the service's. The target comes in its environment, so the code is fixed. */
const RELAY_SRC = `const net=require('net');process.on('uncaughtException',()=>{});const h=process.env.RELAY_TARGET,p=Number(process.env.RELAY_TARGET_PORT);net.createServer(c=>{const u=net.connect(p,h);c.pipe(u);u.pipe(c);u.on('error',()=>c.destroy());c.on('error',()=>u.destroy());}).listen(${RELAY_PORT},'0.0.0.0');`;

async function inspect(name: string, kind: "container" | "network" | "volume" | "image"): Promise<any | null> {
  const r = await engine([kind, "inspect", name], { timeoutMs: 20_000 });
  if (r.code !== 0) return null;
  try { const a = JSON.parse(r.out); return Array.isArray(a) ? a[0] ?? null : a; } catch { return null; }
}
const isOurs = (obj: any) => obj?.Config?.Labels?.["org.hydraops.managed"] === "1" || obj?.Labels?.["org.hydraops.managed"] === "1";

async function ensureNetwork(): Promise<void> {
  const n = await inspect(NETWORK, "network");
  if (n) {
    if (n.Internal !== true || !isOurs(n)) throw new ServiceError("network_taken", `A network named ${NETWORK} exists and is not HydraOps' internal one; HydraOps does not use it.`);
    return;
  }
  await must(["network", "create", "--internal", "--label", LABEL, NETWORK]);
}

async function ensureImage(image: string, timeoutMs = 20 * 60_000): Promise<void> {
  if (await inspect(image, "image")) return;
  await must(["pull", "-q", image], { timeoutMs });
}

/**
 * The network where the proxy answers names, and the proxy's address on it. Null when it cannot
 * be made (every range is taken on this computer): services then run as before, without names.
 */
async function ensureDnsNetwork(): Promise<string | null> {
  let n = await inspect(DNS_NETWORK, "network");
  if (n && (n.Internal !== true || !isOurs(n))) return null;
  if (!n) {
    for (const subnet of DNS_SUBNETS) {
      const r = await engine(["network", "create", "--internal", "--subnet", subnet, "--gateway", dnsGateway(subnet), "--ip-range", dnsRange(subnet), "--label", LABEL, DNS_NETWORK], { timeoutMs: 30_000 });
      if (r.code === 0) break;
    }
    n = await inspect(DNS_NETWORK, "network");
    if (!n) return null;
  }
  let subnet = String(n.IPAM?.Config?.[0]?.Subnet ?? "");
  // A network an earlier version made hands out all of its addresses: it is made again.
  if (/^\d+\.\d+\.\d+\.0\/24$/.test(subnet) && !n.IPAM?.Config?.[0]?.IPRange && await remakeDnsNetwork(subnet)) subnet = String((await inspect(DNS_NETWORK, "network"))?.IPAM?.Config?.[0]?.Subnet ?? "");
  const m = /^(\d+\.\d+\.\d+)\.0\/24$/.exec(subnet);
  return m ? `${m[1]}.2` : null;
}

/**
 * Makes the names network again, on the same range, with the part the engine hands out kept
 * away from the filter's address (see dnsRange). The engine cannot change that on a network
 * that exists, so its containers are taken off it, it is removed and created, and they are put
 * back: the filter at its fixed address, the services wherever the engine places them. A
 * running service is without names for the second or two this takes. Nothing is done when a
 * container that is not HydraOps' is on the network, and if the network cannot be made again
 * the old one is put back as it was. False when it was left as it is.
 */
async function remakeDnsNetwork(subnet: string): Promise<boolean> {
  const ps = await engine(["ps", "-a", "--filter", `network=${DNS_NETWORK}`, "--format", "{{.Names}}"], { timeoutMs: 20_000 });
  if (ps.code !== 0) return false;
  const names = ps.out.split("\n").map((x) => x.trim()).filter(Boolean);
  for (const name of names) { const c = await inspect(name, "container"); if (!c || !isOurs(c)) return false; }
  const fixed = subnet.replace(/\.0\/24$/, ".2");
  const attach = async (withRange: boolean) => {
    const made = await engine(["network", "create", "--internal", "--subnet", subnet, ...(withRange ? ["--gateway", dnsGateway(subnet), "--ip-range", dnsRange(subnet)] : []), "--label", LABEL, DNS_NETWORK], { timeoutMs: 30_000 });
    if (made.code !== 0) return false;
    // The filter first: with the old kind of network its address must be taken before a service is given it.
    for (const name of [...names.filter((x) => x === EGRESS), ...names.filter((x) => x !== EGRESS)]) {
      const r = await engine(["network", "connect", ...(name === EGRESS ? ["--ip", fixed] : []), DNS_NETWORK, name], { timeoutMs: 30_000 });
      if (r.code !== 0) console.warn(`[api] services: ${name} could not be put back on the network ${DNS_NETWORK} (${why(r)})`);
    }
    return true;
  };
  for (const name of names) await engine(["network", "disconnect", "-f", DNS_NETWORK, name], { timeoutMs: 30_000 });
  const gone = await engine(["network", "rm", DNS_NETWORK], { timeoutMs: 30_000 });
  if (gone.code !== 0) {
    // Still there: its containers go back on it as they were.
    for (const name of [...names.filter((x) => x === EGRESS), ...names.filter((x) => x !== EGRESS)]) await engine(["network", "connect", ...(name === EGRESS ? ["--ip", fixed] : []), DNS_NETWORK, name], { timeoutMs: 30_000 });
    console.warn(`[api] services: the network ${DNS_NETWORK} could not be made again (${why(gone)}); it stays as it was`);
    return false;
  }
  if (await attach(true)) { console.log(`[api] services: the network ${DNS_NETWORK} was made again so that no service is given the filter's address (${names.length} container(s) put back)`); return true; }
  await attach(false);
  console.warn(`[api] services: the network ${DNS_NETWORK} could not be made with a range of its own; it was put back as it was`);
  return false;
}

/** The proxy, running; and the address where it answers names, when it does. */
async function ensureEgress(): Promise<string | null> {
  let c = await inspect(EGRESS, "container");
  if (c && !isOurs(c)) throw new ServiceError("name_taken", `A container named ${EGRESS} exists and is not HydraOps'.`);
  const dns = await ensureDnsNetwork();
  // A proxy an earlier version made does not answer names: it is replaced. The services reach it by its name.
  if (c && c.Config?.Labels?.["org.hydraops.egress"] !== EGRESS_VERSION) { await engine(["rm", "-f", EGRESS], { timeoutMs: 60_000 }); c = null; }
  if (c) {
    if (!c.State?.Running) await must(["start", EGRESS]);
    return dns && c.NetworkSettings?.Networks?.[DNS_NETWORK]?.IPAddress === dns ? dns : null;
  }
  await ensureImage(HELPER_IMAGE);
  await must(["run", "-d", "--name", EGRESS, "--restart", "unless-stopped", ...HARDENED, "--label", "org.hydraops.role=egress", "--label", `org.hydraops.egress=${EGRESS_VERSION}`,
    "--read-only", "--user", "1000:1000", "--memory", "128m", "--pids-limit", "128", HELPER_IMAGE, "node", "-e", EGRESS_SRC]);
  await must(["network", "connect", NETWORK, EGRESS]);
  if (!dns) return null;
  return (await engine(["network", "connect", "--ip", dns, DNS_NETWORK, EGRESS], { timeoutMs: 30_000 })).code === 0 ? dns : null;
}

// ── The catalog's recipes ──

export const SERVICE_ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const IMAGE_RE = /^[a-z0-9][a-z0-9._\/-]{0,200}(:[\w.-]{1,128})?@sha256:[0-9a-f]{64}$/;
const ENV_NAME_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;
/** An absolute path inside the container: "/", then names of letters, digits, "_", "." and "-", none of them "." or "..". */
const isAbsPath = (p: string) => p.length <= 200 && p.startsWith("/") && p.slice(1).replace(/\/$/, "").split("/").every((x) => /^[\w.-]+$/.test(x) && x !== "." && x !== "..");
// Capabilities a service may ask back, after every one is dropped: the ones images commonly
// need to step down to their own user. None of them reaches past the container.
const CAP_ALLOWED = new Set(["CHOWN", "SETUID", "SETGID", "DAC_OVERRIDE", "FOWNER", "NET_BIND_SERVICE", "KILL"]);
/**
 * What a service may set up in HydraOps when installed; each key names one setting.
 *  - web_search.searxng_url: the address of a SearXNG that web_search looks in.
 */
export const PROVIDES_KEYS = new Set<string>(["web_search.searxng_url"]);

/** Who wrote a recipe: the catalog (reviewed), the user by hand, or an agent (approved by the user on a card). */
export type RecipeOrigin = "catalog" | "user" | "agent";
/**
 * What a recipe may ask for beyond the base format, by name, and who may ask for it. A recipe
 * lists the ones it uses in `requires`. A name this version does not know means the recipe was
 * written for a newer HydraOps: it is refused, and the error says so. A feature that widens
 * what a container reaches is not given to every origin: an agent's recipe gets the narrow ones only.
 *  - gpu: the container is given this computer's graphics cards (`gpu: true`).
 *  - connection: the service is an MCP server, and installing it adds it to the user's
 *    connections (`connection: { path, headers, toolRisk }`). A recipe an agent wrote may offer
 *    one, but not classify its tools: nobody reviewed that server, so its connection is marked
 *    unreviewed and every call of its tools asks, until the user classifies them.
 */
export const RECIPE_FEATURES: Record<string, { origins: RecipeOrigin[] }> = {
  gpu: { origins: ["catalog", "user", "agent"] },
  connection: { origins: ["catalog", "user", "agent"] },
  // Files written out in the recipe itself (a recipe of the catalog names files of its folder instead).
  files: { origins: ["catalog", "user", "agent"] },
};
/** The classes a connection's tools can have (the ones a connection's entry takes in toolRisk). */
const TOOL_CLASSES = new Set(["neutral", "read", "acts", "both", "approve"]);
/** How the service is reached as a connection: a path on its port, headers that may name its secrets, and its tools' classes. */
export interface ServiceConnection { path: string; headers: Record<string, string>; toolRisk: Record<string, string>; /** "sse" for a server that only speaks the older MCP transport. */ transport?: "sse" }
/** The one value `provides` takes outside the catalog: the service's own port on this computer. */
const OWN_ADDRESS = "http://127.0.0.1:{{port}}";
/** Ids a recipe cannot take: they are words of the API's paths. */
const RESERVED_IDS = new Set(["mine", "proposed"]);
/** A recipe of the user's own may name its image by tag: the digest is read when it is downloaded, and recorded. */
const IMAGE_TAG_RE = /^[a-z0-9][a-z0-9._\/-]{0,200}(:\w[\w.-]{0,127})?(@sha256:[0-9a-f]{64})?$/;

export interface ServiceManifest {
  id: string;
  name: string;
  description: string;
  version: string;
  license: string;
  source: string;
  image: string;
  sizeMB: number;
  port?: number;
  health?: string;
  internet: "web" | "none";
  user?: string;
  args: string[];
  env: Record<string, string>;
  volumes: Record<string, string>;
  tmpfs: string[];
  writableRoot: boolean;
  capAdd: string[];
  files: Record<string, string>;
  /** Files written out in the recipe: "<volume>/<path>" to its text. Absent when there are none, so a recipe without them reads as it always did. */
  inline?: Record<string, InlineFile>;
  secrets: string[];
  limits: { memoryMB: number; cpus: number };
  provides: Record<string, string>;
  /** The features of RECIPE_FEATURES this recipe uses. */
  requires: string[];
  gpu: boolean;
  connection?: ServiceConnection;
}

/**
 * A recipe, checked; or why it cannot be one. Unknown fields are refused: the format grows on
 * purpose only. `newer` names the features this version does not have, when that is the reason.
 * A recipe of the catalog says everything; one written by the user or an agent may leave out
 * what only a catalog needs (version, license, source, size) and name its image by tag.
 */
export function parseServiceManifest(raw: unknown, folder?: string, origin: RecipeOrigin = "catalog"): { manifest: ServiceManifest } | { error: string; newer?: string[] } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "the recipe is not an object" };
  const m = raw as Record<string, any>;
  // First what it needs: a recipe for a newer HydraOps has fields this one would call unknown.
  const requires = m.requires ?? [];
  if (!Array.isArray(requires) || requires.length > 20 || requires.some((r: unknown) => typeof r !== "string" || !/^[a-z][a-z0-9-]{0,30}$/.test(r))) return { error: "requires must be a list of feature names" };
  const newer = requires.filter((r: string) => !Object.hasOwn(RECIPE_FEATURES, r));
  if (newer.length) return { error: `this recipe needs a newer HydraOps: it uses ${newer.join(", ")}, which this version does not have`, newer };
  const refused = requires.filter((r: string) => !RECIPE_FEATURES[r].origins.includes(origin));
  if (refused.length) return { error: `${refused.join(", ")}: ${origin === "agent" ? "a recipe written by an agent" : "this recipe"} cannot ask for it` };
  const known = new Set(["connection", "id", "name", "description", "version", "license", "source", "image", "sizeMB", "port", "health", "internet", "user", "args", "env", "volumes", "tmpfs", "writableRoot", "capAdd", "files", "secrets", "limits", "provides", "requires", "gpu"]);
  const extra = Object.keys(m).filter((k) => !known.has(k));
  if (extra.length) return { error: `unknown field${extra.length > 1 ? "s" : ""}: ${extra.join(", ")}` };
  const own = origin !== "catalog";
  const str = (k: string, max: number) => (typeof m[k] === "string" && m[k].trim() && m[k].length <= max ? m[k].trim() : null);
  const id = str("id", 40);
  if (!id || !SERVICE_ID_RE.test(id) || RESERVED_IDS.has(id)) return { error: "id must be lower case letters, digits and -" };
  if (folder !== undefined && id !== folder) return { error: `id "${id}" does not match its folder` };
  if (own) {
    m.version ??= "1.0.0";
    for (const k of ["description", "license", "source"]) if (m[k] !== undefined && m[k] !== "" && typeof m[k] !== "string") return { error: `${k} must be text` };
    m.sizeMB ??= 0;
  }
  const optional = own ? new Set(["description", "license", "source"]) : new Set<string>();
  for (const [k, max] of [["name", 60], ["description", 400], ["version", 30], ["license", 60], ["source", 300], ["image", 300]] as const) {
    if (optional.has(k) && (m[k] === undefined || m[k] === "")) { m[k] = ""; continue; }
    if (!str(k, max)) return { error: `${k} is missing or too long` };
  }
  if (!/^\d+\.\d+\.\d+$/.test(m.version)) return { error: "version must be like 1.0.0" };
  if (m.source && !/^https:\/\/[^\s]+$/.test(m.source)) return { error: "source must be an https address" };
  if (own ? !IMAGE_TAG_RE.test(m.image) : !IMAGE_RE.test(m.image)) return { error: own ? "image must be a name with a tag or a digest, like ollama/ollama:0.5.4" : "image must be pinned by its digest: name@sha256:<64 hex>" };
  if (!Number.isInteger(m.sizeMB) || m.sizeMB < (own ? 0 : 1) || m.sizeMB > 50_000) return { error: "sizeMB must be the image's size in MB" };
  if (m.gpu !== undefined && typeof m.gpu !== "boolean") return { error: "gpu must be true or false" };
  if (m.gpu === true && !requires.includes("gpu")) return { error: 'gpu: a recipe that uses it lists "gpu" in requires' };
  let connection: ServiceConnection | undefined;
  if (m.connection !== undefined) {
    const c = m.connection;
    if (!requires.includes("connection")) return { error: 'connection: a recipe that uses it lists "connection" in requires' };
    if (!c || typeof c !== "object" || Array.isArray(c) || Object.keys(c).some((k) => !["path", "headers", "toolRisk", "transport"].includes(k))) return { error: "connection takes path, headers, toolRisk and transport" };
    if (c.transport !== undefined && c.transport !== "sse" && c.transport !== "http") return { error: 'connection.transport is "http" (the default) or "sse"' };
    if (m.port === undefined) return { error: "connection: the service needs a port" };
    if (typeof c.path !== "string" || c.path.length > 200 || !/^\/[A-Za-z0-9._~\/-]*$/.test(c.path) || c.path.includes("..") || c.path.includes("//")) return { error: "connection.path must be a path on the service's port, like /mcp" };
    const headers = c.headers ?? {};
    if (typeof headers !== "object" || Array.isArray(headers) || Object.keys(headers).length > 5 || Object.entries(headers).some(([k, v]) => !isConnectionHeaderName(k) || !isConnectionHeaderValue(v))) return { error: "connection.headers must map header names to values" };
    const declared: unknown[] = Array.isArray(m.secrets) ? m.secrets : [];
    if (Object.values(headers).flatMap((v) => secretRefsIn(v)).some((s) => !declared.includes(s))) return { error: "connection.headers names a secret the recipe does not list in secrets" };
    const toolRisk = c.toolRisk ?? {};
    if (typeof toolRisk !== "object" || Array.isArray(toolRisk) || Object.keys(toolRisk).length > 300 || Object.entries(toolRisk).some(([k, v]) => !/^[A-Za-z0-9_.-]{1,80}$/.test(k) || typeof v !== "string" || !TOOL_CLASSES.has(v))) return { error: `connection.toolRisk must map tool names to one of: ${[...TOOL_CLASSES].join(", ")}` };
    if (origin === "agent" && Object.keys(toolRisk).length) return { error: "connection.toolRisk: a recipe written by an agent cannot classify its tools; leave toolRisk out. Every call of them asks the user, until the user classifies them" };
    connection = { path: c.path, headers: headers as Record<string, string>, toolRisk: toolRisk as Record<string, string>, ...(c.transport === "sse" ? { transport: "sse" as const } : {}) };
  }
  if (m.port !== undefined && (!Number.isInteger(m.port) || m.port < 1 || m.port > 65535)) return { error: "port must be a port number" };
  if (m.health !== undefined && (typeof m.health !== "string" || !/^\/[\w\/.?=&-]{0,200}$/.test(m.health) || m.port === undefined)) return { error: "health must be a path like /healthz, on a service with a port" };
  if (m.internet !== "web" && m.internet !== "none") return { error: 'internet must be "web" or "none"' };
  if (m.user !== undefined && (typeof m.user !== "string" || !/^[1-9]\d{0,9}(:\d{1,10})?$/.test(m.user))) return { error: "user must be a numeric uid (not 0), optionally :gid" };
  const args = m.args ?? [];
  if (!Array.isArray(args) || args.length > 40 || args.some((a: unknown) => typeof a !== "string" || a.length > 500)) return { error: "args must be a list of strings" };
  const env = m.env ?? {};
  if (typeof env !== "object" || Array.isArray(env) || Object.entries(env).some(([k, v]) => !ENV_NAME_RE.test(k) || typeof v !== "string" || v.length > 2000) || Object.keys(env).length > 60) return { error: "env must map NAMES to strings" };
  if (Object.keys(env).some((k) => /^(HTTPS?_PROXY|NO_PROXY)$/i.test(k))) return { error: "env cannot set the proxy: HydraOps sets it" };
  const volumes = m.volumes ?? {};
  if (typeof volumes !== "object" || Array.isArray(volumes) || Object.keys(volumes).length > 8) return { error: "volumes must map names to paths" };
  for (const [k, v] of Object.entries(volumes)) if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(k) || typeof v !== "string" || !isAbsPath(v) || v === "/" || v.includes("..")) return { error: `volume ${k}: a name, and an absolute path inside the container` };
  const tmpfs = m.tmpfs ?? [];
  if (!Array.isArray(tmpfs) || tmpfs.length > 8 || tmpfs.some((p: unknown) => typeof p !== "string" || !isAbsPath(p) || p === "/" || p.includes(".."))) return { error: "tmpfs must be absolute paths" };
  if (m.writableRoot !== undefined && typeof m.writableRoot !== "boolean") return { error: "writableRoot must be true or false" };
  const capAdd = m.capAdd ?? [];
  if (!Array.isArray(capAdd) || capAdd.some((c: unknown) => typeof c !== "string" || !CAP_ALLOWED.has(c))) return { error: `capAdd may only name ${[...CAP_ALLOWED].join(", ")}` };
  const listed = m.files ?? {};
  if (typeof listed !== "object" || Array.isArray(listed) || Object.keys(listed).length > 20) return { error: "files must map volume/path to a file of the recipe" };
  // A file is either one of the recipe's folder (the catalog alone has a folder) or written out
  // in the recipe: { "content": "...", "executable": true }.
  const files: Record<string, string> = {}, inline: Record<string, InlineFile> = {};
  for (const [dest, src] of Object.entries(listed) as [string, any][]) {
    const [vol, ...rest] = dest.split("/");
    if (!Object.hasOwn(volumes, vol) || !rest.length || rest.some((p) => !p || p === "." || p === "..") || !/^[\w.\/-]{1,200}$/.test(dest)) return { error: `files: "${dest}" must be <volume>/<path> of a declared volume` };
    if (src && typeof src === "object" && !Array.isArray(src)) {
      if (Object.keys(src).some((k) => k !== "content" && k !== "executable")) return { error: `files: "${dest}" takes content and executable only` };
      if (typeof src.content !== "string" || !src.content.length || src.content.length > 24_000 || src.content.includes("\0")) return { error: `files: "${dest}" needs its text in content (24,000 characters at most)` };
      if (src.executable !== undefined && typeof src.executable !== "boolean") return { error: `files: "${dest}": executable must be true or false` };
      const text = fileText(src.content);
      // The user approves this text by reading it: nothing in it may be invisible, change the order it is read in, or sit far off to the right.
      const why = unreadable(text);
      if (why) return { error: `files: "${dest}" has ${why}` };
      inline[dest] = { content: text, executable: src.executable === true };
      continue;
    }
    if (own) return { error: `files: "${dest}" must be written out, as { "content": "...", "executable": true }: only a recipe of the catalog has a folder of files` };
    if (typeof src !== "string" || !/^[\w.-]{1,100}$/.test(src) || src === "service.json") return { error: `files: "${dest}" must name a file of the recipe's folder` };
    files[dest] = src;
  }
  if (Object.keys(inline).length && !requires.includes("files")) return { error: 'files: a recipe that writes files out lists "files" in requires' };
  const secrets = m.secrets ?? [];
  if (!Array.isArray(secrets) || secrets.length > 10 || secrets.some((s: unknown) => typeof s !== "string" || !ENV_NAME_RE.test(s))) return { error: "secrets must be NAMES" };
  const limits = m.limits ?? {};
  const memoryMB = limits.memoryMB ?? 512, cpus = limits.cpus ?? 1;
  if (!Number.isInteger(memoryMB) || memoryMB < 32 || memoryMB > 32_768 || typeof cpus !== "number" || cpus <= 0 || cpus > 16) return { error: "limits: memoryMB 32 to 32768, cpus up to 16" };
  const provides = m.provides ?? {};
  if (typeof provides !== "object" || Array.isArray(provides)) return { error: "provides must map settings to values" };
  for (const [k, v] of Object.entries(provides)) if (!PROVIDES_KEYS.has(k) || typeof v !== "string" || v.length > 300) return { error: `provides: ${k} is not a setting a service can give (${[...PROVIDES_KEYS].join(", ") || "none yet"})` };
  // `provides` changes a setting of HydraOps for every agent (where web_search looks). The catalog's
  // recipes are reviewed. One an agent wrote cannot carry it at all: a recipe proposed after reading
  // outside content would otherwise point that setting anywhere. One of the user's can only give the
  // address of the service's own port on this computer.
  if (origin === "agent" && Object.keys(provides).length) return { error: "provides: a recipe written by an agent cannot change a setting of HydraOps; the user connects the service themselves" };
  if (origin === "user" && Object.values(provides).some((v) => v !== OWN_ADDRESS || m.port === undefined)) return { error: `provides: in a recipe of your own the value can only be "${OWN_ADDRESS}", on a service with a port` };
  // Everything else of an agent's recipe that its card shows as text is held to the same rule.
  if (origin === "agent") {
    const shown: [string, unknown][] = [["name", m.name], ["description", m.description], ...args.map((x: unknown, i: number) => [`args[${i}]`, x] as [string, unknown]),
      ...Object.entries(env).map(([k, v]) => [`env.${k}`, v] as [string, unknown]), ["connection.path", m.connection?.path], ...Object.entries(m.connection?.headers ?? {}).map(([k, v]) => [`connection.headers.${k}`, v] as [string, unknown])];
    for (const [where, v] of shown) { const why = typeof v === "string" ? unreadable(v) : null; if (why) return { error: `${where} has ${why}` }; }
  }
  return {
    manifest: {
      id, name: m.name.trim(), description: m.description.trim(), version: m.version, license: m.license.trim(), source: m.source, image: m.image,
      sizeMB: m.sizeMB, port: m.port, health: m.health, internet: m.internet, user: m.user, args, env, volumes, tmpfs,
      writableRoot: m.writableRoot === true, capAdd, files, ...(Object.keys(inline).length ? { inline } : {}), secrets, limits: { memoryMB, cpus }, provides, requires, gpu: m.gpu === true, ...(connection ? { connection } : {}),
    },
  };
}

// ── What is installed ──

/** A file written out in a recipe. */
export interface InlineFile { content: string; executable: boolean }
/** A file's text as it is written: no byte-order mark, Unix line ends. A script that starts with one or ends its lines the Windows way does not run. */
export const fileText = (text: string): string => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
/** What tells one text of a file from another, for knowing whether an agent wrote the one that is kept. */
export const fileSha = (text: string): string => createHash("sha256").update(fileText(text)).digest("hex");
/**
 * Why a text cannot be approved by reading it, or null: a control character (tab and line end
 * aside), one that is not drawn or changes the order of reading, a run of blanks that pushes
 * what follows out of sight, or as many empty lines. A recipe an agent writes is read by the
 * user on a card, and what they read has to be all there is.
 */
export function unreadable(text: string): string | null {
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\p{Co}\p{Default_Ignorable_Code_Point}\u2800]/u.test(text.replace(/[\t\n]/g, ""))) return "a control or invisible character (only tabs and line ends are taken)";
  if (/[\p{Zs}\t]{200,}/u.test(text)) return "a run of 200 or more blanks";
  if (/\n(?:[\p{Zs}\t]*\n){40,}/u.test(text)) return "40 or more empty lines in a row";
  return null;
}
/** Every file a recipe writes, as "<volume>/<path>". */
const destsOf = (m: ServiceManifest): string[] => [...Object.keys(m.files), ...Object.keys(m.inline ?? {})];

export interface InstalledService {
  /** The files its recipe wrote, as "<volume>/<path>": one a later recipe no longer names is removed. */
  files?: string[];
  id: string;
  version: string;
  image: string;
  name: string;
  hostPort?: number;
  internet: "web" | "none";
  volumes: string[];
  provides: Record<string, string>;
  installedAt: string;
  /** "user", or "agent:<id>" when an agent proposed it and the user approved. */
  by: string;
  /** Whose recipe it was installed from; none on a record older than the user's own recipes, which is the catalog's. */
  origin?: RecipeOrigin;
  gpu?: boolean;
  /** Set when the recipe offers the service as a connection. */
  connection?: ServiceConnection;
  /** The connection comes from a recipe an agent wrote, which nobody reviewed. */
  connectionUnreviewed?: boolean;
  /** When it was last updated to a newer recipe. */
  updatedAt?: string;
  /** The recipe it runs, as a hash: tells a recipe of the user's that changed since. None on older records. */
  recipeSha?: string;
}
interface ServicesState {
  services: Record<string, InstalledService & { secrets: Record<string, string> }>;
  /** The user's own recipes, as written: they are parsed again on every read, by this version's rules. */
  recipes?: Record<string, KeptRecipe>;
}

async function loadState(): Promise<ServicesState> {
  const s = await readStore<ServicesState>(STATE_FILE).catch(() => null);
  return s && typeof s.services === "object" ? s : { services: {} };
}
const saveState = (s: ServicesState) => writeStore(STATE_FILE, s);

// One change at a time: two installs, or an install and a removal, never interleave.
let turn: Promise<unknown> = Promise.resolve();
function inTurn<T>(fn: () => Promise<T>): Promise<T> {
  const run = turn.then(fn, fn);
  turn = run.catch(() => undefined);
  return run;
}

// The installs asked for and not finished: one that waits its turn, downloads its image or
// starts its container. A view that is opened in the middle of one is told, and a second
// request for the same service is refused instead of waiting its turn to fail.
const installing = new Map<string, { id: string; name: string; since: string }>();
export const installsInProgress = (): { id: string; name: string; since: string }[] => [...installing.values()];

const containerOf = (id: string) => `hydraops-svc-${id}`;
const relayOf = (id: string) => `hydraops-svc-${id}-relay`;
const volumeOf = (id: string, vol: string) => `hydraops-svc-${id}-${vol}`;
// Where an update keeps the running containers until the new ones answer. No service id can
// hold a dot, so the name can never be another service's.
const previousOf = (name: string) => `${name}.previous`;
/** A recipe as one value: what tells one of the user's that was edited from the one installed. */
export const recipeShaOf = (m: ServiceManifest): string => createHash("sha256").update(JSON.stringify(m)).digest("hex");

// Where a service's port on this computer is taken from: below the ranges a system hands out
// by itself (Windows from 49152, Linux from 32768). Windows sets stretches of its own range
// aside at every start (Hyper-V, WSL), so a port from there that was free at the install can
// be one nobody may open after a restart, and the service is left running with no address.
export const SERVICE_PORTS = { from: 20000, to: 32767 };
const canListen = (port: number): Promise<boolean> => new Promise((resolve) => {
  const s = net.createServer();
  s.unref();
  s.once("error", () => resolve(false));
  s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
});
/** A port on 127.0.0.1 that can be opened now and that no installed service (`taken`) has; the system's choice when none of that range can. */
export async function freePort(taken: Iterable<number> = [], can: (port: number) => Promise<boolean> = canListen): Promise<number> {
  const used = new Set(taken);
  for (let i = 0; i < 40; i++) {
    const p = SERVICE_PORTS.from + randomInt(SERVICE_PORTS.to - SERVICE_PORTS.from + 1);
    if (!used.has(p) && await can(p)) return p;
  }
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => resolve(p)); });
  });
}
const portsOf = (state: ServicesState): number[] => Object.values(state.services).map((x) => x.hostPort).filter((x): x is number => typeof x === "number");
/** The port of this computer a relay answers on, as the engine has it now: none when it could not be opened. */
const publishedPort = (relay: any): number | undefined => {
  const p = Number(relay?.NetworkSettings?.Ports?.[`${RELAY_PORT}/tcp`]?.[0]?.HostPort);
  return Number.isInteger(p) && p > 0 ? p : undefined;
};
/**
 * `text` with the port `from` replaced by `to` where it stands as a number of its own. The
 * values of `secrets` are left as they are: one may hold those digits.
 */
export function withPort(text: string, from: number, to: number, secrets: string[] = []): string {
  const kept = secrets.filter((v) => v.length > 0).sort((a, b) => b.length - a.length);
  const swap = (part: string, i: number): string => {
    if (i >= kept.length) return part.replace(new RegExp(`(?<![0-9A-Za-z])${from}(?![0-9A-Za-z])`, "g"), String(to));
    return part.split(kept[i]).map((x) => swap(x, i + 1)).join(kept[i]);
  };
  return swap(text, 0);
}

// What a recipe's files, arguments, variables and `provides` may name: {{secret:NAME}} (generated
// at install), {{port}} (the port on this computer) and {{proxy}} (the web filter's address, for a
// program that takes its proxy from a settings file instead of the environment).
const fill = (text: string, values: Record<string, string>) => text.replace(/\{\{(secret:[A-Z_][A-Z0-9_]*|port|proxy)\}\}/g, (all, k) => values[k] ?? all);

/** Writes the recipe's files into their volumes, through a throwaway container with no network. */
async function writeFiles(m: ServiceManifest, contents: Map<string, Buffer>, values: Record<string, string>): Promise<void> {
  const byVolume = new Map<string, { path: string; b64: string; mode: number }[]>();
  const put = (dest: string, text: string, mode: number) => {
    const [vol, ...rest] = dest.split("/");
    byVolume.set(vol, [...(byVolume.get(vol) ?? []), { path: rest.join("/"), b64: Buffer.from(fill(text, values), "utf8").toString("base64"), mode }]);
  };
  for (const [dest, src] of Object.entries(m.files)) {
    const body = contents.get(src);
    if (!body) throw new ServiceError("incomplete", `the recipe's file ${src} is missing`);
    put(dest, body.toString("utf8"), 0o640);
  }
  // One written out in the recipe is read by whoever the image runs as, which the recipe may not say.
  for (const [dest, f] of Object.entries(m.inline ?? {})) put(dest, f.content, f.executable ? 0o755 : 0o644);
  const owner = m.user ? (m.user.includes(":") ? m.user : `${m.user}:${m.user}`) : "";
  const writer = `let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const fs=require('fs'),p=require('path');const j=JSON.parse(d);const [u,g]=(j.owner||'').split(':').map(Number);
for(const f of j.files){const t=p.resolve('/dst',f.path);if(!t.startsWith('/dst/'))process.exit(3);fs.mkdirSync(p.dirname(t),{recursive:true});fs.writeFileSync(t,Buffer.from(f.b64,'base64'),{mode:f.mode});fs.chmodSync(t,f.mode);
if(j.owner){let x=t;while(x!=='/dst'){fs.chownSync(x,u,g);x=p.dirname(x);}fs.chownSync('/dst',u,g);}}});`;
  for (const [vol, files] of byVolume) {
    await must(["run", "--rm", "-i", "--network", "none", "--cap-drop", "ALL", "--cap-add", "CHOWN", "--cap-add", "DAC_OVERRIDE", "--cap-add", "FOWNER",
      "--security-opt", "no-new-privileges", "--read-only", "-v", `${volumeOf(m.id, vol)}:/dst`, HELPER_IMAGE, "node", "-e", writer],
    { input: JSON.stringify({ files, owner }), timeoutMs: 60_000 });
  }
}

async function waitHealthy(m: ServiceManifest, hostPort: number | undefined, timeoutMs = 120_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const c = await inspect(containerOf(m.id), "container");
    // With its restart policy a service that dies is started again: one restart already says it did.
    if (!c?.State?.Running || c.State.Restarting || Number(c.RestartCount) > 0) {
      const logs = await engine(["logs", "--tail", "15", containerOf(m.id)], { timeoutMs: 15_000 });
      throw new ServiceError("not_started", `the service stopped right after starting: ${(logs.out + "\n" + logs.err).trim().split("\n").slice(-4).join(" | ").slice(0, 400)}`);
    }
    if (hostPort === undefined) {
      // Nothing to ask: still up a few seconds after starting is all there is to know.
      if (Date.now() > until - timeoutMs + 5000) return;
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }
    const ok = await fetch(`http://127.0.0.1:${hostPort}${m.health ?? "/"}`, { signal: AbortSignal.timeout(5000), redirect: "manual" }).then((r) => r.status < 500).catch(() => false);
    if (ok) return;
    if (Date.now() > until) {
      // What it printed is the only way to tell a slow start from a program that cannot start under these limits.
      const logs = await engine(["logs", "--tail", "40", containerOf(m.id)], { timeoutMs: 15_000 });
      const last = (logs.out + "\n" + logs.err).trim().split("\n").map((l) => l.trim()).filter(Boolean).slice(-6).join(" | ").slice(-700);
      throw new ServiceError("not_healthy", `the service did not answer on its port within ${Math.round(timeoutMs / 1000)} s${last ? `. The last it printed: ${last}` : ""}`);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

async function removeContainers(id: string): Promise<void> {
  for (const name of [relayOf(id), containerOf(id), previousOf(relayOf(id)), previousOf(containerOf(id))]) {
    const c = await inspect(name, "container");
    if (c && isOurs(c)) await engine(["rm", "-f", name], { timeoutMs: 60_000 });
  }
}

async function startContainers(m: { id: string; internet: string; hostPort?: number }): Promise<void> {
  if (m.internet === "web") await ensureEgress();
  await must(["start", containerOf(m.id)], { timeoutMs: 60_000 });
  if (m.hostPort !== undefined) await must(["start", relayOf(m.id)], { timeoutMs: 60_000 });
}

/** Whether the engine can give a container the graphics cards: asked by starting one that does nothing, with no network. */
async function needGpu(): Promise<void> {
  await ensureImage(HELPER_IMAGE);
  const r = await engine(["run", "--rm", "--network", "none", "--gpus", "all", ...HARDENED, "--read-only", "--user", "1000:1000", HELPER_IMAGE, "node", "-e", "0"], { timeoutMs: 90_000 });
  if (r.code !== 0) throw new ServiceError("no_gpu", `This computer's Docker cannot give a container the graphics card (on Linux it needs the NVIDIA Container Toolkit; Docker Desktop needs an NVIDIA card and WSL 2): ${why(r).slice(0, 240)}`);
}

/** The image by its digest: as the recipe pins it, or the digest of the tag that was just downloaded. */
async function pinnedImage(image: string): Promise<string> {
  if (/@sha256:[0-9a-f]{64}$/.test(image)) return image;
  const digests: string[] = (await inspect(image, "image"))?.RepoDigests ?? [];
  const repo = image.replace(/:[^/:]+$/, "");
  const d = digests.find((x) => x.startsWith(`${repo}@sha256:`)) ?? digests.find((x) => /@sha256:[0-9a-f]{64}$/.test(x));
  if (!d) throw new ServiceError("no_digest", `${image} has no digest of a registry: HydraOps installs only images it can name exactly.`);
  return d;
}

/** Creates a service's container and, with a port, its relay: neither is started. */
async function createContainers(m: ServiceManifest, image: string, values: Record<string, string>, hostPort: number | undefined, dns: string | null): Promise<void> {
  const proxy = m.internet === "web" ? [`http://${EGRESS}:${PROXY_PORT}`] : [];
  const env = [
    ...Object.entries(m.env).map(([k, v]) => `${k}=${fill(v, values)}`),
    ...proxy.flatMap((p) => [`HTTP_PROXY=${p}`, `HTTPS_PROXY=${p}`, `http_proxy=${p}`, `https_proxy=${p}`, "NO_PROXY=localhost,127.0.0.1", "no_proxy=localhost,127.0.0.1"]),
  ];
  await must(["create", "--name", containerOf(m.id), "--network", NETWORK, "--restart", "unless-stopped", ...HARDENED,
    "--label", "org.hydraops.role=service", "--label", `org.hydraops.service=${m.id}`,
    ...m.capAdd.flatMap((c) => ["--cap-add", c]),
    ...(m.writableRoot ? [] : ["--read-only"]), ...(m.user ? ["--user", m.user] : []),
    "--memory", `${m.limits.memoryMB}m`, "--cpus", String(m.limits.cpus), "--pids-limit", "512",
    ...(m.gpu ? ["--gpus", "all"] : []),
    ...(dns ? ["--dns", dns] : []),
    ...m.tmpfs.flatMap((p) => ["--tmpfs", `${p}:rw,nosuid,nodev,size=256m`]),
    ...Object.entries(m.volumes).flatMap(([v, p]) => ["-v", `${volumeOf(m.id, v)}:${p}`]),
    ...env.flatMap((e) => ["-e", e]),
    image, ...m.args.map((a) => fill(a, values))], { timeoutMs: 60_000 });
  if (dns) await must(["network", "connect", DNS_NETWORK, containerOf(m.id)]);
  if (hostPort !== undefined) await createRelay(m.id, hostPort, m.port!);
}

/** A service's relay: what answers on this computer's port and passes it on to the service's own. Not started. */
async function createRelay(id: string, hostPort: number, targetPort: number | string): Promise<void> {
  await must(["create", "--name", relayOf(id), "--restart", "unless-stopped", ...HARDENED, "--label", "org.hydraops.role=relay", "--label", `org.hydraops.service=${id}`,
    "--read-only", "--user", "1000:1000", "--memory", "64m", "--pids-limit", "64", "-p", `127.0.0.1:${hostPort}:${RELAY_PORT}`,
    "-e", `RELAY_TARGET=${containerOf(id)}`, "-e", `RELAY_TARGET_PORT=${targetPort}`,
    HELPER_IMAGE, "node", "-e", RELAY_SRC], { timeoutMs: 60_000 });
  await must(["network", "connect", NETWORK, relayOf(id)]);
}

export interface PortMoved { id: string; name: string; from: number; to: number }
/**
 * A service that runs while its port on this computer is not open is given another port. It
 * happens when the port cannot be opened any more (the system set it aside, another program
 * took it): the engine then leaves the relay running with no port, or stopped. The relay is
 * started again first, which is enough when the port is free again. Only the relay is made
 * anew: the service and its data are not touched. What the service gives the rest of HydraOps
 * (provides) follows the port; a recipe that wrote {{port}} into the service's own settings
 * keeps the old number there until it is updated or installed again.
 * Null when there was nothing to do: no port, stopped by the user, or answering.
 */
async function healPort(state: ServicesState, id: string): Promise<PortMoved | null> {
  const s = state.services[id];
  if (!s || s.hostPort === undefined) return null;
  const main = await inspect(containerOf(id), "container");
  if (!main || !isOurs(main) || !main.State?.Running) return null;
  let relay = await inspect(relayOf(id), "container");
  if (!relay || !isOurs(relay)) return null;
  const answers = (c: any) => c?.State?.Running === true && publishedPort(c) === s.hostPort;
  if (answers(relay)) return null;
  const target = (relay.Config?.Env as string[] | undefined)?.find((e) => e.startsWith("RELAY_TARGET_PORT="))?.slice("RELAY_TARGET_PORT=".length);
  if (!target) return null;
  await engine([relay.State?.Running ? "restart" : "start", relayOf(id)], { timeoutMs: 60_000 });
  relay = await inspect(relayOf(id), "container");
  if (answers(relay)) { note(id, `its port ${s.hostPort} was not open; starting its relay again opened it`); return null; }
  const from = s.hostPort;
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const to = await freePort(portsOf(state));
    await engine(["rm", "-f", relayOf(id)], { timeoutMs: 60_000 });
    try {
      await createRelay(id, to, target);
      await must(["start", relayOf(id)], { timeoutMs: 60_000 });
      if (publishedPort(await inspect(relayOf(id), "container")) !== to) throw new Error(`port ${to} was not opened`);
    } catch (e: any) { last = String(e?.message ?? e); continue; }
    const secrets = Object.values(s.secrets ?? {});
    s.hostPort = to;
    s.provides = Object.fromEntries(Object.entries(s.provides ?? {}).map(([k, v]) => [k, withPort(v, from, to, secrets)]));
    await saveState(state);
    note(id, `its port ${from} could not be opened on this computer any more; it answers on ${to} now`);
    return { id, name: s.name, from, to };
  }
  // The relay is put back as it was, so that the next look finds it and tries again.
  await engine(["rm", "-f", relayOf(id)], { timeoutMs: 60_000 });
  await createRelay(id, from, target).catch(() => undefined);
  throw new ServiceError("no_port", `${s.name} runs, but no port of this computer could be opened for it: ${last.slice(0, 240)}`);
}

/**
 * Every installed service that runs with its port closed gets another one (see healPort).
 * Says which moved, and which are left with no port that could be opened (`closed`): nothing
 * of HydraOps may be sent to their address, where another program may be listening.
 */
export function healServicePorts(): Promise<{ moved: PortMoved[]; closed: string[] }> {
  return inTurn(async () => {
    const state = await loadState();
    const moved: PortMoved[] = [], closed: string[] = [];
    if (!portsOf(state).length || !(await engineStatus()).available) return { moved, closed };
    for (const id of Object.keys(state.services)) {
      try { const m = await healPort(state, id); if (m) moved.push(m); }
      catch (e) { closed.push(id); failed(id, "opening its port", e); }
    }
    return { moved, closed };
  });
}

/**
 * Installs a recipe: its image, its volumes and files, its container on the internal network,
 * its relay. `contents` holds the recipe's files, already checked against the catalog.
 * On a failure nothing of it is left behind.
 */
export function installService(m: ServiceManifest, contents: Map<string, Buffer>, by: string, origin: RecipeOrigin = "catalog", unreviewed = origin === "agent"): Promise<InstalledService> {
  if (installing.has(m.id)) return Promise.reject(new ServiceError("installing", `${m.name} is being installed.`));
  installing.set(m.id, { id: m.id, name: m.name, since: new Date().toISOString() });
  return installInTurn(m, contents, by, origin, unreviewed).finally(() => installing.delete(m.id));
}
/** One line in the app's log for each step of an install or an update: what was asked, how long the image took, how it ended. Never a secret. */
const note = (id: string, text: string): void => console.log(`[api] services: ${id}: ${text.replace(/\s+/g, " ").slice(0, 600)}`);
const failed = (id: string, what: string, e: any): void => note(id, `${what} FAILED${e?.code ? ` (${e.code})` : ""}: ${String(e?.message ?? e)}`);

function installInTurn(m: ServiceManifest, contents: Map<string, Buffer>, by: string, origin: RecipeOrigin, unreviewed: boolean): Promise<InstalledService> {
  return inTurn(async () => {
   const t0 = Date.now();
   note(m.id, `installing ${m.image} (recipe ${m.version}, from ${origin}, asked by ${by})`);
   try {
    await needEngine();
    const state = await loadState();
    if (state.services[m.id]) throw new ServiceError("installed", `${m.name} is already installed.`);
    for (const name of [containerOf(m.id), relayOf(m.id)]) if (await inspect(name, "container")) throw new ServiceError("name_taken", `A container named ${name} already exists.`);
    // Before anything is downloaded: a large image for a card this computer cannot hand over is wasted.
    if (m.gpu) await needGpu();
    await ensureNetwork();
    const dns = m.internet === "web" ? await ensureEgress() : null;
    const tImage = Date.now();
    await ensureImage(m.image);
    note(m.id, `the image is here (${Math.round((Date.now() - tImage) / 1000)} s)`);
    const image = await pinnedImage(m.image);
    if (m.port !== undefined) await ensureImage(HELPER_IMAGE);
    const secrets: Record<string, string> = {};
    for (const s of m.secrets) secrets[s] = randomBytes(32).toString("hex");
    const hostPort = m.port !== undefined ? await freePort(portsOf(state)) : undefined;
    const values: Record<string, string> = { ...(hostPort !== undefined ? { port: String(hostPort) } : {}), ...(m.internet === "web" ? { proxy: `http://${EGRESS}:${PROXY_PORT}` } : {}) };
    for (const [k, v] of Object.entries(secrets)) values[`secret:${k}`] = v;
    const volumes = Object.keys(m.volumes).map((v) => volumeOf(m.id, v));
    try {
      for (const v of volumes) await must(["volume", "create", "--label", LABEL, "--label", `org.hydraops.service=${m.id}`, v]);
      if (destsOf(m).length) await writeFiles(m, contents, values);
      await createContainers(m, image, values, hostPort, dns);
      await startContainers({ id: m.id, internet: m.internet, hostPort });
      await waitHealthy(m, hostPort);
    } catch (e) {
      await removeContainers(m.id);
      for (const v of volumes) await engine(["volume", "rm", "-f", v], { timeoutMs: 60_000 });
      throw e;
    }
    const provides = Object.fromEntries(Object.entries(m.provides).map(([k, v]) => [k, fill(v, values)]));
    const rec: InstalledService = { id: m.id, version: m.version, image, name: m.name, hostPort, internet: m.internet, volumes, provides, installedAt: new Date().toISOString(), by, origin, ...(destsOf(m).length ? { files: destsOf(m) } : {}), ...(m.connection ? { connection: m.connection, ...(unreviewed ? { connectionUnreviewed: true } : {}) } : {}), ...(m.gpu ? { gpu: true } : {}), recipeSha: recipeShaOf(m) };
    state.services[m.id] = { ...rec, secrets };
    await saveState(state);
    note(m.id, `installed and running${hostPort !== undefined ? ` on port ${hostPort}` : ""} (${Math.round((Date.now() - t0) / 1000)} s in all)`);
    return rec;
   } catch (e) { failed(m.id, "the install", e); throw e; }
  });
}

/** The secrets HydraOps generated for an installed service, by name. For the user alone (the service's row in Tools → Docker): no agent tool reads them. */
export async function serviceSecrets(id: string): Promise<Record<string, string>> {
  const s = (await loadState()).services[id];
  if (!s) throw new ServiceError("not_installed", "That service is not installed.");
  return { ...(s.secrets ?? {}) };
}

// ── Updating an installed service to a newer recipe ──
// The service keeps what the rest of the installation knows it by: its port on this computer,
// the secrets HydraOps generated for it, and its volumes. Its container, its relay and the
// recipe's files are made again. The containers that were running are set aside, not removed,
// until the new ones answer: when they do not, they are put back with the files they had.

/** What a newer recipe asks for beyond what the installed service has. Shown before the update is confirmed. */
export interface UpdateAsksMore { web?: true; gpu?: true; caps?: string[]; writableRoot?: true; runsAsRoot?: true; volumes?: string[]; memoryMB?: number; connection?: true }
export interface ServiceUpdatePreview { id: string; name: string; from: string; to: string; imageChanges: boolean; more: UpdateAsksMore }

const isRootUser = (u: unknown) => { const v = String(u ?? "").split(":")[0]; return v === "" || v === "0" || v === "root"; };

/** Compares a recipe with the installed service, read from its record and from its container as it stands. */
export async function serviceUpdatePreview(m: ServiceManifest): Promise<ServiceUpdatePreview> {
  const s = (await loadState()).services[m.id];
  if (!s) throw new ServiceError("not_installed", "That service is not installed.");
  const c = await inspect(containerOf(m.id), "container");
  const more: UpdateAsksMore = {};
  if (m.internet === "web" && s.internet !== "web") more.web = true;
  if (m.gpu && !s.gpu) more.gpu = true;
  if (m.connection && !s.connection) more.connection = true;
  const newVolumes = Object.keys(m.volumes).filter((v) => !s.volumes.includes(volumeOf(m.id, v)));
  if (newVolumes.length) more.volumes = newVolumes;
  // The rest is not in the record: the container says what it was given. With no container to
  // ask, everything the recipe loosens is listed.
  const hadCaps: string[] = (c?.HostConfig?.CapAdd ?? []).map((x: string) => String(x).replace(/^CAP_/, ""));
  const caps = m.capAdd.filter((x) => !hadCaps.includes(x));
  if (caps.length) more.caps = caps;
  if (m.writableRoot && (!c || c.HostConfig?.ReadonlyRootfs === true)) more.writableRoot = true;
  if (isRootUser(m.user) && (!c || !isRootUser(c.Config?.User))) more.runsAsRoot = true;
  const hadMB = Math.round(Number(c?.HostConfig?.Memory ?? 0) / (1024 * 1024));
  if (m.limits.memoryMB > hadMB && hadMB > 0) more.memoryMB = m.limits.memoryMB;
  return { id: m.id, name: m.name, from: s.version, to: m.version, imageChanges: (await pinnedOrSame(m.image)) !== s.image, more };
}
/** The image as the record would name it, without downloading anything: a tag cannot be compared before it is pulled. */
async function pinnedOrSame(image: string): Promise<string> { return /@sha256:[0-9a-f]{64}$/.test(image) ? image : pinnedImage(image).catch(() => image); }

interface KeptFile { vol: string; path: string; b64: string | null; uid: number; gid: number; mode: number }
/** The files an update is about to write or remove, as they are now in the volumes: what a failed update puts back. */
async function readKeptFiles(m: { id: string }, dests: string[]): Promise<KeptFile[]> {
  const byVolume = new Map<string, string[]>();
  for (const dest of dests) { const [vol, ...rest] = dest.split("/"); byVolume.set(vol, [...(byVolume.get(vol) ?? []), rest.join("/")]); }
  const reader = `let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const fs=require('fs'),p=require('path');const out=[];
for(const f of JSON.parse(d)){const t=p.resolve('/src',f);if(!t.startsWith('/src/'))process.exit(3);try{const st=fs.statSync(t);out.push({path:f,b64:fs.readFileSync(t).toString('base64'),uid:st.uid,gid:st.gid,mode:st.mode&0o7777});}catch{out.push({path:f,b64:null,uid:0,gid:0,mode:0});}}
process.stdout.write(JSON.stringify(out));});`;
  const kept: KeptFile[] = [];
  for (const [vol, paths] of byVolume) {
    if (!(await inspect(volumeOf(m.id, vol), "volume"))) { for (const path of paths) kept.push({ vol, path, b64: null, uid: 0, gid: 0, mode: 0 }); continue; }
    const out = await must(["run", "--rm", "-i", "--network", "none", "--cap-drop", "ALL", "--cap-add", "DAC_OVERRIDE", "--security-opt", "no-new-privileges", "--read-only",
      "-v", `${volumeOf(m.id, vol)}:/src:ro`, HELPER_IMAGE, "node", "-e", reader], { input: JSON.stringify(paths), timeoutMs: 60_000 });
    for (const f of JSON.parse(out)) kept.push({ vol, ...f });
  }
  return kept;
}
async function restoreKeptFiles(id: string, kept: KeptFile[]): Promise<void> {
  const writer = `let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const fs=require('fs'),p=require('path');
for(const f of JSON.parse(d)){const t=p.resolve('/dst',f.path);if(!t.startsWith('/dst/'))process.exit(3);if(f.b64===null){try{fs.unlinkSync(t);}catch{}continue;}
fs.mkdirSync(p.dirname(t),{recursive:true});fs.writeFileSync(t,Buffer.from(f.b64,'base64'));fs.chownSync(t,f.uid,f.gid);fs.chmodSync(t,f.mode);}});`;
  for (const vol of new Set(kept.map((k) => k.vol))) {
    if (!(await inspect(volumeOf(id, vol), "volume"))) continue;
    await must(["run", "--rm", "-i", "--network", "none", "--cap-drop", "ALL", "--cap-add", "CHOWN", "--cap-add", "DAC_OVERRIDE", "--cap-add", "FOWNER",
      "--security-opt", "no-new-privileges", "--read-only", "-v", `${volumeOf(id, vol)}:/dst`, HELPER_IMAGE, "node", "-e", writer],
    { input: JSON.stringify(kept.filter((k) => k.vol === vol)), timeoutMs: 60_000 });
  }
}

/**
 * What an update that was cut short left (HydraOps was closed in the middle of one): the new
 * containers go and the ones set aside come back under their names. The record was not
 * written yet, so it still describes them.
 */
async function recoverSetAside(id: string): Promise<void> {
  for (const name of [containerOf(id), relayOf(id)]) {
    const prev = await inspect(previousOf(name), "container");
    if (!prev || !isOurs(prev)) continue;
    const now = await inspect(name, "container");
    if (now && isOurs(now)) await engine(["rm", "-f", name], { timeoutMs: 60_000 });
    await must(["rename", previousOf(name), name]);
  }
}

/**
 * Updates an installed service to the recipe given, which must come from where the service
 * was installed from. On a failure the service is as it was, and the error says so.
 */
export function updateService(m: ServiceManifest, contents: Map<string, Buffer>, origin: RecipeOrigin = "catalog", unreviewed = false): Promise<InstalledService> {
  if (installing.has(m.id)) return Promise.reject(new ServiceError("installing", `${m.name} is being installed.`));
  installing.set(m.id, { id: m.id, name: m.name, since: new Date().toISOString() });
  return inTurn(async () => {
    note(m.id, `updating to recipe ${m.version} (${m.image})`);
    await needEngine();
    const state = await loadState();
    const old = state.services[m.id];
    if (!old) throw new ServiceError("not_installed", "That service is not installed.");
    // A service installed from a recipe an agent wrote is updated from that recipe as it is kept
    // with the user's own (the user may have changed it since); from then on it is one of theirs.
    const from = (old.origin ?? "catalog") === "agent" ? "user" : old.origin ?? "catalog";
    if (from !== origin) throw new ServiceError("other_origin", `${old.name} was not installed from there.`);
    const names = [containerOf(m.id), relayOf(m.id)];
    await recoverSetAside(m.id);
    // Everything that can fail without touching the running service comes first.
    if (m.gpu) await needGpu();
    await ensureNetwork();
    const dns = m.internet === "web" ? await ensureEgress() : null;
    await ensureImage(m.image);
    const image = await pinnedImage(m.image);
    if (m.port !== undefined) await ensureImage(HELPER_IMAGE);
    const secrets: Record<string, string> = { ...old.secrets };
    for (const k of m.secrets) secrets[k] ??= randomBytes(32).toString("hex");
    const hostPort = m.port === undefined ? undefined : old.hostPort ?? await freePort(portsOf(state));
    const values: Record<string, string> = { ...(hostPort !== undefined ? { port: String(hostPort) } : {}), ...(m.internet === "web" ? { proxy: `http://${EGRESS}:${PROXY_PORT}` } : {}) };
    for (const [k, v] of Object.entries(secrets)) values[`secret:${k}`] = v;
    const volumes = [...new Set([...old.volumes, ...Object.keys(m.volumes).map((v) => volumeOf(m.id, v))])];
    const added = volumes.filter((v) => !old.volumes.includes(v));
    // A file the installed recipe wrote and this one no longer names is removed (its volume stays).
    const dests = destsOf(m);
    const removed = (old.files ?? []).filter((d) => !dests.includes(d) && volumes.includes(volumeOf(m.id, d.split("/")[0])));
    const kept = dests.length || removed.length ? await readKeptFiles(m, [...dests, ...removed]) : [];
    const before = await Promise.all(names.map((n) => inspect(n, "container")));
    const wasRunning = before[0]?.State?.Running === true;
    const setAside: string[] = [];
    try {
      for (const [i, name] of names.entries()) {
        if (!before[i] || !isOurs(before[i])) continue;
        await must(["stop", name], { timeoutMs: 60_000 });
        await must(["rename", name, previousOf(name)]);
        setAside.push(name);
      }
      for (const v of volumes) await must(["volume", "create", "--label", LABEL, "--label", `org.hydraops.service=${m.id}`, v]);
      if (dests.length) await writeFiles(m, contents, values);
      if (removed.length) await restoreKeptFiles(m.id, removed.map((d) => { const [vol, ...rest] = d.split("/"); return { vol, path: rest.join("/"), b64: null, uid: 0, gid: 0, mode: 0 }; }));
      await createContainers(m, image, values, hostPort, dns);
      await startContainers({ id: m.id, internet: m.internet, hostPort });
      await waitHealthy(m, hostPort);
    } catch (e: any) {
      // Back to what was running: the new containers go, the files and the old containers return.
      let back = "The installed version was put back.";
      try {
        for (const name of names) { const c = await inspect(name, "container"); if (c && isOurs(c)) await engine(["rm", "-f", name], { timeoutMs: 60_000 }); }
        if (kept.length) await restoreKeptFiles(m.id, kept);
        for (const v of added) await engine(["volume", "rm", "-f", v], { timeoutMs: 60_000 });
        for (const name of setAside) await must(["rename", previousOf(name), name]);
        if (wasRunning && setAside.length) await startContainers(old);
      } catch (e2: any) {
        console.error(`[services] ${m.id}: the update failed and putting the installed version back failed too:`, e2?.message ?? e2);
        back = "Putting the installed version back failed too: look at it in Tools \u2192 Docker.";
      }
      failed(m.id, "the update", e);
      throw new ServiceError("update_failed", `${String(e?.message ?? e).slice(0, 360)} ${back}`);
    }
    for (const name of setAside) await engine(["rm", "-f", previousOf(name)], { timeoutMs: 60_000 });
    // The image it ran before, when nothing else uses it: the engine refuses to remove one that is in use.
    if (old.image !== image) await engine(["image", "rm", old.image], { timeoutMs: 60_000 });
    const provides = Object.fromEntries(Object.entries(m.provides).map(([k, v]) => [k, fill(v, values)]));
    const { connection: _c, connectionUnreviewed: _u, gpu: _g, secrets: _s, files: _f, ...rest } = old;
    const rec: InstalledService = { ...rest, version: m.version, image, name: m.name, hostPort, internet: m.internet, volumes, provides, updatedAt: new Date().toISOString(), origin, recipeSha: recipeShaOf(m), ...(dests.length ? { files: dests } : {}),
      ...(m.connection ? { connection: m.connection, ...(unreviewed ? { connectionUnreviewed: true } : {}) } : {}), ...(m.gpu ? { gpu: true } : {}) };
    state.services[m.id] = { ...rec, secrets };
    await saveState(state);
    return rec;
  }).finally(() => installing.delete(m.id));
}

/** The recipe of the user's that an installed service came from, when it is still kept and valid. */
export async function myRecipeFor(id: string): Promise<{ manifest: ServiceManifest; unreviewed: boolean } | null> {
  const r = (await myRecipes()).find((x) => x.id === id);
  return r?.manifest ? { manifest: r.manifest, unreviewed: !!r.by?.startsWith("agent:") } : null;
}

// ── The user's own recipes ("My services") ──
// Same format, same checks, same container as a recipe of the catalog; what differs is that
// nobody at HydraOps read it, and every place that shows one says so.

const MAX_MY_RECIPES = 50;
/** A recipe as it is kept. `agentFiles` holds, for each file an agent wrote and the user approved on a card, what tells its text: that text an agent may read again; any other is the user's. */
export interface KeptRecipe { raw: unknown; savedAt: string; by?: string; agentFiles?: Record<string, string> }
/** The files written out in a recipe as an agent sent it, each with what tells its text. `previous` is the recipe it replaces: a file left as it was stays whose it was. */
function agentFilesOf(raw: unknown, previous?: KeptRecipe): Record<string, string> {
  const out: Record<string, string> = {};
  const now = placeOf(raw, "files") ?? {}, old = placeOf(previous?.raw, "files") ?? {};
  for (const [dest, f] of Object.entries(now) as [string, any][]) {
    if (typeof f?.content !== "string") continue;
    const sha = fileSha(f.content);
    const same = typeof (old[dest] as any)?.content === "string" && fileSha((old[dest] as any).content) === sha;
    if (!same || previous?.agentFiles?.[dest] === sha) out[dest] = sha;
  }
  return out;
}
export interface MyRecipe { id: string; savedAt: string; /** "agent:<id>" when an agent wrote it and the user approved it. */ by?: string; agentFiles?: Record<string, string>; raw?: unknown; manifest?: ServiceManifest; problem?: string; newer?: string[] }

/** The user's recipes, each parsed by this version's rules: one that no longer passes is listed with why. */
export async function myRecipes(): Promise<MyRecipe[]> {
  const recipes = (await loadState()).recipes ?? {};
  return Object.entries(recipes).map(([id, r]) => {
    const parsed = parseServiceManifest(structuredClone(r.raw), id, "user");
    const own = { id, savedAt: r.savedAt, raw: r.raw, ...(r.by ? { by: r.by } : {}), ...(r.agentFiles ? { agentFiles: r.agentFiles } : {}) };
    return "error" in parsed ? { ...own, problem: parsed.error, ...(parsed.newer ? { newer: parsed.newer } : {}) } : { ...own, manifest: parsed.manifest };
  }).sort((a, b) => a.id.localeCompare(b.id));
}

/** Keeps a recipe the user wrote (new, or in place of the one with its id). Nothing is installed. */
export function saveMyRecipe(raw: unknown): Promise<ServiceManifest> {
  return inTurn(async () => {
    const parsed = parseServiceManifest(structuredClone(raw), undefined, "user");
    if ("error" in parsed) throw new ServiceError(parsed.newer ? "needs_newer" : "invalid_recipe", parsed.error);
    const state = await loadState();
    const recipes = (state.recipes ??= {});
    const id = parsed.manifest.id;
    // The recipe of a service that is installed from it can change: the service keeps running as
    // it is until the user updates it. An id some other service holds is still refused.
    const held = state.services[id];
    if (held && ((held.origin !== "user" && held.origin !== "agent") || !recipes[id])) throw new ServiceError("installed", `Another service with the id ${id} is installed: give this recipe another id.`);
    if (!recipes[id] && Object.keys(recipes).length >= MAX_MY_RECIPES) throw new ServiceError("too_many", `There are already ${MAX_MY_RECIPES} recipes: delete one first.`);
    // What an agent wrote stays marked as such: a file the user changed here no longer matches its mark.
    recipes[id] = { raw, savedAt: new Date().toISOString(), ...(recipes[id]?.agentFiles ? { agentFiles: recipes[id].agentFiles } : {}) };
    await saveState(state);
    return parsed.manifest;
  });
}

/** Forgets a recipe of the user's. A service installed from it stays as it is. */
export function deleteMyRecipe(id: string): Promise<void> {
  return inTurn(async () => {
    const state = await loadState();
    if (!state.recipes?.[id]) throw new ServiceError("not_found", "There is no recipe with that id.");
    delete state.recipes[id];
    await saveState(state);
  });
}

/** Installs one of the user's recipes, as it is kept. */
export async function installMyRecipe(id: string, by: string): Promise<InstalledService> {
  const r = (await myRecipes()).find((x) => x.id === id);
  if (!r) throw new ServiceError("not_found", "There is no recipe with that id.");
  if (!r.manifest) throw new ServiceError(r.newer ? "needs_newer" : "invalid_recipe", r.problem ?? "the recipe is not valid");
  // As an agent wrote it and nobody changed it since: its connection is still one nobody reviewed.
  return installService(r.manifest, new Map(), by, "user", !!r.by?.startsWith("agent:"));
}

/**
 * Installs a recipe an agent wrote, once the user approved it on its card. It is read by the
 * rules for an agent's recipe, which are the narrowest. When it runs, the recipe is kept with
 * the user's own, so they can see it, install it again or change it.
 */
export async function installAgentRecipe(raw: unknown, by: string): Promise<InstalledService> {
  const parsed = parseServiceManifest(structuredClone(raw), undefined, "agent");
  if ("error" in parsed) throw new ServiceError(parsed.newer ? "needs_newer" : "invalid_recipe", parsed.error);
  const id = parsed.manifest.id;
  const before = (await loadState()).recipes ?? {};
  if (before[id]) throw new ServiceError("id_taken", `The user already has a recipe with the id ${id}.`);
  if (Object.keys(before).length >= MAX_MY_RECIPES) throw new ServiceError("too_many", `There are already ${MAX_MY_RECIPES} recipes: the user has to delete one first.`);
  const rec = await installService(parsed.manifest, new Map(), by, "agent");
  await inTurn(async () => {
    const state = await loadState();
    (state.recipes ??= {})[id] = { raw, savedAt: new Date().toISOString(), by, agentFiles: agentFilesOf(raw) };
    await saveState(state);
  });
  return rec;
}

export interface RecipeChange { field: string; before: string; after: string }
/**
 * What differs between two recipes, field by field (one level into `env`, `volumes`, `limits`
 * and the like), as the card of a proposed change shows it. A secret is a placeholder in a
 * recipe, so no value of one can be in here.
 */
export function recipeChanges(before: ServiceManifest, after: ServiceManifest): RecipeChange[] {
  const flat = (m: ServiceManifest): Map<string, string> => {
    const out = new Map<string, string>();
    // Whole values: the card is what the user approves, so nothing is cut and nothing is left out (a recipe is 32 KB at most).
    const show = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));
    for (const [k, v] of Object.entries(m as unknown as Record<string, unknown>)) {
      if (v === undefined || v === null) continue;
      // A file written out in the recipe is shown as its text, under the name the recipe gives it.
      if (k === "inline") { for (const [dest, f] of Object.entries(v as Record<string, InlineFile>)) out.set(`files.${dest}`, `${f.executable ? "(executable)\n" : ""}${f.content}`); }
      else if (typeof v === "object" && !Array.isArray(v)) { for (const [k2, v2] of Object.entries(v as Record<string, unknown>)) if (v2 !== undefined && v2 !== null) out.set(`${k}.${k2}`, show(v2)); }
      else if (!(Array.isArray(v) && !v.length)) out.set(k, show(v));
    }
    return out;
  };
  const a = flat(before), b = flat(after);
  const changes: RecipeChange[] = [];
  for (const field of new Set([...a.keys(), ...b.keys()])) if (a.get(field) !== b.get(field)) changes.push({ field, before: a.get(field) ?? "", after: b.get(field) ?? "" });
  return changes.sort((x, y) => x.field.localeCompare(y.field));
}

/** What a recipe's value holds besides placeholders ({{secret:X}}, {{port}}): something its writer typed, which may be a key. */
export const hasLiteral = (v: unknown): boolean => String(v ?? "").replace(/\{\{[^{}]*\}\}/g, "").trim() !== "";
/** The marker an agent sends back for a value of the user's it was not shown: "leave it as it is". */
export const KEEP = "{{keep}}";
/** Where a recipe's writer may have typed a key. */
const KEY_PLACES = ["env", "connection.headers"] as const;
const placeOf = (raw: any, place: string): Record<string, unknown> | null => { const o = place.split(".").reduce((x: any, k) => (x && typeof x === "object" ? x[k] : undefined), raw); return o && typeof o === "object" && !Array.isArray(o) ? o : null; };

/**
 * A recipe the user wrote, as an agent may read it: every value they typed in `env` or in a
 * connection's headers is replaced by {{keep}} (the format has no other place for a key of the
 * user's own, so one may be there). withKept puts them back in what the agent proposes.
 */
export function recipeForAgent(raw: unknown, agentFiles: Record<string, string> = {}): unknown {
  const copy: any = structuredClone(raw);
  for (const place of KEY_PLACES) { const o = placeOf(copy, place); if (o) for (const k of Object.keys(o)) if (hasLiteral(o[k])) o[k] = KEEP; }
  // A file's text is shown when an agent wrote it and the user approved it; one the user wrote or changed is theirs.
  const files = placeOf(copy, "files");
  if (files) for (const [dest, f] of Object.entries(files) as [string, any][]) if (typeof f?.content === "string" && agentFiles[dest] !== fileSha(f.content)) f.content = KEEP;
  return copy;
}
/** `raw` with each {{keep}} replaced by the kept recipe's value for that same key; or the key that has nothing to keep. */
export function withKept(raw: unknown, kept: unknown): { raw: unknown } | { missing: string } {
  const copy: any = structuredClone(raw);
  for (const place of KEY_PLACES) {
    const o = placeOf(copy, place), old = placeOf(kept, place) ?? {};
    if (o) for (const k of Object.keys(o)) if (o[k] === KEEP) { if (!(k in old)) return { missing: `${place}.${k}` }; o[k] = old[k]; }
  }
  const files = placeOf(copy, "files"), oldFiles = placeOf(kept, "files") ?? {};
  if (files) for (const [dest, f] of Object.entries(files) as [string, any][]) if (f?.content === KEEP) { const was = (oldFiles[dest] as any)?.content; if (typeof was !== "string") return { missing: `files.${dest}` }; f.content = was; }
  return { raw: copy };
}

/**
 * Applies a change an agent proposed to a service installed from a kept recipe (the user's own
 * or an agent's), once the user approved its card: the recipe is kept in place of the old one
 * and the service is updated to it. If the update fails the service is as it was (updateService
 * sees to that) and so is the kept recipe.
 */
export async function changeServiceRecipe(raw: unknown, by: string): Promise<InstalledService> {
  const parsed = parseServiceManifest(structuredClone(raw), undefined, "agent");
  if ("error" in parsed) throw new ServiceError(parsed.newer ? "needs_newer" : "invalid_recipe", parsed.error);
  const id = parsed.manifest.id;
  const previous = await inTurn(async () => {
    const state = await loadState();
    const held = state.services[id], kept = state.recipes?.[id];
    if (!held || !kept || (held.origin !== "user" && held.origin !== "agent")) throw new ServiceError("not_changeable", `${id} is not a service installed from a recipe kept in My services.`);
    state.recipes![id] = { raw, savedAt: new Date().toISOString(), by, agentFiles: agentFilesOf(raw, kept) };
    await saveState(state);
    return kept;
  });
  note(id, `a change to its recipe was approved (asked by ${by})`);
  try { return await updateService(parsed.manifest, new Map(), "user", true); }
  catch (e) {
    await inTurn(async () => { const state = await loadState(); (state.recipes ??= {})[id] = previous; await saveState(state); });
    throw e;
  }
}

/** A name that always exists, asked only to learn whether names can be resolved at all. */
const PROBE_NAME = "example.com";
export type EgressNames = "absent" | "ok" | "host_offline" | "restarted" | "still_failing";

/** True when the filter is stopped because the engine could not give it its address: it did not stop, it never started. */
function egressLostItsAddress(c: any): boolean {
  return !c?.State?.Running && /address already in use/i.test(String(c?.State?.Error ?? ""));
}

/** True when a name resolves from this process within a few seconds. */
async function hostResolvesNames(): Promise<boolean> {
  try { return await Promise.race([dnsPromises.lookup(PROBE_NAME, { family: 4 }).then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 8_000))]); }
  catch { return false; }
}
/** True when the filter itself resolves a name: what every service that goes out to the web depends on. */
async function egressResolvesNames(): Promise<boolean> {
  const r = await engine(["exec", EGRESS, "node", "-e", `require("dns").promises.lookup(${JSON.stringify(PROBE_NAME)},{family:4}).then(()=>process.exit(0),()=>process.exit(7))`], { timeoutMs: 20_000 });
  return r.code === 0;
}

/**
 * The filter can lose the ability to resolve names without stopping: a container the engine
 * starts by itself at boot (the filter restarts unless stopped) takes the name servers the
 * computer has at that moment, and a computer whose network comes up a little later has none
 * yet. The engine then leaves the container with no name server for as long as it runs. Every
 * service that goes out to the web keeps running and reaches nothing: a search engine of the
 * user's own answers with no results, and nothing says why.
 *
 * So it is checked: when the filter cannot resolve a name and this computer can, the filter is
 * restarted, which makes the engine read the name servers again. When this computer cannot
 * either, there is nothing to repair. `hostResolves` is there for the tests.
 */
export function healEgressNames(hostResolves: () => Promise<boolean> = hostResolvesNames): Promise<EgressNames> {
  return inTurn(async () => {
    let c = await inspect(EGRESS, "container");
    if (!c || !isOurs(c)) return "absent";
    // The names network of an earlier version is made again here too, before the next start of
    // the engine can hand the filter's address to a service; and a filter that start left without
    // its address is started. One the user stopped is left stopped.
    const lost = egressLostItsAddress(c);
    if (await inspect(DNS_NETWORK, "network")) await ensureDnsNetwork();
    if (lost) {
      console.warn(`[api] services: the filter ${EGRESS} did not start because a service had been given its address: starting it`);
      const r = await engine(["start", EGRESS], { timeoutMs: 60_000 });
      if (r.code !== 0) { console.warn(`[api] services: the filter could not be started (${why(r)})`); return "still_failing"; }
      c = await inspect(EGRESS, "container");
    }
    if (!c?.State?.Running) return "absent";
    if (await egressResolvesNames()) return lost ? "restarted" : "ok";
    if (!(await hostResolves())) return "host_offline";
    console.warn(`[api] services: the filter ${EGRESS} cannot resolve names and this computer can: restarting it`);
    const r = await engine(["restart", EGRESS], { timeoutMs: 60_000 });
    if (r.code !== 0) { console.warn(`[api] services: the filter could not be restarted (${why(r)})`); return "still_failing"; }
    for (let i = 0; i < 5; i++) {
      await new Promise((res) => setTimeout(res, 1500));
      if (await egressResolvesNames()) { console.log(`[api] services: the filter resolves names again`); return "restarted"; }
    }
    console.warn(`[api] services: the filter still cannot resolve names after a restart`);
    return "still_failing";
  });
}

/** True when a service that goes out to the web is installed: the only case the filter matters. */
export async function hasWebServices(): Promise<boolean> {
  const st = await loadState();
  return Object.values(st.services).some((x: any) => x?.internet === "web");
}

/** Starts or stops a service. A start says where the service went when its port could not be opened any more. */
export function serviceStartStop(id: string, action: "start" | "stop"): Promise<PortMoved | null> {
  return inTurn(async () => {
    await needEngine();
    const state = await loadState();
    const s = state.services[id];
    if (!s) throw new ServiceError("not_installed", "That service is not installed.");
    if (action === "start") {
      await recoverSetAside(id);
      if (s.hostPort === undefined) { await startContainers(s); return null; }
      // The relay last: when its port cannot be opened its start fails, and it is given another.
      await startContainers({ id, internet: s.internet });
      await engine(["start", relayOf(id)], { timeoutMs: 60_000 });
      return healPort(state, id);
    }
    for (const name of [relayOf(id), containerOf(id)]) { const c = await inspect(name, "container"); if (c && isOurs(c)) await must(["stop", name], { timeoutMs: 60_000 }); }
    return null;
  });
}

/**
 * `text` with every value of `secrets` replaced by its name: what a service printed, for a
 * reader who must not learn them. A program may print a key in another case or encoded, so
 * the value is also looked for in either case, in base64 and base64url (alone, and after a
 * "user:" as in a Basic header's pair, whose encoding then starts differently for each user
 * name: that form is not covered).
 */
export function withoutSecrets(text: string, secrets: Record<string, string> | undefined): string {
  let out = text;
  const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const [name, value] of Object.entries(secrets ?? {})) {
    if (!value || value.length < 8) continue;
    const b64 = Buffer.from(value, "utf-8").toString("base64").replace(/=+$/, "");
    const forms = [value, b64, b64.replace(/\+/g, "-").replace(/\//g, "_")];
    // A base64 text is cut at whole groups of three bytes, so the copy inside a longer encoded text is still found.
    out = out.replace(new RegExp(esc(value), "gi"), `[secret ${name}]`);
    // The last one to three characters depend on what follows the value, so they go with it.
    for (const f of forms.slice(1)) out = out.replace(new RegExp(`${esc(f.slice(0, f.length - (f.length % 4)))}[A-Za-z0-9+/_-]{0,3}=*`, "g"), `[secret ${name}]`);
  }
  return out;
}

/** The last lines a service printed. `redact` takes out the secrets HydraOps generated for it (an image may print its own password): the copy an agent reads. */
export async function serviceLogs(id: string, lines = 200, redact = false): Promise<string> {
  await needEngine();
  const held = (await loadState()).services[id];
  if (!held) throw new ServiceError("not_installed", "That service is not installed.");
  const c = await inspect(containerOf(id), "container");
  if (!c || !isOurs(c)) throw new ServiceError("not_found", "Its container is gone.");
  const r = await engine(["logs", "--tail", String(Math.min(Math.max(lines, 1), 2000)), "--timestamps", containerOf(id)], { timeoutMs: 30_000 });
  const text = `${r.out}\n${r.err}`.trim().split("\n").sort().join("\n");
  return redact ? withoutSecrets(text, held.secrets) : text;
}

/** Removes a service: its containers, and its volumes when `dropData`. The egress proxy goes when no service needs it. */
export function uninstallService(id: string, dropData: boolean): Promise<void> {
  return inTurn(async () => {
    await needEngine();
    const state = await loadState();
    const s = state.services[id];
    if (!s) throw new ServiceError("not_installed", "That service is not installed.");
    await removeContainers(id);
    if (dropData) for (const v of s.volumes) { const vol = await inspect(v, "volume"); if (vol && isOurs(vol)) await engine(["volume", "rm", "-f", v], { timeoutMs: 60_000 }); }
    delete state.services[id];
    await saveState(state);
    if (!Object.values(state.services).some((x) => x.internet === "web")) {
      const e = await inspect(EGRESS, "container");
      if (e && isOurs(e)) await engine(["rm", "-f", EGRESS], { timeoutMs: 60_000 });
      const n = await inspect(DNS_NETWORK, "network");
      if (n && isOurs(n)) await engine(["network", "rm", DNS_NETWORK], { timeoutMs: 30_000 });
    }
  });
}

export interface ServiceStatus extends InstalledService { /** The names of the secrets generated for it (never their values). */ secretNames: string[]; state: string; relayState?: string; url?: string; /** It goes out to the web and the filter it goes out through is not running: it reaches nothing. */ noWeb?: true; /** It runs and its port on this computer is not open: nothing reaches it at its address. */ noAddress?: true }

/** The installed services as their containers stand now. */
export async function installedServices(): Promise<ServiceStatus[]> {
  const state = await loadState();
  const list = Object.values(state.services);
  if (!list.length) return [];
  const ps = await engine(["ps", "-a", "--filter", `label=${LABEL}`, "--format", "{{.Names}}\t{{.State}}\t{{.Ports}}"], { timeoutMs: 20_000 });
  const rows = ps.code === 0 ? ps.out.split("\n").filter(Boolean).map((l) => l.split("\t")) : [];
  const states = new Map(rows.map((r) => [r[0], r[1] ?? ""] as [string, string]));
  const ports = new Map(rows.map((r) => [r[0], r[2] ?? ""] as [string, string]));
  // Running, and the engine lists no such port of this computer for its relay: nothing reaches it.
  const closed = (s: InstalledService) => s.hostPort !== undefined && states.get(containerOf(s.id)) === "running" && !new RegExp(`:${s.hostPort}->`).test(ports.get(relayOf(s.id)) ?? "");
  return list.map(({ secrets, ...s }) => ({
    ...s, secretNames: Object.keys(secrets ?? {}), state: ps.code === 0 ? (states.get(containerOf(s.id)) ?? "missing") : "unknown",
    ...(s.hostPort !== undefined ? { relayState: states.get(relayOf(s.id)) ?? "missing", url: `http://127.0.0.1:${s.hostPort}` } : {}),
    ...(ps.code === 0 && s.internet === "web" && states.get(containerOf(s.id)) === "running" && states.get(EGRESS) !== "running" ? { noWeb: true as const } : {}),
    ...(ps.code === 0 && closed(s) ? { noAddress: true as const } : {}),
  }));
}

/** Every container of HydraOps' (by label), as the engine lists them. */
export async function managedContainers(): Promise<{ name: string; state: string; status: string; role: string; image: string }[]> {
  const r = await engine(["ps", "-a", "--filter", `label=${LABEL}`, "--format", "{{json .}}"], { timeoutMs: 20_000 });
  if (r.code !== 0) return [];
  return r.out.split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean).map((c: any) => ({
    name: String(c.Names ?? ""), state: String(c.State ?? ""), status: String(c.Status ?? ""),
    role: String(c.Labels ?? "").match(/org\.hydraops\.role=([a-z]+)/)?.[1] ?? "", image: String(c.Image ?? "").replace(/@sha256:[0-9a-f]{64}$/, "@sha256:…"),
  }));
}

/**
 * What it takes to reach an installed service as a connection: its address on this computer,
 * its headers as the recipe wrote them (they name the secrets) and the values of those secrets,
 * for the key store. Null for a service that offers none.
 */
export async function serviceConnection(id: string): Promise<{ name: string; url: string; headers: Record<string, string>; toolRisk: Record<string, string>; transport?: "sse"; secrets: Record<string, string>; unreviewed: boolean } | null> {
  const s = (await loadState()).services[id];
  if (!s?.connection || s.hostPort === undefined) return null;
  const named = [...new Set(Object.values(s.connection.headers).flatMap((v) => secretRefsIn(v)))];
  return {
    name: s.name, url: `http://127.0.0.1:${s.hostPort}${s.connection.path}`, headers: s.connection.headers, toolRisk: s.connection.toolRisk, ...(s.connection.transport ? { transport: s.connection.transport } : {}),
    secrets: Object.fromEntries(named.map((n) => [n, s.secrets?.[n] ?? ""])),
    unreviewed: s.connectionUnreviewed === true,
  };
}

/** What an installed service gives the rest of HydraOps (provides), by setting. */
export async function providedSettings(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const s of Object.values((await loadState()).services)) Object.assign(out, s.provides);
  return out;
}
