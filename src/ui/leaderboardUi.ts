import {
  fetchLeaderboard,
  fetchMe,
  fetchRunDetail,
  getCachedMe,
  getGoogleSignInUrl,
  loadSavedCallsign,
  loginAccount,
  logoutAccount,
  onAuthChanged,
  onLeaderboardUpdated,
  registerAccount,
  updateDisplayName,
  type LeaderboardEntry,
  type LeaderboardResponse,
  type MeResponse,
  type RunDetail,
} from '../services/leaderboardApi';
import { mountTurnstileWidget, type TurnstileHandle } from '../services/turnstile';

const GOOGLE_ICON_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
  <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z"/>
  <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24z"/>
  <path fill="#FBBC05" d="M5.28 14.29A7.21 7.21 0 0 1 4.9 12c0-.79.14-1.56.38-2.29V6.61H1.28A12 12 0 0 0 0 12c0 1.94.46 3.77 1.28 5.39l4-3.1z"/>
  <path fill="#EA4335" d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.28 6.61l4 3.1c.95-2.84 3.6-4.95 6.72-4.95z"/>
</svg>`;

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  google_not_configured: 'Google sign-in is not configured yet on this server.',
  google_cancelled: 'Google sign-in was cancelled.',
  invalid_state: 'Sign-in session expired. Please try Continue with Google again.',
  expired_state: 'Sign-in link expired. Please try Continue with Google again.',
  token_exchange_failed: 'Could not complete Google sign-in. Please try again.',
  profile_fetch_failed: 'Could not read your Google profile. Please try again.',
  unverified_email: 'Your Google account must have a verified email address.',
};

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function formatCompactNumber(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

function formatRelativeDate(epochMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 14) return `${diffDay}d ago`;
  return new Date(epochMs).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function createEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

export class LeaderboardUiController {
  private readonly boardRoot: HTMLElement | null;
  private readonly navAccountBtns: HTMLButtonElement[];
  private readonly modalRoot: HTMLDivElement;

  private sort: 'wave' | 'score' | 'kills' = 'wave';
  private scope: 'best' | 'all' = 'best';
  private lastBoard: LeaderboardResponse | null = null;
  private boardError: string | null = null;
  private isLoadingBoard = false;
  private activeModal: 'none' | 'account' | 'run' = 'none';
  private authTab: 'register' | 'login' = 'register';
  private activeRunDetail: RunDetail | null = null;
  private runDetailError: string | null = null;
  private isLoadingRunDetail = false;
  private authNotice: { kind: 'ok' | 'error'; text: string } | null = null;
  private turnstileHandle: TurnstileHandle | null = null;
  private turnstileToken = '';

  constructor(boardRoot: HTMLElement | null, navAccountBtns: HTMLButtonElement[]) {
    this.boardRoot = boardRoot;
    this.navAccountBtns = navAccountBtns;

    this.modalRoot = document.createElement('div');
    this.modalRoot.id = 'hs-modal-root';
    document.body.appendChild(this.modalRoot);

    for (const btn of this.navAccountBtns) {
      btn.addEventListener('click', () => this.openAccountModal());
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.activeModal !== 'none') {
        e.stopImmediatePropagation();
        this.closeModal();
      }
    });

    onAuthChanged((me) => {
      this.updateNavButtons(me);
      if (this.activeModal === 'account') {
        this.renderModal();
      }
      if (this.boardRoot) {
        this.renderBoard();
      }
    });

    onLeaderboardUpdated(() => {
      void this.refreshLeaderboard();
    });

    void fetchMe().catch(() => {
      this.updateNavButtons(null);
    });
    this.handleAuthRedirectParams();
    if (this.boardRoot) {
      this.renderBoard();
      void this.refreshLeaderboard();
    }
  }

  private handleAuthRedirectParams(): void {
    try {
      const url = new URL(window.location.href);
      const authOk = url.searchParams.get('auth');
      const authErr = url.searchParams.get('auth_error');
      if (!authOk && !authErr) return;

      url.searchParams.delete('auth');
      url.searchParams.delete('auth_error');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);

      if (authOk === 'google') {
        this.authNotice = {
          kind: 'ok',
          text: 'Signed in with Google! Your guest runs are linked, and you can edit your Display Name below anytime.',
        };
        this.openAccountModal();
      } else if (authErr) {
        this.authNotice = {
          kind: 'error',
          text: AUTH_ERROR_MESSAGES[authErr] || 'Google sign-in failed. Please try again.',
        };
        this.openAccountModal();
      }
    } catch {
      return;
    }
  }

  public openAccountModal(defaultTab: 'register' | 'login' = 'register'): void {
    this.authTab = defaultTab;
    this.activeModal = 'account';
    this.renderModal();
    void fetchMe().catch(() => undefined);
  }

  public openRunModal(runId: string): void {
    this.activeModal = 'run';
    this.activeRunDetail = null;
    this.runDetailError = null;
    this.isLoadingRunDetail = true;
    this.renderModal();
    void fetchRunDetail(runId)
      .then((detail) => {
        if (this.activeModal !== 'run') return;
        this.activeRunDetail = detail;
        this.isLoadingRunDetail = false;
        this.renderModal();
      })
      .catch((err: unknown) => {
        if (this.activeModal !== 'run') return;
        this.runDetailError = err instanceof Error ? err.message : 'Unable to load run details.';
        this.isLoadingRunDetail = false;
        this.renderModal();
      });
  }

  public closeModal(): void {
    this.teardownTurnstile();
    this.activeModal = 'none';
    this.modalRoot.innerHTML = '';
  }

  private teardownTurnstile(): void {
    if (this.turnstileHandle) {
      this.turnstileHandle.destroy();
      this.turnstileHandle = null;
    }
    this.turnstileToken = '';
  }

  public async refreshLeaderboard(): Promise<void> {
    if (!this.boardRoot) return;
    this.isLoadingBoard = true;
    this.boardError = null;
    this.renderBoard();
    try {
      const data = await fetchLeaderboard({
        sort: this.sort,
        scope: this.scope,
        limit: 25,
      });
      this.lastBoard = data;
      this.isLoadingBoard = false;
      this.renderBoard();
    } catch (err: unknown) {
      this.isLoadingBoard = false;
      this.boardError =
        err instanceof Error ? err.message : 'Leaderboard is temporarily unavailable.';
      this.renderBoard();
    }
  }

  private updateNavButtons(me: MeResponse | null): void {
    const label = me?.authenticated && me.account
      ? me.account.displayName
      : loadSavedCallsign() || me?.guest?.displayName || 'SIGN IN';
    const isAuthed = Boolean(me?.authenticated);
    for (const btn of this.navAccountBtns) {
      btn.textContent = label;
      btn.classList.toggle('is-authed', isAuthed);
      btn.title = isAuthed
        ? 'View career stats & account settings'
        : 'Set callsign or sign in to save career stats';
    }
  }

  private renderBoard(): void {
    if (!this.boardRoot) return;
    this.boardRoot.innerHTML = '';

    const totals = this.lastBoard?.totals || {
      totalRuns: 0,
      totalPlayers: 0,
      highestWave: 0,
      totalKills: 0,
    };

    const statsStrip = createEl('div', 'lb-summary-strip');
    const summaryItems: Array<{ label: string; value: string; accent?: string }> = [
      { label: 'Record Wave', value: totals.highestWave > 0 ? `Wave ${totals.highestWave}` : '—', accent: 'is-gold' },
      { label: 'Verified Runs', value: formatCompactNumber(totals.totalRuns) },
      { label: 'Bots Shredded', value: formatCompactNumber(totals.totalKills) },
      { label: 'Challengers', value: formatCompactNumber(totals.totalPlayers) },
    ];
    for (const item of summaryItems) {
      const card = createEl('div', 'lb-summary-card');
      card.append(
        createEl('span', 'lb-summary-label', item.label),
        createEl('strong', `lb-summary-value ${item.accent || ''}`.trim(), item.value)
      );
      statsStrip.appendChild(card);
    }
    this.boardRoot.appendChild(statsStrip);

    const toolbar = createEl('div', 'lb-toolbar');

    const sortGroup = createEl('div', 'lb-control-group');
    const sortOptions: Array<{ id: 'wave' | 'score' | 'kills'; label: string }> = [
      { id: 'wave', label: 'Highest Wave' },
      { id: 'score', label: 'Top Score' },
      { id: 'kills', label: 'Most Kills' },
    ];
    for (const opt of sortOptions) {
      const btn = createEl(
        'button',
        `lb-pill-btn${this.sort === opt.id ? ' is-active' : ''}`,
        opt.label
      );
      btn.type = 'button';
      btn.addEventListener('click', () => {
        if (this.sort === opt.id) return;
        this.sort = opt.id;
        void this.refreshLeaderboard();
      });
      sortGroup.appendChild(btn);
    }

    const scopeGroup = createEl('div', 'lb-control-group');
    const scopeOptions: Array<{ id: 'best' | 'all'; label: string }> = [
      { id: 'best', label: 'Best Per Player' },
      { id: 'all', label: 'All Runs' },
    ];
    for (const opt of scopeOptions) {
      const btn = createEl(
        'button',
        `lb-pill-btn${this.scope === opt.id ? ' is-active' : ''}`,
        opt.label
      );
      btn.type = 'button';
      btn.addEventListener('click', () => {
        if (this.scope === opt.id) return;
        this.scope = opt.id;
        void this.refreshLeaderboard();
      });
      scopeGroup.appendChild(btn);
    }

    const identityGroup = createEl('div', 'lb-identity-group');
    const me = getCachedMe();
    const whoText = me?.authenticated && me.account
      ? me.account.displayName
      : loadSavedCallsign() || me?.guest?.displayName || '';
    const hasChosenName =
      Boolean(me?.authenticated) ||
      (Boolean(whoText.trim()) && !/^Heavy#\d{4}$/i.test(whoText.trim()));
    const profileBtn = createEl(
      'button',
      `lb-profile-btn${hasChosenName ? ' is-set' : ''}${me?.authenticated ? ' is-authed' : ''}`,
      hasChosenName ? whoText : 'Set Display Name'
    );
    profileBtn.type = 'button';
    profileBtn.title = me?.authenticated
      ? 'View career stats & account settings'
      : hasChosenName
        ? 'View profile or sign in to save career stats'
        : 'Set your leaderboard display name or sign in';
    profileBtn.addEventListener('click', () => this.openAccountModal());

    const refreshBtn = createEl('button', 'lb-pill-btn', this.isLoadingBoard ? 'Loading...' : 'Refresh');
    refreshBtn.type = 'button';
    refreshBtn.disabled = this.isLoadingBoard;
    refreshBtn.addEventListener('click', () => void this.refreshLeaderboard());

    identityGroup.append(profileBtn, refreshBtn);
    toolbar.append(sortGroup, scopeGroup, identityGroup);
    this.boardRoot.appendChild(toolbar);

    if (this.boardError) {
      const errBox = createEl('div', 'lb-empty-state');
      errBox.append(
        createEl('h3', '', 'Could not load global standings'),
        createEl('p', '', this.boardError)
      );
      this.boardRoot.appendChild(errBox);
      return;
    }

    if (this.isLoadingBoard && !this.lastBoard) {
      const loadingBox = createEl('div', 'lb-empty-state');
      loadingBox.append(createEl('p', '', 'Loading verified arena standings...'));
      this.boardRoot.appendChild(loadingBox);
      return;
    }

    const entries = this.lastBoard?.entries || [];
    if (entries.length === 0) {
      const empty = createEl('div', 'lb-empty-state');
      empty.append(
        createEl('h3', '', 'No verified runs on the board yet'),
        createEl(
          'p',
          '',
          'Jump into the arena — your run auto-submits the moment the mission ends so you can claim #1.'
        )
      );
      this.boardRoot.appendChild(empty);
      return;
    }

    const podium = createEl('div', 'lb-podium-grid');
    const topThree = entries.slice(0, 3);
    for (const entry of topThree) {
      podium.appendChild(this.buildPodiumCard(entry));
    }
    this.boardRoot.appendChild(podium);

    const listWrap = createEl('div', 'lb-table-wrap');
    const headerRow = createEl('div', 'lb-row lb-row-head');
    headerRow.append(
      createEl('span', 'lb-col-rank', '#'),
      createEl('span', 'lb-col-player', 'Player'),
      createEl('span', 'lb-col-wave', 'Wave'),
      createEl('span', 'lb-col-kills', 'Kills'),
      createEl('span', 'lb-col-acc', 'Acc'),
      createEl('span', 'lb-col-dmg', 'Damage'),
      createEl('span', 'lb-col-score', 'Score'),
      createEl('span', 'lb-col-time', 'Time')
    );
    listWrap.appendChild(headerRow);

    for (const entry of entries) {
      listWrap.appendChild(this.buildTableRow(entry));
    }
    this.boardRoot.appendChild(listWrap);
  }

  private buildPodiumCard(entry: LeaderboardEntry): HTMLButtonElement {
    const rankClass =
      entry.rank === 1 ? 'is-first' : entry.rank === 2 ? 'is-second' : 'is-third';
    const card = createEl(
      'button',
      `lb-podium-card ${rankClass}${entry.isSelf ? ' is-self' : ''}`
    );
    card.type = 'button';
    card.addEventListener('click', () => this.openRunModal(entry.id));

    const head = createEl('div', 'lb-podium-head');
    head.appendChild(createEl('span', 'lb-podium-rank', `#${entry.rank}`));
    if (entry.isAccount) {
      head.appendChild(createEl('span', 'lb-badge-account', 'ACCOUNT'));
    } else if (entry.isSelf) {
      head.appendChild(createEl('span', 'lb-badge-self', 'YOU'));
    }

    const nameEl = createEl('div', 'lb-podium-name', entry.playerName);
    const waveLine = createEl('div', 'lb-podium-wave');
    waveLine.append(
      createEl('span', 'lb-podium-wave-label', 'WAVE'),
      createEl('strong', 'lb-podium-wave-num', String(entry.wave))
    );

    const metrics = createEl('div', 'lb-podium-metrics');
    const metricPairs: Array<[string, string]> = [
      ['Kills', formatCompactNumber(entry.kills)],
      ['Acc', `${entry.accuracyPct.toFixed(1)}%`],
      ['Damage', formatCompactNumber(entry.totalDamage)],
      ['Score', formatCompactNumber(entry.score)],
    ];
    for (const [label, val] of metricPairs) {
      const box = createEl('div', 'lb-podium-metric');
      box.append(createEl('span', '', label), createEl('strong', '', val));
      metrics.appendChild(box);
    }

    const foot = createEl(
      'div',
      'lb-podium-foot',
      `${formatDuration(entry.durationSec)} · ${formatRelativeDate(entry.createdAt)} · View stats`
    );

    card.append(head, nameEl, waveLine, metrics, foot);
    return card;
  }

  private buildTableRow(entry: LeaderboardEntry): HTMLButtonElement {
    const row = createEl(
      'button',
      `lb-row lb-row-data${entry.isSelf ? ' is-self' : ''}`
    );
    row.type = 'button';
    row.addEventListener('click', () => this.openRunModal(entry.id));

    const rankEl = createEl('span', 'lb-col-rank', `#${entry.rank}`);
    const playerEl = createEl('span', 'lb-col-player');
    const nameSpan = createEl('span', 'lb-player-name', entry.playerName);
    playerEl.appendChild(nameSpan);
    if (entry.isAccount) {
      playerEl.appendChild(createEl('span', 'lb-badge-account', 'ACCT'));
    }
    if (entry.isSelf) {
      playerEl.appendChild(createEl('span', 'lb-badge-self', 'YOU'));
    }

    const waveEl = createEl('span', 'lb-col-wave is-gold', `W${entry.wave}`);
    const killsEl = createEl('span', 'lb-col-kills', formatCompactNumber(entry.kills));
    const accEl = createEl('span', 'lb-col-acc is-green', `${entry.accuracyPct.toFixed(1)}%`);
    const dmgEl = createEl('span', 'lb-col-dmg', formatCompactNumber(entry.totalDamage));
    const scoreEl = createEl('span', 'lb-col-score', formatCompactNumber(entry.score));
    const timeEl = createEl('span', 'lb-col-time', formatDuration(entry.durationSec));

    row.append(rankEl, playerEl, waveEl, killsEl, accEl, dmgEl, scoreEl, timeEl);
    return row;
  }

  private renderModal(): void {
    this.teardownTurnstile();
    this.modalRoot.innerHTML = '';
    if (this.activeModal === 'none') return;

    const backdrop = createEl('div', 'hs-modal-backdrop');
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.closeModal();
    });

    const dialog = createEl('div', 'hs-modal-card');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');

    if (this.activeModal === 'run') {
      this.buildRunDetailModal(dialog);
    } else {
      this.buildAccountModal(dialog);
    }

    backdrop.appendChild(dialog);
    this.modalRoot.appendChild(backdrop);
  }

  private buildRunDetailModal(dialog: HTMLDivElement): void {
    const header = createEl('div', 'hs-modal-header');
    const titleGroup = createEl('div', 'hs-modal-title-group');
    titleGroup.appendChild(createEl('span', 'overlay-kicker', 'VERIFIED ARENA RUN'));
    titleGroup.appendChild(
      createEl('h2', 'hs-modal-title', this.activeRunDetail ? this.activeRunDetail.playerName : 'Loading Run...')
    );
    const closeBtn = createEl('button', 'hs-modal-close', 'Close');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => this.closeModal());
    header.append(titleGroup, closeBtn);
    dialog.appendChild(header);

    if (this.isLoadingRunDetail) {
      dialog.appendChild(createEl('p', 'hs-modal-note', 'Loading run telemetry and wave breakdown...'));
      return;
    }

    if (this.runDetailError || !this.activeRunDetail) {
      dialog.appendChild(createEl('p', 'hs-modal-error', this.runDetailError || 'Run not found.'));
      return;
    }

    const r = this.activeRunDetail;
    const metaLine = createEl('div', 'hs-run-meta');
    if (r.isAccount) {
      metaLine.appendChild(createEl('span', 'lb-badge-account', 'VERIFIED ACCOUNT'));
    } else {
      metaLine.appendChild(createEl('span', 'lb-badge-guest', 'GUEST RUN'));
    }
    metaLine.appendChild(createEl('span', 'hs-run-date', new Date(r.createdAt).toLocaleString()));
    dialog.appendChild(metaLine);

    const grid = createEl('div', 'hs-stat-grid');
    const items: Array<{ label: string; value: string; cls?: string }> = [
      { label: 'Wave Reached', value: String(r.wave), cls: 'is-gold' },
      { label: 'Final Score', value: formatCompactNumber(r.score) },
      { label: 'Eliminations', value: formatCompactNumber(r.kills) },
      { label: 'Accuracy', value: `${r.accuracyPct.toFixed(1)}%`, cls: 'is-green' },
      { label: 'Total Damage', value: formatCompactNumber(r.totalDamage) },
      { label: 'Avg DPS', value: formatCompactNumber(r.avgDps) },
      { label: 'Best Streak', value: formatCompactNumber(r.bestStreak), cls: 'is-gold' },
      { label: 'Time Survived', value: formatDuration(r.durationSec) },
    ];
    for (const item of items) {
      const box = createEl('div', 'go-stat-box');
      box.append(
        createEl('span', 'go-stat-label', item.label),
        createEl('span', `go-stat-val ${item.cls || ''}`.trim(), item.value)
      );
      grid.appendChild(box);
    }
    dialog.appendChild(grid);

    const shotsLine = createEl(
      'p',
      'hs-modal-note',
      `Bullets landed: ${formatCompactNumber(r.shotsHit)} / ${formatCompactNumber(r.shotsFired)} · Anti-cheat verified.`
    );
    dialog.appendChild(shotsLine);

    if (r.checkpoints.length > 0) {
      dialog.appendChild(createEl('h3', 'hs-subhead', 'Wave Clear Timeline'));
      const cpList = createEl('div', 'hs-cp-list');
      for (const cp of r.checkpoints) {
        const cpAcc = cp.shotsFired > 0 ? ((cp.shotsHit / cp.shotsFired) * 100).toFixed(1) : '0.0';
        const row = createEl('div', 'hs-cp-row');
        row.append(
          createEl('strong', 'is-gold', `Wave ${cp.wave} Cleared`),
          createEl('span', '', formatDuration(cp.elapsedSec)),
          createEl('span', '', `${cp.kills} kills`),
          createEl('span', '', `${formatCompactNumber(cp.damage)} dmg`),
          createEl('span', 'is-green', `${cpAcc}% acc`)
        );
        cpList.appendChild(row);
      }
      dialog.appendChild(cpList);
    }
  }

  private buildAccountModal(dialog: HTMLDivElement): void {
    const me = getCachedMe();
    const header = createEl('div', 'hs-modal-header');
    const titleGroup = createEl('div', 'hs-modal-title-group');
    titleGroup.appendChild(
      createEl('span', 'overlay-kicker', me?.authenticated ? 'HEAVYSIM ACCOUNT' : 'PLAYER IDENTITY')
    );
    titleGroup.appendChild(
      createEl(
        'h2',
        'hs-modal-title',
        me?.authenticated && me.account ? me.account.displayName : 'Display Name & Optional Account'
      )
    );
    const closeBtn = createEl('button', 'hs-modal-close', 'Close');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => this.closeModal());
    header.append(titleGroup, closeBtn);
    dialog.appendChild(header);

    if (me?.authenticated && me.account) {
      this.buildSignedInAccountBody(dialog, me);
    } else {
      this.buildGuestAccountBody(dialog, me);
    }
  }

  private buildSignedInAccountBody(dialog: HTMLDivElement, me: MeResponse): void {
    const acct = me.account!;
    if (this.authNotice) {
      dialog.appendChild(
        createEl(
          'div',
          `hs-auth-notice ${this.authNotice.kind === 'ok' ? 'is-ok' : 'is-error'}`,
          this.authNotice.text
        )
      );
    }
    const subText = acct.hasGoogle
      ? 'Signed in with Google. Your email is never shown or stored publicly — only your Display Name below appears on the leaderboard.'
      : 'Signed in with your HeavySim account. Only your Display Name below appears publicly on the leaderboard.';
    const sub = createEl('p', 'hs-modal-note', subText);
    dialog.appendChild(sub);

    if (me.googleEnabled && !acct.hasGoogle) {
      const linkBtn = createEl('a', 'hs-google-btn') as HTMLAnchorElement;
      linkBtn.href = getGoogleSignInUrl(this.currentReturnPath());
      linkBtn.innerHTML = `${GOOGLE_ICON_SVG}<span>Connect Google Account (Gmail)</span>`;
      dialog.appendChild(linkBtn);
    }

    const nameForm = createEl('form', 'hs-inline-form');
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'hs-text-input';
    nameInput.maxLength = 20;
    nameInput.minLength = 2;
    nameInput.value = acct.displayName;
    nameInput.placeholder = 'Leaderboard Display Name';
    const saveBtn = createEl('button', 'tf2-btn tf2-btn-secondary hs-btn-sm', 'Save Name');
    saveBtn.type = 'submit';
    const statusMsg = createEl('div', 'hs-form-status');
    nameForm.append(nameInput, saveBtn);
    nameForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = nameInput.value.trim();
      if (val.length < 2) {
        statusMsg.textContent = 'Name must be at least 2 characters.';
        statusMsg.className = 'hs-form-status is-error';
        return;
      }
      saveBtn.disabled = true;
      statusMsg.textContent = 'Updating name...';
      statusMsg.className = 'hs-form-status';
      void updateDisplayName(val)
        .then((res) => {
          statusMsg.textContent = `Updated display name to ${res.displayName} (${res.updatedRuns} runs synced).`;
          statusMsg.className = 'hs-form-status is-ok';
        })
        .catch((err: unknown) => {
          statusMsg.textContent = err instanceof Error ? err.message : 'Update failed.';
          statusMsg.className = 'hs-form-status is-error';
        })
        .finally(() => {
          saveBtn.disabled = false;
        });
    });
    dialog.append(nameForm, statusMsg);

    const c = me.career;
    const grid = createEl('div', 'hs-stat-grid');
    const careerItems: Array<{ label: string; value: string; cls?: string }> = [
      { label: 'Best Wave', value: c.bestWave > 0 ? String(c.bestWave) : '—', cls: 'is-gold' },
      { label: 'Best Score', value: formatCompactNumber(c.bestScore) },
      { label: 'Total Runs', value: formatCompactNumber(c.gamesPlayed) },
      { label: 'Avg Accuracy', value: `${c.avgAccuracyPct.toFixed(1)}%`, cls: 'is-green' },
      { label: 'Total Kills', value: formatCompactNumber(c.totalKills) },
      { label: 'Total Damage', value: formatCompactNumber(c.totalDamage) },
    ];
    for (const item of careerItems) {
      const box = createEl('div', 'go-stat-box');
      box.append(
        createEl('span', 'go-stat-label', item.label),
        createEl('span', `go-stat-val ${item.cls || ''}`.trim(), item.value)
      );
      grid.appendChild(box);
    }
    dialog.appendChild(grid);

    if (me.recentRuns.length > 0) {
      dialog.appendChild(createEl('h3', 'hs-subhead', 'Recent Verified Runs'));
      const list = createEl('div', 'hs-cp-list');
      for (const run of me.recentRuns) {
        const row = createEl('button', 'hs-cp-row hs-cp-btn');
        row.type = 'button';
        row.addEventListener('click', () => this.openRunModal(run.id));
        row.append(
          createEl('strong', 'is-gold', `Wave ${run.wave}`),
          createEl('span', '', `${run.kills} kills`),
          createEl('span', 'is-green', `${run.accuracyPct.toFixed(1)}%`),
          createEl('span', '', `${formatCompactNumber(run.score)} pts`),
          createEl('span', '', formatRelativeDate(run.createdAt))
        );
        list.appendChild(row);
      }
      dialog.appendChild(list);
    }

    const actions = createEl('div', 'hs-modal-footer');
    const signOutBtn = createEl('button', 'tf2-btn tf2-btn-secondary hs-btn-sm', 'Sign Out');
    signOutBtn.type = 'button';
    signOutBtn.addEventListener('click', () => {
      signOutBtn.disabled = true;
      void logoutAccount().finally(() => {
        this.renderModal();
      });
    });
    actions.appendChild(signOutBtn);
    dialog.appendChild(actions);
  }

  private currentReturnPath(): string {
    const hash = window.location.hash || '#leaderboard';
    return `${window.location.pathname || '/'}${hash}`;
  }

  private buildGuestAccountBody(dialog: HTMLDivElement, me: MeResponse | null): void {
    if (this.authNotice) {
      dialog.appendChild(
        createEl(
          'div',
          `hs-auth-notice ${this.authNotice.kind === 'ok' ? 'is-ok' : 'is-error'}`,
          this.authNotice.text
        )
      );
    }
    const intro = createEl(
      'p',
      'hs-modal-note',
      'Runs already auto-submit, and guests show a #xxxx tag next to their name. Sign in with Google (Gmail) or create a free account to remove the #tag, get a clean Display Name, and track career stats across devices.'
    );
    dialog.appendChild(intro);

    const guestSection = createEl('div', 'hs-panel-block');
    guestSection.appendChild(createEl('h3', 'hs-subhead', 'Guest Display Name (Includes #xxxx Tag)'));
    const guestForm = createEl('form', 'hs-inline-form');
    const guestInput = document.createElement('input');
    guestInput.type = 'text';
    guestInput.className = 'hs-text-input';
    guestInput.maxLength = 20;
    guestInput.minLength = 2;
    guestInput.value = loadSavedCallsign() || me?.guest?.displayName || '';
    guestInput.placeholder = 'Enter display name (tag added automatically)';
    const guestSave = createEl('button', 'tf2-btn tf2-btn-secondary hs-btn-sm', 'Save Name');
    guestSave.type = 'submit';
    const guestStatus = createEl('div', 'hs-form-status');
    guestForm.append(guestInput, guestSave);
    guestForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const val = guestInput.value.trim();
      if (val.length < 2) {
        guestStatus.textContent = 'Enter at least 2 characters.';
        guestStatus.className = 'hs-form-status is-error';
        return;
      }
      guestSave.disabled = true;
      guestStatus.textContent = 'Saving callsign...';
      guestStatus.className = 'hs-form-status';
      void updateDisplayName(val)
        .then((res) => {
          guestInput.value = res.displayName;
          guestStatus.textContent = `Saved as ${res.displayName}${res.updatedRuns > 0 ? ` · updated ${res.updatedRuns} past run(s)` : ''}. Sign in to remove the #tag.`;
          guestStatus.className = 'hs-form-status is-ok';
        })
        .catch((err: unknown) => {
          guestStatus.textContent = err instanceof Error ? err.message : 'Could not save callsign.';
          guestStatus.className = 'hs-form-status is-error';
        })
        .finally(() => {
          guestSave.disabled = false;
        });
    });
    guestSection.append(guestForm, guestStatus);
    dialog.appendChild(guestSection);

    const authSection = createEl('div', 'hs-panel-block');
    if (me?.googleEnabled) {
      const googleBtn = createEl('a', 'hs-google-btn') as HTMLAnchorElement;
      googleBtn.href = getGoogleSignInUrl(this.currentReturnPath());
      googleBtn.innerHTML = `${GOOGLE_ICON_SVG}<span>Continue with Google (Gmail)</span>`;
      authSection.appendChild(googleBtn);
      authSection.appendChild(createEl('div', 'hs-auth-divider', 'or use username & password'));
    }
    const tabs = createEl('div', 'hs-auth-tabs');
    const regTabBtn = createEl(
      'button',
      `lb-pill-btn${this.authTab === 'register' ? ' is-active' : ''}`,
      'Create Account'
    );
    regTabBtn.type = 'button';
    regTabBtn.addEventListener('click', () => {
      this.authTab = 'register';
      this.renderModal();
    });
    const loginTabBtn = createEl(
      'button',
      `lb-pill-btn${this.authTab === 'login' ? ' is-active' : ''}`,
      'Sign In'
    );
    loginTabBtn.type = 'button';
    loginTabBtn.addEventListener('click', () => {
      this.authTab = 'login';
      this.renderModal();
    });
    tabs.append(regTabBtn, loginTabBtn);
    authSection.appendChild(tabs);

    const authForm = createEl('form', 'hs-auth-form');

    const userField = createEl('label', 'hs-field');
    userField.appendChild(createEl('span', 'hs-field-label', 'Username'));
    const userInput = document.createElement('input');
    userInput.type = 'text';
    userInput.className = 'hs-text-input';
    userInput.autocomplete = 'username';
    userInput.required = true;
    userInput.placeholder = '3–20 chars (a-z, 0-9, _ . -)';
    userField.appendChild(userInput);

    const displayField = createEl('label', 'hs-field');
    displayField.appendChild(createEl('span', 'hs-field-label', 'Display Name on Leaderboard (optional)'));
    const displayInput = document.createElement('input');
    displayInput.type = 'text';
    displayInput.className = 'hs-text-input';
    displayInput.maxLength = 20;
    const savedBase = loadSavedCallsign().replace(/\s*#\d{4}$/, '').trim();
    displayInput.value = savedBase && savedBase.toLowerCase() !== 'heavy' ? savedBase : '';
    displayInput.placeholder = 'Clean Display Name (no #tag)';
    displayField.appendChild(displayInput);

    const passField = createEl('label', 'hs-field');
    passField.appendChild(createEl('span', 'hs-field-label', 'Password'));
    const passInput = document.createElement('input');
    passInput.type = 'password';
    passInput.className = 'hs-text-input';
    passInput.autocomplete = this.authTab === 'register' ? 'new-password' : 'current-password';
    passInput.required = true;
    passInput.minLength = 6;
    passInput.placeholder = 'Minimum 6 characters';
    passField.appendChild(passInput);

    const submitBtn = createEl(
      'button',
      'tf2-btn tf2-btn-primary hs-btn-sm',
      this.authTab === 'register' ? 'Create Account & Claim Runs' : 'Sign In & Claim Runs'
    );
    submitBtn.type = 'submit';
    const authStatus = createEl('div', 'hs-form-status');

    authForm.appendChild(userField);
    if (this.authTab === 'register') {
      authForm.appendChild(displayField);
    }
    authForm.appendChild(passField);

    const turnstileSiteKey = me?.turnstileSiteKey || null;
    if (turnstileSiteKey) {
      const turnstileSlot = createEl('div', 'hs-turnstile-slot');
      authForm.appendChild(turnstileSlot);
      void mountTurnstileWidget(turnstileSlot, turnstileSiteKey, {
        onToken: (token) => {
          this.turnstileToken = token;
        },
        onClear: () => {
          this.turnstileToken = '';
        },
      }).then((handle) => {
        if (!turnstileSlot.isConnected) {
          handle?.destroy();
          return;
        }
        this.turnstileHandle = handle;
      });
    }

    authForm.append(submitBtn, authStatus);

    authForm.addEventListener('submit', (e) => {
      e.preventDefault();
      if (turnstileSiteKey && !this.turnstileToken) {
        authStatus.textContent = 'Complete the security check above before submitting.';
        authStatus.className = 'hs-form-status is-error';
        return;
      }
      submitBtn.disabled = true;
      authStatus.textContent = this.authTab === 'register' ? 'Creating account...' : 'Signing in...';
      authStatus.className = 'hs-form-status';

      const op =
        this.authTab === 'register'
          ? registerAccount({
              username: userInput.value.trim(),
              password: passInput.value,
              displayName: displayInput.value.trim() || undefined,
              turnstileToken: this.turnstileToken || undefined,
            })
          : loginAccount({
              username: userInput.value.trim(),
              password: passInput.value,
              claimGuestRuns: true,
              turnstileToken: this.turnstileToken || undefined,
            });

      void op
        .then(() => {
          this.renderModal();
        })
        .catch((err: unknown) => {
          this.turnstileHandle?.reset();
          authStatus.textContent = err instanceof Error ? err.message : 'Authentication failed.';
          authStatus.className = 'hs-form-status is-error';
          submitBtn.disabled = false;
        });
    });

    authSection.appendChild(authForm);
    dialog.appendChild(authSection);
  }
}
