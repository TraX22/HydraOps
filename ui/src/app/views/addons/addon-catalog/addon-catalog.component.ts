import { Component, computed, inject, OnInit, output, signal } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { IconComponent } from '../../../components/icon/icon.component';
import { AddonPreview, ApiService, CatalogAddon } from '../../../services/api.service';

interface PreviewState {
  name: string;
  title: string;
  version: string;
  author: string;
  loading: boolean;
  error?: string;
  data?: AddonPreview;
  file: string;
}

/**
 * Add-ons → the catalog. The add-ons of the HydraOps-Skills repository: what each one brings,
 * and a preview that shows what its tools do and every file of its code before anything is
 * written. Installing leaves the add-on switched off; an update shows what changes.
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

  toolCount = (a: CatalogAddon) => Object.keys(a.tools).length;
  toolsOf = computed(() => Object.entries(this.preview()?.data?.manifest.tools ?? {}).map(([name, cls]) => ({ name, cls })));
  blocking = computed(() => (this.preview()?.data?.findings ?? []).filter(f => f.kind !== 'dynamic'));
  computedImports = computed(() => (this.preview()?.data?.findings ?? []).filter(f => f.kind === 'dynamic'));
  currentContent = computed(() => {
    const p = this.preview();
    return p?.data?.files.find(f => f.path === p.file)?.content ?? '';
  });
  /** Can the footer's button be pressed? Not when the code cannot load, a tool name is taken or the folder is the user's own. */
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

  /** Opens the preview of one add-on. The view calls it too, from an installed add-on's "new version" notice. */
  open(name: string): void {
    const a = this.catalog().find(x => x.name === name);
    this.problem.set('');
    this.confirmReplace.set(false);
    this.preview.set({ name, title: a?.title ?? name, version: a?.version ?? '', author: a?.author ?? '', loading: true, file: 'addon.json' });
    this.api.previewCatalogAddon(name).subscribe({
      next: data => {
        const cur = this.preview();
        if (!cur || cur.name !== name) return;
        // For an update, the first file shown is one that changes.
        const first = data.changes?.files.find(f => f.change !== 'removed')?.path ?? (data.files.some(f => f.path === 'index.ts') ? 'index.ts' : data.files[0]?.path ?? '');
        this.preview.set({ ...cur, title: data.manifest.title, version: data.manifest.version, author: data.manifest.author, loading: false, data, file: first });
      },
      error: err => {
        const cur = this.preview();
        if (cur?.name === name) this.preview.set({ ...cur, loading: false, error: this.translate.instant('addons.catalog.previewError') + (err?.error?.detail ? ` (${err.error.detail})` : '') });
      },
    });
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
    this.busy.set(p.name);
    this.problem.set('');
    this.api.installCatalogAddon(p.name, d.digest, this.confirmReplace()).subscribe({
      next: r => {
        this.busy.set('');
        this.preview.set(null);
        const key = !r.updated ? 'addons.catalog.installedNotice' : r.switchedOff ? 'addons.catalog.updatedOffNotice' : 'addons.catalog.updatedNotice';
        this.notice.set(this.translate.instant(key, { name: p.title, version: r.version }));
        this.load();
        this.changed.emit();
      },
      error: err => {
        this.busy.set('');
        const code = String(err?.error?.error ?? '');
        const known = ['imports', 'tool_taken', 'name_taken', 'edited', 'changed', 'not_newer'].includes(code) ? code : 'install_failed';
        this.problem.set(this.translate.instant('addons.catalog.errors.' + known) + (known === 'install_failed' && err?.error?.detail ? ` (${err.error.detail})` : ''));
      },
    });
  }
}
