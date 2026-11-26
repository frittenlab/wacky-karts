import * as THREE from 'three';

/**
 * Low-poly kart built from primitives (PLAN.md §4.9). The group faces +z:
 * with mesh.rotation.y = heading, the nose points along (sin h, 0, cos h).
 */
export interface KartModel {
  readonly group: THREE.Group;
  /** Yaw the front wheels; angle is the kart's steer input [-1, 1]. */
  setSteer(angle: number): void;
  /** Roll the wheels by the distance travelled (u). */
  spinWheels(distance: number): void;
}

const WHEEL_RADIUS = 0.36;

export function createKartModel(color: number): KartModel {
  const group = new THREE.Group();

  const bodyMat = new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.6 });
  const darkMat = new THREE.MeshStandardMaterial({
    color: 0x24262b,
    flatShading: true,
    roughness: 0.8,
  });
  const skinMat = new THREE.MeshStandardMaterial({
    color: 0xf0c8a0,
    flatShading: true,
    roughness: 0.8,
  });

  // Chassis.
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.45, 2.6), bodyMat);
  chassis.position.y = 0.5;
  group.add(chassis);

  // Nose cone.
  const nose = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.3, 0.9), bodyMat);
  nose.position.set(0, 0.62, 1.35);
  group.add(nose);

  // Cockpit + driver.
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.5, 0.6), darkMat);
  seat.position.set(0, 0.85, -0.35);
  group.add(seat);
  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.42, 0.42), skinMat);
  torso.position.set(0, 1.05, -0.3);
  group.add(torso);
  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.3, 10, 8), bodyMat);
  helmet.position.set(0, 1.42, -0.3);
  group.add(helmet);

  // Spoiler.
  const strutL = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.4, 0.1), darkMat);
  strutL.position.set(-0.55, 0.95, -1.1);
  group.add(strutL);
  const strutR = strutL.clone();
  strutR.position.x = 0.55;
  group.add(strutR);
  const wing = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.08, 0.5), bodyMat);
  wing.position.set(0, 1.18, -1.1);
  group.add(wing);

  // Wheels. A cylinder's axis is y; it is rotated into axle orientation
  // inside a "spin" group (rolls about x). Front wheels additionally sit in
  // a "steer" group (yaws about y) so steering and rolling compose cleanly.
  const wheelGeo = new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.32, 10);

  const makeSpinGroup = (): THREE.Group => {
    const spin = new THREE.Group();
    const wheel = new THREE.Mesh(wheelGeo, darkMat);
    wheel.rotation.z = Math.PI / 2;
    spin.add(wheel);
    return spin;
  };

  const frontSteerGroups: THREE.Group[] = [];
  const spinGroups: THREE.Group[] = [];

  const addWheel = (px: number, pz: number, steerable: boolean): void => {
    const spin = makeSpinGroup();
    spinGroups.push(spin);
    if (steerable) {
      const steer = new THREE.Group();
      steer.add(spin);
      steer.position.set(px, WHEEL_RADIUS, pz);
      group.add(steer);
      frontSteerGroups.push(steer);
    } else {
      spin.position.set(px, WHEEL_RADIUS, pz);
      group.add(spin);
    }
  };

  addWheel(-0.85, 0.95, true);
  addWheel(0.85, 0.95, true);
  addWheel(-0.85, -0.95, false);
  addWheel(0.85, -0.95, false);

  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) obj.castShadow = true;
  });

  return {
    group,
    setSteer(angle: number): void {
      // Positive yaw turns left in this frame; steer +1 = right.
      for (const steer of frontSteerGroups) steer.rotation.y = -angle * 0.45;
    },
    spinWheels(distance: number): void {
      const delta = distance / WHEEL_RADIUS;
      for (const spin of spinGroups) spin.rotation.x += delta;
    },
  };
}
