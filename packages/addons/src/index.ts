import { mkdir } from 'node:fs/promises';
import { myAddonsDir } from '@hydraops/config';
import { ToolRegistry } from './registry.js';
import { reloadDirectoryAddons, type AddonReload, loadDirectoryAddons } from './loader.js';
import { webSearchTool } from './native/web_search/index.js';
import { braveSearchTool } from './native/brave_search/index.js';
import { perplexitySearchTool } from './native/perplexity/index.js';
import { fetchUrlTool } from './native/fetch_url/index.js';
import { youtubeTranscriptTool } from './native/youtube_transcript/index.js';
import { comfyWorkflowsTool } from './native/comfy_workflows/index.js';
import { comfyDownloadModelTool } from './native/comfy_download/index.js';
import { githubTools } from './native/github/index.js';
import { gitTools } from './native/git/index.js';
import { projectTools } from './native/project/index.js';
import { huggingfaceTools } from './native/huggingface/index.js';
import { civitaiTools } from './native/civitai/index.js';
import { imageEditTool } from './native/image_edit/index.js';
import { makePdfTool } from './native/make_pdf/index.js';
import { connectionFileTool } from './native/connection_file/index.js';
import { calendarTools } from './native/calendar/index.js';
import { browserTools } from './native/browser/index.js';
import { sendToTelegramTool } from './native/send_to_telegram/index.js';
import { xAccountsTool, xPostTool, xReadTool, xSearchTool } from './native/x/index.js';
import { xEngageTool, xUsersTool } from './native/x/act.js';
import { xDmTool } from './native/x/dm.js';
import { xListsTool, xExploreTool } from './native/x/lists.js';
import { gmailAccountsTool, gmailSearchTool, gmailReadTool, gmailDraftTool, gmailSendTool, gmailOrganizeTool, gmailTidyTool } from './native/gmail/index.js';
import { driveTools } from './native/drive/index.js';
export { driveFormulas, reachesOut as driveReachesOut } from './native/drive/index.js';
import { delegateTaskTool } from './native/delegate_task/index.js';
import { rememberTool } from './native/remember/index.js';
import { recallTool } from './native/recall/index.js';
import { hydraopsDocsTool } from './native/hydraops_docs/index.js';
import { skillsTools } from './native/skills/index.js';
import { createAddonTool } from './native/create_addon/index.js';
import { servicesTools } from './native/services/index.js';
export * from './types.js';
export type { HydraApi } from './hydra.js';
export { rememberTool };
export { ToolRegistry };
export type { AddonProblem } from './loader.js';
export { ADDON_INSTALL_FILE, ADDON_LIMITS, isAllowedAddonPath, addonFilesProblem, scanAddonImports, blockingImports, addonChanges, parseInstallRecord, isNewerVersion, type AddonInstallRecord, type AddonFile, type AddonImportFinding, type AddonChanges, type AddonToolChange, type AddonServiceChange } from './addon-install.js';
export { ADDON_SKILLS_DIR, addonConnectionEntry, addonMarkerOf, addonSkillFiles, addonContentsProblem, skillFilesDigest, type AddonConnection, type AddonConnectionMarker } from './addon-bundle.js';
export { parseAddonSettings, settingValue, effectiveSettings, missingSettings, ADDON_SETTING_NAME_RE, type AddonSetting, type AddonSettingType } from './addon-settings.js';
export { resultView, createResultViews, safeUrl, RESULT_VIEW_LIMITS, type ResultView, type ResultTableView, type ResultListView, type ResultChartView, type ResultCell } from './result-views.js';
export { parseAddonActions, ADDON_ACTION_NAME_RE, ADDON_ACTIONS_LIMITS, type AddonAction } from './addon-actions.js';
export { parseAddonPage, addonPageCsp, addonPageFileType, ADDON_PAGE_DIR, ADDON_PAGE_ENTRY, ADDON_PAGE_HELPER, ADDON_PAGE_HELPER_JS, ADDON_PAGE_LIMITS, type AddonPage } from './addon-page.js';
export { proposedAddon, PROPOSAL_LIMITS, type ProposedAddon } from './addon-proposal.js';
export { ADDON_MANIFEST_FILE, ADDON_SCHEMA, isValidAddonName, parseAddonManifest, readAddonManifest, type AddonManifest, type LoadedAddon } from './addon-manifest.js';
export { guardTool, checkToolArgs, redactSecrets, assertPublicUrl } from './guard.js';
export type { McpServerState, McpServerStatus, ReportedMcpTool } from './mcp.js';
export { filterMcpConfigForTools, mcpServerEnv, mcpServerDirs, taskFilesContext } from './mcp.js';

// User addons live in <dataRoot>/my_addons/<name>/index.ts, each exporting a
// HydraTool. Override the location with MY_ADDONS_DIR.
export async function createRegistry(): Promise<ToolRegistry> {
  const registry = new ToolRegistry();
  registry.registerNative({ ...webSearchTool, source: 'native' });
  registry.registerNative({ ...braveSearchTool, source: 'native' });
  registry.registerNative({ ...perplexitySearchTool, source: 'native' });
  registry.registerNative({ ...fetchUrlTool, source: 'native' });
  registry.registerNative({ ...youtubeTranscriptTool, source: 'native' });
  registry.registerNative({ ...comfyWorkflowsTool, source: 'native' });
  registry.registerNative({ ...comfyDownloadModelTool, source: 'native' });
  registry.registerNative({ ...sendToTelegramTool, source: 'native' });
  registry.registerNative({ ...xAccountsTool, source: 'native' });
  registry.registerNative({ ...xPostTool, source: 'native' });
  registry.registerNative({ ...xReadTool, source: 'native' });
  registry.registerNative({ ...xSearchTool, source: 'native' });
  registry.registerNative({ ...xEngageTool, source: 'native' });
  registry.registerNative({ ...xUsersTool, source: 'native' });
  registry.registerNative({ ...xDmTool, source: 'native' });
  registry.registerNative({ ...xListsTool, source: 'native' });
  registry.registerNative({ ...xExploreTool, source: 'native' });
  registry.registerNative({ ...gmailAccountsTool, source: 'native' });
  registry.registerNative({ ...gmailSearchTool, source: 'native' });
  registry.registerNative({ ...gmailReadTool, source: 'native' });
  registry.registerNative({ ...gmailDraftTool, source: 'native' });
  registry.registerNative({ ...gmailSendTool, source: 'native' });
  registry.registerNative({ ...gmailOrganizeTool, source: 'native' });
  registry.registerNative({ ...gmailTidyTool, source: 'native' });
  for (const t of driveTools) registry.registerNative({ ...t, source: 'native' });
  registry.registerNative({ ...delegateTaskTool, source: 'native' });
  registry.registerNative({ ...rememberTool, source: 'native' });
  registry.registerNative({ ...recallTool, source: 'native' });
  registry.registerNative({ ...hydraopsDocsTool, source: 'native' });
  for (const t of githubTools) registry.registerNative({ ...t, source: 'native' });
  for (const t of gitTools) registry.registerNative({ ...t, source: 'native' });
  for (const t of projectTools) registry.registerNative({ ...t, source: 'native' });
  for (const t of huggingfaceTools) registry.registerNative({ ...t, source: 'native' });
  for (const t of civitaiTools) registry.registerNative({ ...t, source: 'native' });
  registry.registerNative({ ...imageEditTool, source: 'native' });
  registry.registerNative({ ...makePdfTool, source: 'native' });
  registry.registerNative({ ...connectionFileTool, source: 'native' });
  for (const t of calendarTools) registry.registerNative({ ...t, source: 'native' });
  for (const t of browserTools) registry.registerNative({ ...t, source: 'native' });
  for (const t of skillsTools) registry.registerNative({ ...t, source: 'native' });
  registry.registerNative({ ...createAddonTool, source: 'native' });
  for (const t of servicesTools) registry.registerNative({ ...t, source: 'native' });

  // The folder is the user's and no release ships it: it is made here, so it is there to
  // drop an add-on into.
  const dir = process.env.MY_ADDONS_DIR ?? myAddonsDir;
  await mkdir(dir, { recursive: true }).catch(() => {});
  const own = await loadDirectoryAddons(dir, 'my_addons', registry);
  registry.addonProblems = own.problems;
  registry.loadedAddons = own.addons;

  return registry;
}

/**
 * Brings a process's add-ons in line with my_addons as it is now. Every process that loads
 * add-ons (the API and each worker) calls this with the stored generation, a number the API
 * raises whenever an add-on is installed, updated, removed or the user asks for a reload:
 * a process whose generation is already that one does nothing. Without a generation it
 * always reads the folder again. A task that is running keeps the tools it started with.
 */
export async function syncOwnAddons(registry: ToolRegistry, generation?: string): Promise<AddonReload | null> {
  if (generation !== undefined && registry.addonsGeneration === generation) return null;
  const dir = process.env.MY_ADDONS_DIR ?? myAddonsDir;
  const run = registry.addonsReload.then(async () => {
    if (generation !== undefined && registry.addonsGeneration === generation) return null;
    const result = await reloadDirectoryAddons(dir, registry);
    if (generation !== undefined) registry.addonsGeneration = generation;
    if (result.reloaded.length || result.removed.length) console.log(`[Addons] my_addons read again: ${result.reloaded.length} loaded (${result.reloaded.join(', ') || 'none'}), ${result.removed.length} gone, ${result.unchanged} as they were`);
    return result;
  });
  registry.addonsReload = run.catch(() => undefined);
  return run;
}
export { ADDON_COPIES_DIR, clearAddonCopies, addonFolderDigest, type AddonReload } from './loader.js';
export * from './sources.js';
export * from './provenance.js';
export * from './approvals.js';
export * from './skills.js';
export * from './skills-github.js';
export * from './addons-github.js';
export { noteSkillsOpened } from './native/skills/index.js';
export { pushPreview, peopleNotOf, checkGitFolder, gitVersions, gitFolderStates, type PushPreview, type CommitPerson, type PushAccount, type GitFolderState } from './native/git/index.js';
export { initPreview, FIRST_COMMIT_LARGE, type InitPreview, type FirstCommitCount } from './native/project/init-preview.js';
export {
  openProject, spaceProblem, pendingChanges, fileDiff, acceptChanges, discardChanges, repoState, removeWorkingCopies, removeLeftoverCopies, initRepository,
  listFiles, discoverRepos, repoAuthor, setRepoAuthor, clearRepoAuthor, type RepoAuthor, readInstructions, writeInstructions, MAX_INSTRUCTIONS_BYTES, readMemory, projectPrompt, INSTRUCTIONS_FILE, MEMORY_FILE,
  readProjectFile, writeProjectFile, getChangeSummary, clearChangeSummary, logProjectEvent, readProjectEvents, eventsPrompt,
  type ProjectSpace, type ProjectPrompt, type ProjectRepo, type ChangedFile, type AcceptResult, type ProjectFile, type ProjectEvent,
  commandsInfo, commandProblem, runFolder, commandDownloads, commandFetches,
  listServers, stopServer, serverLog, stopAllServers, stopLeftoverServers, stopServersOnExit, secretCandidates, secretsPlan, type ServerState,
} from './native/project/index.js';
export { isSensitivePath } from './guard.js';
export { agentFilesPrompt, agentMemoryPrompt } from './agent-files.js';
export * from './progress.js';
export * from './plan.js';
export * from './vault.js';
export * from './presets.js';
export * from './project-connections.js';
export * from './result-files.js';
export * from './conversation-files.js';
export * from './blender-import.js';
export * from './tool-images.js';
export { setupToolsOnDemand, systemPromptOf, SYSTEM_VOLATILE_MARK, buildToolIndex, createToolLoader, preloadFromText, namedGroups, summarize, ALWAYS_LOADED, LOAD_TOOL_NAME, ON_DEMAND_MIN_TOOLS, PRELOAD_GROUP_MAX, CARRY_MAX, CARRY_MAX_LOCAL } from "./tools-on-demand.js";
export type { ToolIndexEntry, ToolLoader, OnDemandSetup } from "./tools-on-demand.js";
export { harvestMediaFiles, findMediaRefs, connectionOrigins } from "./harvest-files.js";
