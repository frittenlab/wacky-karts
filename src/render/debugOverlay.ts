import * as THREE from 'three';
import { CONFIG } from '../config';
import type { Kart } from '../kart/Kart';
import type { Spline } from '../track/spline';
import { DECK_SURFACE, surfaceHeightAt, type OffroadSurface } from '../track/surface';

/**
 * F4 debug overlay (PLAN.md §7 M9): spline centre line, road edges, wall
 * boundaries, checkpoints, start/finish line, a marker at each kart's
 * *simulated* position (physics state, never the interpolated render
 * transform) and a DOM readout for the player kart.
 *
 * Lives in render/ and only reads simulation state (§4.9 layering rule).
 */

/** Player race info shown in the readout; provided by Game.render. */
export interface DebugTelemetry {
  lap: number;
  totalLaps: number;
  /** Index of the next checkpoint to pass (0 = start line). */
  nextCheckpoint: number;
  checkpointCount: number;
}

export class DebugOverlay {
  /** Everything drawn on top of the scene; toggled by F4. */
  readonly group = new THREE.Group();
  private readonly readout: HTMLPreElement;
  private readonly markers: THREE.Mesh[] = [];
  private readonly markerGeometry = new THREE.OctahedronGeometry(CONFIG.debug.markerSize, 0);
  private spline: Spline | null = null;
  private trackGroup: THREE.Group | null = null;
  /** Off-road surface of the loaded track (M9 ground readout). */
  private surface: OffroadSurface = DECK_SURFACE;

  constructor(container: HTMLElement) {
    this.group.visible = false;

    this.readout = document.createElement('pre');
    this.readout.className = 'debug-readout';
    this.readout.style.cssText = [
      'position:absolute',
      `top:${CONFIG.debug.readoutInsetPx}px`,
      `left:${CONFIG.debug.readoutInsetPx}px`,
      `font:${CONFIG.debug.readoutFontPx}px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace`,
      'color:#e8ecf2',
      'background:rgba(8,10,14,0.72)',
      'padding:8px 10px',
      'border-radius:6px',
      'pointer-events:none',
      'white-space:pre',
      'display:none',
      'z-index:40',
    ].join(';');
    container.appendChild(this.readout);
  }

  get enabled(): boolean {
    return this.group.visible;
  }

  /** F4: show/hide the overlay. Returns the new state. */
  toggle(): boolean {
    this.group.visible = !this.group.visible;
    this.readout.style.display = this.group.visible ? 'block' : 'none';
    return this.group.visible;
  }

  /**
   * Hide the overlay and its DOM readout (M16): the readout is a
   * race-only element and must not linger over menus when a race ends
   * or is quit while the overlay is on.
   */
  hide(): void {
    this.group.visible = false;
    this.readout.style.display = 'none';
  }

  /** Rebuild the track geometry (lines, checkpoints, start line). */
  loadTrack(spline: Spline, surface: OffroadSurface = DECK_SURFACE): void {
    this.spline = spline;
    this.surface = surface;
    this.clearTrackGroup();

    const trackGroup = new THREE.Group();
    const d = CONFIG.debug;
    const h = d.lineHeight;
    const n = spline.samples.length;

    const offsetPoints = (offset: (i: number) => number): THREE.Vector3[] => {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= n; i++) {
        const s = spline.samples[i % n]!;
        const o = offset(i % n);
        pts.push(
          new THREE.Vector3(s.pos.x + s.normal.x * o, s.pos.y + h, s.pos.z + s.normal.z * o),
        );
      }
      return pts;
    };

    // Centre line.
    trackGroup.add(
      this.makeLine(
        offsetPoints(() => 0),
        d.centerColor,
      ),
    );
    // Road edges.
    trackGroup.add(
      this.makeLine(
        offsetPoints((i) => spline.samples[i]!.width / 2),
        d.edgeColor,
      ),
    );
    trackGroup.add(
      this.makeLine(
        offsetPoints((i) => -spline.samples[i]!.width / 2),
        d.edgeColor,
      ),
    );
    // Wall boundaries (road edge + runoff margin).
    const margin = CONFIG.track.wallMargin;
    trackGroup.add(
      this.makeLine(
        offsetPoints((i) => spline.samples[i]!.width / 2 + margin),
        d.wallColor,
      ),
    );
    trackGroup.add(
      this.makeLine(
        offsetPoints((i) => -spline.samples[i]!.width / 2 - margin),
        d.wallColor,
      ),
    );

    // Checkpoint rings (checkpoint 0 is the start line; drawn larger).
    const rings: THREE.BufferGeometry[] = [];
    for (let k = 0; k < CONFIG.race.checkpointCount; k++) {
      const p = spline.getPointAt(k / CONFIG.race.checkpointCount);
      const start = k === 0;
      const geo = new THREE.RingGeometry(
        start ? d.startRingInner : d.checkpointRingInner,
        start ? d.startRingOuter : d.checkpointRingOuter,
        20,
      );
      rings.push(geo);
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({
          color: start ? d.startColor : d.checkpointColor,
          depthTest: false,
          transparent: true,
          opacity: 0.9,
          side: THREE.DoubleSide,
        }),
      );
      mesh.rotation.x = -Math.PI / 2;
      mesh.renderOrder = 998;
      mesh.position.set(p.pos.x, p.pos.y + h, p.pos.z);
      trackGroup.add(mesh);
    }

    this.trackGroup = trackGroup;
    this.group.add(trackGroup);
  }

  /** Kart body colours, parallel to the karts passed to update(). */
  setKartColors(colors: readonly number[]): void {
    // Grow/shrink the marker pool to the roster size.
    while (this.markers.length < colors.length) {
      const mesh = new THREE.Mesh(
        this.markerGeometry,
        new THREE.MeshBasicMaterial({ depthTest: false }),
      );
      mesh.renderOrder = 999;
      this.markers.push(mesh);
      this.group.add(mesh);
    }
    while (this.markers.length > colors.length) {
      const mesh = this.markers.pop()!;
      this.group.remove(mesh);
      (mesh.material as THREE.Material).dispose();
    }
    this.markers.forEach((mesh, i) => {
      (mesh.material as THREE.MeshBasicMaterial).color.setHex(
        i === 0 ? CONFIG.debug.playerMarkerColor : (colors[i] ?? CONFIG.debug.markerColor),
      );
    });
  }

  /**
   * Per-frame update: sim-position markers and the player readout. Reads
   * simulation state only; never mutates it.
   */
  update(karts: readonly Kart[], player: Kart, telemetry: DebugTelemetry | null): void {
    if (!this.group.visible) return;
    const d = CONFIG.debug;

    for (let i = 0; i < this.markers.length; i++) {
      const kart = karts[i];
      const marker = this.markers[i]!;
      if (!kart) {
        marker.visible = false;
        continue;
      }
      marker.visible = true;
      marker.position.set(kart.x, kart.y + d.markerHeight, kart.z);
      marker.rotation.y += 0.03;
    }

    if (!this.spline) return;
    const n = this.spline.nearest(player.x, player.z);
    const roadHalf = n.width / 2;
    const boundary = roadHalf + CONFIG.track.wallMargin;
    // Drivable surface under the kart, from the same function physics uses.
    const groundY = surfaceHeightAt(this.surface, n);
    const wheelGap = player.airborne ? Number.NaN : player.y - groundY;
    const fmt = (v: number): string => (Number.isNaN(v) ? '  n/a' : v.toFixed(2).padStart(6));

    const lines = [
      `t ${n.t.toFixed(4)}   lap ${telemetry ? `${telemetry.lap}/${telemetry.totalLaps}` : '-'}   cp ${
        telemetry ? `${telemetry.nextCheckpoint}/${telemetry.checkpointCount}` : '-'
      }`,
      `lateral ${n.lateral >= 0 ? '+' : ''}${n.lateral.toFixed(2)}   (edge ${roadHalf.toFixed(
        1,
      )}, wall ${boundary.toFixed(1)})`,
      `kart y ${fmt(player.y)}   road y ${fmt(n.pos.y)}   dy ${fmt(player.y - n.pos.y)}`,
      `ground y ${fmt(groundY)}   wheels-ground ${fmt(player.y - groundY)}`,
      `airborne ${player.airborne ? 'YES' : 'no '}   falling ${player.falling ? 'YES' : 'no '}   respawn ${
        player.respawning ? 'YES' : 'no '
      }`,
      `wheel gap (kart-road) ${Number.isNaN(wheelGap) ? 'airborne' : wheelGap.toFixed(3)}`,
      `nearest sample #${n.index}   speed ${player.speed.toFixed(1)}`,
    ];
    this.readout.textContent = lines.join('\n');
  }

  dispose(): void {
    this.clearTrackGroup();
    for (const mesh of this.markers) (mesh.material as THREE.Material).dispose();
    this.markers.length = 0;
    this.markerGeometry.dispose();
    this.readout.remove();
  }

  private clearTrackGroup(): void {
    if (!this.trackGroup) return;
    this.group.remove(this.trackGroup);
    this.trackGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
        obj.geometry.dispose();
        const mat = obj.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat.dispose();
      }
    });
    this.trackGroup = null;
  }

  private makeLine(points: THREE.Vector3[], color: number): THREE.Line {
    const geo = new THREE.BufferGeometry().setFromPoints(points);
    const mat = new THREE.LineBasicMaterial({
      color,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    const line = new THREE.Line(geo, mat);
    line.renderOrder = 999;
    return line;
  }
}
