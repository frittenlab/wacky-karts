import { Input } from './input';
import { Kart } from '../kart/Kart';
import { PlayerController } from '../kart/PlayerController';
import { AIController } from '../kart/AIController';
import type { KartController, KartInput } from '../kart/Kart';
import type { ItemSystem } from '../items/ItemSystem';
import { RaceView } from '../render/raceView';
import type { Spline } from '../track/spline';
import type { SplineTrackQuery } from '../track/TrackQuery';
import type { HazardSystem } from '../track/hazards';
import { buildTrackLayout } from '../track/layout';
import { TRACKS, trackById } from '../track/tracks/index';
import type { TrackDef } from '../track/TrackDef';
import { Rng } from './rng';
import type { Race } from '../race/Race';
import { ITEM_SEED_BASE, RaceSim } from '../race/RaceSim';
import { GrandPrix } from '../race/GrandPrix';
import { loadBestLaps, saveBestLap } from './bestLaps';
import { AudioSystem } from '../audio/system';
import { Music } from '../audio/music';
import { Sfx } from '../audio/sfx';
import { loadAudioSettings, saveAudioSettings, type AudioSettings } from '../audio/settings';
import { log } from './log';
import {
  isGraphicsQuality,
  loadGraphicsSettings,
  saveGraphicsSettings,
  type GraphicsSettings,
} from '../render/graphicsSettings';
import type { AssetLibrary } from '../render/assets';
import { podiumFanfare, resultsCalm, resultsHappy, songForTrack, titleTheme } from '../audio/songs';
import { Hud } from '../ui/hud';
import { ResultsScreen } from '../ui/results';
import { PauseOverlay } from '../ui/pause';
import { ControlsScreen, MainMenu, OptionsScreen, SetupScreen, TitleScreen } from '../ui/menus';
import { SelectScreen } from '../ui/selectScreen';
import { GpScreens } from '../ui/gpScreens';
import { CONFIG, type KartBodyId } from '../config';
import { CHARACTERS, characterStats, type CharacterDef } from '../kart/roster';
import { loadSelection, saveSelection, type Selection } from './selection';

/**
 * Top-level game state machine (PLAN.md §3, §4.7):
 * Title -> Menu -> Setup -> Countdown -> Racing -> Results (single) or
 * GP Standings -> next race -> Podium (cup). Paused from Countdown/Racing.
 *
 * This class is the composition root: it wires simulation (kart/, race/),
 * rendering (render/raceView), audio (audio/) and UI (ui/) together, but
 * contains no rendering code itself (PLAN.md §4.9 layering rule).
 */

export type GameState =
  | 'title'
  | 'menu'
  | 'setup'
  | 'select'
  | 'controls'
  | 'options'
  | 'countdown'
  | 'racing'
  | 'paused'
  | 'results'
  | 'gpStandings'
  | 'podium';

/** Single Race or Grand Prix (PLAN.md §4.7). */
type Mode = 'single' | 'gp';

/** Base RNG seed for AI behaviour; +1 per race keeps runs varied but
 *  still deterministic. */
const AI_SEED_BASE = 0x5eed;

export class Game {
  private state: GameState = 'title';
  private mode: Mode = 'single';
  private readonly view: RaceView;
  private readonly input = new Input();
  private readonly hud: Hud;
  private readonly results: ResultsScreen;
  private readonly pause: PauseOverlay;
  private readonly title: TitleScreen;
  private readonly mainMenu: MainMenu;
  private readonly setupScreen: SetupScreen;
  private readonly selectScreen: SelectScreen;
  private readonly controlsScreen: ControlsScreen;
  private readonly gpScreens: GpScreens;
  private readonly audio: AudioSystem;
  private readonly sfx: Sfx;
  private readonly music: Music;
  private graphicsSettings: GraphicsSettings;
  private readonly optionsScreen: OptionsScreen;
  /** Live volume settings; mutated by the options screen. */
  private audioSettings: AudioSettings;
  /** Player's finishing position of the last race (picks the jingle). */
  private lastPlayerPosition = 1;

  /** Player first, then the AI roster; ids are stable across races. */
  /** The 8 racing karts; rebuilt in place when the selection changes (M14). */
  private readonly karts: Kart[];
  /** Kart body colours, parallel to `karts` (look data for render/ and ui/). */
  private colors: readonly number[] = [];
  /**
   * M14 selection: the character + kart the player confirmed on the
   * select screen (persisted in localStorage; see core/selection.ts).
   */
  private selection: Selection = loadSelection();
  /** The 7 characters the AI fields, i.e. every character but the player's. */
  private aiCharacters: readonly CharacterDef[] = [];

  // --- Per-race state (rebuilt by beginRace) ------------------------------
  private trackDef: TrackDef | null = null;
  /**
   * The running race's headless simulation (M17 I-2): owns the track
   * stack (layout, query, hazards, race, items) and the one true tick
   * order. The fields below are the same objects, kept as shortcuts for
   * the accessors spread across this file.
   */
  private sim: RaceSim | null = null;
  private spline: Spline | null = null;
  private trackQuery: SplineTrackQuery | null = null;
  private race: Race | null = null;
  private items: ItemSystem | null = null;
  /** Track hazards (M11 §4.4): bales, sand, tumbleweeds, timed gates. */
  private hazards: HazardSystem | null = null;
  private controllers: readonly KartController[] = [];
  /** Grid order of the running race: slot index -> kart id. */
  private lastGridOrder: readonly number[] = [];
  private raceCount = 0;
  /** Dev-only: the player kart is AI-driven (M8 full-GP soak test). */
  private autopilot = false;
  /** Dev tools (F4 overlay) enabled: DEV build or ?debug (REVIEW M-2). */
  private readonly debugTools: boolean;

  // --- Grand Prix state ----------------------------------------------------
  private gp: GrandPrix | null = null;
  /** Counts started cups; offsets the GP grid-shuffle seed. */
  private cupCount = 0;

  // --- Audio edge detectors ------------------------------------------------
  private prevSpinning = false;
  private prevLap = 0;

  private readonly onBlur = (): void => {
    // PLAN.md §4.1: losing focus clears keys and pauses the race.
    if ((this.state === 'racing' || this.state === 'countdown') && !this.isPaused()) {
      this.setPaused(true);
    }
  };

  /** Any keypress unlocks WebAudio (browser autoplay policy, §4.8). */
  private readonly onAnyKey = (event: Event): void => {
    this.sfx.unlock();
    // F4 toggles the M9 debug overlay (read-only view of sim state).
    // Dev-only (REVIEW M-2): the overlay is not even constructed unless
    // dev tools are enabled (import.meta.env.DEV or ?debug).
    if (this.debugTools && (event as KeyboardEvent).code === 'F4') {
      const on = this.view.toggleDebug();
      log(`[game] debug overlay ${on ? 'on' : 'off'}`);
    }
    // F3 toggles the M8 FPS readout (M15 key binding).
    if ((event as KeyboardEvent).code === 'F3') {
      const on = this.hud.toggleFps();
      log(`[game] fps readout ${on ? 'on' : 'off'}`);
    }
  };

  constructor(container: HTMLElement, assets?: AssetLibrary) {
    // REVIEW M-2: the F4 overlay (and its DOM readout) only exists in
    // dev builds or when the ?debug query flag opts a prod build in.
    this.debugTools =
      import.meta.env.DEV || new URLSearchParams(window.location.search).has('debug');
    this.view = new RaceView(container, assets ?? undefined, this.debugTools);

    this.audioSettings = loadAudioSettings();
    this.audio = new AudioSystem(this.audioSettings);
    this.sfx = new Sfx(this.audio);
    this.music = new Music(this.audio);
    this.graphicsSettings = loadGraphicsSettings(
      undefined,
      this.view.softwareGL ? 'low' : CONFIG.graphics.defaultQuality,
    );
    this.view.applyGraphicsSettings(this.graphicsSettings);

    this.karts = [];
    this.rebuildKarts();

    this.hud = new Hud(container);
    this.results = new ResultsScreen(container);
    this.pause = new PauseOverlay(container);
    this.title = new TitleScreen(container);
    this.mainMenu = new MainMenu(container);
    this.setupScreen = new SetupScreen(container, TRACKS);
    this.selectScreen = new SelectScreen(container, assets ?? undefined);
    this.controlsScreen = new ControlsScreen(container);
    this.optionsScreen = new OptionsScreen(container);
    this.gpScreens = new GpScreens(container);

    this.hud.show(false);
    this.title.show();

    this.input.attach();
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('keydown', this.onAnyKey);
    log('[game] state -> title');
  }

  /**
   * Rebuild the kart field from the current selection (M14): the player
   * drives the chosen character in the chosen kart; the AI field is the
   * other 7 characters, each in its preferred kart (mixed chassis).
   * Called at construction and whenever the select screen confirms a
   * new choice; ids stay 0 (player) and 1-7 (AI) either way.
   */
  private rebuildKarts(): void {
    const chosen = this.selection.character;
    this.aiCharacters = CHARACTERS.filter((c) => c !== chosen);
    const field = [
      new Kart({
        id: 0,
        name: chosen.isPlayerDefault ? CONFIG.player.name : chosen.name,
        stats: characterStats(chosen, this.selection.kart.id),
      }),
      ...this.aiCharacters.map(
        (c, i) =>
          new Kart({
            id: i + 1,
            name: c.name,
            stats: characterStats(c, c.preferredKart),
          }),
      ),
    ];
    this.karts.length = 0;
    this.karts.push(...field);
  }

  private get player(): Kart {
    return this.karts[0]!;
  }

  /** True while a race is loaded and shown behind overlays. */
  private get raceLoaded(): boolean {
    return (
      this.race !== null &&
      this.state !== 'title' &&
      this.state !== 'menu' &&
      this.state !== 'setup' &&
      this.state !== 'select' &&
      this.state !== 'controls' &&
      this.state !== 'options'
    );
  }

  // --- Smoke-test helpers (window.__game, dev only) ------------------------

  get phase(): GameState {
    return this.state;
  }

  get currentMode(): Mode {
    return this.mode;
  }

  get currentTrackId(): string | null {
    return this.trackDef?.id ?? null;
  }

  get gpRaceIndex(): number {
    return this.gp?.raceIndex ?? -1;
  }

  get playerSpeed(): number {
    return this.player.speed;
  }

  get playerBoosting(): boolean {
    return this.player.boosting;
  }

  get playerHeading(): number {
    return this.player.heading;
  }

  /** Held item of the player kart (smoke-test helper; §4.3). */
  get playerItem(): string | null {
    return this.player.item;
  }

  /**
   * Signed lateral offset of the player from the centerline (positive =
   * left of travel). Smoke-test helper for steering towards the line.
   */
  get playerLateral(): number {
    if (!this.trackQuery) return 0;
    return this.trackQuery.nearest(this.player.x, this.player.z).lateral;
  }

  /**
   * Positions of all item boxes and whether they are currently active
   * (smoke-test helper; the pickup test steers towards an active box).
   */
  get itemBoxes(): { x: number; z: number; active: boolean }[] {
    return (this.items?.renderState.boxes ?? []).map((b) => ({
      x: b.x,
      z: b.z,
      active: b.active,
    }));
  }

  /** Player position (smoke-test helper). */
  get playerPosition(): { x: number; z: number } {
    return { x: this.player.x, z: this.player.z };
  }

  /**
   * Heading of the track tangent at the player's position (smoke-test
   * helper for the steering controller).
   */
  get playerTrackTangentHeading(): number {
    if (!this.trackQuery) return 0;
    const n = this.trackQuery.nearest(this.player.x, this.player.z);
    return Math.atan2(n.tangent.x, n.tangent.z);
  }

  /** Uses left on the held item (smoke-test helper; §4.3). */
  get playerItemUses(): number {
    return this.player.itemUses;
  }

  get kartCount(): number {
    return this.karts.length;
  }

  /** Player's confirmed character + kart ids (smoke-test helper; M14). */
  get selectionIds(): { character: string; kart: string } {
    return { character: this.selection.character.id, kart: this.selection.kart.id };
  }

  /**
   * Containment self-check of the running race (M9 smoke-test helper):
   * boundary escapes and wheels-off-surface ticks accumulated since the
   * race started. Both must stay 0 for the whole race.
   */
  get containment(): {
    escapes: number;
    worstOvershoot: number;
    surfaceErrors: number;
    worstSurfaceGap: number;
  } | null {
    const race = this.race;
    if (!race) return null;
    return {
      escapes: race.containmentEscapes,
      worstOvershoot: race.containmentWorstOvershoot,
      surfaceErrors: race.containmentSurfaceErrors,
      worstSurfaceGap: race.containmentWorstSurfaceGap,
    };
  }

  /** True once at least one AI opponent is rolling (smoke-test helper). */
  get anyAiMoving(): boolean {
    return this.karts.slice(1).some((kart) => Math.abs(kart.speed) > 5);
  }

  /** All karts' sim state (smoke-test helper; diagnostics). */
  get kartStates(): {
    id: number;
    x: number;
    z: number;
    speed: number;
    spinning: boolean;
    respawning: boolean;
  }[] {
    return this.karts.map((k) => ({
      id: k.id,
      x: k.x,
      z: k.z,
      speed: k.speed,
      spinning: k.spinning,
      respawning: k.respawning,
    }));
  }

  /**
   * Dev-only smoke-test hook: force the running race into its finished
   * phase so the results / GP flow (standings -> next race -> podium) can
   * be exercised end-to-end without driving three full races. Never called
   * by game code.
   */
  debugFinishRace(): void {
    if (this.race) this.race.phase = 'finished';
  }

  /**
   * Dev-only smoke-test hook (M11): advance the simulation without
   * rendering until the current race leaves countdown/racing (results,
   * GP standings or podium) or `maxSimSec` of simulated time have passed,
   * and return the game state afterwards. The GP soak test drives the
   * long tracks through this in chunks - an all-AI neon-skyway race runs
   * ~4.5 minutes of simulation, which no real-time wait budget covers.
   * Same rules as debugFinishRace: never called by game code.
   */
  fastForward(maxSimSec: number): GameState {
    const dt = 1 / CONFIG.tickRateHz;
    const maxTicks = Math.max(1, Math.round(maxSimSec * CONFIG.tickRateHz));
    for (let tick = 0; tick < maxTicks; tick++) {
      this.update(dt);
      if (this.state !== 'countdown' && this.state !== 'racing') break;
    }
    return this.state;
  }

  /**
   * Dev-only glare-test hook (M20 play-test fix): park the player kart
   * at normalized arc position `t` on the current track, snap the chase
   * camera behind it, synchronously render one frame and return its
   * pixels for numeric luminance checks (tests/e2e/glare.spec.ts).
   * Call while paused so the simulation stays frozen; the frame is
   * rendered and read within this one call because the drawing buffer
   * does not survive compositing. Never called by game code.
   */
  debugGlareFrame(t: number): { width: number; height: number; rgba: Uint8Array } | null {
    if (!this.spline || !this.raceLoaded) return null;
    const p = this.spline.getPointAt(((t % 1) + 1) % 1);
    const heading = Math.atan2(p.tangent.x, p.tangent.z);
    this.player.resetTo(
      p.pos.x,
      p.pos.y,
      p.pos.z,
      heading,
      this.spline.nearest(p.pos.x, p.pos.z).index,
    );
    this.view.snapBehind(this.player.renderState(1));
    // Freeze the sky/flora animation phase first: the searchlight sweep
    // and flying cars move with the presentation clock, and a sample
    // taken after different amounts of paused wall-clock time would
    // otherwise catch them in different positions.
    this.view.debugResetClock();
    // A nominal 60 Hz frame dt: advances the sky/animation clocks a
    // tick without distorting the performance monitor (0 would read as
    // an instant frame).
    this.view.render(this.karts, this.player, 1, 1 / 60, false);
    return this.view.readFramePixels();
  }

  /**
   * Dev-only hook for the full-GP soak test (M8): hand the player kart to
   * an AI controller so a whole Grand Prix can run unattended in a
   * headless browser. Applies to the current race (if any) and to every
   * race started afterwards.
   */
  setAutopilot(enabled: boolean): void {
    this.autopilot = enabled;
    if (this.race && (this.state === 'countdown' || this.state === 'racing')) {
      this.createControllers();
    }
  }

  /** Smoothed frames per second (smoke-test helper; M8). */
  get fps(): number {
    return this.view.fps;
  }

  // --- Simulation -----------------------------------------------------------

  /** Fixed-timestep simulation tick. */
  update(dt: number): void {
    // Music: lookahead scheduler pass plus situation -> song selection.
    this.music.update();
    this.updateMusic();

    // M toggles music during a race (§4.8).
    if (
      (this.state === 'countdown' || this.state === 'racing' || this.state === 'paused') &&
      this.input.justPressed('toggleMusic')
    ) {
      this.music.toggleMuted();
    }

    switch (this.state) {
      case 'title': {
        if (this.input.justPressed('confirm')) {
          this.sfx.menuConfirm();
          this.title.hide();
          this.mainMenu.show();
          this.setState('menu');
        }
        break;
      }
      case 'menu': {
        if (this.input.justPressed('menuUp')) this.navigate(-1);
        if (this.input.justPressed('menuDown')) this.navigate(1);
        if (this.input.justPressed('back')) {
          this.mainMenu.hide();
          this.title.show();
          this.setState('title');
        }
        if (this.input.justPressed('confirm')) {
          this.sfx.menuConfirm();
          switch (this.mainMenu.selected) {
            case 0:
              this.openSetup('single');
              break;
            case 1:
              this.openSetup('gp');
              break;
            case 2:
              this.mainMenu.hide();
              this.controlsScreen.show();
              this.setState('controls');
              break;
            case 3:
              this.mainMenu.hide();
              this.optionsScreen.show({
                ...this.audioSettings,
                quality: this.graphicsSettings.quality,
              });
              this.setState('options');
              break;
          }
        }
        break;
      }
      case 'setup': {
        if (this.input.justPressed('menuUp')) this.navigate(-1);
        if (this.input.justPressed('menuDown')) this.navigate(1);
        if (this.input.justPressed('menuLeft')) this.adjust(-1);
        if (this.input.justPressed('menuRight')) this.adjust(1);
        if (this.input.justPressed('back')) {
          this.setupScreen.hide();
          this.mainMenu.show();
          this.setState('menu');
        }
        if (this.input.justPressed('confirm')) {
          if (this.setupScreen.onStart) {
            this.sfx.menuConfirm();
            // M14: the select screen sits between setup and the race.
            this.setupScreen.hide();
            this.selectScreen.show(
              this.selection,
              CONFIG.player.palette[this.setupScreen.colorIndexOf] ?? CONFIG.player.color,
            );
            this.setState('select');
          } else {
            // Confirm on a value row cycles it forward, like →.
            this.adjust(1);
          }
        }
        break;
      }
      case 'select': {
        // M14 select screen: arrows move (2D grid in stage 1, a row in
        // stage 2), Enter advances/confirms, Esc goes back one stage and
        // out to the setup screen.
        if (this.input.justPressed('menuLeft')) {
          this.sfx.menuTick();
          this.selectScreen.move(-1, 0);
        }
        if (this.input.justPressed('menuRight')) {
          this.sfx.menuTick();
          this.selectScreen.move(1, 0);
        }
        if (this.input.justPressed('menuUp')) {
          this.sfx.menuTick();
          this.selectScreen.move(0, -1);
        }
        if (this.input.justPressed('menuDown')) {
          this.sfx.menuTick();
          this.selectScreen.move(0, 1);
        }
        if (this.input.justPressed('back')) {
          if (this.selectScreen.back() === 'setup') {
            this.selectScreen.hide();
            this.setupScreen.show(this.mode);
            this.setState('setup');
          }
        }
        if (this.input.justPressed('confirm')) {
          const confirmed = this.selectScreen.advance();
          if (confirmed) {
            this.sfx.menuConfirm();
            this.selection = confirmed;
            saveSelection(this.selection);
            this.selectScreen.hide();
            this.rebuildKarts();
            this.startFromSetup();
          } else {
            this.sfx.menuTick();
          }
        }
        break;
      }
      case 'controls': {
        if (this.input.justPressed('back') || this.input.justPressed('confirm')) {
          this.controlsScreen.hide();
          this.mainMenu.show();
          this.setState('menu');
        }
        break;
      }
      case 'options': {
        if (this.input.justPressed('menuUp')) this.navigate(-1);
        if (this.input.justPressed('menuDown')) this.navigate(1);
        if (this.input.justPressed('menuLeft')) this.adjust(-1);
        if (this.input.justPressed('menuRight')) this.adjust(1);
        if (this.input.justPressed('confirm') && this.optionsScreen.confirm()) {
          this.sfx.menuConfirm();
          this.applyOptionSettings(this.optionsScreen.settings);
        }
        if (this.input.justPressed('back')) {
          this.sfx.menuConfirm();
          this.optionsScreen.hide();
          this.mainMenu.show();
          this.setState('menu');
        }
        break;
      }
      case 'countdown':
      case 'racing': {
        this.raceTick(dt);
        break;
      }
      case 'paused': {
        if (this.input.justPressed('pause')) {
          this.setPaused(false);
          break;
        }
        if (this.input.justPressed('menuUp')) this.navigate(-1);
        if (this.input.justPressed('menuDown')) this.navigate(1);
        if (this.input.justPressed('confirm')) {
          this.sfx.menuConfirm();
          switch (this.pause.selected) {
            case 'resume':
              this.setPaused(false);
              break;
            case 'restart': {
              const def = this.trackDef!;
              this.setPaused(false);
              this.beginRace(def, this.lastGridOrder);
              break;
            }
            case 'quit':
              this.setPaused(false);
              this.gotoMenu();
              break;
          }
        }
        break;
      }
      case 'results': {
        if (this.input.justPressed('menuUp')) this.navigate(-1);
        if (this.input.justPressed('menuDown')) this.navigate(1);
        if (this.input.justPressed('back')) {
          this.gotoMenu();
          break;
        }
        if (this.input.justPressed('confirm')) {
          this.sfx.menuConfirm();
          switch (this.results.selected) {
            case 'retry':
              this.beginRace(this.trackDef!, this.lastGridOrder);
              break;
            case 'trackSelect':
              this.results.hide();
              this.openSetup('single');
              break;
            case 'menu':
              this.gotoMenu();
              break;
          }
        }
        break;
      }
      case 'gpStandings': {
        if (this.input.justPressed('confirm') || this.input.justPressed('back')) {
          this.sfx.menuConfirm();
          this.gpScreens.hide();
          const gp = this.gp!;
          this.beginRace(trackById(gp.trackIds[gp.raceIndex]!), gp.gridOrder());
        }
        break;
      }
      case 'podium': {
        if (this.input.justPressed('confirm') || this.input.justPressed('back')) {
          this.sfx.menuConfirm();
          this.gotoMenu();
        }
        break;
      }
    }

    if (!this.raceLoaded) {
      // Menus hard-stop the engine putter, drift screech and wrong-way
      // warning (M10 audit: the old `setEngine(0, false)` still droned).
      this.sfx.setEngineActive(false);
      this.sfx.setDrift(false, 0);
      this.sfx.setWrongWay(false);
    }
    this.input.endTick();
  }

  /** Render one frame. */
  render(alpha: number, frameDt: number): void {
    if (!this.raceLoaded) return;
    this.view.syncItems(this.items!.renderState, frameDt);
    this.view.syncHazards(this.hazards!.renderState(), frameDt);
    const tracker = this.race!.stateOf(this.player).tracker;
    // Finishing places (M14): rank among finished karts, for the drivers'
    // celebrate/droop animations. null while still racing.
    const finishTimes = this.karts.map((k) => this.race!.stateOf(k).finishTime);
    const finishPlaces = finishTimes.map((t) =>
      t === null ? null : 1 + finishTimes.filter((o) => o !== null && o < t).length,
    );
    this.view.render(
      this.karts,
      this.player,
      alpha,
      frameDt,
      this.input.isDown('lookBack'),
      {
        lap: tracker.currentLap,
        totalLaps: tracker.totalLaps,
        nextCheckpoint: tracker.nextCheckpoint,
        checkpointCount: tracker.checkpointCount,
      },
      finishPlaces,
    );
    if (this.state === 'countdown' || this.state === 'racing') this.updateHud();
  }

  dispose(): void {
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('keydown', this.onAnyKey);
    this.input.detach();
    this.hud.dispose();
    this.results.dispose();
    this.pause.dispose();
    this.title.dispose();
    this.mainMenu.dispose();
    this.setupScreen.dispose();
    this.selectScreen.dispose();
    this.controlsScreen.dispose();
    this.optionsScreen.dispose();
    this.gpScreens.dispose();
    this.view.dispose();
  }

  // --- Race lifecycle -------------------------------------------------------

  /**
   * Build and start a race on a track: track meshes, karts on the grid
   * (slot i goes to kart `gridOrder[i]`), controllers, race and items.
   */
  private beginRace(def: TrackDef, gridOrder: readonly number[]): void {
    this.trackDef = def;
    this.lastGridOrder = gridOrder;
    // M19: one shared TrackLayout - main spline, alt-route branches,
    // gantry plan, solids plan - computed once per track load. The
    // renderer gets it here; the RaceSim below gets the same object, so
    // meshes, hazards and physics can never drift apart.
    const layout = buildTrackLayout(def);
    this.spline = layout.spline;

    this.view.loadTrack(def, layout.spline, layout.branches);
    this.view.clearKarts();
    // Racers (M14): the player's chosen character + kart, and each AI
    // character in its preferred kart (mixed chassis). Colours: the
    // player's character colour - the custom racer takes the palette
    // colour chosen on the setup screen - and each AI character's own.
    const playerColor = this.selection.character.isPlayerDefault
      ? (CONFIG.player.palette[this.setupScreen.colorIndexOf] ?? CONFIG.player.color)
      : this.selection.character.color;
    this.colors = [playerColor, ...this.aiCharacters.map((c) => c.color)];
    const field: readonly { color: number; body: KartBodyId; character: CharacterDef }[] = [
      {
        color: playerColor,
        body: this.selection.kart.id,
        character: this.selection.character,
      },
      ...this.aiCharacters.map((c) => ({ color: c.color, body: c.preferredKart, character: c })),
    ];
    for (const racer of field) {
      this.view.addKart(racer.color, racer.body, racer.character);
    }

    const total = this.karts.length;
    for (let slot = 0; slot < total; slot++) {
      const kart = this.karts.find((k) => k.id === gridOrder[slot]);
      if (!kart) throw new Error(`beginRace: no kart for grid slot ${slot}`);
      const grid = layout.spline.gridPosition(slot, total);
      // Seed the nearest-sample hint so the first tick after placement does
      // not need a global rescan (M9 root cause #1).
      kart.resetTo(
        grid.x,
        grid.y,
        grid.z,
        grid.heading,
        layout.spline.nearest(grid.x, grid.z).index,
      );
    }

    this.raceCount++;
    // M17 I-2: the whole race stack - track query, hazards, race, items -
    // lives in the shared headless RaceSim, the same class every
    // simulation test drives. The fields below alias its parts for the
    // accessors spread across this file; the tick itself is RaceSim.step,
    // in the one true order.
    this.sim = new RaceSim(def, this.karts, {
      layout,
      itemSeed: ITEM_SEED_BASE + this.raceCount,
    });
    this.trackQuery = this.sim.track;
    this.hazards = this.sim.hazards;
    this.race = this.sim.race;
    this.items = this.sim.items;
    this.createControllers();

    this.prevSpinning = false;
    this.prevLap = 0;
    // M16: race-only DOM (labels, rescue fade, debug readout) returns
    // with the new race; it was retired when the previous one ended.
    this.view.setRaceDomVisible(true);
    // Stop the previous race's music so the track song (and its tempo)
    // restarts fresh even when retrying the same track.
    this.music.stop(0.05);
    this.results.hide();
    this.gpScreens.hide();
    // Minimap (M11): main loop plus every alt-route branch, so fork
    // shortcuts are visible while racing.
    this.hud.setTrackPath(
      this.spline.samples.map((s) => ({ x: s.pos.x, y: s.pos.y, z: s.pos.z })),
      this.trackQuery.routeInfos
        .slice(1)
        .map((r) => r.spline.samples.map((s) => ({ x: s.pos.x, y: s.pos.y, z: s.pos.z }))),
    );
    this.hud.show(true);
    this.setState('countdown');
    this.view.snapBehind(this.player.renderState(1));
    log(`[game] state -> countdown (track: ${def.name}, mode: ${this.mode})`);
  }

  /** Single Race grid: player at its fixed slot, AI in roster order. */
  private singleRaceGridOrder(): readonly number[] {
    const order: number[] = [];
    let ai = 1;
    for (let slot = 0; slot < this.karts.length; slot++) {
      order.push(slot === CONFIG.ai.playerGridSlot ? 0 : ai++);
    }
    return order;
  }

  private startFromSetup(): void {
    this.setupScreen.hide();
    if (this.mode === 'gp') {
      this.cupCount++;
      this.gp = new GrandPrix(
        TRACKS.map((t) => t.id),
        this.karts.map((k) => k.id),
        new Rng(CONFIG.gp.seedBase + this.cupCount),
      );
      this.beginRace(trackById(this.gp.trackIds[0]!), this.gp.gridOrder());
    } else {
      this.gp = null;
      this.beginRace(TRACKS[this.setupScreen.trackIndexOf]!, this.singleRaceGridOrder());
    }
  }

  private openSetup(mode: Mode): void {
    this.mode = mode;
    this.mainMenu.hide();
    this.results.hide();
    this.setupScreen.setBestLaps(loadBestLaps());
    this.setupScreen.show(mode);
    this.setState('setup');
  }

  private gotoMenu(): void {
    this.results.hide();
    this.gpScreens.hide();
    this.hud.show(false);
    // M16: quit path - retire every race-only DOM element (kart name
    // labels, rescue fade, debug readout) before the menu shows.
    this.view.setRaceDomVisible(false);
    this.gp = null;
    this.mainMenu.show();
    this.setState('menu');
  }

  private raceTick(dt: number): void {
    if (this.input.justPressed('pause')) {
      this.setPaused(true);
      return;
    }

    const race = this.race!;
    const prevRolling = this.player.itemRollTimer > 0;

    const inputs: KartInput[] = this.controllers.map((controller) => controller.update(dt));
    // M17 I-2: the one true tick order (karts+race, then items on this
    // tick's standings, then hazards) lives in RaceSim.step, shared with
    // every headless test.
    this.sim!.step(dt, this.karts, inputs);

    this.playRaceSounds(prevRolling);

    if (race.phase === 'finished') {
      if (this.mode === 'gp') this.finishGpRace();
      else this.showResults();
    }
  }

  private finishGpRace(): void {
    const gp = this.gp!;
    const finishOrder = this.race!.standings(this.karts).map((row) => row.kart.id);
    this.lastPlayerPosition = finishOrder.indexOf(this.player.id) + 1;
    const newRecord = this.recordBestLap();
    gp.recordRace(finishOrder);

    const rows = gp.standings().map((row) => {
      const kart = this.karts.find((k) => k.id === row.kartId)!;
      return {
        name: kart.name,
        color: this.colors[this.karts.indexOf(kart)]!,
        points: row.points,
        isPlayer: kart === this.player,
      };
    });

    if (newRecord) this.setupScreen.setBestLaps(loadBestLaps());

    if (gp.finished) {
      this.hud.show(false);
      this.view.setRaceDomVisible(false);
      this.gpScreens.showPodium(rows);
      this.setState('podium');
    } else {
      this.hud.show(false);
      this.view.setRaceDomVisible(false);
      this.gpScreens.showStandings(rows, gp.raceIndex, gp.totalRaces);
      this.setState('gpStandings');
    }
    log(`[game] gp race ${gp.raceIndex}/${gp.totalRaces} recorded`);
  }

  private showResults(): void {
    if (this.state === 'results') return;
    const newRecord = this.recordBestLap();
    if (newRecord) this.setupScreen.setBestLaps(loadBestLaps());

    const state = this.race!.stateOf(this.player);
    const standing = this.race!.standings(this.karts).find((row) => row.kart === this.player)!;
    this.lastPlayerPosition = standing.position;
    // M16: the race is over - hide the HUD and retire the race-only DOM
    // (labels/fade) even though the 3D scene keeps animating behind the
    // results overlay.
    this.hud.show(false);
    this.view.setRaceDomVisible(false);
    this.results.show({
      position: standing.position,
      totalKarts: this.karts.length,
      totalTime: state.finishTime ?? this.race!.time,
      bestLap: state.bestLap,
      lapTimes: state.lapTimes,
      newRecord,
    });
    this.setState('results');
    log('[game] state -> results');
  }

  /** Store the player's best lap of this race; true when it is a record. */
  private recordBestLap(): boolean {
    const bestLap = this.race!.stateOf(this.player).bestLap;
    if (bestLap === null || this.trackDef === null) return false;
    return saveBestLap(this.trackDef.id, bestLap);
  }

  private createControllers(): void {
    const rng = new Rng(AI_SEED_BASE + this.raceCount);
    const race = this.race!;
    const playerProgress = (): number => race.stateOf(this.player).tracker.progress;
    // Shared per-race state for M12 traffic aggression: every AI sees the
    // whole field (they fight each other, not only the player) and ram
    // claims are arbitrated so at most one AI attacks the same kart.
    const rivals = (): readonly Kart[] => this.karts;
    const ramClaims = new Map<number, { by: number; at: number }>();
    this.controllers = [
      // Dev-only autopilot (M8 full-GP soak test): the player kart is
      // driven by the same AI as the opponents.
      this.autopilot
        ? new AIController({
            kart: this.player,
            track: this.trackQuery!,
            rng,
            difficulty: this.setupScreen.difficultyOf,
            playerProgress,
            ownProgress: playerProgress,
            hazards: () => [...this.hazards!.avoidanceInfo(), ...this.items!.slickAvoidance()],
            sandZones: () => this.hazards!.sandAvoidance(),
            rivals,
            ramClaims,
          })
        : new PlayerController(this.input),
      ...this.karts.slice(1).map(
        (kart) =>
          new AIController({
            kart,
            track: this.trackQuery!,
            rng,
            difficulty: this.setupScreen.difficultyOf,
            playerProgress,
            ownProgress: () => race.stateOf(kart).tracker.progress,
            hazards: () => [...this.hazards!.avoidanceInfo(), ...this.items!.slickAvoidance()],
            sandZones: () => this.hazards!.sandAvoidance(),
            rivals,
            ramClaims,
          }),
      ),
    ];
  }

  // --- Audio ------------------------------------------------------------------

  /** Applies the situation's song (idempotent; see Music.playSong). */
  private updateMusic(): void {
    switch (this.state) {
      case 'countdown':
      case 'racing':
      case 'paused':
        this.music.playSong(songForTrack(this.trackDef!.id));
        // Countdown ducking: the beeps must stand out (§4.8).
        this.music.setDucked(this.state === 'countdown');
        break;
      case 'results':
      case 'gpStandings':
        // Happy jingle for a top-3 finish, a calm tail otherwise (§4.8).
        this.music.playSong(this.lastPlayerPosition <= 3 ? resultsHappy : resultsCalm);
        break;
      case 'podium':
        this.music.playSong(podiumFanfare);
        break;
      default:
        this.music.playSong(titleTheme);
        break;
    }
  }

  /** Applies and persists the options screen's volume settings. */
  private applyAudioSettings(settings: AudioSettings): void {
    this.audioSettings = { ...settings };
    this.audio.applySettings(this.audioSettings);
    saveAudioSettings(this.audioSettings);
  }

  /** Applies and persists the options screen's settings (M10 audio +
   * M15 graphics quality). Called on every adjust for live preview. */
  private applyOptionSettings(settings: AudioSettings & { quality: string }): void {
    this.applyAudioSettings(settings);
    if (isGraphicsQuality(settings.quality)) {
      this.graphicsSettings = { quality: settings.quality };
      this.view.applyGraphicsSettings(this.graphicsSettings);
      saveGraphicsSettings(this.graphicsSettings);
    }
  }

  private playRaceSounds(prevRolling: boolean): void {
    const race = this.race!;
    const player = this.player;
    this.sfx.countdownBeep(race.countdownDisplay());
    this.sfx.setEngineActive(true);
    this.sfx.setEngine(Math.abs(player.speed) / CONFIG.kart.maxSpeed, player.boosting);
    this.sfx.setDrift(player.drifting, player.driftLevel);
    this.sfx.setWrongWay(race.wrongWay(race.stateOf(player)));

    if (player.justBoosted) this.sfx.boost();
    if (player.justFell) this.sfx.fall();
    if (player.justRespawned) this.sfx.respawn();
    if (prevRolling && player.itemRollTimer === 0 && player.item !== null) this.sfx.item();
    if (this.input.justPressed('useItem') && player.item !== null && player.itemRollTimer === 0) {
      this.sfx.use();
    }
    if (!this.prevSpinning && player.spinning) this.sfx.hit();
    this.prevSpinning = player.spinning;

    const tracker = race.stateOf(player).tracker;
    if (tracker.currentLap > this.prevLap) {
      if (this.prevLap > 0) this.sfx.lap(tracker.onFinalLap);
      this.prevLap = tracker.currentLap;
    }
    // Final lap: the same song plays ~10% faster until the race ends
    // (§4.8); the next song switch resets the tempo.
    this.music.setTempoMultiplier(tracker.onFinalLap ? CONFIG.audio.music.finalLapTempo : 1);
  }

  // --- Helpers ----------------------------------------------------------------

  private navigate(delta: number): void {
    this.sfx.menuTick();
    switch (this.state) {
      case 'menu':
        this.mainMenu.move(delta);
        break;
      case 'setup':
        this.setupScreen.move(delta);
        break;
      case 'paused':
        this.pause.move(delta);
        break;
      case 'results':
        this.results.move(delta);
        break;
      case 'options':
        this.optionsScreen.move(delta);
        break;
    }
  }

  private adjust(delta: number): void {
    this.sfx.menuTick();
    if (this.state === 'options') {
      this.optionsScreen.adjust(delta);
      this.applyOptionSettings(this.optionsScreen.settings);
    } else {
      this.setupScreen.adjust(delta);
    }
  }

  private isPaused(): boolean {
    return this.state === 'paused';
  }

  private setState(state: GameState): void {
    this.state = state;
    log(`[game] state -> ${state}`);
  }

  private updateHud(): void {
    const race = this.race!;
    const state = race.stateOf(this.player);
    const standing = race.standings(this.karts).find((row) => row.kart === this.player)!;
    this.hud.update({
      position: standing.position,
      totalKarts: this.karts.length,
      lap: state.tracker.currentLap,
      totalLaps: state.tracker.totalLaps,
      time: race.time,
      countdown: race.countdownDisplay(),
      finalLap: state.tracker.onFinalLap,
      wrongWay: race.wrongWay(state),
      karts: this.karts.map((kart, i) => ({
        x: kart.x,
        z: kart.z,
        color: this.colors[i]!,
        isPlayer: kart === this.player,
      })),
      drifting: this.player.drifting,
      driftLevel: this.player.driftLevel,
      driftCharge: this.player.driftCharge,
      item: this.player.item,
      itemUses: this.player.itemUses,
      itemRolling: this.player.itemRollTimer > 0,
      fps: this.view.fps,
    });
  }

  private setPaused(paused: boolean): void {
    if (paused === this.isPaused()) return;
    if (paused) {
      this.prePauseState = this.state;
      this.setState('paused');
    } else {
      this.state = this.prePauseState;
      log(`[game] state -> ${this.state} (resumed)`);
    }
    this.input.clear();
    this.pause.setVisible(paused);
    this.audio.setSuspended(paused);
    log(`[game] ${paused ? 'paused' : 'resumed'}`);
  }

  /** State to restore when unpausing (countdown or racing). */
  private prePauseState: GameState = 'racing';
}
