import { Component, inject, OnInit, signal } from '@angular/core';
import { RouterOutlet, Router, NavigationEnd } from '@angular/router';
import { filter } from 'rxjs';
import { TranslateService } from '@ngx-translate/core';
import { SidebarComponent } from './components/sidebar/sidebar.component';
import { AgentsPanelComponent } from './components/agents-panel/agents-panel.component';
import { ComplementosModalComponent } from './components/complementos/complementos-modal.component';
import { LinkConfirmComponent } from './components/link-confirm/link-confirm.component';
import { AgentsService } from './services/agents.service';
import { ChatService } from './services/chat.service';
import { Agent } from './services/api.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, SidebarComponent, AgentsPanelComponent, ComplementosModalComponent, LinkConfirmComponent],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit {
  private agentsService = inject(AgentsService);
  private chatService = inject(ChatService);
  private router = inject(Router);
  private translate = inject(TranslateService);

  // En /login no hay sesión: se esconde el armazón (sidebar + panel) y la
  // pantalla ocupa todo el ancho.
  protected readonly isLogin = signal(false);
  // A project's tab has its own agent and three columns of its own: the agents' panel stays out.
  protected readonly isProjects = signal(false);
  // The page a windowless browser prints a document from (views/print): the document and
  // nothing else. No frame, no session, and none of the app's own requests.
  protected readonly isPrint = location.pathname.startsWith('/print/');

  ngOnInit(): void {
    if (this.isPrint) return;
    const savedLang = localStorage.getItem('hydra_lang');
    if (savedLang) this.translate.use(savedLang);
    // En el escritorio, arranca el menú nativo/Acerca de en el idioma de la UI.
    (window as unknown as { hydraDesktop?: { setLang?: (l: string) => void } })
      .hydraDesktop?.setLang?.(savedLang || 'en');
    this.router.events.pipe(filter(e => e instanceof NavigationEnd)).subscribe(() => {
      this.isLogin.set(this.router.url.startsWith('/login'));
      this.isProjects.set(this.router.url.startsWith('/projects'));
    });
    this.agentsService.startPolling();
    // A new version is announced by the sidebar's update block (UpdateService), in every view.
  }

  onAgentClicked(agent: Agent): void {
    this.chatService.openAgentTab(agent.id, agent.name, agent.avatarUrl);
    this.router.navigate(['/']);
  }

  onAgentDoubleClicked(agent: Agent): void {
    this.router.navigate(['/agents'], { queryParams: { select: agent.id } });
  }

  // Desde el estado vacío del panel: lleva a Agentes con el modal ya abierto.
  onCreateAgentRequested(): void {
    this.router.navigate(['/agents'], { queryParams: { new: 1 } });
  }
}
