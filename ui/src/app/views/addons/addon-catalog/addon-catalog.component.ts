import { Component, computed, inject, OnInit, output, signal } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { IconComponent } from '../../../components/icon/icon.component';
import { AddonPreview, ApiService, CatalogAddon, GitHubAddonRepo, GitHubAddonRow } from '../../../services/api.service';

interface PreviewState {
  /** What tells one preview from another: a catalog add-on's name, or a GitHub folder's address and commit. */
  key: string;
  name: string;
  title: string;
  version: string;
  author: string;
  loading: boolean;
  error?: string;
  data?: AddonPreview;
  file: string;
  /** Read from a GitHub repository, at this address: the install goes back to it, at the commit shown. */
  github?: { url: string };
}

const GITHUB_ERRORS = ['bad_url', 'not_found', 'rate_limited', 'no_addons', 'not_an_addon', 'too_large'];
const INSTALL_ERRORS = ['imports', 'syntax', 'tool_taken', 'name_taken', 'edited', 'changed', 'not_newer'];

/**
 * Add-ons → where to get them. A box that reads the add-ons of any public GitHub repository,
 * and the catalog (the add-ons of the HydraOps-Skills repository, which are reviewed). Both
 * open the same preview: what the add-on is, what its tools do and every file of its code,
 * before anything is written. Installing leaves the add-on switched off; an update shows
 * what changes. One from GitHub says, there and on its card, that nobody at HydraOps
 * reviewed it.
 */
@Component({
  selector: 'app-addon-catalog',
  standalone: true,
  imports: [TranslatePipe, IconComponent],
  templateUrl: './addon-catalog.component.html',
  // The card vocabulary (tables, chips, buttons, drawer) is the Skills card's.
  styleUrls: ['../../herramientas/skills-card/skills-card.component.css', './addon-catalog.component.css'],
})
export class AddonCatalogComponent implements OnInit {
  private api = inject(ApiService);
  private translate = inject(TranslateService);

  /** Something was installed or updated: the view reads its add-ons again. */
  changed = output<void>();
  /** The catalog add-ons that have a newer version than the one installed: name → version. */
  updates = output<Record<string, string>>();

  catalog = signal<CatalogAddon[]>([]);
  loading = signal(false);
  error = signal(false);
  busy = signal('');
  notice = signal('');
  problem = signal('');
  preview = signal<PreviewState | null>(null);
  /** The user was told their edits go with the update, and has to say so again. */
  confirmReplace = signal(false);

  githubUrl = signal('');
  githubLoading = signal(false);
  githubError = signal('');
  repo = signal<GitHubAddonRepo | null>(null);

  toolCount = (tools: Record<string, unknown>) => Object.keys(tools).length;
  toolsOf = computed(() => Object.entries(this.preview()?.data?.manifest.tools ?? {}).map(([name, cls]) => ({ name, cls })));
  blocking = computed(() => (this.preview()?.data?.findings ?? []).filter(f => f.kind === 'package' || f.kind === 'outside'));
  /**
   * The services the add-on's code calls with a key, for the preview: each with its address
   * and the keys it asks for and, for an update, what changes (one that goes away included).
   */
  servicesOf = computed(() => {
    const d = this.preview()?.data;
    if (!d) return [];
    const declared = d.manifest.services ?? {};
    const changes = d.state === 'update' ? d.changes?.services ?? [] : [];
    const rows = Object.entries(declared).map(([name, s]) => {
      const c = changes.find(x => x.name === name);
      return { name, url: s.url, userUrl: !!s.userUrl, keys: s.secrets.map(k => k.label || k.name), change: c?.change, was: c?.was };
    });
    for (const c of changes) if (c.change === 'removed') rows.push({ name: c.name, url: '', userUrl: false, keys: [], change: c.change, was: c.was });
    return rows;
  });
  /** How many tools of the connection it brings the add-on classifies. */
  connectionTools = computed(() => Object.keys(this.preview()?.data?.manifest.connection?.toolRisk ?? {}).length);
  /** TypeScript the installed app cannot run: it would load from source and fail there. */
  badSyntax = computed(() => (this.preview()?.data?.findings ?? []).filter(f => f.kind === 'syntax'));
  computedImports = computed(() => (this.preview()?.data?.findings ?? []).filter(f => f.kind === 'dynamic'));
  currentContent = computed(() => {
    const p = this.preview();
    return p?.data?.files.find(f => f.path === p.file)?.content ?? '';
  });
  /** Can the footer's button be pressed? Not when the code cannot load, a tool name is taken or the folder is another add-on's. */
  canInstall = computed(() => {
    const d = this.preview()?.data;
    return !!d && !d.blocked && !d.taken.length && (d.state === 'install' || d.state === 'update');
  });

  ngOnInit(): void { this.load(); }

  load(refresh = false): void {
    this.loading.set(true);
    this.api.getAddonsCatalog(refresh).subscribe({
      next: r => {
        this.catalog.set(r.addons);
        this.error.set(false);
        this.loading.set(false);
        this.updates.emit(Object.fromEntries(r.addons.filter(a => a.state === 'update').map(a => [a.name, a.version])));
      },
      error: () => { this.error.set(true); this.loading.set(false); },
    });
  }

  /** An add-on was removed in the view: what each row offers (install, installed, taken) is read again. */
  refreshAfterChange(): void {
    this.load();
    if (this.repo()) this.lookGitHub(true);
  }

  // ── GitHub ──
  repoUrl(r: GitHubAddonRepo): string { return `https://github.com/${r.owner}/${r.repo}`; }
  starsText(n: number): string { return n.toLocaleString(this.translate.currentLang() || undefined); }
  private githubMessage(err: any): string {
    const code = String(err?.error?.error ?? '');
    return this.translate.instant('addons.github.errors.' + (GITHUB_ERRORS.includes(code) ? code : 'github_error'));
  }

  /** Reads what the address holds. `quiet`: after an install, to refresh the rows without clearing them first. */
  lookGitHub(quiet = false): void {
    const url = this.githubUrl().trim();
    if (!url || this.githubLoading()) return;
    this.githubLoading.set(true);
    if (!quiet) { this.githubError.set(''); this.repo.set(null); }
    this.api.previewGitHubAddons(url).subscribe({
      next: r => { this.repo.set(r); this.githubLoading.set(false); },
      error: err => { this.githubLoading.set(false); if (!quiet) this.githubError.set(this.githubMessage(err)); },
    });
  }
  closeRepo(): void { this.repo.set(null); this.githubError.set(''); }

  /** Opens the preview of an add-on of a repository, at one commit. The view calls it too, for an update it found. */
  openGitHub(url: string, commit: string, title = ''): void {
    const key = `${url}@${commit}`;
    this.problem.set('');
    this.confirmReplace.set(false);
    this.preview.set({ key, name: '', title: title || url.replace(/^https:\/\/github\.com\//, ''), version: '', author: '', loading: true, file: 'addon.json', github: { url } });
    this.api.readGitHubAddon(url, commit).subscribe({
      next: data => this.showPreview(key, data),
      error: err => { const cur = this.preview(); if (cur?.key === key) this.preview.set({ ...cur, loading: false, error: this.githubMessage(err) }); },
    });
  }
  openRow(r: GitHubAddonRepo, a: GitHubAddonRow): void { this.openGitHub(a.url, r.commit, a.manifest?.title ?? a.path); }

  // ── The catalog ──
  /** Opens the preview of one catalog add-on. The view calls it too, from an installed add-on's "new version" notice. */
  open(name: string): void {
    const a = this.catalog().find(x => x.name === name);
    this.problem.set('');
    this.confirmReplace.set(false);
    this.preview.set({ key: name, name, title: a?.title ?? name, version: a?.version ?? '', author: a?.author ?? '', loading: true, file: 'addon.json' });
    this.api.previewCatalogAddon(name).subscribe({
      next: data => this.showPreview(name, data),
      error: err => {
        const cur = this.preview();
        if (cur?.key === name) this.preview.set({ ...cur, loading: false, error: this.translate.instant('addons.catalog.previewError') + (err?.error?.detail ? ` (${err.error.detail})` : '') });
      },
    });
  }

  private showPreview(key: string, data: AddonPreview): void {
    const cur = this.preview();
    if (!cur || cur.key !== key) return;
    // For an update, the first file shown is one that changes.
    const first = data.changes?.files.find(f => f.change !== 'removed')?.path ?? (data.files.some(f => f.path === 'index.ts') ? 'index.ts' : data.files[0]?.path ?? '');
    this.preview.set({ ...cur, name: data.manifest.name, title: data.manifest.title, version: data.manifest.version, author: data.manifest.author, loading: false, data, file: first });
  }

  close(): void { if (!this.busy()) this.preview.set(null); }
  selectFile(path: string): void { const p = this.preview(); if (p) this.preview.set({ ...p, file: path }); }
  fileChange(path: string): string { return this.preview()?.data?.changes?.files.find(f => f.path === path)?.change ?? ''; }

  install(): void {
    const p = this.preview();
    const d = p?.data;
    if (!p || !d || this.busy() || !this.canInstall()) return;
    // Files the user edited since the install are replaced by an update: asked once, in so many words.
    if (d.installed?.edited.length && !this.confirmReplace()) { this.confirmReplace.set(true); return; }
    this.busy.set(p.key);
    this.problem.set('');
    const call = p.github && d.origin
      ? this.api.installGitHubAddon(p.github.url, d.origin.commit, d.digest, this.confirmReplace())
      : this.api.installCatalogAddon(p.name, d.digest, this.confirmReplace());
    call.subscribe({
      next: r => {
        this.busy.set('');
        this.preview.set(null);
        const key = !r.updated ? 'addons.catalog.installedNotice' : r.switchedOff ? 'addons.catalog.updatedOffNotice' : 'addons.catalog.updatedNotice';
        this.notice.set(this.translate.instant(key, { name: p.title, version: r.version }));
        this.load();
        if (this.repo()) this.lookGitHub(true);
        this.changed.emit();
      },
      error: err => {
        this.busy.set('');
        const code = String(err?.error?.error ?? '');
        if (GITHUB_ERRORS.includes(code)) { this.problem.set(this.githubMessage(err)); return; }
        const known = INSTALL_ERRORS.includes(code) ? code : 'install_failed';
        this.problem.set(this.translate.instant('addons.catalog.errors.' + known) + (known === 'install_failed' && err?.error?.detail ? ` (${err.error.detail})` : ''));
      },
    });
  }
}
