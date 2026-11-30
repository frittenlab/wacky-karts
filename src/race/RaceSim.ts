import { Rng } from '../core/rng';
import type { Kart, KartInput } from '../kart/Kart';
import { ItemSystem } from '../items/ItemSystem';
import { gantryObstacles } from '../track/gantry';
import { HazardSystem } from '../track/hazards';
import { buildTrackLayout, type TrackLayout } from '../track/layout';
import { SplineTrackQuery } from '../track/TrackQuery';
import type { TrackDef } from '../track/TrackDef';
import { Race } from './Race';

/** Base RNG seed for item rolls; the Game offsets it by the race count. */
export const ITEM_SEED_BASE = 0x17e7;

/** Options for the headless race simulation (M17 I-2). */
export interface RaceSimOptions {
  /** Total laps; defaults to the track's own lap count. */
  laps?: number;
  /**
   * Item boxes and item updates (default true). False is the pure
   * time-trial wiring: no ItemSystem at all, exactly like the balance
   * and play-test suites ran before M17.
   */
  items?: boolean;
  /** Item RNG seed; defaults to ITEM_SEED_BASE. */
  itemSeed?: number;
  /**
   * A prebuilt shared layout (M19); built from the def when omitted.
   * The Game passes the layout it already handed to the renderer, so
   * physics, hazards and meshes share one set of splines.
   */
  layout?: TrackLayout;
  /**
   * Injected track query (containment-oracle tests only): defaults to
   * the SplineTrackQuery built on the layout's splines.
   */
  track?: SplineTrackQuery;
}

/**
 * Headless race simulation (M17 I-2): the track stack (layout, query,
 * hazards, race, items) plus one step() in the exact Game.raceTick order.
 * Both the Game and every simulation test drive races through this class,
 * so the shipped tick order and the tested one can never diverge.
 * Pure simulation - no three.js, no DOM (PLAN.md §8).
 */
export class RaceSim {
  readonly layout: TrackLayout;
  readonly track: SplineTrackQuery;
  readonly hazards: HazardSystem;
  readonly race: Race;
  /** Null when items are disabled (time trials). */
  readonly items: ItemSystem | null;

  constructor(def: TrackDef, karts: readonly Kart[], opts: RaceSimOptions = {}) {
    this.layout = opts.layout ?? buildTrackLayout(def);
    this.track = opts.track ?? new SplineTrackQuery(def, this.layout.spline, this.layout.branches);
    this.hazards = new HazardSystem(
      def,
      this.layout.spline,
      gantryObstacles(this.layout.gantry),
      this.layout.solids,
    );
    // The tracker seed is each kart's own arc position: the grid sits
    // behind the line, so the first crossing starts lap 1 for every kart.
    this.race = new Race(
      karts,
      opts.laps ?? def.laps,
      karts.map((k) => this.layout.spline.nearest(k.x, k.z).t),
    );
    this.items =
      opts.items === false
        ? null
        : new ItemSystem(
            def.itemBoxRows,
            this.layout.spline,
            new Rng(opts.itemSeed ?? ITEM_SEED_BASE),
          );
  }

  /**
   * Advance the whole simulation one fixed tick, in the one true order
   * (Game.raceTick, §4.9): karts move and race state updates, then items
   * run with this tick's standings, then hazards move. Every simulation -
   * the shipped game and every headless test - steps through here, which
   * is what keeps them in lock-step (M17 I-2).
   */
  step(dt: number, karts: readonly Kart[], inputs: readonly KartInput[]): void {
    this.race.update(dt, karts, inputs, this.track);
    if (this.items) {
      // Items run after the karts move, using this tick's standings.
      const positions = new Map(
        this.race.standings(karts).map((row) => [row.kart.id, row.position]),
      );
      this.items.update(dt, karts, inputs, this.track, positions);
    }
    // Hazards move after the karts: tumbleweeds roll and timed gates flip
    // on the deterministic race clock (M11).
    this.hazards.update(dt, karts, this.track);
  }
}
