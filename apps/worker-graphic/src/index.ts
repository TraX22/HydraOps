// worker-graphic — agents with workerType 'graphic'.
// Decides chat-vs-draw per prompt: drawing requests go through generateImage
// (engine from agentConfigs.graphicEngine), everything else is a normal
// personality-driven text reply. Images are saved under the ROOT storage/
// dir so the API's /storage static route can serve them to the chat.
import { config as loadDotenv } from "dotenv";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import path from "node:path";

import { loadEnv, urlForLog, envFile, dataRoot, agentsDir, storageDir, logsDir, usersDir, craftDir, readLocalLlmEnv } from "@hydraops/config";

loadDotenv({ path: envFile });

import { taskChainIds, createDb, processedEvents, tasks, agentConfigs, systemConfigs, workerStatus, recordToolUsage, recordSecurityEvents, createPendingAction, loadPendingAction, finishPendingAction, loadTaskActions, createContinuationTask, loadRecentChannelHistory, historyOptions, searchAgentTasks, isTaskCancelled, modelNeverAnswered, toolsNamedNotCalled, connectionsNamedNotCalled, linksCitedNotOpened, taskChainToolNames, lastTaskToolNames, taskChainAutoApproved, calendarAgendaBlock, isTimeZone, systemTimeZone, calendarTaskContext } from "@hydraops/db";
import { parseEnvelope, buildEnvelope } from "@hydraops/events";
import { connectNats, ensureEventsStream, getJs, publishJson, subjectForType, createCancelRegistry } from "@hydraops/nats";
import { and, desc, eq, ne } from "drizzle-orm";
import { generateText as llmGenerateText, generateImage, resolveLLMConfig, resolveMaxSteps, buildUserMessage } from "@hydraops/llm";
import { DRAW_NOW_INSTRUCTION, requestText } from "./image-prompt.js";
import { syncOwnAddons } from "@hydraops/addons";
import { createResultFiles, createResultViews, taskFilesContext, conversationFiles, conversationFilesPrompt, type ConversationFile, createRegistry, createSourceCollector, historyAssistantText, sourcesNoteRow, withoutSourcesNote, createTaskSecurity, resolveSecurityMode, executeApprovedCall, continuationPrompt, carriedSkillsPrompt, noteSkillsOpened, filterMcpConfigForTools, EXTERNAL_CONTENT_RULE, skillsPromptSection, isValidSkillName, listInstalledSkills, createProgressTracker, createTaskVault, vaultBudgetChars, stepToolImages, planModePrompt, planFromProposal, planFromText, createPlanTools, type Plan, setupToolsOnDemand, CARRY_MAX, CARRY_MAX_LOCAL, systemPromptOf, harvestMediaFiles, connectionOrigins, agentFilesPrompt, agentMemoryPrompt } from "@hydraops/addons";
import { tool } from "ai";
import { z } from "zod";
import { AckPolicy } from "nats";

const WORKER_TYPE = "graphic";
const env = loadEnv({ ...process.env, SERVICE_NAME: process.env.SERVICE_NAME ?? "worker-graphic" });
const consumerName = env.SERVICE_NAME;

const rootDir = dataRoot;

// --- file logging → storage/logs/<service>.log (served by GET /workers/:id/logs) ---
import { createWriteStream, mkdirSync } from "node:fs";
try { mkdirSync(logsDir, { recursive: true }); } catch { /* exists */ }
const logStream = createWriteStream(path.join(logsDir, `${consumerName}.log`), { flags: "a" });
for (const level of ["log", "error"] as const) {
  const orig = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    try { logStream.write(`[${new Date().toISOString()}]${level === "error" ? " ERROR:" : ""} ${args.map(String).join(" ")}\n`); } catch { /* ignore */ }
    orig(...args);
  };
}

const { db, client: sqliteClient } = createDb(env.DATABASE_URL);
const nc = await connectNats(env.NATS_URL);
await ensureEventsStream(nc);
const js = await getJs(nc);
// Stop button / /cancel: aborts the task this worker is running (see createCancelRegistry).
const cancels = createCancelRegistry(nc, consumerName);

console.log(`[${consumerName}] listening for agent.task_assigned (workerType=${WORKER_TYPE}) on ${urlForLog(env.NATS_URL)}`);

const globalRegistry = await createRegistry();
// The MCP servers this worker connects: the ones the agents of its kind were given in
// their tools.md. A server no such agent uses is not started here (every worker used to
// start every server). An agent whose task arrives here counts as this worker's from
// then on, whatever its configured type. On any trouble the whole config is used, as before.
const servedAgents = new Set<string>();
async function mcpConfigForMyAgents(configStr: string, servingAgent?: string): Promise<string> {
  try {
    if (servingAgent) servedAgents.add(servingAgent);
    const cfgs = await (db as any).select().from(agentConfigs);
    const typeOf = new Map<string, string>(cfgs.map((c: any) => [String(c.agentId), String(c.workerType || "coder")]));
    const dirs: string[] = await (await import("node:fs/promises")).readdir(agentsDir).catch(() => []);
    const lines: string[] = [];
    for (const id of dirs) {
      if (id.startsWith(".") || ((typeOf.get(id) ?? "coder") !== WORKER_TYPE && !servedAgents.has(id))) continue;
      lines.push(...(await readAgentToolLines(id)));
    }
    return filterMcpConfigForTools(configStr, lines);
  } catch { return configStr; }
}
/**
 * The generation of my_addons: a number the API raises when an add-on is installed, updated or
 * removed, or the user asks for a reload. This worker reads the folder again when it changes.
 */
async function storedAddonsGeneration(): Promise<string> {
  const rows = await (db as any).select().from(systemConfigs).where(eq(systemConfigs.key, "addons_generation")).limit(1);
  return String(rows[0]?.value ?? "0");
}
/** In step with my_addons before the tools of a task are chosen. A task already running keeps the tools it started with. */
async function addonsInStep(): Promise<void> {
  try { await syncOwnAddons(globalRegistry, await storedAddonsGeneration()); }
  catch (e: any) { console.warn(`[worker-graphic] add-ons could not be read again: ${e?.message ?? e}`); }
}
async function storedMcpConfig(): Promise<string> {
  const rows = await (db as any).select().from(systemConfigs).where(eq(systemConfigs.key, "mcp_servers_config")).limit(1);
  return rows[0]?.value || process.env.mcp_servers_config || '{"mcpServers":{}}';
}
/** The last Reconnect the user asked for in Tools → Connections (`{ server, at }`), or nothing. */
async function storedReconnectRequest(): Promise<string | null> {
  const rows = await (db as any).select().from(systemConfigs).where(eq(systemConfigs.key, "mcp_servers_reconnect")).limit(1);
  return rows[0]?.value ?? null;
}
// They start connecting now, in the background: a server can take longer than a task is
// willing to wait, and the first task should find them ready.
(async () => {
  try {
    await globalRegistry.mcpManager.ensure(await mcpConfigForMyAgents(await storedMcpConfig()), 0);
  } catch (e: any) { console.warn(`[${consumerName}]`, `MCP warm-up failed: ${e?.message ?? e}`); }
})();

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`[${consumerName}] Timeout of ${ms}ms: ${label}`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer!));
}

async function sendHeartbeat() {
  try {
    // A connection installed from Herramientas, or a change in an agent's tools, takes effect here.
    storedMcpConfig().then(mcpConfigForMyAgents).then((c) => globalRegistry.mcpManager.ensure(c, 0)).catch(() => {});
    // An add-on installed, updated or removed since: this worker has it (or no longer has it) from here on.
    addonsInStep().catch(() => {});
    // Tools → Connections → Reconnect: the worker that runs that server restarts it now.
    storedReconnectRequest().then((r) => globalRegistry.mcpManager.applyReconnectRequest(r)).catch(() => {});
    const configs = await (db as any).select().from(agentConfigs);
    for (const cfg of configs) {
      if (cfg.workerType === WORKER_TYPE) {
        await (db as any).update(agentConfigs)
          .set({ lastHeartbeat: new Date() })
          .where(eq(agentConfigs.agentId, cfg.agentId))
          .run();
      }
    }
    await (db as any).insert(workerStatus)
      .values({ workerId: consumerName, status: "online", lastHeartbeat: new Date(), updatedAt: new Date() })
      .onConflictDoUpdate({
        target: workerStatus.workerId,
        set: { status: "online", lastHeartbeat: new Date(), updatedAt: new Date() },
      })
      .run();
    // Sync MCP status (same contract as worker-coder; only when we have something to report)
    try {
      const statuses = globalRegistry.getServerStatuses();
      // An empty report is written too: it replaces what this worker said when it had connections.
      if (statuses) {
        await (db as any).insert(systemConfigs)
          .values({ key: `mcp_servers_status:${consumerName}`, value: JSON.stringify(statuses), updatedAt: new Date() })
          .onConflictDoUpdate({
            target: systemConfigs.key,
            set: { value: JSON.stringify(statuses), updatedAt: new Date() },
          })
          .run();
      }
    } catch (e) { console.error(`[${consumerName}] MCP status sync error`, e); }
  } catch { /* silent */ }
}
sendHeartbeat();
setInterval(sendHeartbeat, 20_000);

// Chat-vs-draw heuristic: explicit drawing verbs / image nouns → draw
const DRAW_PATTERNS = [
  /\b(dibuja|dibujame|dibújame|pinta|ilustra|genera|crea|hazme|haz)\b.*\b(imagen|dibujo|ilustraci[oó]n|foto|retrato|logo|póster|poster|wallpaper|avatar)\b/i,
  /\b(draw|paint|illustrate|generate|create|make)\b.*\b(image|picture|drawing|illustration|photo|portrait|logo|poster|wallpaper|avatar)\b/i,
  /\bimagen de\b/i,
  /\bimage of\b/i,
];

function wantsDrawing(prompt: string): boolean {
  return DRAW_PATTERNS.some((re) => re.test(prompt));
}

// Some models narrate the tool call instead of making it ("run tool
// {tool} with prompt is …"). The prompt they wrote is usually good, so it
// is recovered from the narration; the caller falls back to the user's text.
function leakedToolPrompt(text: string, tool: string): string | null {
  const m = text.match(new RegExp(`\\b${tool}\\b[^\\n]*?\\bprompt\\b\\s*(?:is|=|:)?\\s*["“']?([^"”'\\n]{10,})`, "i"));
  return m?.[1]?.trim() ?? null;
}

// Drop the narration from the reply: everything from the sentence that
// names the tool onwards.
function stripToolNarration(text: string, tool: string): string {
  const cut = text.search(new RegExp(`[^.\\n]*\\b${tool}\\b`, "i"));
  return cut > 0 ? text.slice(0, cut).trim() : "";
}

/** The token counts of two model calls of one task, added; whatever else the first one reports is kept. */
function addUsage(a: any, b: any): any {
  if (!b || typeof b !== "object") return a;
  if (!a || typeof a !== "object") return b;
  const out: any = { ...a };
  for (const k of ["inputTokens", "outputTokens", "totalTokens"]) {
    if (typeof a[k] === "number" || typeof b[k] === "number") out[k] = (Number(a[k]) || 0) + (Number(b[k]) || 0);
  }
  return out;
}

// agentConfigs.resolution (aspect) → concrete image dimensions
const IMAGE_SIZES: Record<string, [number, number]> = {
  "1:1": [1024, 1024],
  "16:9": [1280, 720],
  "9:16": [720, 1280],
  "4:3": [1024, 768],
  "3:4": [768, 1024],
};

function imageSize(resolution?: string | null): [number, number] {
  return IMAGE_SIZES[resolution ?? ""] ?? [1024, 1024];
}

const IMAGE_MODEL_HINT = /imagen|-image\b|leonardo|flux|dall|stable|sdxl|photon|phoenix|lucid/i;
// What "auto" draws with when the agent has no image engine of its own. Google stopped
// offering Imagen to every key (the old default, imagen-3.0-generate-002, answers 404);
// the Gemini image models are listed for all of them.
const FALLBACK_IMAGE_MODEL = "gemini-3.1-flash-image";
const BARE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The image engine this agent draws with. "auto" used to fall back to the
// agent's CHAT model, which sent a text model (gemini-*-flash) to the image
// endpoint and failed; auto now means the default image model unless the
// agent's own model is clearly an image one. A bare UUID is a Leonardo model
// id (the Agents view stores it without the "leonardo:" prefix) — without
// the prefix resolveLLMConfig would route it to Google.
function resolveImageEngine(agentCfg: any): string {
  let engine: string =
    agentCfg.graphicEngine && agentCfg.graphicEngine !== "auto"
      ? agentCfg.graphicEngine
      : agentCfg.model && IMAGE_MODEL_HINT.test(agentCfg.model)
        ? agentCfg.model
        : process.env.DEFAULT_IMAGE_MODEL || FALLBACK_IMAGE_MODEL;
  if (BARE_UUID.test(engine)) engine = `leonardo:${engine}`;
  return engine;
}

// Generate with the agent's engine and store the file where the chat serves
// it from (storage/results/<task>/image.<fmt>).
async function drawToStorage(
  taskId: string,
  agentCfg: any,
  getGlobalConfig: (key: string, defaultValue: string) => string,
  prompt: string,
  abortSignal?: AbortSignal,
): Promise<{ relPath?: string; sourceUrl: string | null; engine: string; error?: string }> {
  const imgConfig = resolveLLMConfig(resolveImageEngine(agentCfg), getGlobalConfig);
  const [imgWidth, imgHeight] = imageSize(agentCfg.resolution);
  console.log(`[${consumerName}] 🎨 Drawing task ${taskId} with ${imgConfig.provider}:${imgConfig.model} (${imgWidth}x${imgHeight})...`);
  const img = await generateImage(imgConfig, prompt, imgWidth, imgHeight, { abortSignal });
  if (!img.success || !img.base64) {
    return { sourceUrl: null, engine: imgConfig.model, error: img.error || "unknown error" };
  }
  // Engines don't always honour the requested format (Leonardo/Flux return
  // JPEG): name the file by what the bytes actually are, so the static
  // server sends the right content-type.
  const b64 = img.base64;
  const sniffed = b64.startsWith("/9j/") ? "jpg" : b64.startsWith("iVBOR") ? "png" : b64.startsWith("UklGR") ? "webp" : null;
  const format = sniffed ?? ((agentCfg.graphicFormat || "png").replace(/[^a-z]/gi, "") || "png");
  const dir = path.join(storageDir, "results", taskId);
  await mkdir(dir, { recursive: true });
  const fileName = `image.${format}`;
  await writeFile(path.join(dir, fileName), Buffer.from(img.base64, "base64"));
  return { relPath: `results/${taskId}/${fileName}`, sourceUrl: img.url ?? null, engine: imgConfig.model };
}

async function loadPersonality(agentId: string): Promise<{ context: string; memory: string; files: string[] }> {
  const fileTypes = ["agent", "soul", "skill", "tools", "memory", "heartbeat"];
  const files = await Promise.all(
    fileTypes.map(async (type) => {
      try {
        return await readFile(path.join(agentsDir, agentId, `${agentId}.${type}.md`), "utf-8");
      } catch {
        return "";
      }
    })
  );
  // The agent's notes go with what changes between tasks (see agentMemoryPrompt).
  const context = agentFilesPrompt(fileTypes, files, { skip: ["memory"] });
  return { context, memory: agentMemoryPrompt(fileTypes, files), files };
}

// [CRAFT] — el oficio del tipo de worker (craft/<tipo>.md): la teoría del rol,
// compartida por todos sus agentes. Leído por tarea, como el perfil, para
// poder editarlo en caliente; si falta, el prompt queda como antes.
async function loadCraft(): Promise<string> {
  try {
    const text = (await readFile(path.join(craftDir, `${WORKER_TYPE}.md`), "utf-8")).trim();
    if (!text) return "";
    return `\n[CRAFT — the trade you practice. The agent files below define WHO you are; this defines the profession you bring to every task]\n${text}\n`;
  } catch {
    return "";
  }
}
loadCraft().then((c) => console.log(`[${consumerName}] craft ${c ? `loaded (craft/${WORKER_TYPE}.md)` : "missing — running without trade knowledge"}`));

// [USER PROFILE] block for the system prompt, read fresh from users/profile.json
// on every task (like the personality files) so edits apply without restart.
// [CALENDAR] block: today and the next days of the shared calendar, in the user's zone.
async function loadAgenda(): Promise<string> {
  try {
    const [row] = await (db as any).select().from(systemConfigs).where(eq(systemConfigs.key, "calendar_timezone")).limit(1);
    return await calendarAgendaBlock(db, { tz: isTimeZone(row?.value) ? row.value : systemTimeZone() });
  } catch { return ""; }
}

async function loadUserProfile(): Promise<string> {
  try {
    const p = JSON.parse(await readFile(path.join(usersDir, "profile.json"), "utf-8"));
    const lines = [
      p.name && `- Name: ${p.name}`,
      // What "my e-mail" or "my personal account" means when an agent has several addresses to choose from.
      p.email && `- Their personal e-mail address: ${p.email}`,
      p.occupation && `- Occupation: ${p.occupation}`,
      p.tools && `- Tools & tech they use: ${p.tools}`,
      p.interests && `- Interests: ${p.interests}`,
      p.notes && `- Notes from the user: ${p.notes}`,
    ].filter(Boolean);
    if (lines.length === 0) return "";
    return `\n\n[USER PROFILE — the human you are talking to. Use this to personalize your answers and recommendations]\n${lines.join("\n")}`;
  } catch {
    return "";
  }
}


// --- Approved actions: run a held sensitive call as-is, without the model ---
// (see @hydraops/addons provenance.ts and approvals.ts). The approval is the user's
// decision on that one stored call; nothing is generated again.
async function readAgentToolLines(agentId: string): Promise<string[]> {
  try {
    const md = await readFile(path.join(agentsDir, agentId, `${agentId}.tools.md`), "utf-8");
    return md.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("-")).map((l) => l.substring(1).trim());
  } catch { return []; }
}
async function runApprovedAction(actionId: string): Promise<void> {
  const action = await loadPendingAction(db, actionId);
  if (!action || action.status !== "approved") return;
  const globalConfigs = await (db as any).select().from(systemConfigs);
  const localLlm = readLocalLlmEnv();
  const getGlobalConfig = (key: string, defaultValue: string) => {
    if (key in localLlm) return localLlm[key] || defaultValue;
    const found = globalConfigs.find((c: any) => c.key === key);
    return found ? found.value : process.env[key] || defaultValue;
  };
  const mcpServersConfigStr = getGlobalConfig("mcp_servers_config", '{"mcpServers":{}}');
  // Connect or reconnect what changed; a server that failed earlier is retried here.
  const agentId = String(action.agentId);
  await addonsInStep();
  await globalRegistry.mcpManager.ensure(await mcpConfigForMyAgents(mcpServersConfigStr, agentId), 15_000);
  console.log(`[${consumerName}] Running approved ${action.toolName} (${actionId}) for ${agentId}...`);
  const outcome = await executeApprovedCall(globalRegistry, {
    actionId: String(actionId),
    toolName: String(action.toolName),
    args: action.args ?? {},
    requestedTools: await readAgentToolLines(agentId),
    nativeState: JSON.parse(getGlobalConfig("native_addons_state", "{}")),
    context: {
      agentId,
      searchPastTasks: (query: string, limit?: number) => searchAgentTasks(sqliteClient, agentId, query, limit),
      // The held call came from a task that had read outside content; a replayed
      // delegate_task must hand that taint on.
      taintOrigins: () => (Array.isArray(action.origins) ? action.origins : []),
      // The same task folder, attachments and connections as the task that asked: an
      // approved download writes its progress note and reaches the configured ComfyUI, an
      // approved upload finds the task's files.
      ...taskFilesContext(storageDir, String(action.taskId), mcpServersConfigStr),
      // The addresses the connections gave, in this task and in the ones it continues (connection_file).
      linkDirs: (await taskChainIds(db, String(action.taskId)).catch(() => [String(action.taskId)])).map((id) => path.join(storageDir, "results", id)),
    },
  });
  if (!(await finishPendingAction(db, actionId, outcome.ok ? "executed" : "failed", outcome.result))) {
    // Not over: the service behind it asked the user something, and the call waits with that question.
    console.log(`[${consumerName}] Approved ${action.toolName} (${actionId}): waiting for the user's answer.`);
    return;
  }
  // Every call of that task decided (and at least one ran) → the agent carries on with the outcomes.
  try {
    const next = await createContinuationTask(db, { taskId: String(action.taskId), producer: consumerName });
    if (next) console.log(`[${consumerName}] Continuation task ${next} created for ${action.taskId}.`);
  } catch (e: any) { console.warn(`[${consumerName}] could not create the continuation task: ${e?.message ?? e}`); }
  console.log(`[${consumerName}] Approved ${action.toolName} (${actionId}): ${outcome.ok ? "executed" : "failed"}.`);
}
const approvalsSub = await js.pullSubscribe(subjectForType("action.approved"), {
  stream: "EVENTS",
  config: {
    durable_name: "worker_graphic_action_approved",
    ack_policy: AckPolicy.Explicit,
  },
});
approvalsSub.pull({ batch: 1, expires: 1000 });
setInterval(() => approvalsSub.pull({ batch: 1, expires: 1000 }), 2000);
(async () => {
  for await (const m of approvalsSub) {
    let approvedId = "";
    try {
      const envlp = parseEnvelope(JSON.parse(new TextDecoder().decode(m.data)));
      const data = envlp.data as any;
      if (data.workerType === WORKER_TYPE) {
        approvedId = String(data?.actionId ?? "");
        const inserted = await (db as any).insert(processedEvents).values({ consumerName, eventId: envlp.id })
          .onConflictDoNothing().returning({ eventId: processedEvents.eventId });
        if (inserted.length > 0) await runApprovedAction(String(data.actionId));
      }
    } catch (e: any) {
      console.error(`[${consumerName}] approved action failed: ${e?.message ?? e}`);
      if (approvedId) await finishPendingAction(db, approvedId, "failed", String(e?.message ?? e)).catch(() => {});
    }
    m.ack();
  }
})();

const sub = await js.pullSubscribe(subjectForType("agent.task_assigned"), {
  stream: "EVENTS",
  config: {
    durable_name: "worker_graphic_task_assigned",
    ack_policy: AckPolicy.Explicit,
  },
});
sub.pull({ batch: 1, expires: 1000 });
setInterval(() => sub.pull({ batch: 1, expires: 1000 }), 1000);

for await (const m of sub) {
  const started = Date.now();
  let taskId: string | undefined;
  try {
    const envlp = parseEnvelope(JSON.parse(new TextDecoder().decode(m.data)));
    const data = envlp.data as any;
    if (data.workerType !== WORKER_TYPE) {
      m.ack();
      continue;
    }

    const inserted = await (db as any)
      .insert(processedEvents)
      .values({ consumerName, eventId: envlp.id })
      .onConflictDoNothing()
      .returning({ eventId: processedEvents.eventId });
    if (inserted.length === 0) {
      m.ack();
      continue;
    }

    taskId = data.taskId as string;
    const agentId = data.agentId as string;
    const channel = (data.channel as string) || "main";
    const taskRows = await (db as any).select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
    if (taskRows[0]?.status === "cancelled") {
      console.log(`[${consumerName}] Task ${taskId} was cancelled before it started — skipped`);
      m.ack();
      continue;
    }
    let userPrompt = (data.prompt as string) || taskRows[0]?.prompt || "";
    // A task the calendar started: the agent is told so (the chat shows the prompt as written).
    userPrompt = (await calendarTaskContext(db, taskId)) + userPrompt;
    // A continuation: the user decided on the calls held in the original task; the message
    // carries the outcomes so the agent picks up where it stopped (see approvals.ts).
    const continuationOf = taskRows[0]?.continuationOf ? String(taskRows[0].continuationOf) : null;
    // The skills the original task had opened come along: a continuation is a new task whose
    // model never saw them, and without them it drifts from the procedure it was following.
    let carriedSkills: string[] = [];
    if (continuationOf) {
      const decided = await loadTaskActions(db, continuationOf);
      const originalRows = await (db as any).select({ prompt: tasks.prompt, resultMeta: tasks.resultMeta }).from(tasks).where(eq(tasks.id, continuationOf)).limit(1);
      if (decided.length) userPrompt = continuationPrompt(String(originalRows[0]?.prompt ?? ""), decided);
      const carried = await carriedSkillsPrompt((originalRows[0]?.resultMeta as any)?.skillsUsed).catch(() => ({ text: "", names: [] as string[] }));
      if (carried.text) { userPrompt += `\n\n${carried.text}`; carriedSkills = carried.names; }
      if (carriedSkills.length) console.log(`[${consumerName}] continuation of ${continuationOf} carries the skills it had open: ${carriedSkills.join(", ")}`);
    }
    if (!userPrompt) {
      m.ack();
      continue;
    }

    const cfgRows = await (db as any).select().from(agentConfigs).where(eq(agentConfigs.agentId, agentId)).limit(1);
    const agentCfg = cfgRows[0] ?? {};

    const globalConfigs = await (db as any).select().from(systemConfigs);
    // El LLM local se relee del .env en cada tarea. Es su única fuente (la API
    // lo borra de system_configs a propósito) y el .env solo se carga al
    // arrancar, así que sin esto cambiar de servidor local no surtía efecto
    // hasta reiniciar la aplicación entera.
    const localLlm = readLocalLlmEnv();
    const getGlobalConfig = (key: string, defaultValue: string) => {
      if (key in localLlm) return localLlm[key] || defaultValue;
      const found = globalConfigs.find((c: any) => c.key === key);
      return found ? found.value : process.env[key] || defaultValue;
    };

    let resultMeta: Record<string, unknown>;
    let previewText: string;

    // One path for everything: the agent's LLM decides when to draw by calling
    // the generate_image tool and writes the engine prompt itself (that IS the
    // personality's craft: style, palette, transparent background…). Before,
    // a keyword regex sent "draw" requests straight to the engine with the raw
    // user text and everything else got a text-only reply telling the user to
    // rephrase. The regex now only reinforces explicit asks (see below).
    const explicitDraw = wantsDrawing(userPrompt);
    const textModel = agentCfg.model || process.env.DEFAULT_MODEL || "";
    if (!textModel) {
      console.error("[worker-graphic] ERROR: no text model configured. Pick one in Config → Default model, or assign one to the agent.");
    }
    let llmConfig = resolveLLMConfig(textModel, getGlobalConfig);
    if (llmConfig.provider === "leonardo") {
      llmConfig = resolveLLMConfig(process.env.DEFAULT_MODEL || "", getGlobalConfig);
    }
    const { context: personality, memory: memorySection, files: personalityFiles } = await loadPersonality(agentId);
    const craft = await loadCraft();
    const userProfile = await loadUserProfile();
    // The calendar's next days change on their own: they go with what changes (see systemPromptOf).
    const agenda = await loadAgenda();
    const currentDate = new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
    const contextType = channel === "main" ? "the main chat" : "a private conversation";
    const systemPrompt = `You are ${agentId}. Your identity is defined EXCLUSIVELY by the attached files. You are a graphic/visual agent with a generate_image tool: whenever the user wants an image, sprite, asset, drawing, icon, logo, background or any visual — in ANY wording — say in 1-3 lines what you will draw, then CALL generate_image with a polished English prompt. After it returns, reply with a short note on the result and suggested Next Steps. Never ask the user to rephrase or to use a "magic phrase".
${craft}
${personality}

---
[SYSTEM CONTEXT — Do not modify behavior, only environment info]
- Current date: ${currentDate}
- Conversation channel: ${contextType}
- The chat renders Markdown. For diagrams or simple charts, answer with a \`\`\`mermaid fenced code block (flowchart, sequence, pie, timeline…) — it renders as a real diagram. Use Markdown tables for tabular data; avoid ASCII-art boxes.
- Text the user will copy and paste somewhere else (a prompt, a command, a message to send, a snippet) goes whole inside a fenced code block of its own (three backticks; a quote or bold text is not a frame): the chat shows it there with a copy button. Your own comments stay outside the block. If that text has a fenced block inside, open and close the outer one with four backticks.
- If the user only greets, introduce yourself briefly according to your soul.
- You can only act through the tools listed for you. If a request needs something you have no tool for (asking another agent, sending a message, running code…), say so plainly and suggest what the user can do — never claim to have done it.
- Links: only give a URL you actually opened or saw in a tool result or in this conversation (earlier answers list their sources). Never reconstruct an address from memory, and never call one "verified" or "confirmed" unless you opened it in this turn. If you do not have the link, say so and offer to look it up.
${EXTERNAL_CONTENT_RULE}
- If there is a direct question or task, answer without greeting first.${explicitDraw ? "\n- The user explicitly asked for an image: you MUST call generate_image in this turn." : ""}${userProfile}`;

    // Same tool set as worker-general: natives/my_addons + MCP tools
    const nativeState = JSON.parse(getGlobalConfig("native_addons_state", "{}"));
    const mcpServersConfigStr = getGlobalConfig("mcp_servers_config", '{"mcpServers":{}}');
    // Connect or reconnect what changed; a server that failed earlier is retried here.
    await addonsInStep();
    await globalRegistry.mcpManager.ensure(await mcpConfigForMyAgents(mcpServersConfigStr, agentId), 15_000);

    // MCP tools pass if the chat UI enabled the server (enabledMcpServers) or,
    // failing that, if the agent's tools.md mentions the server/tool.
    const enabledMcpServers = (data.enabledMcpServers as string[]) || [];
    const agentRequestedTools = (personalityFiles[3] || "")
      .split("\n").map((l: string) => l.trim())
      .filter((l: string) => l.startsWith("-"))
      .map((l: string) => l.substring(1).trim());
    // Strict per-agent gating: a tool (native or MCP) runs only if this agent's
    // tools.md names it. Identical rule across all workers (see registry).
    // /plan: this task only reads and proposes (see @hydraops/addons plan.ts). The
    // read-only cut of the agent's tools, plus propose_plan; the plan lands on the task.
    const planMode = taskRows[0]?.mode === "plan";
    const planSeed: Plan | null = planMode && taskRows[0]?.plan && typeof taskRows[0].plan === "object" ? (taskRows[0].plan as Plan) : null;
    const planParentRows = planSeed?.parentTaskId ? await (db as any).select({ plan: tasks.plan }).from(tasks).where(eq(tasks.id, planSeed.parentTaskId)).limit(1) : [];
    const planPrevious: Plan | null = planParentRows[0]?.plan && typeof planParentRows[0].plan === "object" ? (planParentRows[0].plan as Plan) : null;
    const planVersion = planSeed?.version ?? 1;
    const allowedToolsAll = globalRegistry.resolveAllowedToolNames(agentRequestedTools, enabledMcpServers);
    const allowedTools = planMode ? globalRegistry.readOnlyToolNames(allowedToolsAll) : allowedToolsAll;
    // Usage tracking: the sink collects every tool call this turn; flushed to
    // DB after the LLM finishes so we can report what each agent actually uses.
    const toolUsageLog: { toolName: string; source: string; status: string }[] = [];
    // Skills this task opened (skills_view), by name: stored with the result for Statistics.
    const skillsOpened = new Set<string>(carriedSkills);
    const usageSink = (toolName: string, source: string, status: 'ok' | 'blocked' | 'error' | 'held', args?: unknown) => {
      toolUsageLog.push({ toolName, source, status });
      const skill = (args as { name?: unknown } | undefined)?.name;
      if (toolName === 'skills_view' && status === 'ok' && isValidSkillName(skill)) skillsOpened.add(skill);
    };
    // URLs the tools open or surface while answering: stored with the result, shown as
    // "Sources" and replayed in the history (see @hydraops/addons sources.ts).
    const sourceCollector = createSourceCollector();
    // Prompt-injection state of this task: set when a tool brings in third-party
    // content, which then reaches the model marked as data (see provenance.ts).
    // From then on a sensitive call is HELD for the user's approval (mode 'ask').
    // What the agent is doing, shown under the chat's typing dots (see @hydraops/addons progress.ts).
    const progress = createProgressTracker((p) => (db as any).update(tasks).set({ progress: p }).where(eq(tasks.id, taskId!)).run());
    // Long tool results are kept whole here and digested for the model (see @hydraops/addons vault.ts).
    const vault = createTaskVault({ dir: path.join(storageDir, "results", taskId!, "vault"), onChange: (s) => progress.vault(s), budgetChars: vaultBudgetChars(llmConfig.provider) });
    // A task carrying out a plan starts with what the planning task already read.
    if (taskRows[0]?.planOf) await vault.importFrom(path.join(storageDir, "results", String(taskRows[0].planOf), "vault")).catch(() => 0);
    if (continuationOf) await vault.importFrom(path.join(storageDir, "results", continuationOf, "vault")).catch(() => 0);
    // Tools the user approved "for the rest of the task" on this chain: they no longer ask.
    const autoApproved = await taskChainAutoApproved(db, taskId!).catch(() => [] as string[]);
    const taskSecurity = createTaskSecurity({
      mode: resolveSecurityMode(getGlobalConfig("security_mode", "ask"), agentCfg?.securityMode),
      // One image per task is bound elsewhere; a video is held (it is the costly one).
      neverHold: ["generate_image", ...autoApproved],
      // The agent's permanent memory: an injected rule saved there would outlive the task.
      alwaysHold: ["remember"],
      // Delegated by a task that had read outside content (delegate_task passes it on).
      inherited: Array.isArray(taskRows[0]?.inheritedTaint) ? taskRows[0].inheritedTaint : undefined,
      onHold: ({ toolName, args, origins }) => createPendingAction(db, { taskId: taskId!, agentId, channel, toolName, args, origins }),
    });
    // Bind the calling agent's identity so identity-aware tools (`remember`,
    // `recall`) act on the right agent without trusting model input.
    const resultFiles = createResultFiles(storageDir); const resultViews = createResultViews();
    // The files earlier replies of this chat left (filled once the history is loaded below).
    const convFiles: ConversationFile[] = [];
    const toolContext = {
      agentId,
      searchPastTasks: (query: string, limit?: number) => searchAgentTasks(sqliteClient, agentId, query, limit),
      // recall: a past answer written after reading outside content taints this task too.
      external: (tool: string, ref: string | undefined, content: string) => taskSecurity.external(tool, ref, content),
      // delegate_task: hand this task's taint on to the agent it delegates to.
      taintOrigins: () => taskSecurity.origins(),
      // comfy_workflows: where a prepared workflow and a collected result are written, where
      // the user's attachments are, and the address its connection is configured with.
      ...taskFilesContext(storageDir, String(taskId), mcpServersConfigStr),
      // The addresses the connections gave, in this task and in the ones it continues (connection_file).
      linkDirs: (await taskChainIds(db, String(taskId)).catch(() => [String(taskId)])).map((id) => path.join(storageDir, "results", id)),
      // Files a tool leaves for the user: stored with the result, shown in the chat.
      addResultFile: resultFiles.add, addResultView: resultViews.add,
      // Tools that take a file accept the conversation's recent files by the path the chat shows.
      conversationFiles: () => convFiles,
      // The task's start: media older than this in a connection's folder is not harvested.
      since: started,
    };
    noteSkillsOpened(toolContext, carriedSkills);
    // A continuation after approvals: the media those calls named (they ran without a task)
    // is brought into this one, so it gets its card under the reply.
    if (continuationOf) {
      for (const a of await loadTaskActions(db, continuationOf).catch(() => [] as any[])) {
        if (a.status !== "executed" || !a.result) continue;
        const server = globalRegistry.indexSources().serverOfTool(String(a.toolName));
        await harvestMediaFiles(a.result, {
          ...toolContext,
          allowedOrigins: server ? connectionOrigins(toolContext.connectionEnv(server)) : [],
          extraRoots: server ? toolContext.connectionDirs(server) : [],
          label: String(a.toolName),
          since: started,
        });
      }
    }
    // Installed skills, by name and description, for an agent that may use them (the
    // full text is opened on demand with skills_view; see @hydraops/addons skills.ts).
    const skillsSection = await skillsPromptSection(allowedTools.filter((n: string) => nativeState[n] !== false)).catch(() => "");
    const aiTools = globalRegistry.getAiSdkTools(allowedTools, nativeState, usageSink, toolContext, sourceCollector.sink, taskSecurity, progress.sink, vault);

    // Tools on demand (see @hydraops/addons tools-on-demand.ts): above the threshold the model
    // gets an index and loads full definitions as it needs them. What the same chat used in
    // its previous task, the calls a continuation carries and whatever the message names
    // start loaded. Off with TOOLS_ON_DEMAND=off (Config).
    const onDemand = setupToolsOnDemand({
      sources: globalRegistry.indexSources(),
      // Without what is switched off in Add-ons: the index must not offer a tool the task will not have.
      allowedNames: globalRegistry.switchedOn(allowedTools, nativeState),
      enabled: getGlobalConfig("TOOLS_ON_DEMAND", "on").trim().toLowerCase() !== "off",
      text: userPrompt,
      preload: continuationOf ? (await loadTaskActions(db, continuationOf).catch(() => [] as any[])).map((a: any) => String(a.toolName)) : [],
      previousTask: await lastTaskToolNames(db, channel).catch(() => [] as string[]),
      continues: !!continuationOf,
      carryMax: llmConfig.provider === "local" ? CARRY_MAX_LOCAL : CARRY_MAX,
    });
    if (onDemand) console.log(`[worker-graphic] tools on demand: ${onDemand.loader.summary().total} in the index, ${onDemand.loader.active().length - 1} preloaded`);
    const rawTools = globalRegistry.getRawTools(allowedTools, nativeState, usageSink, toolContext, sourceCollector.sink, taskSecurity, progress.sink, vault);
    let proposedPlan: unknown = null;
    const planTools = planMode ? createPlanTools((proposal) => { proposedPlan = proposal; }) : null;
    const planSection = planMode ? planModePrompt({ toolNames: allowedTools, previous: planPrevious ?? undefined, userNotes: planPrevious ? userPrompt : undefined, version: planVersion }) : "";


    // The drawing tool. It stores the file where the chat serves it from and
    // remembers what it produced so the result can carry the image; tracked in
    // tool_usage like any other tool.
    const drawn: { image: { relPath: string; sourceUrl: string | null; engine: string } | null; error: string | null } = { image: null, error: null };
    // Stop button / /cancel: aborts the model call and any render polling of this task.
    const controller = cancels.track(taskId!);
    // One image per task, two attempts at most. The chat shows a single image, so more
    // would only be spent money — and a page that says "make 50 variations" must not
    // be able to spend 50.
    let drawAttempts = 0;
    // Models issue tool calls in parallel: the turn is taken synchronously, before any
    // await, or three simultaneous calls would all find "no image yet" and all be paid.
    let drawing = false;
    const draw = async (prompt: string): Promise<string> => {
      if (drawn.image || drawing) return "An image is already being made in this task, and only one is made per task. Describe it to the user; they can ask for another one in a new message.";
      if (++drawAttempts > 2) return "Image generation already failed twice in this task. Tell the user briefly and suggest retrying or changing the engine.";
      drawing = true;
      progress.sink("start", "generate_image", { prompt });
      const r = await drawToStorage(taskId!, agentCfg, getGlobalConfig, prompt, controller.signal).finally(() => { drawing = false; progress.sink("end", "generate_image"); });
      if (r.relPath) {
        drawn.image = { relPath: r.relPath, sourceUrl: r.sourceUrl, engine: r.engine };
        drawn.error = null;
        usageSink("generate_image", "native", "ok");
        return "Image generated and already shown to the user. Reply with a short description of what you drew and suggested Next Steps; do not paste links.";
      }
      drawn.error = r.error ?? "unknown error";
      usageSink("generate_image", "native", "error");
      return `Image generation failed (${drawn.error}). Tell the user briefly and suggest retrying or changing the engine.`;
    };
    const generateImageDescription =
      "Generate an image with this agent's configured image engine and show it to the user in the chat. Call it whenever the user wants an image, sprite, asset, drawing, icon, logo, background or any visual.";
    const generateImageSchema = z.object({
      prompt: z.string().describe("Self-contained English image prompt: subject, style, palette, composition, background, lighting. Add 'transparent background' for sprites and UI assets."),
    });
    const toolsForModel = planTools ? { ...aiTools, ...planTools.ai } : {
      ...(aiTools ?? {}),
      generate_image: tool({
        description: generateImageDescription,
        inputSchema: generateImageSchema,
        execute: ({ prompt }: { prompt: string }) => { taskSecurity.beforeCall("generate_image", { sensitive: true }, { prompt }); return draw(prompt); },
      }),
    };
    const rawToolsForModel = planTools ? [...rawTools, ...planTools.raw] : [
      ...rawTools,
      { name: "generate_image", description: generateImageDescription, schema: generateImageSchema, execute: (args: any) => { taskSecurity.beforeCall("generate_image", { sensitive: true }, args); return draw(String(args?.prompt ?? "")); } },
    ];

    // The channel's last exchanges (30 days, 20 at most, within a size budget); empty for
    // cron-fired tasks (see loadRecentChannelHistory).
    // How much of it is the agent's own setting (Agents → history), capped for a local model.
    const historyRows = await loadRecentChannelHistory(db, channel, taskId, historyOptions(cfgRows[0]?.historyLevel, llmConfig.provider));
    convFiles.push(...conversationFiles(storageDir, historyRows));
    const conversationFilesSection = conversationFilesPrompt(convFiles);
    const notedRow = sourcesNoteRow(historyRows);
    const history = historyRows.reverse().flatMap((t: any) => {
      const assistantText = historyAssistantText(t.resultMeta, t === notedRow);
      return [
        { role: "user", content: t.prompt },
        { role: "assistant", content: assistantText },
      ];
    }).filter((msg: any) => msg.content);


    console.log(`[${consumerName}] 💬 Task ${taskId} with ${llmConfig.provider}:${llmConfig.model}${explicitDraw ? " (explicit image request)" : ""}...`);
    // What each model step carried (see @hydraops/llm StepBreakdown), kept with the result.
    let stepBreakdown: any[] = [];
    const modelTools = { ...toolsForModel, ...(onDemand?.tools ?? {}) };
    const userMessage = await buildUserMessage(userPrompt, rootDir);
    const fullSystemPrompt = systemPromptOf([systemPrompt, skillsSection], [memorySection, agenda, planSection, vault.promptSection(), conversationFilesSection], onDemand?.promptSection ?? "");
    const llmOptions = { abortSignal: controller.signal, prepareStep: (step: any) => vault.prepareStep(step), stepImages: stepToolImages, maxSteps: resolveMaxSteps(cfgRows[0]?.maxSteps), ...(onDemand ? onDemand.llmOptionsFor(modelTools) : {}), onBreakdown: (b: any[]) => { stepBreakdown = [...stepBreakdown, ...b]; } };
    const { text, usage: firstUsage, success, error, errorCode } = await llmGenerateText(
      llmConfig,
      [...history, userMessage],
      fullSystemPrompt,
      modelTools,
      rawToolsForModel,
      llmOptions,
    );

    // Explicit request but the model never drew. It is told so and gets one more turn with
    // the same tools (see image-prompt.ts): it can look up what it lacks and call
    // generate_image with a prompt of its own. Only when it still does not draw is the
    // user's message sent to the engine as written, and the result says so.
    let usage: any = firstUsage;
    let imageFromRequestText = false;
    let finalText = withoutSourcesNote(text);
    if (explicitDraw && !planMode && !drawn.image && !drawn.error && !controller.signal.aborted) {
      if (success !== false) {
        console.log(`[${consumerName}] explicit image request and the model did not draw: telling it so, one more turn`);
        const again = await llmGenerateText(
          llmConfig,
          [...history, userMessage, ...(text ? [{ role: "assistant" as const, content: text }] : []), { role: "user" as const, content: DRAW_NOW_INSTRUCTION }],
          fullSystemPrompt,
          modelTools,
          rawToolsForModel,
          llmOptions,
        ).catch(() => null);
        if (again) {
          usage = addUsage(firstUsage, again.usage);
          // What it said before any image existed describes one that was never made:
          // once it tried to draw, its words of this turn are the answer.
          if (drawn.image || drawn.error) finalText = withoutSourcesNote(again.text || "");
        }
      }
      const prompt = requestText(userPrompt);
      // (A message that is only attachments has no text to draw from.)
      if (!drawn.image && !drawn.error && prompt && !controller.signal.aborted) {
        console.log(`[${consumerName}] the model did not draw: rendering with the user's message as written`);
        taskSecurity.beforeCall("generate_image", { sensitive: true }, { prompt, via: "explicit request" });
        const r = await drawToStorage(taskId!, agentCfg, getGlobalConfig, prompt, controller.signal);
        if (r.relPath) {
          drawn.image = { relPath: r.relPath, sourceUrl: r.sourceUrl, engine: r.engine };
          imageFromRequestText = true;
          finalText = "";
        } else drawn.error = r.error ?? "unknown error";
      }
    }

    // The model narrated the call instead of making it (seen with grok-4.3:
    // "run tool generate_image with prompt is …"): honour it anyway.
    // Not on a task that read third-party content, unless the user asked for an image:
    // a model that REPORTS "the page told me to call generate_image with prompt …" is
    // doing the right thing, and must not get that order executed for it.
    const narrationAllowed = explicitDraw || !taskSecurity.tainted;
    if (!drawn.image && !drawn.error && narrationAllowed && /\bgenerate_image\b/i.test(text || "")) {
      const leaked = leakedToolPrompt(text, "generate_image");
      console.warn(`[${consumerName}] model narrated a generate_image call instead of making it — rendering with ${leaked ? "its own prompt" : "the user's prompt"}`);
      taskSecurity.beforeCall("generate_image", { sensitive: true }, { prompt: leaked ?? requestText(userPrompt), via: "narrated call" });
      const r = await drawToStorage(taskId!, agentCfg, getGlobalConfig, leaked ?? requestText(userPrompt));
      if (r.relPath) drawn.image = { relPath: r.relPath, sourceUrl: r.sourceUrl, engine: r.engine };
      else drawn.error = r.error ?? "unknown error";
      finalText = stripToolNarration(text, "generate_image");
    }

    progress.stop();
    const installedSkillNames = skillsOpened.size ? new Set((await listInstalledSkills().catch(() => [])).map((k) => k.name)) : new Set<string>();
    const skillsUsed = [...skillsOpened].filter((n) => installedSkillNames.has(n));
    resultMeta = { text: finalText, usage, success, error, errorCode, modelUsed: llmConfig.model, ...(sourceCollector.list().length ? { sources: sourceCollector.list() } : {}), seenUrls: sourceCollector.seen(), ...(skillsUsed.length ? { skillsUsed } : {}), ...(vault.summary().docs ? { vault: vault.summary() } : {}), ...(taskSecurity.summary() ? { security: taskSecurity.summary() } : {}) };
    if (drawn.image) {
      Object.assign(resultMeta, {
        imagePath: drawn.image.relPath,
        imageUrl: drawn.image.relPath,
        sourceUrl: drawn.image.sourceUrl,
        imageModel: drawn.image.engine,
        ...(imageFromRequestText ? { imageFromRequestText: true } : {}),
      });
      if (!finalText) resultMeta.text = "🖼️ Imagen generada.";
    } else if (drawn.error && !finalText) {
      Object.assign(resultMeta, { success: false, error: drawn.error });
    }
    previewText = String(resultMeta.text || resultMeta.error || "No response.");

    // Persist tool usage for this task (best-effort; never break processing).
    if (toolUsageLog.length) {
      try { await recordToolUsage(db, agentId, taskId, toolUsageLog); }
      catch (e: any) { console.warn(`[${consumerName}] tool usage tracking failed: ${e?.message ?? e}`); }
    }
    if (taskSecurity.events().length) {
      try { await recordSecurityEvents(db, agentId, taskId, taskSecurity.events()); }
      catch (e: any) { console.warn(`[${consumerName}] security log failed: ${e?.message ?? e}`); }
    }

    // Cancelled while it ran: the row already says so — write nothing, publish nothing, overwrite nothing.
    if (await isTaskCancelled(db, taskId)) {
      console.log(`[${consumerName}] Task ${taskId} was cancelled — result discarded`);
      cancels.release(taskId);
      m.ack();
      continue;
    }
    const dir = path.join(storageDir, "results", taskId);
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "result.json"),
      JSON.stringify({ taskId, agentId, createdAt: new Date().toISOString(), ...resultMeta }, null, 2),
      "utf-8"
    );

    const generated = buildEnvelope({
      id: randomUUID(),
      type: "agent.result_generated",
      version: 1,
      occurredAt: new Date().toISOString(),
      producer: consumerName,
      subject: { entity: "task", id: taskId },
      trace: { traceId: envlp.trace?.traceId ?? envlp.id, causationId: envlp.id },
      data: {
        taskId,
        agentId,
        resultRef: `results/${taskId}/result.json`,
        tokensUsed: (resultMeta as any).usage?.totalTokens ?? 0,
        durationMs: Date.now() - started,
        preview: previewText.slice(0, 2000),
      },
    });
    await publishJson(js, subjectForType(generated.type), generated);

    const neverAnswered = modelNeverAnswered(resultMeta);
    // An answer that names a tool the task never called is told to the user (see @hydraops/db).
    const calledInChain = resultMeta.success !== false && !planMode ? [...toolUsageLog.map((u) => u.toolName), ...(await taskChainToolNames(db, continuationOf).catch(() => [] as string[]))] : [];
    const namedNotCalled = resultMeta.success !== false && !planMode ? toolsNamedNotCalled({ text: resultMeta.text, prompt: userPrompt, available: allowedTools, called: calledInChain }) : [];
    // The same for a connection the user asked for by name, when none of its tools was called.
    const connsNotCalled = resultMeta.success !== false && !planMode ? connectionsNamedNotCalled({ text: resultMeta.text, prompt: userPrompt, available: allowedTools, called: calledInChain, serverOf: globalRegistry.indexSources().serverOfTool }) : [];
    // An address read in an earlier request, cited again in a request that opened nothing.
    const linksNotOpened = resultMeta.success !== false && !planMode ? linksCitedNotOpened({ text: resultMeta.text, prompt: userPrompt, called: calledInChain, history: historyRows }) : [];
    const plan = planMode ? (proposedPlan ? planFromProposal(proposedPlan, { version: planVersion, request: planSeed?.request ?? userPrompt, parentTaskId: planSeed?.parentTaskId }) : planFromText(String(resultMeta.text ?? ""), { version: planVersion, request: planSeed?.request ?? userPrompt, parentTaskId: planSeed?.parentTaskId })) : null;
    await (db as any).update(tasks)
      .set({
        status: neverAnswered ? "failed" : "completed",
        ...(plan ? { plan } : {}),
        resultRef: `results/${taskId}/result.json`,
        resultMeta: { ...resultMeta, ...(plan ? { plan } : {}), ...(namedNotCalled.length ? { toolsNamedNotCalled: namedNotCalled } : {}), ...(connsNotCalled.length ? { connectionsNamedNotCalled: connsNotCalled } : {}), ...(linksNotOpened.length ? { linksCitedNotOpened: linksNotOpened } : {}), ...(onDemand ? { toolsOnDemand: onDemand.loader.summary() } : {}), ...(stepBreakdown.length ? { steps: stepBreakdown } : {}), ...(resultFiles.list().length ? { files: resultFiles.list() } : {}), ...(resultViews.list().length ? { views: resultViews.list() } : {}), completedAt: new Date().toISOString() },
        updatedAt: new Date(),
      })
      .where(and(eq(tasks.id, taskId), ne(tasks.status, "cancelled")));

    console.log(`[${consumerName}] Task ${taskId} ${neverAnswered ? "failed (the model never answered)" : "completed"}.`);
    // The user may have decided the held calls while the task was still running: that path
    // found the task incomplete and created no continuation, so it is tried again now.
    if (!neverAnswered) {
      try {
        const next = await createContinuationTask(db, { taskId, producer: consumerName });
        if (next) console.log(`[${consumerName}] Continuation task ${next} created for ${taskId} (its calls were decided while it ran).`);
      } catch (e: any) { console.warn(`[${consumerName}] could not create the continuation task: ${e?.message ?? e}`); }
    }
    if (neverAnswered) {
      // The same event a crash publishes, so a cron's subscribers (the Telegram bot) hear of it.
      try {
        const failed = buildEnvelope({
          id: randomUUID(),
          type: "task.failed",
          version: 1,
          occurredAt: new Date().toISOString(),
          producer: consumerName,
          subject: { entity: "task", id: taskId },
          data: { taskId, error: String(resultMeta.error).slice(0, 2000), durationMs: Date.now() - started },
        });
        await publishJson(js, subjectForType(failed.type), failed);
      } catch (e) { console.error(`[${consumerName}] failed to publish task.failed`, e); }
    }
    cancels.release(taskId);
    m.ack();
  } catch (err: any) {
    console.error(`[${consumerName}] Error processing task ${taskId ?? "(unknown)"}:`, err);
    const wasCancelled = taskId ? await isTaskCancelled(db, taskId).catch(() => false) : false;
    cancels.release(taskId);
    if (wasCancelled) console.log(`[${consumerName}] Task ${taskId} was cancelled — not reported as failed`);
    if (taskId && !wasCancelled) {
      // Emit task.failed so subscribers (e.g. the Telegram bot) can notify on
      // cron failures. Best-effort: publishing must never break the ack.
      try {
        const failed = buildEnvelope({
          id: randomUUID(),
          type: "task.failed",
          version: 1,
          occurredAt: new Date().toISOString(),
          producer: consumerName,
          subject: { entity: "task", id: taskId },
          data: {
            taskId,
            error: String(err?.message ?? err ?? "unknown error").slice(0, 2000),
            durationMs: Date.now() - started,
          },
        });
        await publishJson(js, subjectForType(failed.type), failed);
      } catch (e) { console.error(`[${consumerName}] failed to publish task.failed`, e); }
      try {
        await (db as any).update(tasks).set({ status: "failed", updatedAt: new Date() }).where(eq(tasks.id, taskId));
      } catch { /* ignore */ }
    }
    m.ack();
  }
}

process.on("SIGINT", () => {
  console.log(`[${consumerName}] Shutting down...`);
  process.exit(0);
});
