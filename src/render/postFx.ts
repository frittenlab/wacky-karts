import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { CONFIG } from '../config';

/**
 * M15 Phase D per-track post effects: the Dune Canyon heat haze (a
 * subtle screen-space distortion masked to the horizon band) and the
 * boost radial blur (samples pulled toward the screen centre while the
 * player boosts). Both run on the tone-mapped LDR image after the
 * OutputPass, before FXAA.
 */

/** Heat haze: sinusoidal UV distortion under a horizon-band mask. */
export function createHeatHazePass(): ShaderPass {
  const h = CONFIG.graphics.heatHaze;
  return new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      time: { value: 0 },
      amplitude: { value: h.amplitudeUv },
      frequency: { value: h.frequency },
      speed: { value: h.speed },
      maskTop: { value: h.maskTop },
      maskFalloff: { value: h.maskFalloff },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tDiffuse;
      uniform float time;
      uniform float amplitude;
      uniform float frequency;
      uniform float speed;
      uniform float maskTop;
      uniform float maskFalloff;
      varying vec2 vUv;
      void main() {
        // Full effect below maskTop, fading out over maskFalloff above:
        // shimmer the ground and the horizon, leave the sky steady.
        float mask = 1.0 - smoothstep(maskTop, maskTop + maskFalloff, vUv.y);
        vec2 uv = vUv;
        float phase = uv.y * frequency + time * speed * 6.28318;
        uv.x += sin(phase) * amplitude * mask;
        uv.y += cos(phase * 1.3) * amplitude * 0.4 * mask;
        gl_FragColor = texture2D(tDiffuse, uv);
      }
    `,
  });
}

/** Radial blur: streaks radiating from the screen centre while boosting. */
export function createRadialBlurPass(): ShaderPass {
  const b = CONFIG.graphics.boostBlur;
  return new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      strength: { value: 0 },
      center: { value: [0.5, 0.55] },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      #define SAMPLES ${Math.max(2, Math.round(b.samples))}
      uniform sampler2D tDiffuse;
      uniform float strength;
      uniform vec2 center;
      varying vec2 vUv;
      void main() {
        if (strength < 0.003) {
          gl_FragColor = texture2D(tDiffuse, vUv);
          return;
        }
        vec2 dir = vUv - center;
        float dist = length(dir);
        // Pull samples toward the centre: edges streak, the centre stays.
        vec4 sum = texture2D(tDiffuse, vUv);
        float total = 1.0;
        for (int i = 1; i < SAMPLES; i++) {
          float t = float(i) / float(SAMPLES);
          float w = 1.0 - t;
          sum += texture2D(tDiffuse, vUv - dir * t * strength * min(dist * 2.0, 1.0)) * w;
          total += w;
        }
        gl_FragColor = sum / total;
      }
    `,
  });
}
