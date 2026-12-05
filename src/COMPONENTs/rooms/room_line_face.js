/* Line faces for room members: "Line Face" by DiceBear
   (https://www.dicebear.com), CC0 1.0. The style's parts come from
   line_face_style.json, copied unchanged from @dicebear/styles 11.2.0;
   this file composes them, so the tiles need no @dicebear/core (an ES
   module the test runner cannot load).

   A face comes from a seed string alone: the same seed always draws the
   same eyes, nose, mouth and hue. Each seed has its own hue, pale on the
   light shell and deep on the dark one. The tile around it clips the
   corners. */
import LINE_FACE_STYLE from "./line_face_style.json";

const fnv1a = (text) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

const mulberry32 = (seed) => {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export const LINE_FACE_PALETTE = {
  light: { saturation: 30, lightness: 88, ink: "#2a2a2a" },
  dark: { saturation: 18, lightness: 24, ink: "#e6e4df" },
};

const pickOne = (rand, list) => list[Math.floor(rand() * list.length)];

/* The parts and hue for a seed. */
export const lineFace = (seed) => {
  const rand = mulberry32(fnv1a(String(seed ?? "")));
  const { components } = LINE_FACE_STYLE;
  const parts = {};
  Object.keys(components).forEach((name) => {
    parts[name] = pickOne(rand, Object.keys(components[name].variants));
  });
  const rot = components.mouth.rotate;
  const steps = [];
  for (let r = rot.min; r <= rot.max; r += rot.step) steps.push(r);
  parts.mouthRotate = pickOne(rand, steps);
  parts.hue = Math.floor(rand() * 360);
  return parts;
};

const camel = (key) => key.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());

export const LineFace = ({ seed, size = 28, isDark = false }) => {
  const face = lineFace(seed);
  const pal = isDark ? LINE_FACE_PALETTE.dark : LINE_FACE_PALETTE.light;
  const { canvas, components } = LINE_FACE_STYLE;
  return (
    <svg
      data-testid="room-avatar-face"
      data-seed={seed}
      viewBox={`0 0 ${canvas.width} ${canvas.height}`}
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      style={{ display: "block" }}
    >
      <rect
        width={canvas.width}
        height={canvas.height}
        fill={`hsl(${face.hue}, ${pal.saturation}%, ${pal.lightness}%)`}
      />
      {canvas.elements.map((slot) => {
        const comp = components[slot.name];
        const variant = comp.variants[face[slot.name]];
        let transform = slot.attributes.transform;
        if (slot.name === "mouth" && face.mouthRotate) {
          transform += ` rotate(${face.mouthRotate} ${comp.width / 2} ${comp.height / 2})`;
        }
        return (
          <g key={slot.name} transform={transform}>
            {variant.elements.map((el, i) => {
              const props = {};
              Object.entries(el.attributes || {}).forEach(([key, value]) => {
                // A colour slot ({type: "color"}) is the ink.
                props[camel(key)] = value && typeof value === "object" ? pal.ink : value;
              });
              return <path key={i} {...props} />;
            })}
          </g>
        );
      })}
    </svg>
  );
};
