import { Component, EventEmitter, Input, OnInit, Output, inject, signal } from '@angular/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { timeout } from 'rxjs';
import { ApiService, GitPushPreview, HeldAction, HeldPreview, ServiceUpdateMore, XAccount } from '../../services/api.service';

/** A file of a proposed add-on, as the card lists it. */
interface AddonFileRow { path: string; content: string; lines: number }
import { IconComponent } from '../icon/icon.component';

// A sensitive tool call an agent wanted to make on a task that had read outside
// content, or one that always asks (create_skill). It was NOT run: the user approves
// or rejects it here (see the Security page of the manual). The card is rendered
// under the reply that produced it.
//
// x_post gets its own body: the account (with the avatar the card fetched from Tools → X),
// every part as it will be published with its length, the images, the cost. A post goes
// out under the user's name, so the card shows the post, not a JSON dump.
@Component({
  selector: 'app-held-action',
  standalone: true,
  imports: [TranslatePipe, IconComponent],
  template: `
    <div class="held" [class.pending]="action.status === 'pending'" [attr.data-status]="action.status">
      <div class="held-head">
        <app-icon name="shield" />
        <span class="held-title">{{ 'chat.held.title' | translate }}</span>
        <code class="held-tool">{{ action.toolName }}</code>
        <span class="held-status">{{ ('chat.held.status.' + action.status) | translate }}</span>
      </div>
      <p class="held-why">{{ (action.origins.length ? 'chat.held.why' : 'chat.held.whyAlways') | translate:{ from: origins } }}</p>
      @if (post; as post) {
        <div class="post">
          <div class="post-account">
            <span class="post-label">{{ 'chat.held.x.account' | translate }}</span>
            @if (xAccount()?.avatar) { <img class="post-avatar" [src]="xAccount()!.avatar" alt="" /> }
            <span class="post-handle">&#64;{{ post.account }}</span>
            @if (xAccount()) { <span class="post-name">{{ xAccount()!.name }}</span> }
            @else if (xChecked()) { <span class="post-warn">{{ 'chat.held.x.unknownAccount' | translate }}</span> }
          </div>
          @if (post.parts.length > 1) { <p class="post-label">{{ 'chat.held.x.parts' | translate:{ n: post.parts.length } }}</p> }
          @for (p of post.parts; track $index) {
            <div class="post-part">
              @if (post.parts.length > 1) { <span class="post-n">{{ $index + 1 }}/</span> }
              <div class="post-body">
                <pre class="post-text">{{ p.text }}</pre>
                <div class="post-meta" [class.bad]="p.chars > charLimit">
                  {{ 'chat.held.x.chars' | translate:{ n: p.chars, max: charLimit } }}@if (p.chars > charLimit) { · {{ 'chat.held.x.tooLong' | translate }} }
                </div>
                @if (p.media.length) {
                  <div class="post-images">
                    @for (m of p.media; track m) {
                      @if (isVideo(m)) { <video [src]="api.storageUrl('uploads/' + m)" [title]="m" controls preload="metadata"></video> }
                      @else { <img [src]="api.storageUrl('uploads/' + m)" [alt]="m" [title]="m" /> }
                    }
                  </div>
                }
              </div>
            </div>
          }
          @if (post.replyTo) { <p class="post-extra">{{ 'chat.held.x.replyTo' | translate:{ id: post.replyTo } }}</p> }
          @if (post.quote) { <p class="post-extra">{{ 'chat.held.x.quote' | translate:{ id: post.quote } }}</p> }
          @if (post.poll) { <p class="post-extra">{{ 'chat.held.x.poll' | translate:{ options: post.poll.options, hours: post.poll.hours } }}</p> }
          @if (post.replySettings) { <p class="post-extra">{{ 'chat.held.x.replySettings' | translate:{ who: ('chat.held.x.replyWho.' + post.replySettings | translate) } }}</p> }
          <p class="post-cost">{{ 'chat.held.x.cost' | translate:{ usd: post.usd } }}@if (post.hasLink) { · {{ 'chat.held.x.linkNote' | translate }} }</p>
          @if (post.scheduled) { <p class="post-when"><app-icon name="calendar" /> {{ 'chat.held.x.scheduled' | translate:{ when: post.scheduled } }}</p> }
        </div>
      } @else if (gmailSend; as g) {
        <div class="post">
          <div class="post-account">
            <span class="post-label">{{ 'chat.held.gmail.account' | translate }}</span>
            <span class="post-handle">{{ g.account }}</span>
          </div>
          <div class="cal-row"><span class="cal-label">{{ 'chat.held.gmail.to' | translate }}</span>{{ g.to || ('chat.held.gmail.replySender' | translate) }}</div>
            @if (g.cc) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.gmail.cc' | translate }}</span>{{ g.cc }}</div> }
            @if (g.bcc) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.gmail.bcc' | translate }}</span>{{ g.bcc }}</div> }
            <div class="cal-row"><span class="cal-label">{{ 'chat.held.gmail.subject' | translate }}</span>{{ g.subject || ((g.replyTo || g.forward ? 'chat.held.gmail.fromOriginal' : 'chat.held.gmail.noSubject') | translate) }}</div>
            @if (g.replyTo) { <p class="post-extra">{{ 'chat.held.gmail.replyTo' | translate:{ id: g.replyTo } }}</p> }
            @if (g.forward) { <p class="post-extra">{{ 'chat.held.gmail.forward' | translate:{ id: g.forward } }}</p> }
            @if (g.text) { <div class="post-part"><div class="post-body"><pre class="post-text">{{ g.text }}</pre></div></div> }
            @if (g.attachments.length) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.gmail.attachments' | translate }}</span>{{ g.attachments.join(', ') }}</div> }
          <p class="post-cost">{{ 'chat.held.gmail.note' | translate }}</p>
        </div>
      } @else if (gmailTidy; as t) {
        <div class="post">
          <div class="post-account">
            <span class="post-label">{{ 'chat.held.gmail.account' | translate }}</span>
            <span class="post-handle">{{ t.account }}</span>
          </div>
          <p class="post-act">{{ ('chat.held.gmail.tidy.' + t.action) | translate }}: {{ ('chat.held.gmail.tidy.' + (t.threads ? 'threads' : 'messages') + (t.ids.length === 1 ? 'One' : 'Many')) | translate:{ n: t.ids.length } }}</p>
          @if (tidyItems(); as items) {
            <ul class="mail-list">
              @for (m of items; track m.id) {
                <li [class.missing]="m.missing">
                  <span class="mail-from" [title]="m.from">{{ m.missing ? ('chat.held.gmail.tidy.missing' | translate) : (m.from || '—') }}</span>
                  <span class="mail-subject" [title]="m.subject">{{ m.missing ? m.id : (m.subject || ('chat.held.gmail.tidy.noSubject' | translate)) }}@if (m.count && m.count > 1) { <span class="mail-count">({{ m.count }})</span> }</span>
                  <span class="mail-when">{{ dayOf(m.at) }}</span>
                </li>
              }
            </ul>
          } @else if (tidyFailed()) {
            <p class="post-warn">{{ 'chat.held.gmail.tidy.failed' | translate }} <button class="held-retry" data-held="retry" [disabled]="busy()" (click)="retryPreview()">{{ 'chat.held.retry' | translate }}</button></p>
            <p class="post-extra mail-ids">{{ t.ids.join(', ') }}</p>
          } @else if (action.status === 'pending') {
            <p class="post-extra">{{ 'chat.held.gmail.tidy.loading' | translate }}</p>
          }
          <p class="post-cost">{{ ('chat.held.gmail.tidy.note.' + t.action) | translate }}</p>
        </div>
      } @else if (driveCall; as d) {
        <div class="post" data-held="drive">
          @if (drivePreview()?.account || d.account) {
            <div class="post-account">
              <span class="post-label">{{ 'chat.held.drive.account' | translate }}</span>
              <span class="post-handle">{{ drivePreview()?.account || d.account }}</span>
            </div>
          }
          <p class="post-act">{{ ('chat.held.drive.act.' + d.action) | translate }}@if (d.ids.length > 1) { · {{ 'chat.held.drive.files' | translate:{ n: d.ids.length } }} }</p>
          @if (drivePreview(); as p) {
            @if (p.files?.length) {
              <ul class="mail-list drive-list">
                @for (f of p.files; track f.id) {
                  <li [class.missing]="f.missing">
                    <span class="mail-from" [title]="f.name">@if (f.missing) { {{ 'chat.held.drive.missing' | translate }} {{ f.name || f.id }} } @else if (f.link) { <a [href]="f.link" target="_blank" rel="noopener noreferrer">{{ f.name }}</a> } @else { {{ f.name }} }</span>
                    @if (f.folder) { <span class="mail-subject">{{ 'chat.held.drive.wholeFolder' | translate }}</span> }
                    @if (!f.missing && !f.others) { <span class="mail-subject">{{ 'chat.held.drive.unknownFile' | translate }}</span> }
                    @if (f.others?.length) { <span class="mail-subject" [title]="f.others!.join(', ')">{{ 'chat.held.drive.seenBy' | translate:{ who: people(f.others!) } }}</span> }
                  </li>
                }
              </ul>
            }
          } @else if (driveFailed()) {
            <p class="post-warn">{{ 'chat.held.drive.failed' | translate }} <button class="held-retry" data-held="retry" [disabled]="busy()" (click)="retryPreview()">{{ 'chat.held.retry' | translate }}</button></p>
            @if (d.ids.length) { <p class="post-extra mail-ids">{{ d.ids.join(', ') }}</p> }
          } @else if (action.status === 'pending') {
            <p class="post-extra">{{ 'chat.held.drive.loading' | translate }}</p>
          } @else if (d.ids.length) {
            <p class="post-extra mail-ids">{{ d.ids.join(', ') }}</p>
          }
          @if (drivePreview()?.unread) { <p class="post-warn">{{ 'chat.held.drive.failed' | translate }}</p> }
          @if (d.name) { <div class="cal-row"><span class="cal-label">{{ (d.action === 'rename' ? 'chat.held.drive.newName' : 'chat.held.drive.name') | translate }}</span>{{ d.name }}</div> }
          @if (drivePreview()?.folder; as f) {
            <div class="cal-row"><span class="cal-label">{{ 'chat.held.drive.folder' | translate }}</span>{{ f.name }}</div>
            @if (!f.others) { <p class="post-warn">{{ 'chat.held.drive.unknownPeople' | translate }}</p> }
            @else if (f.others.length) { <p class="post-warn" [title]="f.others.join(', ')">{{ 'chat.held.drive.willSee' | translate:{ who: people(f.others) } }}</p> }
          } @else if (d.folder) {
            <div class="cal-row"><span class="cal-label">{{ 'chat.held.drive.folder' | translate }}</span>{{ d.folder }}</div>
          }
          @if (drivePreview()?.source; as s) {
            <div class="cal-row"><span class="cal-label">{{ 'chat.held.drive.file' | translate }}</span><a [href]="'/storage/' + s.path" target="_blank" rel="noopener">{{ s.name }}</a></div>
          } @else if (d.file) {
            <div class="cal-row"><span class="cal-label">{{ 'chat.held.drive.file' | translate }}</span>{{ d.file }}</div>
          }
          @if (drivePreview()?.cells; as c) {
            <div class="cal-row"><span class="cal-label">{{ 'chat.held.drive.tab' | translate }}</span>{{ c.tab }}</div>
            <div class="drive-cells"><table>
              <thead><tr><th></th><th>{{ 'chat.held.drive.before' | translate }}</th><th>{{ 'chat.held.drive.after' | translate }}</th></tr></thead>
              <tbody>@for (x of allCells() ? c.list : c.list.slice(0, 200); track x.cell) { <tr><th>{{ x.cell }}</th><td [class.was-formula]="x.wasFormula">{{ x.before || '—' }}@if (x.beforeLength) { <span class="drive-cut">… {{ 'chat.held.drive.cut' | translate:{ n: x.beforeLength } }}</span> }</td><td>{{ x.after || '—' }}</td></tr> }</tbody>
            </table></div>
            @if (!allCells() && c.list.length > 200) { <button type="button" class="drive-more" (click)="allCells.set(true)">{{ 'chat.held.drive.moreCells' | translate:{ n: c.list.length - 200 } }}</button> }
          } @else if (d.rows.length) {
            @if (d.tab) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.drive.tab' | translate }}</span>{{ d.tab }}</div> }
            @if (d.range) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.drive.range' | translate }}</span>{{ d.range }}</div> }
            <div class="drive-cells"><table><tbody>@for (r of d.rows; track $index) { <tr>@for (x of r; track $index) { <td>{{ x }}</td> }</tr> }</tbody></table></div>
          }
          @if (d.find) {
            @if (d.tab) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.drive.tab' | translate }}</span>{{ d.tab }}</div> }
            <div class="cal-row"><span class="cal-label">{{ 'chat.held.drive.before' | translate }}</span><span class="drive-swap">{{ d.find }}</span></div>
            <div class="cal-row"><span class="cal-label">{{ 'chat.held.drive.after' | translate }}</span><span class="drive-swap">{{ d.replace || ('chat.held.drive.takenOut' | translate) }}</span></div>
            @if (drivePreview()?.matches; as m) {
              <p class="post-extra">{{ 'chat.held.drive.times' | translate:{ n: m.count } }}</p>
              <ul class="drive-where">@for (s of m.samples; track $index) { <li>…{{ s.before }}<del>{{ d.find }}</del> <ins>{{ d.replace }}</ins>{{ s.after }}…</li> }</ul>
            }
          }
          @if (d.hasFormulas) { <p class="post-warn">{{ 'chat.held.drive.formulas' | translate }}</p> }
          @if (d.text) { <div class="post-part"><div class="post-body drive-text"><pre class="post-text">{{ d.text }}</pre></div></div> }
          @if (d.action === 'create' && drivePreview()?.reaches?.length) { <p class="post-warn">{{ 'chat.held.drive.note.createOwn' | translate }}</p> }
          @if (drivePreview()?.problem; as why) { <p class="post-warn">{{ why }}</p> }
          <p class="post-cost">{{ ('chat.held.drive.note.' + d.action) | translate }}</p>
        </div>
      } @else if (gitPush; as g) {
        <div class="post">
          @if (pushPreview(); as p) {
            <p class="post-act"><app-icon name="git" /> {{ 'chat.held.git.push' | translate:{ branch: p.branch, target: p.target } }}</p>
            <div class="cal-row"><span class="cal-label">{{ 'chat.held.git.folder' | translate }}</span><code class="browser-url">{{ p.repo }}</code></div>
            @if (p.newBranch) { <p class="post-extra">{{ 'chat.held.git.newBranch' | translate:{ branch: p.branch } }}</p> }
            @if (p.total === 0) {
              <p class="post-warn">{{ 'chat.held.git.nothing' | translate }}</p>
            } @else {
              <p class="post-label">{{ (p.total === 1 ? 'chat.held.git.commitsOne' : 'chat.held.git.commitsMany') | translate:{ n: p.total } }}</p>
              <ul class="mail-list commit-list">
                @for (c of p.commits; track c.hash) {
                  <li>
                    <span class="commit-hash">{{ c.hash }}</span>
                    <span class="mail-subject" [title]="c.subject">{{ c.subject }}</span>
                    <span class="mail-when" [title]="c.author">{{ c.date }}</span>
                  </li>
                }
              </ul>
              @if (p.total > p.commits.length) { <p class="post-extra">{{ 'chat.held.git.more' | translate:{ n: p.total - p.commits.length } }}</p> }
              @if (p.otherAuthors; as o) {
                <p class="post-warn" data-held="other-authors">{{ 'chat.held.git.otherAuthors' | translate:{ account: o.account } }}</p>
                <ul class="mail-list commit-list">
                  @for (a of o.people; track a.name + a.email) { <li><span class="mail-subject" [title]="a.email">{{ a.name }} &lt;{{ a.email }}&gt;</span><span class="mail-when">{{ a.commits }}</span></li> }
                </ul>
              }
            }
          } @else {
            <p class="post-act"><app-icon name="git" /> {{ 'chat.held.git.pushPlain' | translate:{ branch: g.branch || ('chat.held.git.currentBranch' | translate), remote: g.remote } }}</p>
            @if (g.repo) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.git.folder' | translate }}</span><code class="browser-url">{{ g.repo }}</code></div> }
            @if (pushProblem()) { <p class="post-warn">{{ pushProblem() }} <button class="held-retry" data-held="retry" [disabled]="busy()" (click)="retryPreview()">{{ 'chat.held.retry' | translate }}</button></p> }
            @else if (action.status === 'pending') { <p class="post-extra">{{ 'chat.held.git.loading' | translate }}</p> }
          }
          <p class="post-cost">{{ 'chat.held.git.note' | translate }}</p>
        </div>
      } @else if (xAct; as x) {
        <div class="post">
          <div class="post-account">
            <span class="post-label">{{ 'chat.held.x.account' | translate }}</span>
            @if (xAccount()?.avatar) { <img class="post-avatar" [src]="xAccount()!.avatar" alt="" /> }
            <span class="post-handle">&#64;{{ x.account }}</span>
            @if (xAccount()) { <span class="post-name">{{ xAccount()!.name }}</span> }
            @else if (xChecked()) { <span class="post-warn">{{ 'chat.held.x.unknownAccount' | translate }}</span> }
          </div>
          <p class="post-act">{{ ('chat.held.xact.' + x.action) | translate:{ target: x.target } }}</p>
          @if (x.text) { <div class="post-part"><div class="post-body"><pre class="post-text">{{ x.text }}</pre></div></div> }
          <p class="post-cost">{{ 'chat.held.x.cost' | translate:{ usd: x.usd } }}</p>
        </div>
      } @else if (browserAct; as a) {
        <div class="browser-open">
          <div class="cal-head"><app-icon name="globe" /> <span class="cal-kind">{{ ('chat.held.browser.act.' + a.action) | translate:{ target: a.target } }}</span></div>
          @if (a.text) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.browser.act.text' | translate }}</span><pre class="cal-pre">{{ a.text }}</pre></div> }
          @if (a.enter) { <div class="cal-row">{{ 'chat.held.browser.act.enter' | translate }}</div> }
          <p class="browser-why">{{ 'chat.held.browser.act.why' | translate }}</p>
        </div>
      } @else if (browserOpen; as b) {
        <div class="browser-open">
          <div class="cal-head"><app-icon name="globe" /> <span class="cal-kind">{{ 'chat.held.browser.open' | translate }}</span></div>
          <div class="cal-row"><span class="cal-label">{{ 'chat.held.browser.url' | translate }}</span><code class="browser-url">{{ b.url }}</code></div>
          <div class="cal-row"><span class="cal-label">{{ 'chat.held.browser.where' | translate }}</span>{{ (b.newTab ? 'chat.held.browser.newTab' : 'chat.held.browser.currentTab') | translate }}</div>
          <p class="browser-why">{{ 'chat.held.browser.why' | translate }}</p>
        </div>
      } @else if (calendar; as c) {
        <div class="cal">
          <div class="cal-head"><span class="cal-kind">{{ ('chat.held.calendar.' + c.verb) | translate }}</span> <b>{{ calendarEntry()?.title || c.title }}</b></div>
          @if (calendarEntry(); as e) {
            <div class="cal-row"><span class="cal-label">{{ 'chat.held.calendar.now' | translate }}</span>{{ e.date }}{{ e.time ? ' ' + e.time : '' }} ({{ e.timezone }})</div>
            @if (c.verb === 'update' && c.newTitle && c.newTitle !== e.title) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.calendar.newTitle' | translate }}</span>{{ c.newTitle }}</div> }
            @if (c.verb === 'update' && calendarNewWhen(); as w) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.calendar.becomes' | translate }}</span><b>{{ w }}</b></div> }
          } @else if (calendarProblem(); as p) {
            <p class="post-warn">{{ 'chat.held.calendar.problem.' + p | translate:{ id: c.id } }}</p>
          } @else if (calendarFailed()) {
            <p class="post-warn">{{ 'chat.held.calendar.failed' | translate }} <button class="held-retry" data-held="retry" [disabled]="busy()" (click)="retryPreview()">{{ 'chat.held.retry' | translate }}</button></p>
          } @else if (reading()) {
            <p class="post-extra">{{ 'chat.held.calendar.loading' | translate }}</p>
          }
          @if (c.when && !calendarEntry()) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.calendar.when' | translate }}</span>{{ c.when }}</div> }
          @if (c.agent) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.calendar.agent' | translate }}</span>{{ c.agent }}</div> }
          @if (c.repeat) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.calendar.repeat' | translate }}</span>{{ c.repeat }}</div> }
          @if (c.prompt) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.calendar.prompt' | translate }}</span><pre class="cal-pre">{{ c.prompt }}</pre></div> }
          @if (c.notes) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.calendar.notes' | translate }}</span><pre class="cal-pre">{{ c.notes }}</pre></div> }
          @if (c.attachments.length) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.calendar.attachments' | translate }}</span>{{ c.attachments.join(', ') }}</div> }
          @if (!calendarProblem()) { <p class="cal-note">{{ ('chat.held.calendar.' + (c.verb === 'add' ? 'addNote' : c.verb === 'update' ? 'updateNote' : 'removeNote')) | translate }}</p> }
        </div>
      } @else if (projectRun; as r) {
        <div class="post">
          <p class="post-label">{{ 'chat.held.project.run' | translate }}</p>
          <div class="post-part"><div class="post-body"><pre class="post-text run-command">{{ r.command }}</pre></div></div>
          <div class="cal-row"><span class="cal-label">{{ 'chat.held.project.runFolder' | translate }}</span><code class="browser-url">{{ r.cwd || ('chat.held.project.runTop' | translate) }}</code></div>
          @if (r.minutes) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.project.runMinutes' | translate }}</span>{{ r.minutes }}</div> }
          @if (action.status === 'pending' && action.context?.downloads?.length) { <p class="post-warn">{{ 'chat.held.project.runDownloads' | translate:{ tools: action.context!.downloads!.join(', ') } }}</p> }
          @if (action.status === 'pending' && action.context?.changedTotal) {
            <div class="run-changed">
              <p class="post-warn">{{ 'chat.held.project.runChanged' | translate:{ n: action.context!.changedTotal } }}</p>
              <ul>
                @for (f of action.context!.changedFiles; track f) { <li><code>{{ f }}</code></li> }
                @if (action.context!.changedTotal > action.context!.changedFiles.length) { <li>{{ 'chat.held.project.runChangedMore' | translate:{ n: action.context!.changedTotal - action.context!.changedFiles.length } }}</li> }
              </ul>
            </div>
          }
          <p class="post-cost">{{ 'chat.held.project.runNote' | translate }}</p>
        </div>
      } @else if (projectServer; as r) {
        <div class="post">
          <p class="post-label">{{ 'chat.held.project.server' | translate:{ name: r.name } }}</p>
          <div class="post-part"><div class="post-body"><pre class="post-text run-command">{{ r.command }}</pre></div></div>
          <div class="cal-row"><span class="cal-label">{{ 'chat.held.project.runFolder' | translate }}</span><code class="browser-url">{{ r.cwd || ('chat.held.project.runTop' | translate) }}</code></div>
          @if (action.status === 'pending' && action.context?.secrets?.length) {
            <div class="run-changed">
              <p class="post-warn">{{ 'chat.held.project.serverSecrets' | translate }}</p>
              <ul>@for (f of action.context!.secrets!; track f) { <li><code>{{ f }}</code></li> }</ul>
            </div>
          }
          @if (action.status === 'pending' && action.context?.downloads?.length) { <p class="post-warn">{{ 'chat.held.project.runDownloads' | translate:{ tools: action.context!.downloads!.join(', ') } }}</p> }
          @if (action.status === 'pending' && action.context?.changedTotal) {
            <div class="run-changed">
              <p class="post-warn">{{ 'chat.held.project.runChanged' | translate:{ n: action.context!.changedTotal } }}</p>
              <ul>
                @for (f of action.context!.changedFiles; track f) { <li><code>{{ f }}</code></li> }
                @if (action.context!.changedTotal > action.context!.changedFiles.length) { <li>{{ 'chat.held.project.runChangedMore' | translate:{ n: action.context!.changedTotal - action.context!.changedFiles.length } }}</li> }
              </ul>
            </div>
          }
          <p class="post-cost">{{ 'chat.held.project.serverNote' | translate }}</p>
        </div>
      } @else if (projectInstructions; as text) {
        <div class="post">
          <p class="post-label">{{ 'chat.held.project.instructions' | translate }}</p>
          <div class="post-part"><div class="post-body"><pre class="post-text">{{ text }}</pre></div></div>
          <p class="post-cost">{{ 'chat.held.project.note' | translate }}</p>
        </div>
      } @else if (addonCall; as ad) {
        <div class="post addon-proposal">
          @if (addonPreview(); as p) {
            @if (p.problem) {
              <p class="post-warn">{{ 'chat.held.addon.problem' | translate:{ why: p.problem } }}</p>
            } @else if (p.manifest; as m) {
              <p class="post-act">{{ (p.state === 'update' ? 'chat.held.addon.update' : 'chat.held.addon.new') | translate:{ title: m.title, version: m.version, from: p.installed?.version } }}</p>
              <p class="post-extra">{{ m.description }}</p>
              <div class="cal-row"><span class="cal-label">{{ 'chat.held.addon.folder' | translate }}</span><code class="browser-url">my_addons/{{ m.name }}</code></div>
              @for (t of addonTools(); track t.name) {
                <div class="cal-row"><span class="cal-label">{{ 'chat.held.addon.tool' | translate }}</span><span><code>{{ t.name }}</code> <span class="addon-cls" [class.warn]="t.cls !== 'neutral' && t.cls !== 'read'">{{ 'herramientas.connections.cls.' + t.cls | translate }}</span></span></div>
              }
              @for (s of addonServices(); track s.name) {
                <div class="cal-row"><span class="cal-label">{{ 'chat.held.addon.service' | translate }}</span><span><code>{{ s.url }}</code>@if (s.keys.length) { · {{ 'chat.held.addon.keys' | translate:{ keys: s.keys.join(', ') } }} }</span></div>
              }
              @if (p.bundle?.connection; as c) {
                <div class="cal-row"><span class="cal-label">{{ 'addons.bringsConnection' | translate }}</span><span><code>{{ c.title }}</code> · <code>{{ c.commandLine }}</code></span></div>
              }
              @for (k of p.bundle?.skills ?? []; track k.name) {
                <div class="cal-row"><span class="cal-label">{{ 'addons.bringsSkill' | translate }}</span><code>{{ k.name }}</code></div>
              }
              @if (p.state === 'update' && p.changes?.widens) { <p class="post-warn">{{ 'addons.catalog.widens' | translate }}</p> }
              @if (p.state === 'taken') { <p class="post-warn">{{ 'chat.held.addon.taken' | translate:{ name: m.name } }}</p> }
              @if (p.state === 'not_newer') { <p class="post-warn">{{ 'chat.held.addon.notNewer' | translate:{ name: m.name, version: m.version } }}</p> }
              @if (p.taken?.length) { <p class="post-warn">{{ 'addons.catalog.toolTaken' | translate:{ tools: p.taken!.join(', ') } }}</p> }
              @if (p.bundle?.connection?.taken) { <p class="post-warn">{{ 'addons.catalog.connectionTaken' | translate:{ name: p.bundle!.connection!.title } }}</p> }
              @for (k of p.bundle?.skills ?? []; track k.name) { @if (k.taken) { <p class="post-warn">{{ 'addons.catalog.skillTaken' | translate:{ name: k.name } }}</p> } }
              @for (fd of p.findings ?? []; track fd.file + fd.detail) { <p class="post-warn">{{ 'chat.held.addon.dynamic' | translate:{ what: fd.detail, file: fd.file } }}</p> }
              <p class="post-label">{{ (addonFiles().length === 1 ? 'chat.held.addon.filesOne' : 'chat.held.addon.filesMany') | translate:{ n: addonFiles().length } }}</p>
              @for (fl of addonFiles(); track fl.path) {
                <details class="addon-file" [open]="fl.path === 'index.ts' || fl.path === 'index.js'">
                  <summary><code>{{ fl.path }}</code> <span class="post-extra">{{ 'chat.held.addon.lines' | translate:{ n: fl.lines } }}</span></summary>
                  <pre class="addon-code">{{ fl.content }}</pre>
                </details>
              }
            }
          } @else if (addonFailed()) {
            <p class="post-warn">{{ 'chat.held.addon.failed' | translate }}</p>
          } @else if (action.status === 'pending') {
            <p class="post-extra">{{ 'chat.held.addon.loading' | translate }}</p>
          } @else {
            <p class="post-act">{{ 'chat.held.addon.decided' | translate:{ name: ad.name, n: ad.files } }}</p>
          }
          <p class="post-cost">{{ 'chat.held.addon.note' | translate }}</p>
        </div>
      } @else if (serviceCall; as sc) {
        <div class="post">
          @if (servicePreview(); as p) {
            @if (p.problem) {
              <p class="post-warn">{{ 'chat.held.service.problem.' + p.problem | translate:{ id: sc.id, detail: p.detail ?? '' } }}</p>
            } @else if (p.service; as m) {
              <p class="post-act">{{ (p.change ? 'chat.held.service.change.title' : p.written ? 'chat.held.service.newWritten' : 'chat.held.service.new') | translate:{ name: m.name, version: m.version } }}</p>
              @if (p.change; as ch) {
                <p class="post-extra" data-service="change-keeps">{{ 'chat.held.service.change.keeps' | translate }}@if (ch.imageChanges) { {{ 'herramientas.docker.update.image' | translate }}}</p>
                @if (ch.changes.length) {
                  <ul class="confirm-list" data-service="changes">
                    @for (c of ch.changes; track c.field) {
                      <li><code>{{ c.field }}</code>: @if (c.field.startsWith('files.')) { {{ (c.before === '' ? 'chat.held.service.change.fileAdded' : c.after === '' ? 'chat.held.service.change.fileRemoved' : 'chat.held.service.change.fileChanged') | translate }} } @else if (c.before === '') { {{ 'chat.held.service.change.added' | translate }} <code class="browser-url">{{ c.after }}</code> } @else if (c.after === '') { {{ 'chat.held.service.change.removed' | translate }} <code class="browser-url">{{ c.before }}</code> } @else { <code class="browser-url">{{ c.before }}</code> → <code class="browser-url">{{ c.after }}</code> }</li>
                    }
                  </ul>
                } @else { <p class="post-extra">{{ 'chat.held.service.change.none' | translate }}</p> }
                @if (changeAsks(ch.more); as asks) {
                  @if (asks.length) {
                    <p class="post-warn" data-service="change-more">{{ 'herramientas.docker.update.asksMore' | translate }}</p>
                    <ul class="confirm-list">@for (a of asks; track a) { <li>{{ a }}</li> }</ul>
                  }
                }
              }
              @if (p.written) { <p class="post-warn" data-service="written">{{ 'chat.held.service.written' | translate }}</p> }
              @if (m.description) { <p class="post-extra">{{ m.description }}</p> }
              @if (sc.reason) { <p class="post-extra">{{ 'chat.held.service.reason' | translate:{ reason: sc.reason } }}</p> }
              <div class="cal-row"><span class="cal-label">{{ 'chat.held.service.image' | translate }}</span><span><code class="browser-url">{{ m.image }}</code>@if (p.written && !m.pinned) { — {{ 'herramientas.docker.mine.byTag' | translate }}}</span></div>
              <div class="cal-row"><span class="cal-label">{{ 'chat.held.service.size' | translate }}</span><span>@if (m.sizeMB) {≈ {{ m.sizeMB }} MB · }{{ 'chat.held.service.memory' | translate:{ mb: m.memoryMB } }}</span></div>
              <div class="cal-row"><span class="cal-label">{{ 'chat.held.service.internet' | translate }}</span><span>{{ (m.internet === 'web' ? 'herramientas.docker.webLong' : 'herramientas.docker.offlineLong') | translate }}</span></div>
              @if (m.port) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.service.port' | translate }}</span><span>{{ 'herramientas.docker.portLong' | translate }}</span></div> }
              @if (m.volumes.length) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.service.data' | translate }}</span><span>{{ 'chat.held.service.volumes' | translate:{ names: m.volumes.join(', ') } }}</span></div> }
              @if (m.connection && !p.written) { <p class="post-extra" data-service="offers-connection">{{ 'herramientas.docker.mine.connection' | translate:{ name: m.name } }}</p> }
              @if (m.connection && p.written) { <p class="post-warn" data-service="offers-connection">{{ 'chat.held.service.writtenConnection' | translate:{ name: m.name, at: m.connectionAt ?? '' } }}</p> }
              @if (m.gpu) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.service.gpu' | translate }}</span><span>{{ 'herramientas.docker.mine.gpuLong' | translate }}</span></div> }
              @if (p.written) {
                <div class="cal-row"><span class="cal-label">{{ 'chat.held.service.runsAs' | translate }}</span><span data-service="runs-as">{{ m.user ? ('chat.held.service.asUser' | translate:{ user: m.user }) : ('chat.held.service.asRoot' | translate) }} · {{ (m.writableRoot ? 'chat.held.service.writable' : 'chat.held.service.readOnly') | translate }}@if (m.capAdd?.length) { · {{ 'chat.held.service.keeps' | translate:{ caps: m.capAdd!.join(', ') } }}}</span></div>
                @if (m.args?.length) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.service.command' | translate }}</span><code class="browser-url" data-service="args" style="white-space: pre-wrap">{{ m.args!.join(' ') }}</code></div> }
                @if (m.env?.length) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.service.env' | translate }}</span><code class="browser-url" data-service="env" style="white-space: pre-wrap">{{ m.env!.join('\n') }}</code></div> }
                @if (m.mounts?.length || m.tmpfs?.length) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.service.writes' | translate }}</span><code class="browser-url">{{ (m.mounts ?? []).concat(m.tmpfs ?? []).join(', ') }}</code></div> }
              }
              @if (m.files?.length) {
                <div data-service="files">
                  <p class="post-extra">{{ 'chat.held.service.files.intro' | translate }}</p>
                  @for (f of m.files; track f.path) {
                    <div class="svc-file"><code class="browser-url">{{ f.at }}</code>@if (f.executable) { <span class="svc-file-x">{{ 'chat.held.service.files.executable' | translate }}</span> } <span class="svc-file-x" data-service="file-lines">{{ 'chat.held.service.files.lines' | translate:{ n: lineCount(f.content) } }}</span></div>
                    <pre class="svc-file-text">{{ f.content }}</pre>
                  }
                </div>
              }
              @if (m.looser) { <p class="post-warn">{{ 'herramientas.docker.mine.looser' | translate }}</p> }
              @if (m.license || m.source) { <div class="cal-row"><span class="cal-label">{{ 'chat.held.service.license' | translate }}</span><span>{{ m.license }}@if (m.source) { · <a [href]="m.source" target="_blank" rel="noopener noreferrer">{{ 'chat.held.service.source' | translate }}</a>}</span></div> }
              @if (p.already) { <p class="post-warn">{{ 'chat.held.service.installed' | translate:{ name: m.name } }}</p> }
              @if (p.engine && !p.engine.available) { <p class="post-warn">{{ 'chat.held.service.noEngine' | translate:{ detail: p.engine.detail } }}</p> }
            }
          } @else if (serviceFailed()) {
            <p class="post-warn">{{ 'chat.held.service.failed' | translate }}</p>
          } @else if (action.status === 'pending') {
            <p class="post-extra">{{ 'chat.held.service.loading' | translate }}</p>
          } @else {
            <p class="post-act">{{ 'chat.held.service.decided' | translate:{ id: sc.id } }}</p>
          }
          <p class="post-cost">{{ 'chat.held.service.note' | translate }}</p>
        </div>
      } @else if (argLines.length) {
        <dl class="held-args">
          @for (a of argLines; track a.key) {
            <dt>{{ a.key }}</dt><dd>{{ a.value }}</dd>
          }
        </dl>
      }
      @if (action.status === 'pending' && action.question; as q) {
        <div class="asks" data-question="google">
          <p class="asks-head">{{ 'chat.held.google.title' | translate }}</p>
          @if (q.done) { <p class="post-extra">{{ 'chat.held.google.done' | translate:{ n: q.done } }}</p> }
          <div class="asks-items">
            @for (item of q.items; track $index) {
              <p class="asks-message">@for (part of rich(item.message); track $index) {@if (part.bold) {<b>{{ part.text }}</b>} @else {<span>{{ part.text }}</span>}}</p>
            }
          </div>
          <p class="asks-title">{{ q.title }}</p>
          @if (q.items.length > 1) { <p class="post-extra">{{ 'chat.held.google.all' | translate:{ n: q.items.length } }}</p> }
          <div class="held-actions">
            @for (o of q.options; track o.value) {
              <button [class.held-approve]="!o.value.startsWith('DENY')" [class.held-reject]="o.value.startsWith('DENY')" [attr.data-choice]="o.value" [disabled]="busy()" (click)="decide('answer', o.value)">{{ o.label }}</button>
            }
            <span class="held-expires">{{ 'chat.held.expires' | translate:{ when: expiresIn } }}</span>
          </div>
          <p class="post-cost">{{ (asksStanding ? 'chat.held.google.noteAlways' : 'chat.held.google.note') | translate }}</p>
        </div>
      } @else if (action.status === 'pending') {
        <div class="held-actions">
          <button class="held-approve" [disabled]="busy() || reading() || addonBlocked() || serviceBlocked() || !!calendarProblem() || !!drivePreview()?.problem" (click)="decide('approve')">
            <app-icon name="check" /> {{ 'chat.held.approve' | translate }}
          </button>
          @if (!post && !gitPush && !driveCall && !projectRun && !projectServer && !addonCall && !serviceCall && action.toolName !== 'x_dm' && action.toolName !== 'gmail_send' && gmailTidy?.action !== 'trash') {
            <button class="held-approve held-approve-task" [disabled]="busy() || reading() || !!calendarProblem()" (click)="decide('approveTask')" [title]="'chat.held.approveTaskHint' | translate">
              <app-icon name="check" /> {{ 'chat.held.approveTask' | translate }}
            </button>
          }
          <button class="held-reject" [disabled]="busy()" (click)="decide('reject')">
            <app-icon name="x" /> {{ 'chat.held.reject' | translate }}
          </button>
          <span class="held-expires">{{ 'chat.held.expires' | translate:{ when: expiresIn } }}</span>
        </div>
      } @else if (action.result && (action.status === 'executed' || action.status === 'failed')) {
        <details class="held-result" [open]="action.status === 'executed'">
          <summary>{{ 'chat.held.result' | translate }}</summary>
          <pre>{{ action.result }}</pre>
        </details>
      }
      @if (action.scope === 'task' && action.status !== 'pending') { <p class="held-why">{{ 'chat.held.scopeTask' | translate }}</p> }
      @if (error()) { <p class="held-error">{{ error() }}</p> }
    </div>
  `,
  styles: [`
    .held { margin-top: 8px; padding: 10px 12px; border: 1px solid var(--border-color); border-left: 3px solid var(--text-muted); border-radius: 8px; background: var(--bg-surface); font-size: 12.5px; max-width: 560px; }
    .held.pending { border-left-color: #f59e0b; }
    .held[data-status="executed"] { border-left-color: #22c55e; }
    .held[data-status="failed"] { border-left-color: #ef4444; }
    .held-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .held-head app-icon svg { width: 14px; height: 14px; }
    .held-title { font-weight: 600; color: var(--text-primary); }
    .held-tool { font-family: ui-monospace, monospace; font-size: 11.5px; padding: 1px 6px; border-radius: 4px; background: var(--bg-hover, rgba(127,127,127,.15)); }
    .held-status { margin-left: auto; color: var(--text-muted); font-size: 11.5px; text-transform: uppercase; letter-spacing: .03em; }
    .held-why { margin: 6px 0 0; color: var(--text-muted); }
    .addon-proposal .addon-cls { font-size: 10.5px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--border-color); color: var(--text-secondary); }
    .addon-proposal .addon-cls.warn { border-color: #d97706; color: #b45309; }
    .addon-file { margin-top: 4px; border: 1px solid var(--border-color); border-radius: 6px; background: var(--bg-surface-alt); }
    .addon-file > summary { cursor: pointer; padding: 5px 9px; font-size: 12px; }
    .addon-file > summary .post-extra { margin-left: 6px; }
    .addon-code { font-family: ui-monospace, SFMono-Regular, Consolas, 'Liberation Mono', monospace; margin: 0; padding: 8px 10px; max-height: 420px; overflow: auto; font-size: 12px; line-height: 1.45; white-space: pre; border-top: 1px solid var(--border-color); }
    .held-args { margin: 8px 0 0; display: grid; grid-template-columns: max-content 1fr; gap: 2px 10px; }
    .cal { margin: 8px 0 0; display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; }
    .browser-open .cal-head app-icon { font-size: 15px; margin-right: 4px; }
    .browser-url { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; word-break: break-all; }
    .browser-why { margin: 8px 0 0; font-size: 12px; color: var(--text-secondary); }
    .cal-head { font-size: 13px; }
    .cal-kind { font-size: 10px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: var(--accent); margin-right: 4px; }
    .cal-row { display: grid; grid-template-columns: 84px 1fr; gap: 8px; align-items: baseline; }
    .cal-label { color: var(--text-muted); font-size: 11px; }
    .cal-pre { margin: 0; white-space: pre-wrap; font: inherit; color: var(--text-secondary); max-height: 140px; overflow: auto; }
    .cal-note { margin: 4px 0 0; font-size: 11.5px; color: var(--text-muted); }
    .run-changed { margin: 8px 0 0; }
    .run-changed ul { margin: 4px 0 0; padding-left: 18px; font-size: 12px; color: var(--text-secondary, var(--text-muted)); }
    .run-changed code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11.5px; }
    .run-command { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; white-space: pre-wrap; word-break: break-word; }
    .held-args dt { color: var(--text-muted); font-family: ui-monospace, monospace; font-size: 11.5px; }
    .held-args dd { margin: 0; white-space: pre-wrap; word-break: break-word; color: var(--text-primary); }
    .held-actions { display: flex; align-items: center; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
    .held-actions button { display: inline-flex; align-items: center; gap: 5px; padding: 5px 11px; border-radius: 6px; border: 1px solid var(--border-color); background: transparent; color: var(--text-primary); cursor: pointer; font-size: 12.5px; }
    .held-actions button:disabled { opacity: .5; cursor: default; }
    .held-actions button app-icon svg { width: 12px; height: 12px; }
    .held-approve { border-color: #22c55e !important; color: #16a34a !important; }
    .held-retry { margin-left: 8px; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-decoration: underline; cursor: pointer; }
    .held-retry:disabled { opacity: .5; cursor: default; }
    .held-approve:hover:not(:disabled) { background: rgba(34,197,94,.12); }
    .held-reject:hover:not(:disabled) { background: rgba(239,68,68,.12); }
    .asks { margin-top: 10px; padding: 10px 12px; border: 1px solid #f59e0b; border-radius: 8px; display: flex; flex-direction: column; gap: 6px; }
    .asks p { margin: 0; }
    .asks-head { font-weight: 600; color: var(--text-primary); }
    .asks-items { display: flex; flex-direction: column; gap: 6px; max-height: 260px; overflow: auto; }
    .asks-message { padding: 8px 10px; border-radius: 6px; background: var(--bg-hover, rgba(127,127,127,.06)); white-space: pre-wrap; word-break: break-word; font-size: 13px; line-height: 1.45; color: var(--text-primary); }
    .asks-title { color: var(--text-primary); font-size: 13px; }
    .asks .held-actions { margin-top: 2px; }
    .held-expires { color: var(--text-muted); font-size: 11.5px; margin-left: auto; }
    .held-result { margin-top: 8px; color: var(--text-muted); }
    .held-result summary { cursor: pointer; width: fit-content; }
    .held-result pre { margin: 6px 0 0; white-space: pre-wrap; word-break: break-word; font-size: 11.5px; max-height: 220px; overflow: auto; color: var(--text-primary); }
    .held-error { margin: 6px 0 0; color: #ef4444; }
    .post { margin-top: 8px; display: flex; flex-direction: column; gap: 8px; }
    .post-account { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .post-label { color: var(--text-muted); font-size: 11.5px; margin: 0; }
    .post-avatar { width: 22px; height: 22px; border-radius: 999px; object-fit: cover; }
    .post-handle { font-weight: 600; color: var(--text-primary); }
    .post-name { color: var(--text-muted); }
    .post-warn { color: #d97706; font-size: 11.5px; }
    .post-part { display: flex; gap: 8px; align-items: flex-start; }
    .post-n { color: var(--text-muted); font-family: ui-monospace, monospace; font-size: 11.5px; padding-top: 7px; min-width: 20px; }
    .post-body { flex: 1; min-width: 0; border: 1px solid var(--border-color); border-radius: 8px; padding: 8px 10px; background: var(--bg-hover, rgba(127,127,127,.06)); }
    .post-text { margin: 0; white-space: pre-wrap; word-break: break-word; font: inherit; font-size: 13px; color: var(--text-primary); line-height: 1.45; }
    .post-meta { margin-top: 6px; color: var(--text-muted); font-size: 11px; }
    .post-meta.bad { color: #ef4444; font-weight: 600; }
    .post-images { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
    .post-images img { width: 96px; height: 96px; object-fit: cover; border-radius: 6px; border: 1px solid var(--border-color); }
    .post-images video { max-width: 100%; max-height: 240px; border-radius: 6px; border: 1px solid var(--border-color); background: #000; }
    .post-cost { margin: 0; color: var(--text-muted); font-size: 11.5px; }
    .post-extra { margin: 0; color: var(--text-secondary); font-size: 12px; }
    .confirm-list { margin: 2px 0 6px; padding-left: 18px; color: var(--text-secondary); font-size: 12px; line-height: 1.5; }
    .confirm-list code { overflow-wrap: anywhere; }
    .svc-file { margin: 6px 0 2px; font-size: 12px; color: var(--text-secondary); }
    .svc-file-x { margin-left: 6px; }
    .svc-file-text { margin: 0 0 6px; padding: 8px 10px; max-height: 260px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-family: var(--font-mono, monospace); font-size: 11.5px; line-height: 1.45; color: var(--text-primary); background: var(--bg-tertiary, rgba(127, 127, 127, 0.12)); border: 1px solid var(--border-color, rgba(127, 127, 127, 0.3)); border-radius: 6px; }
    .post-act { margin: 4px 0 2px; color: var(--text-primary); font-size: 13.5px; }
    .post-when { margin: 0; display: flex; align-items: center; gap: 6px; color: var(--text-primary); font-size: 12.5px; }
    .post-when app-icon { font-size: 14px; color: var(--accent); }
    .mail-list { list-style: none; margin: 0; padding: 0; max-height: 260px; overflow: auto; border: 1px solid var(--border-color); border-radius: 8px; background: var(--bg-hover, rgba(127,127,127,.06)); }
    .mail-list li { display: grid; grid-template-columns: minmax(0, 34%) minmax(0, 1fr) max-content; gap: 10px; align-items: baseline; padding: 5px 10px; border-top: 1px solid var(--border-color); }
    .mail-list li:first-child { border-top: 0; }
    .mail-from { font-weight: 600; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mail-subject { color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .mail-count { color: var(--text-muted); margin-left: 4px; }
    .mail-when { color: var(--text-muted); font-size: 11px; white-space: nowrap; }
    .mail-list li.missing .mail-from, .mail-list li.missing .mail-subject { color: var(--text-muted); font-weight: 400; }
    .mail-ids { font-family: ui-monospace, monospace; font-size: 11px; word-break: break-all; }
    .drive-list li { display: flex; flex-wrap: wrap; gap: 2px 10px; }
    .drive-list .mail-from { max-width: 100%; }
    .drive-list .mail-from a { color: inherit; }
    .drive-text { max-height: 260px; overflow: auto; }
    .drive-cells { max-height: 260px; overflow: auto; margin: 4px 0; }
    .drive-cells table { border-collapse: collapse; font-size: 12px; }
    .drive-cells th, .drive-cells td { border: 1px solid var(--border-color, rgba(128, 128, 128, .35)); padding: 3px 8px; text-align: left; vertical-align: top; white-space: pre-wrap; overflow-wrap: anywhere; }
    .drive-cells .was-formula { font-family: ui-monospace, monospace; color: #d97706; }
    .drive-cut { color: #d97706; font-size: 11px; }
    .drive-more { background: none; border: 0; padding: 2px 0; color: #d97706; font-size: 12px; text-decoration: underline; cursor: pointer; }
    .drive-swap { white-space: pre-wrap; overflow-wrap: anywhere; }
    .drive-where { margin: 2px 0; padding-left: 18px; font-size: 12px; max-height: 200px; overflow: auto; }
    .commit-list li { grid-template-columns: max-content minmax(0, 1fr) max-content; }
    .commit-hash { font-family: ui-monospace, monospace; font-size: 11.5px; color: var(--text-muted); }
    .post-act app-icon svg { width: 14px; height: 14px; vertical-align: -2px; margin-right: 2px; }
  `],
})
export class HeldActionComponent implements OnInit {
  @Input({ required: true }) action!: HeldAction;
  @Output() decided = new EventEmitter<HeldAction>();

  api = inject(ApiService);
  private translate = inject(TranslateService);
  busy = signal(false);
  /** For gmail_tidy: the messages the stored call names, as the server read them; null until they arrive. */
  tidyItems = signal<NonNullable<HeldPreview['items']> | null>(null);
  tidyFailed = signal(false);
  /** For drive_change / drive_create: the files by name, the folder and who else sees them, as the server read them; null until it arrives. */
  drivePreview = signal<NonNullable<HeldPreview['drive']> | null>(null);
  driveFailed = signal(false);
  error = signal('');
  /** For a push: the commits it would send, as the server read them from the repository; null until they arrive. */
  pushPreview = signal<GitPushPreview | null>(null);
  pushProblem = signal('');
  /** For x_post: the connected account the handle names, once Tools → X answered. */
  xAccount = signal<XAccount | null>(null);
  xChecked = signal(false);

  /** For a change or a removal of a calendar entry: the entry as it stands now, or why the id names none. */
  calendarEntry = signal<NonNullable<HeldPreview['entry']> | null>(null);
  calendarProblem = signal('');
  calendarFailed = signal(false);

  /**
   * The card is asking the server what the call would touch (the files, the commits, the
   * messages, the entry). Approve waits for it: what is not on the card yet cannot have been
   * read. When the reading fails the card says so, offers to try again, and Approve comes back,
   * so a service that does not answer never leaves a card that can only be rejected.
   */
  reading = signal(false);

  /** For create_addon: the add-on the call would install, read by the server from the call's arguments; null until it arrives. */
  addonPreview = signal<HeldPreview | null>(null);
  addonFailed = signal(false);

  /** For services_install: the recipe the call would install, as the catalog has it; null until it arrives. */
  servicePreview = signal<HeldPreview | null>(null);
  serviceFailed = signal(false);

  ngOnInit(): void {
    this.readPreview();
    const handle = this.post?.account ?? this.xAct?.account;
    if (!handle) return;
    this.api.getXIntegration().subscribe({
      next: x => {
        const a = x.accounts.find(acc => acc.username.toLowerCase() === handle.toLowerCase());
        this.xAccount.set(a && a.agents.includes(this.action.agentId) && x.enabled ? a : null);
        this.xChecked.set(true);
      },
      error: () => this.xChecked.set(true),
    });
  }

  /** How long the card waits for the reading before it says it could not be done. */
  private static readonly PREVIEW_WAIT_MS = 30_000;

  /** Ask the server what the call would touch. Only worth reading while it can still be decided. */
  private readPreview(): void {
    if (this.action.status !== 'pending') return;
    const read = (next: (p: HeldPreview) => void, failed: () => void) => {
      this.reading.set(true);
      this.api.getHeldPreview(this.action.id).pipe(timeout(HeldActionComponent.PREVIEW_WAIT_MS)).subscribe({
        next: p => { this.reading.set(false); next(p); },
        error: () => { this.reading.set(false); failed(); },
      });
    };
    if (this.calendar && this.calendar.verb !== 'add') {
      read(p => { if (p.kind !== 'calendar') this.calendarFailed.set(true); else if (p.problem) this.calendarProblem.set(p.problem); else if (p.entry) this.calendarEntry.set(p.entry); else this.calendarFailed.set(true); },
        () => this.calendarFailed.set(true));
    } else if (this.serviceCall) {
      read(p => { if (p.kind === 'service') this.servicePreview.set(p); else this.serviceFailed.set(true); }, () => this.serviceFailed.set(true));
    } else if (this.addonCall) {
      read(p => { if (p.kind === 'addon') this.addonPreview.set(p); else this.addonFailed.set(true); }, () => this.addonFailed.set(true));
    } else if (this.gmailTidy) {
      read(p => { if (p.kind === 'gmail_messages' && p.items?.length) this.tidyItems.set(p.items); else this.tidyFailed.set(true); }, () => this.tidyFailed.set(true));
    } else if (this.driveCall) {
      read(p => { if (p.kind === 'drive' && p.drive) this.drivePreview.set(p.drive); else this.driveFailed.set(true); }, () => this.driveFailed.set(true));
    } else if (this.gitPush) {
      read(p => { if (p.kind === 'git_push' && p.push) this.pushPreview.set(p.push); else this.pushProblem.set(p.problem || this.translate.instant('chat.held.git.failed')); },
        () => this.pushProblem.set(this.translate.instant('chat.held.git.failed')));
    }
  }

  /** The reading failed and the user asks for it again. */
  retryPreview(): void {
    if (this.reading()) return;
    this.tidyFailed.set(false); this.driveFailed.set(false); this.pushProblem.set(''); this.calendarFailed.set(false);
    this.readPreview();
  }

  /** X's length rule for this account: 280 weighted characters, or 25,000 on a Premium account. */
  get charLimit(): number { return this.xAccount()?.premium ? 25_000 : 280; }
  isVideo(name: string): boolean { return /\.mp4$/i.test(name); }

  /** A gmail_send call, read as the e-mail it is: the account, who gets it, the subject, the text, the files. */
  get gmailSend(): { account: string; to: string; cc: string; bcc: string; subject: string; text: string; attachments: string[]; replyTo: string; forward: string } | null {
    if (this.action.toolName !== 'gmail_send') return null;
    const a = (this.action.args ?? {}) as Record<string, unknown>;
    const s = (k: string) => (typeof a[k] === 'string' ? (a[k] as string) : '');
    const list = (k: string) => (Array.isArray(a[k]) ? (a[k] as unknown[]).map(String).join(', ') : s(k));
    return { account: s('account'), to: list('to'), cc: list('cc'), bcc: list('bcc'), subject: s('subject'), text: s('text'), attachments: Array.isArray(a['attachments']) ? (a['attachments'] as unknown[]).map(String) : [], replyTo: s('reply_to'), forward: s('forward') };
  }

  /** A git_sync push, as the call names it: the folder, the branch (empty: the one checked out) and the remote. */
  /** A project_run call: the command exactly as it will run on this computer, and where. */
  get projectRun(): { command: string; cwd: string; minutes: number | null } | null {
    if (this.action.toolName !== 'project_run') return null;
    const a = (this.action.args ?? {}) as Record<string, unknown>;
    const command = typeof a['command'] === 'string' ? a['command'] : '';
    if (!command.trim()) return null;
    return { command, cwd: typeof a['cwd'] === 'string' ? a['cwd'] : '', minutes: typeof a['minutes'] === 'number' ? a['minutes'] : null };
  }

  /** A project_server start: the program that would be left running on this computer, and where. */
  get projectServer(): { name: string; command: string; cwd: string } | null {
    if (this.action.toolName !== 'project_server') return null;
    const a = (this.action.args ?? {}) as Record<string, unknown>;
    const command = typeof a['command'] === 'string' ? a['command'] : '';
    if (!command.trim() || (a['action'] ?? 'start') !== 'start') return null;
    return { name: typeof a['name'] === 'string' && a['name'].trim() ? a['name'].trim() : 'server', command, cwd: typeof a['cwd'] === 'string' ? a['cwd'] : '' };
  }

  /** A services_install call (a catalog service) or a services_recipe_install one (a recipe the agent wrote), and why. */
  get serviceCall(): { id: string; reason: string } | null {
    if (this.action.toolName !== 'services_install' && this.action.toolName !== 'services_recipe_install') return null;
    const a = (this.action.args ?? {}) as Record<string, unknown>;
    let recipe: unknown = a['recipe'];
    if (typeof recipe === 'string') { try { recipe = JSON.parse(recipe); } catch { recipe = null; } }
    const id = typeof a['id'] === 'string' ? a['id'] : typeof (recipe as { id?: unknown } | null)?.id === 'string' ? String((recipe as { id: string }).id) : '?';
    return { id, reason: typeof a['reason'] === 'string' ? a['reason'] : '' };
  }
  /** Approving would install nothing: not in the catalog, already installed, or no engine. */
  /** What a changed recipe asks for beyond what the installed service has, one line each (the words of the Docker card's update). */
  changeAsks(m: ServiceUpdateMore): string[] {
    const t = (k: string, params?: object) => this.translate.instant(`herramientas.docker.update.more.${k}`, params);
    const out: string[] = [];
    if (m.web) out.push(t('web'));
    if (m.gpu) out.push(t('gpu'));
    if (m.runsAsRoot) out.push(t('root'));
    if (m.writableRoot) out.push(t('writableRoot'));
    if (m.caps?.length) out.push(t('caps', { list: m.caps.join(', ') }));
    if (m.volumes?.length) out.push(t('volumes', { list: m.volumes.join(', ') }));
    if (m.memoryMB) out.push(t('memory', { mb: m.memoryMB }));
    if (m.connection) out.push(t('connection'));
    return out;
  }

  lineCount(text: string | undefined): number { return (text ?? '').replace(/\n$/, '').split('\n').length; }
  serviceBlocked(): boolean {
    const p = this.servicePreview();
    // Nothing to read is nothing to approve: while the recipe's reading has not arrived, or it failed, Approve stays off.
    if (this.serviceCall && this.action.status === 'pending' && !p) return true;
    return !!this.serviceCall && !!p && (!!p.problem || !!p.already || (!!p.engine && !p.engine.available));
  }
  /** A create_addon call: the add-on an agent proposes. The card shows it whole from the server's reading of it. */
  get addonCall(): { name: string; files: number } | null {
    if (this.action.toolName !== 'create_addon') return null;
    const a = (this.action.args ?? {}) as Record<string, unknown>;
    return { name: typeof a['name'] === 'string' ? a['name'] : '?', files: Array.isArray(a['files']) ? a['files'].length : 0 };
  }
  addonTools(): { name: string; cls: string }[] {
    return Object.entries(this.addonPreview()?.manifest?.tools ?? {}).map(([name, cls]) => ({ name, cls }));
  }
  addonServices(): { name: string; url: string; keys: string[] }[] {
    return Object.entries(this.addonPreview()?.manifest?.services ?? {}).map(([name, s]) => ({ name, url: s.url, keys: s.secrets.map(k => k.label || k.name) }));
  }
  /** Its files, the code first and addon.json (which HydraOps wrote from the call) last. */
  addonFiles(): AddonFileRow[] {
    const files = this.addonPreview()?.files ?? [];
    const rank = (p: string) => (p === 'index.ts' || p === 'index.js' ? 0 : p === 'addon.json' ? 2 : 1);
    return [...files].sort((x, y) => rank(x.path) - rank(y.path) || x.path.localeCompare(y.path)).map(f => ({ ...f, lines: f.content.split('\n').length }));
  }
  /** Approving would install nothing: the proposal is not an add-on, or that folder or version is already someone's. */
  addonBlocked(): boolean {
    const p = this.addonPreview();
    // As with a service: an add-on is approved by reading it, so Approve waits for its reading.
    if (this.addonCall && this.action.status === 'pending' && !p) return true;
    return !!this.addonCall && !!p && (!!p.problem || p.state === 'taken' || p.state === 'not_newer' || !!p.taken?.length);
  }

  /** A project_instructions call: the text the agent proposes for the project's HydraOps.md, shown whole. */
  get projectInstructions(): string | null {
    const content = (this.action.args as Record<string, unknown> | null)?.['content'];
    return this.action.toolName === 'project_instructions' && typeof content === 'string' && content.trim() ? content : null;
  }

  get gitPush(): { repo: string; branch: string; remote: string } | null {
    const a = (this.action.args ?? {}) as Record<string, unknown>;
    if (this.action.toolName !== 'git_sync' || a['action'] !== 'push') return null;
    const s = (k: string) => (typeof a[k] === 'string' ? (a[k] as string).trim() : '');
    return { repo: s('repo'), branch: s('branch'), remote: s('remote') || 'origin' };
  }

  /** A gmail_tidy call: what it takes out of view (archive, read, the bin), in which account, and the ids it names. */
  get gmailTidy(): { account: string; action: string; ids: string[]; threads: boolean } | null {
    if (this.action.toolName !== 'gmail_tidy') return null;
    const a = (this.action.args ?? {}) as Record<string, unknown>;
    const action = typeof a['action'] === 'string' && ['archive', 'read', 'trash'].includes(a['action'] as string) ? (a['action'] as string) : 'archive';
    return { account: typeof a['account'] === 'string' ? (a['account'] as string) : '', action, ids: Array.isArray(a['ids']) ? (a['ids'] as unknown[]).map(String) : [], threads: a['threads'] === true };
  }
  /** A change of many cells shows the first 200 until the user asks for the rest. */
  readonly allCells = signal(false);
  /** A call that writes in Drive: to files (drive_change, drive_create) or inside one (drive_append, drive_edit). */
  get driveCall(): { account: string; action: string; ids: string[]; name: string; folder: string; file: string; text: string; tab: string; range: string; rows: string[][]; find: string; replace: string; hasFormulas: boolean } | null {
    const tool = this.action.toolName;
    if (!['drive_change', 'drive_create', 'drive_append', 'drive_edit'].includes(tool)) return null;
    const a = (this.action.args ?? {}) as Record<string, unknown>;
    const s = (k: string) => (typeof a[k] === 'string' ? (a[k] as string).trim() : '');
    const inside = tool === 'drive_append' || tool === 'drive_edit';
    const given = Array.isArray(a['rows']) ? a['rows'] : Array.isArray(a['values']) ? a['values'] : [];
    const rows = inside ? (given as unknown[]).map(r => (Array.isArray(r) ? r : []).map(c => (c === null ? '' : String(c)))) : [];
    const action = tool === 'drive_append' ? (a['shared'] === true ? 'append' : 'appendOwn') : tool === 'drive_edit' ? (typeof a['find'] === 'string' ? 'words' : 'cells') : tool === 'drive_create' ? (a['shared'] === true ? 'create' : 'createOwn') : ['rename', 'move', 'replace', 'trash'].includes(s('action')) ? s('action') : 'change';
    return {
      account: s('account'), action, ids: inside ? [s('id')] : Array.isArray(a['ids']) ? (a['ids'] as unknown[]).map(String) : [], name: s('name'), folder: s('folder'), file: s('file'), text: s('text'),
      tab: s('tab'), range: s('range'), rows, find: inside && typeof a['find'] === 'string' ? a['find'] : '', replace: typeof a['replace'] === 'string' ? a['replace'] : '', hasFormulas: a['formulas'] === true && rows.some(r => r.some(c => c.startsWith('='))),
    };
  }
  /** Who sees a file, short: a link and whole domains always (the server puts them first, in English), then up to three, and how many more. */
  people(others: string[]): string {
    const said = (o: string) => o === 'anyone with the link' ? this.translate.instant('chat.held.drive.anyone') : o.startsWith('everyone at ') ? this.translate.instant('chat.held.drive.domain', { domain: o.slice(12) }) : o;
    const wide = others.filter(o => o === 'anyone with the link' || o.startsWith('everyone at ')).length;
    const shown = Math.max(3, wide);
    return others.slice(0, shown).map(said).join(', ') + (others.length > shown ? ` +${others.length - shown}` : '');
  }
  /** The day a message arrived, short, in the user's language. */
  dayOf(at: number | null): string {
    if (!at) return '';
    try { return new Date(at).toLocaleDateString(this.translate.currentLang() || undefined, { day: 'numeric', month: 'short' }); } catch { return ''; }
  }

  /** An x_engage / x_users action, read as what it does to whom, as which account, and X's price for it. */
  get xAct(): { account: string; action: string; target: string; usd: string; text: string } | null {
    if (!['x_engage', 'x_users', 'x_dm', 'x_lists'].includes(this.action.toolName)) return null;
    const a = (this.action.args ?? {}) as Record<string, unknown>;
    const s = (k: string) => (typeof a[k] === 'string' ? (a[k] as string) : '');
    const action = s('action');
    const prices: Record<string, number> = { like: 0.015, repost: 0.015, follow: 0.015, block: 0.015, mute: 0.015, unlike: 0.01, unrepost: 0.01, unfollow: 0.01, unblock: 0.01, bookmark: 0.005, unbookmark: 0.005, delete: 0.005, hide_reply: 0.005, unhide_reply: 0.005, unmute: 0.005, create: 0.01, update: 0.005, add_member: 0.005, remove_member: 0.005, pin: 0.005, unpin: 0.005 };
    // The same order the API uses to pick the target: the conversation, then the id, then the handle.
    const target = s('conversation') ? s('conversation') : s('id') ? s('id') : s('username') ? `@${s('username').replace(/^@/, '')}` : '';
    const text = this.action.toolName === 'x_dm' ? s('text') : '';
    const dm = this.action.toolName === 'x_dm';
    if (this.action.toolName === 'x_lists') {
      // Lists: the list's name or id as the target, and the user for member changes.
      const who = s('username') ? `@${s('username').replace(/^@/, '')}` : s('id');
      const listTarget = action === 'create' ? s('name') : s('list');
      return { account: s('account').replace(/^@/, ''), action: `list_${action}`, target: ['add_member', 'remove_member'].includes(action) ? `${who} · ${listTarget}` : listTarget, usd: (prices[action] ?? 0.005).toFixed(3), text: action === 'create' || action === 'update' ? [s('name') ? `${s('name')}` : '', s('description'), a['private'] === true ? '(private)' : ''].filter(Boolean).join(' · ') : '' };
    }
    return { account: s('account').replace(/^@/, ''), action: dm ? (s('conversation') ? 'dm_conversation' : 'dm_user') : (action || this.action.toolName), target, usd: (dm ? 0.015 : prices[action] ?? 0.015).toFixed(3), text };
  }

  /** The x_post arguments, read as a post: account, parts with their weighted length and images, what goes with the first part, cost. */
  get post(): { account: string; parts: { text: string; chars: number; media: string[] }[]; usd: string; hasLink: boolean; scheduled: string; replyTo: string; quote: string; poll: { options: string; hours: string } | null; replySettings: string } | null {
    // A post, or a calendar entry that carries one (calendar_add with `call`): the same card,
    // with the date it goes out.
    const held = (this.action.args ?? {}) as Record<string, unknown>;
    const carried = this.action.toolName === 'calendar_add' ? held['call'] as { tool?: unknown; args?: unknown } | undefined : undefined;
    const viaCalendar = !!carried && carried.tool === 'x_post' && !!carried.args && typeof carried.args === 'object';
    if (this.action.toolName !== 'x_post' && !viaCalendar) return null;
    const args = (viaCalendar ? carried!.args : held) as Record<string, unknown>;
    const raw = Array.isArray(args['parts']) ? args['parts'] as Record<string, unknown>[] : [];
    const link = /https?:\/\/|\b[a-z0-9-]+\.[a-z]{2,}\b/i;
    let usd = 0;
    let hasLink = false;
    const parts = raw.map(p => {
      const text = String(p?.['text'] ?? '');
      const withLink = link.test(text);
      hasLink ||= withLink;
      usd += withLink ? 0.2 : 0.015;
      return {
        text,
        // X's rule: 280 weighted characters, every URL counting as 23.
        chars: text.replace(/https?:\/\/\S+/gi, 'x'.repeat(23)).length,
        // A file of the chat, which the agent may name as storage/uploads/<name>: what is
        // published is the file of that name in the uploads folder, so that is what is shown.
        media: Array.isArray(p?.['media']) ? (p['media'] as unknown[]).map(m => String(m ?? '').replace(/\\/g, '/').trim().split('/').pop() ?? '').filter(Boolean) : [],
      };
    });
    // Scheduled, not published now (see the Calendar): the entry's date, or the publish_at of
    // a call held before posts were scheduled through the calendar.
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    const at = viaCalendar ? `${str(held['date'])} ${str(held['time'])}`.trim() : str(args['publish_at']);
    const zone = str(viaCalendar ? held['timezone'] : args['timezone']);
    const scheduled = at ? `${at}${zone ? ` (${zone})` : ''}` : '';
    const s = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : '');
    const pollArg = args['poll'] as { options?: unknown[]; duration_minutes?: number } | undefined;
    const poll = pollArg && Array.isArray(pollArg.options)
      ? { options: pollArg.options.map(String).join(' · '), hours: (Number(pollArg.duration_minutes || 0) / 60).toLocaleString(undefined, { maximumFractionDigits: 1 }) }
      : null;
    const replySettings = s('reply_settings') && s('reply_settings') !== 'everyone' ? s('reply_settings') : '';
    return { account: String(args['account'] ?? '').replace(/^@/, ''), parts, usd: usd.toFixed(3), hasLink, scheduled, replyTo: s('reply_to'), quote: s('quote'), poll, replySettings };
  }

  /** A calendar_add / calendar_update / calendar_remove call, read as the entry it describes. */
  /** For a change of an entry: its date and time once changed (what the call gives, over what the entry has); empty when neither changes. */
  calendarNewWhen(): string {
    const e = this.calendarEntry();
    const a = (this.action.args ?? {}) as Record<string, unknown>;
    if (!e) return '';
    const date = typeof a['date'] === 'string' ? (a['date'] as string) : e.date ?? '';
    const time = a['time'] === null ? '' : typeof a['time'] === 'string' ? (a['time'] as string) : e.time ?? '';
    const zone = typeof a['timezone'] === 'string' ? (a['timezone'] as string) : e.timezone ?? '';
    const now = `${e.date}${e.time ? ' ' + e.time : ''} (${e.timezone})`;
    const then = `${date}${time ? ' ' + time : ''} (${zone})`;
    return then === now ? '' : then;
  }

  get calendar(): { verb: 'add' | 'update' | 'remove'; id: string; title: string; newTitle: string; when: string; agent: string; repeat: string; prompt: string; notes: string; attachments: string[] } | null {
    const m = /^calendar_(add|update|remove)$/.exec(this.action.toolName);
    if (!m) return null;
    const a = (this.action.args ?? {}) as Record<string, unknown>;
    const s = (k: string) => (typeof a[k] === 'string' ? (a[k] as string) : '');
    const when = s('date') ? `${s('date')}${s('time') ? ` ${s('time')}` : ''}${s('timezone') ? ` (${s('timezone')})` : ''}` : '';
    const repeat = s('repeat') && s('repeat') !== 'none' ? `${s('repeat')}${s('repeat_until') ? ` → ${s('repeat_until')}` : ''}` : '';
    return {
      verb: m[1] as 'add' | 'update' | 'remove', id: s('id'), title: s('title') || s('id'), newTitle: s('title'), when, agent: s('agent') || (s('kind') === 'action' ? this.action.agentId : ''), repeat,
      prompt: s('prompt'), notes: s('notes'), attachments: Array.isArray(a['attachments']) ? (a['attachments'] as unknown[]).map(String) : [],
    };
  }

  /** browser_act: what the agent wants to do on the page, on which element, with which text. */
  get browserAct(): { action: string; target: string; text: string; enter: boolean } | null {
    if (this.action.toolName !== 'browser_act') return null;
    const a = (this.action.args ?? {}) as Record<string, unknown>;
    const s = (k: string) => (typeof a[k] === 'string' ? (a[k] as string) : '');
    const action = ['click', 'type', 'select', 'submit', 'scroll'].includes(s('action')) ? s('action') : 'click';
    return { action, target: s('target'), text: s('text'), enter: !!a['enter'] };
  }

  /** browser_open: the address the agent wants the panel to show, and where. */
  get browserOpen(): { url: string; newTab: boolean } | null {
    if (this.action.toolName !== 'browser_open') return null;
    const a = (this.action.args ?? {}) as Record<string, unknown>;
    return { url: typeof a['url'] === 'string' ? (a['url'] as string) : '', newTab: !!a['new_tab'] };
  }

  get origins(): string {
    const list = (this.action.origins ?? []).map(o => o.ref ?? o.tool).slice(0, 3);
    return list.join(', ') || '—';
  }

  get argLines(): { key: string; value: string }[] {
    const args = this.action.args;
    if (!args || typeof args !== 'object') return [];
    return Object.entries(args as Record<string, unknown>).slice(0, 8).map(([key, v]) => {
      const raw = typeof v === 'string' ? v : JSON.stringify(v);
      return { key, value: raw.length > 400 ? raw.slice(0, 400) + '…' : raw };
    });
  }

  get expiresIn(): string {
    const ms = new Date(this.action.expiresAt).getTime() - Date.now();
    if (ms <= 0) return '0 min';
    const h = Math.floor(ms / 3_600_000);
    return h >= 1 ? `${h} h` : `${Math.max(1, Math.round(ms / 60_000))} min`;
  }

  /** Whether one of the options of Google's question is a standing one. */
  get asksStanding(): boolean { return !!this.action.question?.options.some(o => o.value.endsWith('_ALWAYS')); }

  private richCache = new Map<string, { text: string; bold: boolean }[]>();
  /**
   * Google's message is Markdown and quotes the mail, so it is never turned into HTML: the bold
   * parts become text of their own, the marks of a list or a title go, and the rest is text.
   */
  rich(message: string): { text: string; bold: boolean }[] {
    const known = this.richCache.get(message);
    if (known) return known;
    const plain = (s: string) => s.replace(/\\([^\sA-Za-z0-9])/g, '$1');
    const lines = message.trim().replace(/^#{1,6}\s+/gm, '').replace(/^\s*[-*]\s+/gm, '• ');
    const parts = lines.split(/(\*\*[^\n]+?\*\*)/).filter(Boolean)
      .map(s => (/^\*\*[^\n]+\*\*$/.test(s) ? { text: plain(s.slice(2, -2)), bold: true } : { text: plain(s), bold: false }));
    this.richCache.set(message, parts);
    return parts;
  }

  decide(what: 'approve' | 'approveTask' | 'reject' | 'answer', choice = ''): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    const call = what === 'answer' ? this.api.answerHeldAction(this.action.id, choice) : what === 'reject' ? this.api.rejectHeldAction(this.action.id) : this.api.approveHeldAction(this.action.id, what === 'approveTask' ? 'task' : 'call');
    call.subscribe({
      next: r => { this.busy.set(false); this.action = r.action; this.decided.emit(r.action); },
      error: err => { this.busy.set(false); this.error.set(err?.error?.error || 'error'); this.decided.emit(this.action); },
    });
  }
}
