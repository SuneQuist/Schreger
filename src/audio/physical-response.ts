import { courseOffset, materialPreset, type PhysicalSettings } from '../core/physical';

// The winding affects the excitation, losses and drag in different proportions.
// These and the material curves are relative acoustic controls, not SI units.
const winding = {
  round: { bright: 1.09, loss: .94, drag: 1.16 },
  half:  { bright: .91, loss: 1.21, drag: .72 },
  flat:  { bright: .72, loss: 1.58, drag: .39 },
  plain: { bright: 1.03, loss: .86, drag: .27 }
};

// Per strike, before any sample processing. Course zero is the played string.
// Compensate changes to mass, length and tension at the fundamental, allowing
// dispersion, transient stretch and decay to change without retuning the note.
export function physicalResponse(p: PhysicalSettings, course: number) {
  const b = course ? p.companion : undefined;
  const m = !b || b.material === 'custom' ? p.material : materialPreset(b.material);
  const c = p.contact, s = p.strings, w = winding[s.winding];
  const spread = b ? courseOffset(course - 1, b.count) : 0;
  const interval = b?.interval ?? 0;
  const gauge = 2 ** ((s.gauge - 50) / 115 - interval / 22);
  const tension = 2 ** ((s.tension - 50) / 75);
  const length = s.scale / 34;
  const mass = (.48 + .008 * m.density) * length * gauge * gauge;
  const hardness = 2 ** ((m.hardness + c.hardness - 100) / 95);
  const roughness = (.14 + m.roughness / 57) * w.drag;
  const resonance = 2 ** ((m.resonance - 50) / 75);
  const contactTime = 2 ** ((c.duration - 50) / 37) / hardness;
  // Thinner partners are easier to displace, up to the tension limit.
  const mobility = 1 / Math.sqrt(Math.max(.22, mass * tension));
  const displacement = (.33 + c.displacement / 75) * mobility ** .48;
  const noise = b ? b.noise / 100 : 1;
  return {
    b, interval, spread,
    detune: b ? b.detune + 3.5 * spread : 0,
    modes: p.quality === 'eco' ? 9 : p.quality === 'high' ? 30 : 18,
    dispersion: (m.inharmonicity / 50) ** 2 * 2 ** ((m.stiffness - 50) / 34) *
      (gauge / length) ** 2 / tension,
    displacement, roughness, tension,
    pitchRise: Math.min(2.4, displacement / Math.sqrt(tension)),
    // Upper-mode losses are independent of upper-mode excitation.
    damping: 2 ** ((m.damping - 50) / 34) / (resonance * Math.sqrt(length)),
    internalLoss: 26 * (m.damping / 100) ** 10,
    highLoss: 2 ** ((m.decay - 50) / 16) * w.loss / resonance,
    brightness: (m.harmonics - 50) * .006 + (hardness - 1) * .24 + (w.bright - 1) * .45,
    partialGain: (m.harmonics / 50) * w.bright,
    pickup: Math.PI * (.045 + .408 * s.pickup / 100),
    sympathy: s.sympathy / 30 * resonance,
    clearance: .026 * 2 ** ((s.action - 50) / 27),
    fretGain: c.impact / 50 * Math.sqrt(hardness) * (b ? Math.sqrt(noise) : 1),
    rise: contactTime,
    contact: noise * Math.sqrt(hardness),
    scrape: noise * roughness,
    release: noise * (c.releaseNoise / 100) * roughness,
    noisePitch: hardness * 2 ** ((c.brightness - 50) / 42),
    noiseTime: Math.sqrt(contactTime) * 2 ** ((c.tail - 50) / 31)
  };
}
