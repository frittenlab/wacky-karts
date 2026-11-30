import type * as THREE from 'three';
import type { KartBodyId } from '../config';
import type { AssetLibrary } from './assets';
import { createDriverModel, type DriverAnimState } from './characters';
import { createKartBody } from './karts';

/**
 * One racer's visual (PLAN.md §4.9 + M14): a kart body from render/karts
 * with a character driver from render/characters mounted at the body's
 * seat. The group faces +z: with mesh.rotation.y = heading, the nose
 * points along (sin h, 0, cos h).
 *
 * This module is pure composition - shapes and animations live in the
 * body/driver modules, and geometries + materials stay module-level
 * singletons there (M8 perf note), so nothing per-kart remains to free
 * when a roster is cleared.
 */

export interface KartModel {
  readonly group: THREE.Group;
  /** Yaw the front wheels; angle is the kart's steer input [-1, 1]. */
  setSteer(angle: number): void;
  /** Roll the wheels by the distance travelled (u). */
  spinWheels(distance: number): void;
  /** Animate the driver (lean, look back, flail, celebrate). */
  updateDriver(dt: number, s: DriverAnimState): void;
}

export type { DriverAnimState };

/** Build one racer visual: kart body + driver in the livery colour. With
 * `assets` (M15) both come from the committed glTF models. */
export function createKartModel(
  color: number,
  bodyId: KartBodyId,
  characterId: string,
  assets?: AssetLibrary,
): KartModel {
  const body = createKartBody(bodyId, color, assets);
  const driver = createDriverModel(characterId, color, assets, body.driverScale);
  driver.group.position.copy(body.seat);
  body.group.add(driver.group);
  return {
    group: body.group,
    setSteer: (angle) => body.setSteer(angle),
    spinWheels: (distance) => body.spinWheels(distance),
    updateDriver: (dt, s) => driver.update(dt, s),
  };
}
