interface AudioCreditEntry {
  title: string;
  author: string;
  files: string;
  sourceUrl: string;
  sourceLabel: string;
  licenseName: string;
  licenseUrl: string;
  changes: string;
}

const CC_BY_3_URL = 'https://creativecommons.org/licenses/by/3.0/';
const CC_BY_4_URL = 'https://creativecommons.org/licenses/by/4.0/';
const CC0_1_URL = 'https://creativecommons.org/publicdomain/zero/1.0/';

const MOTION_CREDITS: ReadonlyArray<AudioCreditEntry> = [
  {
    title: 'The 100STYLE Dataset (Real-Time Style Modelling of Human Locomotion, PACMCGIT 2022)',
    author: 'Ian Mason, Sebastian Starke, Taku Komura (BVH retarget by Daniel Holden / orangeduck)',
    files: 'run_fwd, run_back, run_left, run_right (Heavyset, Proud, Drunk, BentForward, Rushed, Neutral)',
    sourceUrl: 'https://www.ianxmason.com/100style/',
    sourceLabel: 'ianxmason.com/100style',
    licenseName: 'CC-BY 4.0',
    licenseUrl: CC_BY_4_URL,
    changes: 'Extracted in-place 2-step cycles and retargeted lower-body locomotion onto HeavySim rigs.',
  },
];

const CC_BY_CREDITS: ReadonlyArray<AudioCreditEntry> = [
  {
    title: 'Chaingun, pistol, rifle, shotgun shots',
    author: 'Michel Baradari (apollo-music.de)',
    files: 'minigun_fire.mp3, shotgun_fire.mp3',
    sourceUrl: 'https://opengameart.org/content/chaingun-pistol-rifle-shotgun-shots',
    sourceLabel: 'OpenGameArt (shots.mp3)',
    licenseName: 'CC-BY 3.0',
    licenseUrl: CC_BY_3_URL,
    changes: 'Trimmed chaingun and shotgun segments, normalized, looped, and pitch/gain-processed.',
  },
  {
    title: '4 projectile launches',
    author: 'Michel Baradari',
    files: 'rocket_fire.mp3, grenade_fire.mp3',
    sourceUrl: 'https://opengameart.org/content/4-projectile-launches',
    sourceLabel: 'OpenGameArt (la.mp3)',
    licenseName: 'CC-BY 3.0',
    licenseUrl: CC_BY_3_URL,
    changes: 'Trimmed projectile launch segments, normalized, and converted to MP3.',
  },
  {
    title: '2 High Quality Explosions',
    author: 'Michel Baradari',
    files: 'explosion.mp3',
    sourceUrl: 'https://opengameart.org/content/2-high-quality-explosions',
    sourceLabel: 'OpenGameArt (exp.mp3)',
    licenseName: 'CC-BY 3.0',
    licenseUrl: CC_BY_3_URL,
    changes: 'Extracted first explosion, normalized, faded, and converted to MP3.',
  },
  {
    title: 'Life Pickup (Yo Frankie!)',
    author: 'Blender Foundation (Yo Frankie! project)',
    files: 'medkit.mp3',
    sourceUrl: 'https://opengameart.org/content/life-pickup-yo-frankie',
    sourceLabel: 'OpenGameArt (life_pickup_0.mp3)',
    licenseName: 'CC-BY 3.0',
    licenseUrl: CC_BY_3_URL,
    changes: 'Trimmed, normalized, and converted to MP3.',
  },
];

const CC0_CREDITS: ReadonlyArray<AudioCreditEntry> = [
  {
    title: 'Generator (loop) & (defect) motor loop',
    author: 'YCbCr; qubodup',
    files: 'minigun_spin.mp3, minigun_spinup.mp3, minigun_spindown.mp3',
    sourceUrl: 'https://opengameart.org/content/generator-loop',
    sourceLabel: 'OpenGameArt (CC0)',
    licenseName: 'CC0 1.0',
    licenseUrl: CC0_1_URL,
    changes: 'Pitch-shifted, layered, and swept for rotary spin-up/spin-down cues.',
  },
  {
    title: 'Catching fire & Fire Staff Sound Effects',
    author: 'themightyglider; LEGIT Audio',
    files: 'flame_burst.mp3',
    sourceUrl: 'https://opengameart.org/content/catching-fire',
    sourceLabel: 'OpenGameArt (CC0)',
    licenseName: 'CC0 1.0',
    licenseUrl: CC0_1_URL,
    changes: 'Layered and trimmed to 1.3s.',
  },
  {
    title: 'Grunts of male death and pain',
    author: 'thebardofblasphemy',
    files: 'voice_pain_1.mp3, voice_pain_2.mp3',
    sourceUrl: 'https://opengameart.org/content/grunts-male-death-and-pain',
    sourceLabel: 'OpenGameArt (CC0)',
    licenseName: 'CC0 1.0',
    licenseUrl: CC0_1_URL,
    changes: 'Extracted short grunt segments and normalized.',
  },
  {
    title: 'Aargh! (male screams / Freesound #173944)',
    author: 'JohnsonBrandEditing (via congusbongus OGA pack)',
    files: 'voice_death_1.mp3, voice_death_2.mp3',
    sourceUrl: 'https://opengameart.org/content/aargh-male-screams',
    sourceLabel: 'OpenGameArt (CC0)',
    licenseName: 'CC0 1.0',
    licenseUrl: CC0_1_URL,
    changes: 'Extracted screams and normalized.',
  },
  {
    title: 'Pleasing Bell Sound Effect & Bell dings/chimes',
    author: 'Spring Spring; PWL',
    files: 'hitsound.mp3, killsound.mp3',
    sourceUrl: 'https://opengameart.org/content/pleasing-bell-sound-effect',
    sourceLabel: 'OpenGameArt (CC0)',
    licenseName: 'CC0 1.0',
    licenseUrl: CC0_1_URL,
    changes: 'Trimmed, normalized, and converted to MP3.',
  },
];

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

function createExternalLink(href: string, text: string, className?: string): HTMLAnchorElement {
  const a = createEl('a', className, text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

function renderCreditRow(entry: AudioCreditEntry): HTMLLIElement {
  const item = createEl('li', 'hs-credit-item');

  const top = createEl('div', 'hs-credit-top');
  const titleWrap = createEl('div', 'hs-credit-title-wrap');
  titleWrap.appendChild(createEl('strong', 'hs-credit-title', entry.title));
  titleWrap.appendChild(createEl('span', 'hs-credit-author', `by ${entry.author}`));
  top.appendChild(titleWrap);

  const badge = createExternalLink(entry.licenseUrl, entry.licenseName, 'hs-credit-badge');
  top.appendChild(badge);
  item.appendChild(top);

  const meta = createEl('div', 'hs-credit-meta');
  meta.appendChild(createEl('code', 'hs-credit-files', entry.files));
  meta.appendChild(createEl('span', 'hs-credit-sep', '·'));
  meta.appendChild(createExternalLink(entry.sourceUrl, entry.sourceLabel, 'hs-credit-link'));
  item.appendChild(meta);

  item.appendChild(createEl('p', 'hs-credit-changes', entry.changes));
  return item;
}

export class CreditsModalController {
  private readonly modalRoot: HTMLDivElement;
  private isOpenState = false;
  private lastFocused: HTMLElement | null = null;

  constructor(triggerButtons: HTMLButtonElement[] = []) {
    this.modalRoot = document.createElement('div');
    this.modalRoot.id = 'hs-credits-modal-root';
    document.body.appendChild(this.modalRoot);

    for (const btn of triggerButtons) {
      btn.addEventListener('click', () => this.open());
    }

    window.addEventListener('keydown', this.handleKeyDown, true);
  }

  public isOpen(): boolean {
    return this.isOpenState;
  }

  public open(): void {
    if (this.isOpenState) return;
    this.lastFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.isOpenState = true;
    this.render();
  }

  public close(): void {
    if (!this.isOpenState) return;
    this.isOpenState = false;
    this.modalRoot.innerHTML = '';
    if (this.lastFocused && document.contains(this.lastFocused)) {
      this.lastFocused.focus();
    }
    this.lastFocused = null;
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (!this.isOpenState || e.code !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.close();
  };

  private render(): void {
    this.modalRoot.innerHTML = '';

    const backdrop = createEl('div', 'hs-modal-backdrop hs-credits-backdrop');
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.close();
    });

    const dialog = createEl('div', 'hs-modal-card hs-credits-card');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'hs-credits-title');

    const header = createEl('div', 'hs-modal-header');
    const titleGroup = createEl('div', 'hs-modal-title-group');
    titleGroup.appendChild(createEl('span', 'lp-kicker', 'THIRD-PARTY ATTRIBUTIONS & NOTICE'));
    const title = createEl('h2', 'hs-modal-title', 'CREDITS & LICENSES');
    title.id = 'hs-credits-title';
    titleGroup.appendChild(title);

    const closeBtn = createEl('button', 'hs-modal-close', 'Close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close credits modal');
    closeBtn.addEventListener('click', () => this.close());
    header.append(titleGroup, closeBtn);
    dialog.appendChild(header);

    const notice = createEl('div', 'hs-credits-notice');
    notice.appendChild(
      createEl(
        'p',
        undefined,
        'HeavySim is an independent 3D browser tracking arena built with original code, custom 3D models, and freely licensed sound effects. Not affiliated with or endorsed by Valve Corporation.'
      )
    );
    dialog.appendChild(notice);

    const ccBySection = createEl('section', 'hs-credits-section');
    const ccByHeading = createEl('div', 'hs-credits-section-head');
    ccByHeading.appendChild(createEl('h3', 'hs-subhead', 'Audio — Attribution Required (CC-BY 3.0)'));
    ccByHeading.appendChild(
      createExternalLink(CC_BY_3_URL, 'creativecommons.org/licenses/by/3.0', 'hs-credit-link')
    );
    ccBySection.appendChild(ccByHeading);

    const ccByList = createEl('ul', 'hs-credit-list');
    for (const entry of CC_BY_CREDITS) {
      ccByList.appendChild(renderCreditRow(entry));
    }
    ccBySection.appendChild(ccByList);
    dialog.appendChild(ccBySection);

    const cc0Section = createEl('section', 'hs-credits-section');
    const cc0Heading = createEl('div', 'hs-credits-section-head');
    cc0Heading.appendChild(createEl('h3', 'hs-subhead', 'Audio — Public Domain (CC0 1.0)'));
    cc0Heading.appendChild(
      createExternalLink(CC0_1_URL, 'creativecommons.org/publicdomain/zero/1.0', 'hs-credit-link')
    );
    cc0Section.appendChild(cc0Heading);

    const cc0List = createEl('ul', 'hs-credit-list');
    for (const entry of CC0_CREDITS) {
      cc0List.appendChild(renderCreditRow(entry));
    }
    cc0Section.appendChild(cc0List);
    dialog.appendChild(cc0Section);

    const motionSection = createEl('section', 'hs-credits-section');
    const motionHeading = createEl('div', 'hs-credits-section-head');
    motionHeading.appendChild(createEl('h3', 'hs-subhead', 'Locomotion Motion Capture (CC-BY 4.0)'));
    motionHeading.appendChild(
      createExternalLink(CC_BY_4_URL, 'creativecommons.org/licenses/by/4.0', 'hs-credit-link')
    );
    motionSection.appendChild(motionHeading);

    const motionList = createEl('ul', 'hs-credit-list');
    for (const entry of MOTION_CREDITS) {
      motionList.appendChild(renderCreditRow(entry));
    }
    motionSection.appendChild(motionList);
    dialog.appendChild(motionSection);

    const runtimeSection = createEl('section', 'hs-credits-section');
    runtimeSection.appendChild(createEl('h3', 'hs-subhead', 'Engine & Runtime Libraries'));
    runtimeSection.appendChild(
      createEl(
        'p',
        'hs-modal-note',
        'Powered by Three.js (MIT License), TypeScript, Vite, and HeavySim’s zero-dependency Rust/WebAssembly simulation kernel. No third-party webfonts are loaded.'
      )
    );
    dialog.appendChild(runtimeSection);

    const footer = createEl('div', 'hs-modal-footer');
    const doneBtn = createEl('button', 'tf2-btn tf2-btn-secondary hs-btn-sm', 'Done');
    doneBtn.type = 'button';
    doneBtn.addEventListener('click', () => this.close());
    footer.appendChild(doneBtn);
    dialog.appendChild(footer);

    backdrop.appendChild(dialog);
    this.modalRoot.appendChild(backdrop);
    closeBtn.focus();
  }
}
