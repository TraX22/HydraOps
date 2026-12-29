import { Component, computed, effect, inject, OnInit, signal, viewChild, ElementRef } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { relativeTime } from '../../shared/relative-time';
import { ApiService, Agent, ModelOption, AgentToolsReport, AgentToolGranted } from '../../services/api.service';

// One selectable entry of the tools tag editor. `name` is what gets written to
// tools.md (the gate matches it exactly or as a `name_*` prefix).
interface ToolOption {
  name: string;
  description: string;
  group: 'addons' | 'integrations' | 'mcp';
  /** Known, so its tag is not shown as a typo, but not offered in the list. */
  hidden?: boolean;
}
import { groupModels, modelLabel } from '../../shared/model-groups';
import { AgentsService } from '../../services/agents.service';
import { ChatService } from '../../services/chat.service';
import { IconComponent } from '../../components/icon/icon.component';

@Component({
  selector: 'app-agents',
  standalone: true,
  imports: [FormsModule, TranslatePipe, IconComponent],
  templateUrl: './agents.component.html',
  styleUrl: './agents.component.css',
})
export class AgentsComponent implements OnInit {
  agentsService = inject(AgentsService);
  private api = inject(ApiService);
  private i18n = inject(TranslateService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private chat = inject(ChatService);

  // Agent id requested via ?select= (agents may not be loaded yet on arrival)
  private pendingSelect = signal<string | null>(null);
  /** The project the user came from (double click on an avatar there): the profile offers the way back. */
  fromProject = signal<{ id: string; name: string } | null>(null);

  constructor() {
    effect(() => {
      const id = this.pendingSelect();
      if (!id) return;
      const agent = this.agentsService.agents().find(a => a.id === id);
      if (agent) {
        this.pendingSelect.set(null);
        this.selectAgent(agent);
      }
    });
  }

  selectedAgent = signal<Agent | null>(null);
  uploading = signal(false);
  uploadError = signal('');

  // Rename
  editingName = signal(false);
  nameInput = signal('');
  renameError = signal('');

  // Config dropdowns
  models = signal<ModelOption[]>([]);
  defaultModel = signal('');

  // Model dropdowns grouped by company (A→Z, models A→Z). The default model is
  // shown starred on its own at the top, so it's excluded here to avoid an empty
  // group. modelLabel strips the redundant "APIkey · Company:" prefix.
  modelLabel = modelLabel;
  // Todos los modelos agrupados. El estado "Automático" (modelo vacío) se ofrece
  // como una opción propia en la plantilla, no filtrando la lista.
  groupedModels = computed(() => groupModels(this.models()));

  // Same grouping for the "Tipo" (engine) selector, but over the models that are
  // compatible with the selected agent's worker type (see engineModels).
  groupedEngineModels = computed(() => groupModels(this.engineModels));
  savingConfig = signal(false);
  configSaved = signal(false);

  workerTypes = ['coder', 'general', 'graphic', 'video'];

  // "Tipo": generation engine the worker uses for this agent's tasks.
  // 'auto' → the worker picks (graphic → default image engine, video → Leonardo,
  // coder/general → the agent's chat model). Persisted as agentConfigs.graphicEngine.
  engine = signal('auto');

  // Aspect for image & video generation; disabled for text workers.
  // Image engines take any of these; video engines are narrower (see
  // resolutions below), so the list follows the selected engine.
  private static readonly ALL_RESOLUTIONS = ['auto', '1:1', '16:9', '9:16', '4:3', '3:4'];
  private static readonly VEO_RESOLUTIONS = ['auto', '16:9', '9:16'];
  private static readonly LEONARDO_VIDEO_RESOLUTIONS = ['auto', '16:9', '9:16', '3:4'];
  resolution = signal('auto');
  // Prompt-injection defense: ask (hold sensitive calls after outside content) | trusted.
  securityMode = signal<'ask' | 'trusted'>('ask');
  // Tool rounds per task: fixed options (the first one is the default).
  // The first one is the default (see STEP_LIMIT_OPTIONS in @hydraops/llm).
  readonly stepLimits = [20, 40, 60, 80];
  maxSteps = signal<number>(20);
  // Past conversation per chat task: none | short | normal | long (the last one is the default).
  readonly historyLevels = ['none', 'short', 'normal', 'long'] as const;
  historyLevel = signal<string>('long');

  // Only the aspects the selected engine can actually render. Anything else
  // would be mapped to the closest supported size by the worker without the
  // user noticing (a "1:1" Veo request came back as 16:9).
  get resolutions(): string[] {
    if ((this.selectedAgent()?.workerType ?? 'coder') !== 'video') return AgentsComponent.ALL_RESOLUTIONS;
    const engine = this.engine();
    const provider = engine === 'auto' ? 'leonardo' : this.models().find(m => m.id === engine)?.provider;
    if (provider === 'google') return AgentsComponent.VEO_RESOLUTIONS;
    if (provider === 'xai') return AgentsComponent.ALL_RESOLUTIONS;
    return AgentsComponent.LEONARDO_VIDEO_RESOLUTIONS;
  }

  get resolutionDisabled(): boolean {
    const wt = this.selectedAgent()?.workerType ?? 'coder';
    return wt === 'general' || wt === 'coder';
  }

  fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');
  toolsInput = viewChild<ElementRef<HTMLInputElement>>('toolsInput');

  // ── Create agent ──
  creatingAgent = signal(false);      // modal open
  newAgentName = signal('');
  newAgentWorker = signal('general');
  newAgentModel = signal('');         // '' → default model
  createSaving = signal(false);
  createError = signal('');

  openCreateAgent(): void {
    this.newAgentName.set('');
    this.newAgentWorker.set('general');
    this.newAgentModel.set('');
    this.createError.set('');
    this.creatingAgent.set(true);
  }

  closeCreateAgent(): void {
    this.creatingAgent.set(false);
  }

  confirmCreateAgent(): void {
    const name = this.newAgentName().trim();
    if (!name || this.createSaving()) return;
    this.createSaving.set(true);
    this.createError.set('');
    this.api.createAgent({
      name,
      workerType: this.newAgentWorker(),
      model: this.newAgentModel() || undefined,
    }).subscribe({
      next: res => {
        this.createSaving.set(false);
        this.creatingAgent.set(false);
        this.agentsService.fetch();
        this.pendingSelect.set(res.id); // select it once the refreshed list arrives
      },
      error: err => {
        this.createSaving.set(false);
        this.createError.set(err?.error?.error ?? 'Create failed');
      },
    });
  }

  // ── Tools: granted (from tools.md) vs actually used (tracking) ──
  agentTools = signal<AgentToolsReport | null>(null);
  toolsLoading = signal(false);
  // Usage window in days. The backend retains 60 days, so 7 and 30 both resolve.
  readonly usageWindows = [7, 30] as const;
  toolsDays = signal(7);
  // How the used tools are listed: by number of calls, or by when each was last called.
  toolsOrder = signal<'count' | 'recent'>('count');
  usedTools = computed(() => {
    const usage = [...(this.agentTools()?.usage ?? [])];
    return this.toolsOrder() === 'recent'
      ? usage.sort((a, b) => b.lastUsedAt - a.lastUsedAt || b.count - a.count)
      : usage.sort((a, b) => b.count - a.count || b.lastUsedAt - a.lastUsedAt);
  });
  /** Called within the last hour: its time is set apart, so what just happened is told from what is old. */
  usedLately(ms: number): boolean {
    return Date.now() - ms < 3_600_000;
  }

  // Tool names the agent actually called in the window.
  usedNames = computed(() => new Set(this.agentTools()?.usage.map(u => u.toolName) ?? []));
  // Granted but never used in the window — candidates to prune from tools.md.
  unusedGranted = computed(() => (this.agentTools()?.granted ?? []).filter(g => !this.usedNames().has(g.name)));
  // A connection can bring dozens of tools: its unused ones are listed under one chip with
  // its name, opened on a click, so the tools granted one by one are not buried under them.
  unusedOwn = computed(() => this.unusedGranted().filter(g => !g.server));
  unusedByConnection = computed(() => {
    const groups = new Map<string, AgentToolGranted[]>();
    for (const g of this.unusedGranted()) if (g.server) groups.set(g.server, [...(groups.get(g.server) ?? []), g]);
    return [...groups].map(([server, tools]) => ({ server, tools }));
  });
  openConnections = signal<ReadonlySet<string>>(new Set());
  toggleConnection(server: string): void {
    const next = new Set(this.openConnections());
    if (!next.delete(server)) next.add(server);
    this.openConnections.set(next);
  }
  // Total blocked-by-guard calls in the window.
  blockedCount = computed(() => (this.agentTools()?.usage ?? []).reduce((n, u) => n + u.blocked, 0));

  private loadAgentTools(agentId: string): void {
    this.agentTools.set(null);
    this.toolsLoading.set(true);
    this.api.getAgentTools(agentId, this.toolsDays()).subscribe({
      next: r => { if (this.selectedAgent()?.id === agentId) { this.agentTools.set(r); this.toolsLoading.set(false); } },
      error: () => { if (this.selectedAgent()?.id === agentId) this.toolsLoading.set(false); },
    });
  }

  // Switch the usage window and reload the selected agent's tool stats.
  setToolsDays(days: number): void {
    if (this.toolsDays() === days) return;
    this.toolsDays.set(days);
    const agent = this.selectedAgent();
    if (agent) this.loadAgentTools(agent.id);
  }

  // How long ago a time in ms was (0 = never), in the language of the interface.
  relativeTime(ms: number): string {
    return relativeTime(ms, this.i18n.currentLang() || 'en');
  }

  // ── Personality files (soul, tools, memory…) ──
  agentFiles = signal<string[]>([]);
  editingFile = signal<string | null>(null); // filename open in the floating editor
  fileContent = signal('');
  fileLoading = signal(false);
  fileSaving = signal(false);
  fileSaved = signal(false);
  fileError = signal(false);

  private readonly fileEmojis: Record<string, string> = {
    agent: 'agents', soul: 'soul', skill: 'skill', tools: 'tools', memory: 'memory', heartbeat: 'heartbeat',
  };

  // "elena.soul.md" → "soul"
  fileType(filename: string): string {
    const parts = filename.split('.');
    return parts.length >= 3 ? parts[parts.length - 2] : filename;
  }

  fileEmoji(filename: string): string {
    return this.fileEmojis[this.fileType(filename)] ?? 'file';
  }

  private loadFiles(agentId: string): void {
    this.agentFiles.set([]);
    this.api.getAgentFiles(agentId).subscribe(files => {
      if (this.selectedAgent()?.id === agentId) this.agentFiles.set(files);
    });
  }

  openFile(filename: string): void {
    const agent = this.selectedAgent();
    if (!agent) return;
    this.editingFile.set(filename);
    this.fileContent.set('');
    this.fileError.set(false);
    this.fileSaved.set(false);
    this.fileLoading.set(true);
    const isTools = this.fileType(filename) === 'tools';
    if (isTools) {
      this.toolsMode.set('tags');
      this.toolsFilter.set('');
      this.toolsDropdownOpen.set(false);
      this.loadToolOptions();
    }
    this.api.getAgentFile(agent.id, filename).subscribe({
      next: r => {
        this.fileLoading.set(false);
        this.fileContent.set(r.content);
        if (isTools) this.toolTags.set(this.parseToolTags(r.content));
      },
      error: () => { this.fileLoading.set(false); this.fileError.set(true); },
    });
  }

  saveFile(): void {
    const agent = this.selectedAgent();
    const filename = this.editingFile();
    if (!agent || !filename || this.fileLoading()) return;
    // In tag mode the chips are the source of truth: regenerate the markdown.
    if (this.fileType(filename) === 'tools' && this.toolsMode() === 'tags') {
      this.fileContent.set(this.generateToolsMd());
    }
    this.fileSaving.set(true);
    this.fileError.set(false);
    this.api.saveAgentFile(agent.id, filename, this.fileContent()).subscribe({
      next: () => {
        this.fileSaving.set(false);
        this.fileSaved.set(true);
        setTimeout(() => this.closeFile(), 700);
      },
      error: () => { this.fileSaving.set(false); this.fileError.set(true); },
    });
  }

  closeFile(): void {
    this.editingFile.set(null);
  }

  // ── Tools tag editor ──
  // tools.md is edited as removable tags picked from a grouped dropdown
  // (Add-ons / Herramientas / MCP) instead of hand-written bullets, which fail
  // silently on any typo. Raw text mode remains available as a fallback.
  toolsMode = signal<'tags' | 'raw'>('tags');
  toolTags = signal<string[]>([]);
  toolsFilter = signal('');
  toolsDropdownOpen = signal(false);
  private nativeOptions = signal<ToolOption[]>([]);
  private githubKeyOptions = signal<ToolOption[]>([]);
  private addonOptions = computed<ToolOption[]>(() => [...this.nativeOptions(), ...this.githubKeyOptions()]);
  private mcpOptions = signal<ToolOption[]>([]);

  private static readonly TOOL_GROUP_LABELS: Record<ToolOption['group'], string> = {
    addons: 'nav.addons', integrations: 'nav.herramientas', mcp: 'agents.toolsEditor.mcp',
  };
  toolGroupLabel = (g: ToolOption['group']) => AgentsComponent.TOOL_GROUP_LABELS[g];

  private loadToolOptions(): void {
    this.api.getNativeAddons().subscribe(r => {
      const opts: ToolOption[] = r.addons.map(a => ({
        name: a.name,
        description: a.description,
        // send_to_telegram belongs with the external connectors, like GitHub
        group: a.name === 'send_to_telegram' ? 'integrations' as const : 'addons' as const,
      }));
      // `github` is how a profile gave the github_* tools before there were several keys; it
      // means the first key. The keys themselves are offered below (loadGithubKeys).
      opts.push({ name: 'github', description: 'GitHub (github_*), with github_key_01', group: 'integrations', hidden: true });
      // `git` grants git_read, git_write and git_sync; it does not grant the github_* tools, nor they it.
      opts.push({ name: 'git', description: 'Git (git_*)', group: 'integrations' });
      opts.push({ name: 'huggingface', description: 'Hugging Face (huggingface_*)', group: 'integrations' });
      opts.push({ name: 'civitai', description: 'Civitai (civitai_*)', group: 'integrations' });
      // Skills: `skills` grants skills_view (prefix grant); creating is a separate grant.
      opts.push({ name: 'skills', description: 'Skills (skills_view)', group: 'integrations' });
      opts.push({ name: 'create_skill', description: 'Create skills (needs your approval)', group: 'integrations' });
      // Writing an add-on is code: its own grant, and every proposal waits for the user.
      opts.push({ name: 'create_addon', description: 'Create add-ons (needs your approval)', group: 'integrations' });
      // `services` grants services_list and services_install (every install waits for the user).
      opts.push({ name: 'services', description: 'Docker services (services_*; installing needs your approval)', group: 'integrations' });
      this.nativeOptions.set(opts);
    });
    // One tag per GitHub key the user stored: it gives the github_* tools, working with that key.
    this.api.getGitHubIntegration().subscribe(g => {
      this.githubKeyOptions.set((g.keys ?? []).filter(k => k.configured).map(k => ({
        name: k.tool,
        description: `GitHub (github_*)${k.account ? ` · @${k.account}` : ''}${k.readOnly ? ' · read only' : ''}`,
        group: 'integrations' as const,
      })));
    });
    this.api.getMcpStatus().subscribe(r => {
      this.mcpOptions.set(r.servers.map(s => ({
        name: s.name,
        description: `${s.state}${s.toolCount ? ` · ${s.toolCount} tools` : ''}`,
        group: 'mcp' as const,
      })));
    });
  }

  /**
   * Which kind a tool name is, for its color: an add-on, one of the built-in tools
   * ("Herramientas": Telegram, GitHub, Skills…) or an MCP server. A full MCP tool name
   * (server_tool) or a prefix grant's tool (github_*) counts as its group; null when unknown.
   */
  toolKind(name: string): ToolOption['group'] | null {
    const n = this.normTool(name);
    const all = [...this.addonOptions(), ...this.mcpOptions()];
    const exact = all.find(o => this.normTool(o.name) === n);
    if (exact) return exact.group;
    const prefix = all.find(o => (o.group === 'mcp' || o.group === 'integrations') && n.startsWith(this.normTool(o.name) + '_'));
    return prefix ? prefix.group : null;
  }

  // Same normalization as the worker gate (registry.resolveAllowedToolNames)
  private normTool(s: string): string {
    return s.trim().replace(/\s+/g, '_').toLowerCase();
  }

  // A tag the gate would not match to anything — surfaced in red so typos stop
  // failing silently (the original tools.md pain).
  isKnownTag(tag: string): boolean {
    const n = this.normTool(tag);
    return [...this.addonOptions(), ...this.mcpOptions()].some(o => this.normTool(o.name) === n);
  }

  private isSelected(name: string): boolean {
    const n = this.normTool(name);
    return this.toolTags().some(t => this.normTool(t) === n);
  }

  // Dropdown contents: unselected options matching the filter, grouped and
  // ordered Add-ons → Herramientas → MCP.
  filteredToolGroups = computed(() => {
    const filter = this.normTool(this.toolsFilter());
    const tags = new Set(this.toolTags().map(t => this.normTool(t)));
    const all = [...this.addonOptions(), ...this.mcpOptions()];
    const groups: { group: ToolOption['group']; options: ToolOption[] }[] = [];
    for (const group of ['addons', 'integrations', 'mcp'] as const) {
      const options = all.filter(o => o.group === group
        && !o.hidden
        && !tags.has(this.normTool(o.name))
        && (!filter || this.normTool(o.name).includes(filter)));
      if (options.length) groups.push({ group, options });
    }
    return groups;
  });

  addToolTag(name: string): void {
    if (this.isSelected(name)) return;
    // One GitHub key per agent: a key takes the place of another one and of `github`, the way
    // a profile named the tools before there were several keys.
    const isKey = (t: string) => /^github_key_\d+$/.test(this.normTool(t));
    if (isKey(name)) this.toolTags.update(t => t.filter(x => !isKey(x) && this.normTool(x) !== 'github'));
    this.toolTags.update(t => [...t, name]);
    this.toolsFilter.set('');
    // The option button just clicked is gone: keep the cursor in the filter for the next one (and for Escape)
    this.toolsInput()?.nativeElement.focus();
  }

  /** The "Add tool" button: open the list and put the cursor in the filter. */
  focusToolsInput(): void {
    this.toolsDropdownOpen.set(true);
    this.toolsInput()?.nativeElement.focus();
  }

  removeToolTag(tag: string): void {
    this.toolTags.update(t => t.filter(x => x !== tag));
  }

  // Backspace on an empty filter removes the last tag (standard tag-input UX)
  onToolsFilterKeydown(event: KeyboardEvent): void {
    if (event.key === 'Backspace' && !this.toolsFilter()) {
      this.toolTags.update(t => t.slice(0, -1));
    } else if (event.key === 'Escape') {
      this.toolsDropdownOpen.set(false);
      event.stopPropagation();
    }
  }

  toggleToolsMode(): void {
    if (this.toolsMode() === 'tags') {
      // Hand the raw editor the exact markdown the tags would save
      this.fileContent.set(this.generateToolsMd());
      this.toolsMode.set('raw');
    } else {
      this.toolTags.set(this.parseToolTags(this.fileContent()));
      this.toolsMode.set('tags');
    }
  }

  // Same parse rule as the workers: only `- name` bullet lines grant tools.
  private parseToolTags(content: string): string[] {
    return content.split('\n')
      .map(l => l.trim())
      .filter(l => l.startsWith('-'))
      .map(l => l.substring(1).trim())
      .filter(Boolean);
  }

  private generateToolsMd(): string {
    const agent = this.selectedAgent();
    const header = `# ${agent?.name ?? 'Agent'} — Tools`;
    const note = 'Tools this agent may use. Managed from the Agents view; one tool name\n(or an MCP server name) per bullet. Nothing listed means no tools.';
    const bullets = this.toolTags().map(t => `- ${t}`).join('\n');
    return `${header}\n\n${note}\n\n## Enabled tools\n${bullets}\n`;
  }

  ngOnInit(): void {
    this.agentsService.fetch();
    this.api.getModels().subscribe(m => this.models.set(m));
    this.api.getConfig().subscribe(c => this.defaultModel.set(c.defaultModel ?? ''));
    this.route.queryParamMap.subscribe(params => {
      const id = params.get('select');
      if (id) this.pendingSelect.set(id);
      const project = params.get('project');
      if (!project) this.fromProject.set(null);
      // Only a project that still exists gets the button, and with its name.
      else this.api.getProjects().subscribe({
        next: r => { const p = r.projects.find(x => x.id === project); this.fromProject.set(p ? { id: p.id, name: p.name } : null); },
        error: () => this.fromProject.set(null),
      });
      if (params.get('new')) this.openCreateAgent();
    });
  }

  selectAgent(agent: Agent): void {
    this.selectedAgent.set(agent);
    this.uploadError.set('');
    this.renameError.set('');
    this.editingName.set(false);
    this.engine.set('auto');
    this.resolution.set('auto');
    this.editingFile.set(null);
    this.loadFiles(agent.id);
    this.loadAgentTools(agent.id);
    this.api.getAgentConfig(agent.id).subscribe(cfg => {
      if (this.selectedAgent()?.id === agent.id) {
        this.engine.set((cfg['graphicEngine'] as string) || 'auto');
        this.resolution.set((cfg['resolution'] as string) || 'auto');
        this.securityMode.set(cfg['securityMode'] === 'trusted' ? 'trusted' : 'ask');
        this.maxSteps.set(this.stepLimits.includes(Number(cfg['maxSteps'])) ? Number(cfg['maxSteps']) : this.stepLimits[0]);
        this.historyLevel.set((this.historyLevels as readonly string[]).includes(String(cfg['historyLevel'])) ? String(cfg['historyLevel']) : 'long');
      }
    });
  }

  // Salida hacia la conversación de este agente (abre su pestaña si no existe).
  // Es el camino de vuelta cuando el panel lateral de agentes está minimizado.
  openChat(agent: Agent): void {
    this.chat.openAgentTab(agent.id, agent.name, agent.avatarUrl);
    this.router.navigate(['/']);
  }

  /** Back to the tab of the project the user was in. */
  backToProject(): void {
    const p = this.fromProject();
    if (p) this.router.navigate(['/projects'], { queryParams: { open: p.id } });
  }

  // ── Avatar ──
  openFilePicker(): void {
    this.fileInput()?.nativeElement.click();
  }

  onFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    const agent = this.selectedAgent();
    if (!file || !agent) return;

    if (file.size > 2 * 1024 * 1024) {
      this.uploadError.set('Max 2MB');
      return;
    }

    this.uploading.set(true);
    this.uploadError.set('');
    this.api.uploadAvatar(agent.id, file).subscribe({
      next: (res) => {
        this.uploading.set(false);
        this.agentsService.fetch();
        this.selectedAgent.update(a => a ? { ...a, avatarUrl: res.avatarUrl } : a);
      },
      error: (err) => {
        this.uploading.set(false);
        this.uploadError.set(err?.error?.error ?? 'Upload failed');
      },
    });
    input.value = '';
  }

  // ── Rename ──
  startRename(): void {
    const agent = this.selectedAgent();
    if (!agent) return;
    this.nameInput.set(agent.id);
    this.renameError.set('');
    this.editingName.set(true);
  }

  confirmRename(): void {
    const agent = this.selectedAgent();
    const newId = this.nameInput().trim().toLowerCase();
    if (!agent || !newId || newId === agent.id) {
      this.editingName.set(false);
      return;
    }
    this.api.renameAgent(agent.id, newId).subscribe({
      next: (res) => {
        this.editingName.set(false);
        this.agentsService.fetch();
        this.selectedAgent.update(a => a ? {
          ...a,
          id: res.id,
          name: res.id.charAt(0).toUpperCase() + res.id.slice(1),
          avatarUrl: a.avatarUrl ? a.avatarUrl.replace(`/avatars/${agent.id}/`, `/avatars/${res.id}/`) : a.avatarUrl,
        } : a);
        this.loadFiles(res.id); // filenames include the agent id
      },
      error: (err) => this.renameError.set(err?.error?.error ?? 'Rename failed'),
    });
  }

  cancelRename(): void {
    this.editingName.set(false);
    this.renameError.set('');
  }

  // ── Worker & Model config ──
  // The agent's raw model: empty = "Automatic" (follow the global default model).
  // It is not resolved to the default here, so the selector shows "Automatic"
  // instead of a specific model.
  get currentModel(): string {
    return this.selectedAgent()?.llmModel || '';
  }

  // Models compatible with the selected agent's worker type
  get engineModels(): ModelOption[] {
    const wt = this.selectedAgent()?.workerType ?? 'coder';
    const all = this.models();
    switch (wt) {
      case 'graphic':
        return all.filter(m => m.isImage || m.type === 'image');
      case 'video':
        // isVideo is set by the API only for engines generateVideo can drive
        // (Google Veo, Leonardo); type === 'video' alone is a name heuristic.
        return all.filter(m => m.isVideo);
      case 'coder':
        return all.filter(m => m.type === 'coder' || m.type === 'chat' || (!m.type && !m.isImage && !m.isVideo));
      default:
        return all;
    }
  }

  onWorkerChange(workerType: string): void {
    // Engine compatibility changes with the worker → back to automatic
    this.engine.set('auto');
    this.saveConfig({ workerType, graphicEngine: 'auto' });
  }

  onEngineChange(engine: string): void {
    this.engine.set(engine);
    // A saved aspect the new engine cannot render goes back to automatic
    const resolution = this.resolutions.includes(this.resolution()) ? this.resolution() : 'auto';
    this.resolution.set(resolution);
    this.saveConfig({ graphicEngine: engine, resolution });
  }

  onResolutionChange(resolution: string): void {
    this.resolution.set(resolution);
    this.saveConfig({ resolution });
  }

  onModelChange(model: string): void {
    this.saveConfig({ model });
  }

  onSecurityModeChange(securityMode: 'ask' | 'trusted'): void {
    this.securityMode.set(securityMode);
    this.saveConfig({ securityMode });
  }

  onHistoryLevelChange(value: string): void {
    this.historyLevel.set(value);
    this.saveConfig({ historyLevel: value });
  }

  onMaxStepsChange(value: number | string): void {
    const maxSteps = Number(value);
    this.maxSteps.set(maxSteps);
    this.saveConfig({ maxSteps });
  }

  private saveConfig(partial: { model?: string; workerType?: string; graphicEngine?: string; resolution?: string; securityMode?: string; maxSteps?: number; historyLevel?: string }): void {
    const agent = this.selectedAgent();
    if (!agent) return;
    const payload = {
      model: partial.model ?? this.currentModel,
      workerType: partial.workerType ?? agent.workerType ?? 'coder',
      graphicEngine: partial.graphicEngine ?? this.engine(),
      resolution: partial.resolution ?? this.resolution(),
      securityMode: partial.securityMode ?? this.securityMode(),
      // The first option is "the default": stored as null, so it follows the app-wide default.
      maxSteps: (partial.maxSteps ?? this.maxSteps()) === this.stepLimits[0] ? null : (partial.maxSteps ?? this.maxSteps()),
      // "long" is the default: stored as null.
      historyLevel: (partial.historyLevel ?? this.historyLevel()) === 'long' ? null : (partial.historyLevel ?? this.historyLevel()),
    };
    this.savingConfig.set(true);
    this.api.saveAgentConfig(agent.id, payload).subscribe({
      next: () => {
        this.savingConfig.set(false);
        this.configSaved.set(true);
        setTimeout(() => this.configSaved.set(false), 2000);
        this.selectedAgent.update(a => a ? { ...a, llmModel: payload.model, workerType: payload.workerType } : a);
        this.agentsService.fetch();
      },
      error: () => this.savingConfig.set(false),
    });
  }

  // Mirrors the agents panel: offline (worker down) in red, idle in grey.
  statusColor(status: string): string {
    switch (status) {
      case 'online': return 'var(--status-online)';
      case 'working': return 'var(--status-working)';
      case 'offline': return 'var(--status-error)';
      default: return 'var(--status-offline)';
    }
  }
}
