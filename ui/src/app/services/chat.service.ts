import { Injectable, signal, inject } from '@angular/core';
import { ApiService, ChatAttachment, ChatMessage, Task, PowerCard } from './api.service';
import { Subscription, interval, switchMap, catchError, EMPTY } from 'rxjs';
import { AgentsService } from './agents.service';

// The "What's new" tab is not a chat: no history, no polling, no agent. It lives
// outside `tabs` (which is persisted) and is driven by WhatsNewService.
export const WHATS_NEW_TAB = '__whatsnew';

export interface ChatTab {
  id: string;
  label: string;
  avatarUrl?: string;
}

@Injectable({ providedIn: 'root' })
export class ChatService {
  private api = inject(ApiService);
  private agents = inject(AgentsService);

  readonly messagesByChannel = signal<Record<string, ChatMessage[]>>({ main: [] });
  // Command echoes and results, per chat. Local only: not stored, not sent to
  // any agent; gone on reload.
  readonly systemByChannel = signal<Record<string, ChatMessage[]>>({});
  readonly activeTab = signal<string>('main');
  readonly tabs = signal<ChatTab[]>(this.loadTabs());
  readonly sending = signal(false);
  readonly whatsNewOpen = signal(false);
  /** Set by WhatsNewService: called when the user closes the tab. */
  onWhatsNewClosed: (() => void) | null = null;

  private pollSub?: Subscription;
  /** The chat on screen (the one being polled), or null when the chat view is not shown. */
  private shownChannel: string | null = null;
  /** Finished answers in the chat on screen when it was last marked read; null = not yet since it opened. */
  private readAnswers: number | null = null;
  private taskPollSubs = new Map<string, Subscription>();

  // Unsent text and attachments, per chat. The chat view is destroyed when
  // the user navigates elsewhere (Agents, Config…), so they live here; the
  // text also survives a restart.
  private drafts: Record<string, string> = this.loadDrafts();
  private pendingAttachments = new Map<string, ChatAttachment[]>();

  getDraft(channel: string): string {
    return this.drafts[channel] ?? '';
  }

  setDraft(channel: string, text: string): void {
    if (text) this.drafts[channel] = text;
    else delete this.drafts[channel];
    try { localStorage.setItem('hydra_chat_drafts', JSON.stringify(this.drafts)); } catch { /* storage unavailable */ }
  }

  getPendingAttachments(channel: string): ChatAttachment[] {
    return this.pendingAttachments.get(channel) ?? [];
  }

  setPendingAttachments(channel: string, atts: ChatAttachment[]): void {
    if (atts.length) this.pendingAttachments.set(channel, atts);
    else this.pendingAttachments.delete(channel);
  }

  get currentMessages(): ChatMessage[] {
    return this.messagesByChannel()[this.activeTab()] ?? [];
  }

  /** A local note in the thread (a command line, its outcome); returns the note's id. */
  addSystemMessage(channel: string, content: string, kind: NonNullable<ChatMessage['kind']>, card?: PowerCard): string {
    const note: ChatMessage = { id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, role: 'system', kind, content, timestamp: new Date().toISOString(), ...(card ? { card } : {}) };
    this.systemByChannel.update(m => ({ ...m, [channel]: [...(m[channel] ?? []), note] }));
    return note.id;
  }

  /**
   * The notes a command left (its line, "Planning…") belong to the task it started: when the
   * user deletes that task's message, they leave the chat with it instead of lingering.
   */
  linkNotesToTask(channel: string, noteIds: string[], taskId: string): void {
    const ids = new Set(noteIds);
    this.systemByChannel.update(m => ({ ...m, [channel]: (m[channel] ?? []).map(n => ids.has(n.id) ? { ...n, taskId } : n) }));
  }

  /**
   * /exit and /restart: the pending card of that action in this chat takes the decision (confirmed,
   * cancelled, expired) and shows the outcome text. Returns false when there was no card to settle.
   */
  settlePowerCard(channel: string, card: PowerCard, content: string): boolean {
    let settled = false;
    this.systemByChannel.update(m => ({
      ...m,
      [channel]: (m[channel] ?? []).map(n => {
        if (settled || n.card?.kind !== 'power' || n.card.action !== card.action || n.card.state !== 'pending') return n;
        settled = true;
        return { ...n, content, card: { ...n.card, state: card.state, running: card.running } };
      }),
    }));
    return settled;
  }

  switchTab(tabId: string): void {
    if (tabId === WHATS_NEW_TAB) {
      this.activeTab.set(tabId);
      this.stopPolling();
      return;
    }
    this.activeTab.set(tabId);
    this.fetchHistory(tabId);
    this.startPolling(tabId); // also marks what this agent answered as read
  }

  // Viewing an agent's chat marks ALL its completed tasks as read (answers to the user's
  // own messages, and cron, Telegram, mail and X results: they are all born unread and
  // are what keeps the agent's dot green and its count up). The endpoint clears by agent,
  // beyond the window the chat displays. 'main' has no single owning agent, so it's skipped.
  private markRead(channel: string): void {
    // 'main' has no single owning agent, and a project's chat is not an agent's.
    if (channel === 'main' || channel.startsWith('project:')) return;
    this.api.markAgentRead(channel).subscribe({
      next: () => this.agents.markSeen(channel),
      error: () => { /* best-effort */ },
    });
  }

  /** The window is in front of the user: hidden in the tray or behind another tab, nothing is read. */
  private windowVisible(): boolean {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden';
  }

  constructor() {
    // Back to the window with a chat on screen: what arrived meanwhile is read now.
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (this.shownChannel && this.windowVisible()) this.markRead(this.shownChannel);
      });
    }
  }

  /**
   * The "typing" bubble shown the moment a task is created, before the first history poll
   * brings the server's copy. In an agent's chat it is born with that agent's name and
   * avatar (the tab knows them), so the bubble does not read "Agent" for a second and then
   * change; in the main chat the agent is picked by the orchestrator, so nothing is assumed.
   */
  private typingPlaceholder(taskId: string, channel: string): ChatMessage {
    const tab = channel === 'main' ? undefined : this.tabs().find(t => t.id === channel) ?? this.channelAgents.get(channel);
    return {
      id: 'typing-' + taskId,
      role: 'assistant',
      content: '',
      taskId,
      isTyping: true,
      timestamp: new Date().toISOString(),
      ...(tab ? { agentId: tab.id, agentName: tab.label, avatarUrl: tab.avatarUrl } : {}),
    };
  }

  /** A chat that is not an agent's tab (a project's): who answers there, for the typing bubble. */
  private channelAgents = new Map<string, ChatTab>();
  setChannelAgent(channel: string, agent: ChatTab): void {
    this.channelAgents.set(channel, agent);
  }

  openAgentTab(agentId: string, agentName: string, avatarUrl?: string): void {
    const currentTabs = this.tabs();
    if (!currentTabs.find(t => t.id === agentId)) {
      const updated = [...currentTabs, { id: agentId, label: agentName, avatarUrl }];
      this.tabs.set(updated);
      this.saveTabs(updated);
    }
    this.switchTab(agentId);
  }

  closeTab(tabId: string): void {
    if (tabId === WHATS_NEW_TAB) {
      this.whatsNewOpen.set(false);
      this.onWhatsNewClosed?.();
      if (this.activeTab() === tabId) this.switchTab('main');
      return;
    }
    const updated = this.tabs().filter(t => t.id !== tabId);
    this.tabs.set(updated);
    this.saveTabs(updated);
    if (this.activeTab() === tabId) {
      this.switchTab('main');
    }
  }

  fetchHistory(channel: string): void {
    this.api.getTasks(channel).subscribe({
      next: messages => {
        this.messagesByChannel.update(m => ({ ...m, [channel]: messages }));
      },
    });
  }

  sendMessage(prompt: string, channel: string): void {
    if (!prompt.trim()) return;
    this.sending.set(true);

    const userMsg: ChatMessage = {
      id: 'temp-' + Date.now(),
      role: 'user',
      content: prompt,
      timestamp: new Date().toISOString(),
    };
    this.messagesByChannel.update(m => ({
      ...m,
      [channel]: [...(m[channel] ?? []), userMsg],
    }));

    this.api.createTask(prompt, channel).subscribe({
      next: (task: Task) => {
        this.sending.set(false);
        const typingMsg = this.typingPlaceholder(task.id, channel);
        this.messagesByChannel.update(m => ({
          ...m,
          [channel]: [...(m[channel] ?? []), typingMsg],
        }));
        this.pollTaskCompletion(task.id, channel);
      },
      error: () => this.sending.set(false),
    });
  }

  // Stop button on a typing bubble. The API flips the task to `cancelled` at once
  // and tells the worker to abort; a 409 means it had just finished — either way
  // the history is the source of truth.
  cancelTask(taskId: string, channel: string): void {
    this.api.cancelTask(taskId).subscribe({
      next: () => this.fetchHistory(channel),
      error: () => this.fetchHistory(channel),
    });
  }

  deleteMessage(taskId: string, channel: string): void {
    this.api.deleteTask(taskId).subscribe(() => {
      this.systemByChannel.update(m => ({ ...m, [channel]: (m[channel] ?? []).filter(n => n.taskId !== taskId) }));
      this.fetchHistory(channel);
    });
  }

  // An edited message goes out again: the old exchange leaves the chat and the agent
  // answers the new text (a still-queued task is just rewritten, nothing to follow).
  editMessage(taskId: string, newPrompt: string, channel: string): void {
    if (!newPrompt.trim()) return;
    this.api.resendTask(taskId, newPrompt).subscribe({
      next: (task) => {
        this.fetchHistory(channel);
        if (task.resent) {
          const typingMsg = this.typingPlaceholder(task.id, channel);
          this.messagesByChannel.update(m => ({ ...m, [channel]: [...(m[channel] ?? []), typingMsg] }));
          this.pollTaskCompletion(task.id, channel);
        }
      },
      error: () => this.fetchHistory(channel),
    });
  }

  startPolling(channel: string): void {
    this.pollSub?.unsubscribe();
    // The chat view is on screen with this chat (it starts the polling when it opens, and
    // on coming back from another view): what its agent answered meanwhile is read now.
    this.shownChannel = channel;
    this.readAnswers = null;
    if (this.windowVisible()) this.markRead(channel);
    this.pollSub = interval(4000)
      .pipe(
        // A failed poll (API restarting, network blip) must not blank the
        // chat: skip the tick and keep what is on screen.
        switchMap(() => this.api.getTasks(channel).pipe(catchError(() => EMPTY))),
      )
      .subscribe(messages => {
        this.messagesByChannel.update(m => ({ ...m, [channel]: messages }));
        // A new reply arrived while the user is looking at this chat → it's read. Finished
        // answers are counted, not messages: the "typing" bubble already holds the place of
        // an answer on its way. The first poll after opening marks too, for an answer that
        // landed just after the chat opened. With the window hidden nothing is read until
        // the user is back (see the constructor).
        const answered = messages.filter(m => m.role === 'assistant' && !m.isTyping).length;
        if (this.windowVisible() && (this.readAnswers === null || answered > this.readAnswers)) {
          this.readAnswers = answered;
          this.markRead(channel);
        }
      });
  }

  stopPolling(): void {
    this.shownChannel = null;
    this.pollSub?.unsubscribe();
    this.taskPollSubs.forEach(s => s.unsubscribe());
    this.taskPollSubs.clear();
  }

  /**
   * /plan: the user's notes on a pending plan go to the agent as a revision (a plan-mode
   * task that answers with the next version). Same shape as sendMessage: the note shows
   * as the user's message, then the typing row until the new version arrives.
   */
  sendPlanRevision(planTaskId: string, text: string, channel: string): void {
    if (!text.trim()) return;
    this.sending.set(true);
    const userMsg: ChatMessage = { id: 'temp-' + Date.now(), role: 'user', content: text, timestamp: new Date().toISOString() };
    this.messagesByChannel.update(m => ({ ...m, [channel]: [...(m[channel] ?? []), userMsg] }));
    this.api.revisePlan(planTaskId, text).subscribe({
      next: r => {
        this.sending.set(false);
        const typingMsg = this.typingPlaceholder(r.taskId, channel);
        this.messagesByChannel.update(m => ({ ...m, [channel]: [...(m[channel] ?? []), typingMsg] }));
        this.pollTaskCompletion(r.taskId, channel);
      },
      error: () => { this.sending.set(false); this.fetchHistory(channel); },
    });
  }

  private pollTaskCompletion(taskId: string, channel: string): void {
    const sub = interval(2000)
      .pipe(
        switchMap(() => this.api.getTask(taskId).pipe(catchError(() => EMPTY))),
      )
      .subscribe(task => {
        if (task.status === 'completed' || task.status === 'failed' || task.status === 'cancelled') {
          sub.unsubscribe();
          this.taskPollSubs.delete(taskId);
          this.fetchHistory(channel);
        }
      });
    this.taskPollSubs.set(taskId, sub);
  }

  private loadDrafts(): Record<string, string> {
    try {
      return JSON.parse(localStorage.getItem('hydra_chat_drafts') ?? '{}');
    } catch {
      return {};
    }
  }

  private loadTabs(): ChatTab[] {
    try {
      return JSON.parse(localStorage.getItem('hydra_chat_tabs') ?? '[]');
    } catch {
      return [];
    }
  }

  private saveTabs(tabs: ChatTab[]): void {
    localStorage.setItem('hydra_chat_tabs', JSON.stringify(tabs));
  }
}
