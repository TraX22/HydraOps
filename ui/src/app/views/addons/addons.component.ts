import { Component, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '@ngx-translate/core';
import { FoldCardDirective } from '../../shared/fold-card.directive';
import {
  ApiService,
  AppConfig,
  McpConfig,
  McpStatusResponse,
  NativeAddon,
  AddonProblem,
} from '../../services/api.service';

const STATUS_POLL_MS = 15_000;

@Component({
  selector: 'app-addons',
  standalone: true,
  imports: [FormsModule, TranslatePipe, FoldCardDirective],
  templateUrl: './addons.component.html',
  styleUrl: './addons.component.css',
})
export class AddonsComponent implements OnInit {
  private api = inject(ApiService);

  nativeAddons = signal<NativeAddon[]>([]);
  /** The user's add-ons that did not load, each with its reason. */
  addonProblems = signal<AddonProblem[]>([]);
  mcpConfig = signal<McpConfig>({ mcpServers: {} });
  mcpStatus = signal<McpStatusResponse | null>(null);

  // JSON editor
  editingJson = signal(false);
  jsonText = signal('');
  jsonError = signal('');
  jsonSaved = signal(false);

  // Per-addon API-key input (only addons with requiresKey). Keyed by addon name.
  // One draft per add-on; an add-on nobody typed into has no entry yet.
  keyInput = signal<Record<string, string | undefined>>({});
  keySaved = signal<Record<string, boolean>>({});

  constructor() {
    const timer = setInterval(() => this.refreshStatus(), STATUS_POLL_MS);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  ngOnInit(): void {
    this.api.getNativeAddons().subscribe(r => { this.nativeAddons.set(r.addons); this.addonProblems.set(r.problems ?? []); });
    this.api.getMcpConfig().subscribe(c => this.mcpConfig.set(c));
    this.refreshStatus();
  }

  refreshStatus(): void {
    this.api.getMcpStatus().subscribe(s => this.mcpStatus.set(s));
  }

  // ── Native addons ──
  toggleNative(addon: NativeAddon): void {
    const updated = this.nativeAddons().map(a =>
      a.name === addon.name ? { ...a, enabled: !a.enabled } : a
    );
    this.nativeAddons.set(updated);
    const state: Record<string, boolean> = {};
    for (const a of updated) state[a.name] = a.enabled;
    this.api.saveNativeAddons(state).subscribe();
  }

  // ── An add-on's API key (e.g. brave_search) ──
  updateKeyInput(name: string, value: string): void {
    this.keyInput.update(m => ({ ...m, [name]: value }));
  }

  saveAddonKey(addon: NativeAddon): void {
    const req = addon.requiresKey;
    const value = (this.keyInput()[addon.name] || '').trim();
    if (!req || !value) return;
    // Reuse the POST /config contract: the real key goes ONLY to the keystore
    // (via PROVIDER_KEY_NAMES) and the worker receives the "proxy" placeholder.
    this.api.saveConfig({ [req.configField]: value } as Partial<AppConfig>).subscribe(() => {
      // Mark it configured and clear the input; brief feedback.
      this.nativeAddons.update(list =>
        list.map(a => (a.name === addon.name ? { ...a, keyConfigured: true } : a)),
      );
      this.keyInput.update(m => ({ ...m, [addon.name]: '' }));
      this.keySaved.update(m => ({ ...m, [addon.name]: true }));
      setTimeout(() => this.keySaved.update(m => ({ ...m, [addon.name]: false })), 2000);
    });
  }

  // ── A connection's key: saved in the key store, never in the connection's entry ──
  secretField(server: string, secret: string): string { return `mcp:${server}:${secret}`; }

  saveConnectionSecret(server: string, secret: string): void {
    const field = this.secretField(server, secret);
    const value = (this.keyInput()[field] || '').trim();
    if (!value) return;
    this.api.setConnectionSecret(server, secret, value).subscribe(r => {
      this.mcpStatus.update(st => st && { ...st, servers: st.servers.map(s => (s.name === server ? { ...s, secrets: r.secrets } : s)) });
      this.keyInput.update(m => ({ ...m, [field]: '' }));
      this.keySaved.update(m => ({ ...m, [field]: true }));
      setTimeout(() => this.keySaved.update(m => ({ ...m, [field]: false })), 2000);
    });
  }

  removeConnectionSecret(server: string, secret: string): void {
    this.api.setConnectionSecret(server, secret, '').subscribe(r => {
      this.mcpStatus.update(st => st && { ...st, servers: st.servers.map(s => (s.name === server ? { ...s, secrets: r.secrets } : s)) });
    });
  }

  // ── MCP servers ──
  toggleServer(name: string): void {
    const cfg = this.mcpConfig();
    const next = cfg.mcpServers[name]?.switch === 'on' ? 'off' as const : 'on' as const;
    const updated: McpConfig = {
      mcpServers: { ...cfg.mcpServers, [name]: { ...cfg.mcpServers[name], switch: next } },
    };
    this.mcpConfig.set(updated);
    this.api.saveMcpConfig(updated).subscribe(() => this.refreshStatus());
  }

  stateColor(state: string): string {
    switch (state) {
      case 'connected': return 'var(--status-online)';
      case 'connecting': return 'var(--status-working)';
      case 'failed':
      case 'timeout': return '#ef4444';
      case 'unknown': return '#f59e0b';
      default: return 'var(--text-muted)'; // off / disconnected
    }
  }

  // ── JSON editor ──
  openJsonEditor(): void {
    this.jsonText.set(JSON.stringify(this.mcpConfig(), null, 2));
    this.jsonError.set('');
    this.editingJson.set(true);
  }

  cancelJson(): void {
    this.editingJson.set(false);
    this.jsonError.set('');
  }

  saveJson(): void {
    this.jsonError.set('');
    let parsed: McpConfig;
    try {
      parsed = JSON.parse(this.jsonText());
    } catch {
      this.jsonError.set('invalid');
      return;
    }
    if (!parsed || typeof parsed.mcpServers !== 'object' || parsed.mcpServers === null) {
      this.jsonError.set('structure');
      return;
    }
    this.api.saveMcpConfig(parsed).subscribe(() => {
      this.mcpConfig.set(parsed);
      this.editingJson.set(false);
      this.jsonSaved.set(true);
      setTimeout(() => this.jsonSaved.set(false), 2000);
      this.refreshStatus();
    });
  }
}
