import * as THREE from 'three';
import { CONFIG } from '../config';
import { makeCanvasTexture } from './canvasTexture';
import type { SceneryStyle, TrackTheme } from '../track/TrackDef';

/**
 * The M13 sky (PLAN.md §7 M13): a camera-following gradient dome with
 * the sun/moon disc and stars, plus a world-anchored far layer - drifting
 * clouds, distant hills / mesas / city skyline, searchlights, flying
 * cars and circling birds. Pure decoration: nothing here has any
 * gameplay presence, and every layer is a single mesh (instanced where
 * it repeats) so the whole sky costs ~10 draw calls.
 *
 * The visible sun sits exactly along the shadow light's direction
 * (CONFIG.renderer.sunOffset via sunDiscDirection), so shadows always
 * agree with the sky.
 */

/**
 * Direction the visible sun/moon disc sits at, as a unit vector - the
 * same CONFIG.renderer.sunOffset the Renderer's shadow light uses.
 * Pure (no THREE, no DOM) so the M13 test can pin the sun-to-light
 * angle from node.
 */
export function sunDiscDirection(): { x: number; y: number; z: number } {
  const o = CONFIG.renderer.sunOffset;
  const len = Math.hypot(o.x, o.y, o.z) || 1;
  return { x: o.x / len, y: o.y / len, z: o.z / len };
}

/** Deterministic pseudo-random in [0,1) from an integer (brand assets stay seed-free). */
function hash01(i: number): number {
  const s = Math.sin(i * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export interface SkyHandles {
  /** Add to the scene; contains both the camera-following and world groups. */
  group: THREE.Group;
  /** Per-frame: follows the camera, drifts clouds, animates the movers. */
  update: (camera: THREE.Camera, elapsed: number, dt: number) => void;
  /** Frees every geometry/material/texture this module created. */
  dispose: () => void;
}

/** Build the sky for one track style (browser only: uses canvas textures). */
export function createSky(theme: TrackTheme, style: SceneryStyle): SkyHandles {
  const sky = CONFIG.sky;
  const disposables: Array<{ dispose: () => void }> = [];
  const track = <T extends { dispose: () => void }>(d: T): T => {
    disposables.push(d);
    return d;
  };

  const group = new THREE.Group();

  // ---- Camera-following half: dome, sun/moon, stars -------------------

  const followGroup = new THREE.Group();
  group.add(followGroup);

  // Gradient dome: local-space y drives the mix, so following the camera
  // never breaks the horizon. ShaderMaterial never fogs.
  const domeGeo = track(new THREE.SphereGeometry(sky.domeRadiusU, 32, 16));
  const zenith = new THREE.Color(sky.zenithColors[style]);
  const horizon = new THREE.Color(theme.skyColor);
  const domeMat = track(
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        topColor: { value: zenith },
        bottomColor: { value: horizon },
        exponent: { value: sky.gradientExponent },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 topColor;
        uniform vec3 bottomColor;
        uniform float exponent;
        varying vec3 vDir;
        void main() {
          float h = pow(max(vDir.y, 0.0), exponent);
          gl_FragColor = vec4(mix(bottomColor, topColor, h), 1.0);
        }
      `,
    }),
  );
  const dome = new THREE.Mesh(domeGeo, domeMat);
  dome.renderOrder = -10;
  followGroup.add(dome);

  const dir = sunDiscDirection();
  const discDistance = sky.domeRadiusU * 0.94;

  if (theme.night) {
    // Moon: pale disc with a soft crater mottle (canvas, deterministic).
    const moonCanvas = document.createElement('canvas');
    moonCanvas.width = 128;
    moonCanvas.height = 128;
    const mctx = moonCanvas.getContext('2d');
    if (mctx) {
      mctx.fillStyle = '#e8ecf4';
      mctx.beginPath();
      mctx.arc(64, 64, 60, 0, Math.PI * 2);
      mctx.fill();
      mctx.fillStyle = 'rgba(160,170,190,0.5)';
      for (let i = 0; i < 7; i++) {
        const a = hash01(i) * Math.PI * 2;
        const r = hash01(i + 40) * 38;
        mctx.beginPath();
        mctx.arc(
          64 + Math.cos(a) * r,
          64 + Math.sin(a) * r,
          5 + hash01(i + 80) * 9,
          0,
          Math.PI * 2,
        );
        mctx.fill();
      }
    }
    const moonTex = track(makeCanvasTexture(moonCanvas));
    const moon = new THREE.Mesh(
      track(new THREE.CircleGeometry(sky.moonDiscRadiusU, 24)),
      track(
        new THREE.MeshBasicMaterial({
          map: moonTex,
          transparent: true,
          fog: false,
          depthWrite: false,
        }),
      ),
    );
    moon.position.set(dir.x * discDistance, dir.y * discDistance, dir.z * discDistance);
    moon.lookAt(0, 0, 0);
    moon.renderOrder = -9;
    followGroup.add(moon);

    // Stars: deterministic points on the upper hemisphere.
    const starPos = new Float32Array(sky.starCount * 3);
    for (let i = 0; i < sky.starCount; i++) {
      // Golden-angle spiral: even coverage, no clumps, no randomness.
      const y = 0.08 + 0.9 * (i / sky.starCount);
      const r = Math.sqrt(1 - y * y);
      const a = i * 2.399963;
      const d = sky.domeRadiusU * 0.96;
      starPos[i * 3] = Math.cos(a) * r * d;
      starPos[i * 3 + 1] = y * d;
      starPos[i * 3 + 2] = Math.sin(a) * r * d;
    }
    const starGeo = track(new THREE.BufferGeometry());
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
    const stars = new THREE.Points(
      starGeo,
      track(
        new THREE.PointsMaterial({
          color: 0xdde6ff,
          size: 2.2,
          sizeAttenuation: true,
          fog: false,
          depthWrite: false,
          transparent: true,
          opacity: 0.9,
        }),
      ),
    );
    stars.renderOrder = -9;
    followGroup.add(stars);
  } else {
    // Sun: bright disc plus a soft halo sprite, along the light direction.
    const haloCanvas = document.createElement('canvas');
    haloCanvas.width = 128;
    haloCanvas.height = 128;
    const hctx = haloCanvas.getContext('2d');
    if (hctx) {
      const grad = hctx.createRadialGradient(64, 64, 8, 64, 64, 62);
      grad.addColorStop(0, 'rgba(255,244,214,0.9)');
      grad.addColorStop(0.4, 'rgba(255,228,170,0.35)');
      grad.addColorStop(1, 'rgba(255,228,170,0)');
      hctx.fillStyle = grad;
      hctx.fillRect(0, 0, 128, 128);
    }
    const haloTex = track(makeCanvasTexture(haloCanvas));
    const halo = new THREE.Sprite(
      track(
        new THREE.SpriteMaterial({
          map: haloTex,
          transparent: true,
          fog: false,
          depthWrite: false,
        }),
      ),
    );
    halo.scale.set(sky.sunHaloRadiusU * 2, sky.sunHaloRadiusU * 2, 1);
    halo.position.set(dir.x * discDistance, dir.y * discDistance, dir.z * discDistance);
    halo.renderOrder = -9;
    followGroup.add(halo);

    const sun = new THREE.Mesh(
      track(new THREE.CircleGeometry(sky.sunDiscRadiusU, 24)),
      track(
        new THREE.MeshBasicMaterial({
          color: style === 'desert' ? 0xfff0c0 : 0xfff8e0,
          fog: false,
          depthWrite: false,
        }),
      ),
    );
    sun.position.set(dir.x * discDistance, dir.y * discDistance, dir.z * discDistance);
    sun.lookAt(0, 0, 0);
    sun.renderOrder = -8;
    followGroup.add(sun);
  }

  // ---- World-anchored half: clouds and the distant scenery ring -------

  const worldGroup = new THREE.Group();
  group.add(worldGroup);

  // Per-frame movers, attached by the style branches below.
  let updateNeon: ((elapsed: number) => void) | undefined;
  let updateBirds: ((elapsed: number) => void) | undefined;

  // Clouds: one instanced blob mesh, drifting around the world y axis.
  const cloudClusters = sky.cloudsPerStyle[style];
  const cloudColor = style === 'forest' ? 0xffffff : style === 'desert' ? 0xf0e2c8 : 0x2a3350;
  const cloudGeo = track(new THREE.IcosahedronGeometry(1, 0));
  const cloudMat = track(
    new THREE.MeshStandardMaterial({
      color: cloudColor,
      flatShading: true,
      roughness: 1,
      emissive: theme.night ? 0x101828 : 0x000000,
    }),
  );
  const cloudCount = cloudClusters * sky.cloudBlobCount;
  const clouds = new THREE.InstancedMesh(cloudGeo, cloudMat, Math.max(cloudCount, 1));
  clouds.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const dummy = new THREE.Object3D();
  const cloudSeeds: { angle: number; height: number; radius: number }[] = [];
  {
    let i = 0;
    for (let c = 0; c < cloudClusters; c++) {
      const angle = (c / cloudClusters) * Math.PI * 2 + hash01(c) * 0.8;
      const height =
        sky.cloudHeightMinU + hash01(c + 7) * (sky.cloudHeightMaxU - sky.cloudHeightMinU);
      const radius = sky.cloudDistanceU * (0.9 + hash01(c + 13) * 0.25);
      cloudSeeds.push({ angle, height, radius });
      for (let b = 0; b < sky.cloudBlobCount; b++) {
        const ba = angle + (hash01(i) - 0.5) * 0.14;
        const br = radius + (hash01(i + 3) - 0.5) * 18;
        const size =
          sky.cloudRadiusMinU + hash01(i + 5) * (sky.cloudRadiusMaxU - sky.cloudRadiusMinU);
        dummy.position.set(
          Math.sin(ba) * br,
          height + (hash01(i + 9) - 0.5) * 6,
          Math.cos(ba) * br,
        );
        dummy.scale.set(size * 1.4, size * 0.55, size);
        dummy.rotation.set(0, hash01(i + 11) * Math.PI, 0);
        dummy.updateMatrix();
        clouds.setMatrixAt(i, dummy.matrix);
        i++;
      }
    }
    clouds.count = i;
  }
  clouds.instanceMatrix.needsUpdate = true;
  clouds.frustumCulled = false;
  worldGroup.add(clouds);

  // Distant terrain/city ring, per style.
  if (style === 'forest') {
    // Rolling hills: fogged cones in dark greens (instanceColor variety).
    const geo = track(new THREE.ConeGeometry(0.5, 1, 6));
    const mat = track(
      new THREE.MeshStandardMaterial({ color: 0xffffff, flatShading: true, roughness: 1 }),
    );
    const hills = new THREE.InstancedMesh(geo, mat, sky.hillCount);
    const base = new THREE.Color(0x2e5d33);
    const tint = new THREE.Color();
    for (let i = 0; i < sky.hillCount; i++) {
      const a = (i / sky.hillCount) * Math.PI * 2 + hash01(i) * 0.35;
      const r = sky.hillRadiusMinU + hash01(i + 1) * (sky.hillRadiusMaxU - sky.hillRadiusMinU);
      const w = sky.hillWidthMinU + hash01(i + 2) * (sky.hillWidthMaxU - sky.hillWidthMinU);
      const h = sky.hillHeightMinU + hash01(i + 3) * (sky.hillHeightMaxU - sky.hillHeightMinU);
      dummy.position.set(Math.sin(a) * r, h / 2 - 4, Math.cos(a) * r);
      dummy.rotation.set(0, hash01(i + 4) * Math.PI, 0);
      dummy.scale.set(w, h, w);
      dummy.updateMatrix();
      hills.setMatrixAt(i, dummy.matrix);
      tint.copy(base).offsetHSL(0, 0, (hash01(i + 5) - 0.5) * 0.12);
      hills.setColorAt(i, tint);
    }
    hills.instanceMatrix.needsUpdate = true;
    if (hills.instanceColor) hills.instanceColor.needsUpdate = true;
    worldGroup.add(hills);
  } else if (style === 'desert') {
    // Mesas: flat-topped ochre cylinders, fogged.
    const geo = track(new THREE.CylinderGeometry(0.36, 0.5, 1, 7));
    const mat = track(
      new THREE.MeshStandardMaterial({ color: 0xffffff, flatShading: true, roughness: 1 }),
    );
    const mesas = new THREE.InstancedMesh(geo, mat, sky.mesaCount);
    const base = new THREE.Color(0xb07848);
    const tint = new THREE.Color();
    for (let i = 0; i < sky.mesaCount; i++) {
      const a = (i / sky.mesaCount) * Math.PI * 2 + hash01(i) * 0.4;
      const r = sky.mesaRadiusMinU + hash01(i + 1) * (sky.mesaRadiusMaxU - sky.mesaRadiusMinU);
      const w = sky.mesaWidthMinU + hash01(i + 2) * (sky.mesaWidthMaxU - sky.mesaWidthMinU);
      const h = sky.mesaHeightMinU + hash01(i + 3) * (sky.mesaHeightMaxU - sky.mesaHeightMinU);
      dummy.position.set(Math.sin(a) * r, h / 2 - 2, Math.cos(a) * r);
      dummy.rotation.set(0, hash01(i + 4) * Math.PI, 0);
      dummy.scale.set(w, h, w);
      dummy.updateMatrix();
      mesas.setMatrixAt(i, dummy.matrix);
      tint.copy(base).offsetHSL(0, 0, (hash01(i + 5) - 0.5) * 0.1);
      mesas.setColorAt(i, tint);
    }
    mesas.instanceMatrix.needsUpdate = true;
    if (mesas.instanceColor) mesas.instanceColor.needsUpdate = true;
    worldGroup.add(mesas);
  } else {
    // Neon skyline: dark towers with an emissive window grid. Beyond the
    // fog band, so the material ignores fog and leans on emissive.
    const windowCanvas = document.createElement('canvas');
    windowCanvas.width = sky.skylineWindowCols * 8;
    windowCanvas.height = sky.skylineWindowRows * 8;
    const wctx = windowCanvas.getContext('2d');
    if (wctx) {
      wctx.fillStyle = '#05060c';
      wctx.fillRect(0, 0, windowCanvas.width, windowCanvas.height);
      const warm = cssOf(theme.accentColor);
      for (let col = 0; col < sky.skylineWindowCols; col++) {
        for (let row = 0; row < sky.skylineWindowRows; row++) {
          const lit = hash01(col * 31 + row * 7) < sky.skylineLitFraction;
          if (!lit) continue;
          wctx.fillStyle = hash01(col * 13 + row * 3) < 0.3 ? warm : '#9fd8ff';
          wctx.fillRect(col * 8 + 2, row * 8 + 2, 4, 4);
        }
      }
    }
    const windowTex = track(makeCanvasTexture(windowCanvas));
    windowTex.magFilter = THREE.NearestFilter;
    const geo = track(new THREE.BoxGeometry(1, 1, 1));
    const mat = track(
      new THREE.MeshStandardMaterial({
        color: 0x0a0c16,
        emissive: 0xffffff,
        emissiveMap: windowTex,
        // M16: the window grid covers whole tower faces; keep it below
        // the bloom threshold so the skyline reads as lit windows
        // instead of a glowing wall (Neon Skyway glare fix).
        emissiveIntensity: 0.7,
        roughness: 0.6,
        fog: false,
      }),
    );
    const towers = new THREE.InstancedMesh(geo, mat, sky.skylineCount);
    for (let i = 0; i < sky.skylineCount; i++) {
      const a = (i / sky.skylineCount) * Math.PI * 2 + hash01(i) * 0.3;
      const r =
        sky.skylineRadiusMinU + hash01(i + 1) * (sky.skylineRadiusMaxU - sky.skylineRadiusMinU);
      const w =
        sky.skylineWidthMinU + hash01(i + 2) * (sky.skylineWidthMaxU - sky.skylineWidthMinU);
      const h =
        sky.skylineHeightMinU + hash01(i + 3) * (sky.skylineHeightMaxU - sky.skylineHeightMinU);
      dummy.position.set(Math.sin(a) * r, h / 2 - 6, Math.cos(a) * r);
      dummy.rotation.set(0, hash01(i + 4) * Math.PI, 0);
      dummy.scale.set(w, h, w * (0.7 + hash01(i + 6) * 0.6));
      dummy.updateMatrix();
      towers.setMatrixAt(i, dummy.matrix);
    }
    towers.instanceMatrix.needsUpdate = true;
    worldGroup.add(towers);

    // Searchlights: additive beams sweeping the sky.
    const beamGeo = track(
      new THREE.CylinderGeometry(
        sky.searchlightTipRadiusU,
        sky.searchlightBaseRadiusU,
        sky.searchlightLengthU,
        8,
        1,
        true,
      ),
    );
    const beamMat = track(
      new THREE.MeshBasicMaterial({
        color: 0xbfd4ff,
        transparent: true,
        opacity: 0.12,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
        side: THREE.DoubleSide,
      }),
    );
    const beams: THREE.Mesh[] = [];
    for (let i = 0; i < sky.searchlightCount; i++) {
      const beam = new THREE.Mesh(beamGeo, beamMat);
      const a = (i / sky.searchlightCount) * Math.PI * 2;
      beam.userData.base = {
        x: Math.sin(a) * 190,
        z: Math.cos(a) * 190,
        phase: hash01(i) * Math.PI * 2,
      };
      beams.push(beam);
      worldGroup.add(beam);
    }

    // Flying cars: instanced emissive boxes orbiting the city.
    const carGeo = track(new THREE.BoxGeometry(2.2, 0.7, 1.1));
    const carMat = track(
      new THREE.MeshStandardMaterial({
        color: 0x11131e,
        emissive: theme.accentColor,
        // M16: glowing traffic, trimmed from 1.6 with the bloom retune.
        emissiveIntensity: 1.3,
        fog: false,
      }),
    );
    const cars = new THREE.InstancedMesh(carGeo, carMat, sky.flyingCarCount);
    cars.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    cars.frustumCulled = false;
    const carSeeds = Array.from({ length: sky.flyingCarCount }, (_, i) => ({
      angle: hash01(i) * Math.PI * 2,
      height:
        sky.flyingCarHeightMinU +
        hash01(i + 2) * (sky.flyingCarHeightMaxU - sky.flyingCarHeightMinU),
      radius: sky.flyingCarRadiusU * (0.85 + hash01(i + 4) * 0.35),
      speed: (hash01(i + 6) < 0.5 ? -1 : 1) * sky.flyingCarSpeedU,
    }));
    worldGroup.add(cars);

    // ---- Per-frame movers ------------------------------------------------
    updateNeon = (elapsed: number): void => {
      for (const beam of beams) {
        const base = beam.userData.base as { x: number; z: number; phase: number };
        const sweep =
          Math.sin(elapsed * sky.searchlightSweepHz * Math.PI * 2 + base.phase) *
          sky.searchlightSweepRad;
        const heading = Math.atan2(-base.x, -base.z) + sweep;
        // Stand at the base, lean from vertical towards the heading; the
        // sweep swings the lean around like a real searchlight.
        beam.rotation.set(0, 0, 0);
        beam.rotateY(heading);
        beam.rotateX(sky.searchlightTiltRad);
        beam.position.set(
          base.x,
          (sky.searchlightLengthU / 2) * Math.cos(sky.searchlightTiltRad),
          base.z,
        );
      }
      carSeeds.forEach((seed, i) => {
        const a = seed.angle + (elapsed * seed.speed) / seed.radius;
        dummy.position.set(Math.sin(a) * seed.radius, seed.height, Math.cos(a) * seed.radius);
        dummy.rotation.set(0, a + Math.PI / 2, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        cars.setMatrixAt(i, dummy.matrix);
      });
      cars.instanceMatrix.needsUpdate = true;
    };
  }

  // Desert birds: instanced tiny cones circling overhead, flapping.
  if (style === 'desert') {
    const birdGeo = track(new THREE.ConeGeometry(0.35, 1.4, 4));
    const birdMat = track(new THREE.MeshStandardMaterial({ color: 0x2c2620, roughness: 1 }));
    const birds = new THREE.InstancedMesh(birdGeo, birdMat, sky.birdCount);
    birds.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    birds.frustumCulled = false;
    worldGroup.add(birds);
    const seeds = Array.from({ length: sky.birdCount }, (_, i) => ({
      angle: hash01(i) * Math.PI * 2,
      phase: hash01(i + 3) * Math.PI * 2,
      radius: sky.birdCircleRadiusU * (0.8 + hash01(i + 6) * 0.5),
    }));
    updateBirds = (elapsed: number): void => {
      seeds.forEach((seed, i) => {
        const a = seed.angle + elapsed * sky.birdTurnsPerSec * Math.PI * 2;
        dummy.position.set(
          Math.sin(a) * seed.radius,
          sky.birdCircleHeightU + Math.sin(elapsed * 0.7 + seed.phase) * 2,
          Math.cos(a) * seed.radius,
        );
        dummy.rotation.set(Math.PI / 2, a + Math.PI / 2, 0);
        // Wing flap: the body bobs lengthwise.
        dummy.scale.set(
          1,
          0.55 + 0.45 * Math.abs(Math.sin(elapsed * sky.birdFlapHz * Math.PI * 2 + seed.phase)),
          1,
        );
        dummy.updateMatrix();
        birds.setMatrixAt(i, dummy.matrix);
      });
      birds.instanceMatrix.needsUpdate = true;
    };
  }

  let cloudAngle = 0;
  const update = (camera: THREE.Camera, elapsed: number, dt: number): void => {
    followGroup.position.copy(camera.position);
    cloudAngle += dt * sky.cloudDriftTurnsPerSec * Math.PI * 2;
    clouds.rotation.y = cloudAngle;
    if (updateNeon) updateNeon(elapsed);
    if (updateBirds) updateBirds(elapsed);
  };

  const dispose = (): void => {
    for (const d of disposables) d.dispose();
  };

  return { group, update, dispose };
}

function cssOf(hex: number): string {
  return `#${hex.toString(16).padStart(6, '0')}`;
}
