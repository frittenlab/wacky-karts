/**
 * Band-limited pulse-wave coefficients for WebAudio PeriodicWave (M10).
 *
 * WebAudio has a built-in square oscillator (50% duty); the classic 8-bit
 * 12.5% and 25% duty pulses need custom Fourier series. The maths here is
 * pure and unit-tested; music.ts and sfx.ts only bake the coefficients
 * into PeriodicWave objects.
 */

/**
 * Harmonics per pulse wave. 48 keeps aliasing inaudible for the pitch
 * range the songs use (all fundamentals are below ~1 kHz, and 48 x 1 kHz
 * stays under the Nyquist frequency at any sample rate >= 96 kHz; the
 * weakest harmonics are already at -60 dB by then).
 */
export const PULSE_HARMONICS = 48;

/**
 * Real/imag coefficient arrays for a pulse wave with the given duty cycle
 * (0..1): +1 for the middle `duty` fraction of the period, -1 around it
 * (a centred, even pulse, so the series is pure cosine):
 *
 *     a_n = (4 / (n pi)) * sin(n * pi * duty)
 *
 * The DC term (index 0) stays 0: the wave's mean (2*duty - 1) is
 * inaudible and only wastes headroom.
 */
export function pulseCoefficients(
  duty: number,
  harmonics: number = PULSE_HARMONICS,
): { real: Float32Array; imag: Float32Array } {
  const real = new Float32Array(harmonics + 1);
  const imag = new Float32Array(harmonics + 1);
  for (let n = 1; n <= harmonics; n++) {
    real[n] = (4 / (n * Math.PI)) * Math.sin(n * Math.PI * duty);
  }
  return { real, imag };
}
