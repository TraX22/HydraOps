import { Component, OnInit, inject, signal } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ApiService, WebSearchSettings } from '../../../services/api.service';
import { IconComponent } from '../../../components/icon/icon.component';
import { FoldCardDirective } from '../../../shared/fold-card.directive';

/**
 * Tools → Web search: where the web_search tool looks. With the address of a SearXNG (typed
 * here, or given by the service installed from the Docker card) it looks there; with none,
 * in DuckDuckGo.
 */
@Component({
  selector: 'app-web-search-card',
  standalone: true,
  imports: [TranslatePipe, IconComponent, FoldCardDirective],
  templateUrl: './web-search-card.component.html',
  styleUrl: './web-search-card.component.css',
})
export class WebSearchCardComponent implements OnInit {
  private api = inject(ApiService);
  private translate = inject(TranslateService);

  settings = signal<WebSearchSettings | null>(null);
  input = signal('');
  saved = signal(false);
  error = signal('');

  ngOnInit(): void { this.load(); }

  load(): void {
    this.api.getWebSearch().subscribe({
      next: s => { this.settings.set(s); this.input.set(s.manualUrl); },
      error: () => { /* the card stays as it is */ },
    });
  }

  save(): void {
    this.error.set('');
    this.api.saveWebSearch(this.input().trim()).subscribe({
      next: s => { this.settings.set(s); this.input.set(s.manualUrl); this.saved.set(true); setTimeout(() => this.saved.set(false), 2500); },
      error: e => this.error.set(this.translate.instant(e?.error?.error === 'invalid_url' ? 'herramientas.webSearch.invalid' : 'herramientas.webSearch.saveFailed')),
    });
  }
}
