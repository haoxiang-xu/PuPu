/* Beam faces for room members, after the "beam" variant of Boring Avatars
   (https://github.com/boringdesigners/boring-avatars, MIT License,
   Copyright (c) 2021 boringdesigners). Ported here so the room tiles need
   no ES-module dependency; the layout maths follows the original.

   A face comes from a seed string alone: the same seed always draws the
   same face. The tile around it clips the corners, so no mask is drawn. */

const SIZE = 36;

/* A palette that sits on both the light and the dark shell. */
export const BEAM_COLORS = ["#5b8def", "#f2a65a", "#ef6f6c", "#7ac8a3", "#2e2e3a"];

const hashCode = (name) => {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash << 5) - hash + name.charCodeAt(i);
    hash &= hash;
  }
  return Math.abs(hash);
};
const digit = (n, place) => Math.floor((n / 10 ** place) % 10);
const even = (n, place) => !(digit(n, place) % 2);
const unit = (n, range, place) => {
  const value = n % range;
  return place && digit(n, place) % 2 === 0 ? -value : value;
};
const pick = (n, colors) => colors[n % colors.length];
const contrast = (hex) => {
  const h = hex.replace("#", "");
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 >= 128 ? "#000000" : "#FFFFFF";
};

export const beamFace = (seed, colors = BEAM_COLORS) => {
  const n = hashCode(String(seed || ""));
  const wrapperColor = pick(n, colors);
  const tx0 = unit(n, 10, 1);
  const tx = tx0 < 5 ? tx0 + SIZE / 9 : tx0;
  const ty0 = unit(n, 10, 2);
  const ty = ty0 < 5 ? ty0 + SIZE / 9 : ty0;
  return {
    wrapperColor,
    faceColor: contrast(wrapperColor),
    backgroundColor: pick(n + 13, colors),
    wrapperTranslateX: tx,
    wrapperTranslateY: ty,
    wrapperRotate: unit(n, 360),
    wrapperScale: 1 + unit(n, SIZE / 12) / 10,
    isMouthOpen: even(n, 2),
    isCircle: even(n, 1),
    eyeSpread: unit(n, 5),
    mouthSpread: unit(n, 3),
    faceRotate: unit(n, 10, 3),
    faceTranslateX: tx > SIZE / 6 ? tx / 2 : unit(n, 8, 1),
    faceTranslateY: ty > SIZE / 6 ? ty / 2 : unit(n, 7, 2),
  };
};

export const BeamFace = ({ seed, size = 28 }) => {
  const f = beamFace(seed);
  return (
    <svg
      data-testid="room-beam-face"
      data-seed={seed}
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      style={{ display: "block" }}
    >
      <rect width={SIZE} height={SIZE} fill={f.backgroundColor} />
      <rect
        x="0"
        y="0"
        width={SIZE}
        height={SIZE}
        transform={`translate(${f.wrapperTranslateX} ${f.wrapperTranslateY}) rotate(${f.wrapperRotate} ${SIZE / 2} ${SIZE / 2}) scale(${f.wrapperScale})`}
        fill={f.wrapperColor}
        rx={f.isCircle ? SIZE : SIZE / 6}
      />
      <g transform={`translate(${f.faceTranslateX} ${f.faceTranslateY}) rotate(${f.faceRotate} ${SIZE / 2} ${SIZE / 2})`}>
        {f.isMouthOpen ? (
          <path
            d={`M15 ${19 + f.mouthSpread}c2 1 4 1 6 0`}
            stroke={f.faceColor}
            fill="none"
            strokeLinecap="round"
          />
        ) : (
          <path d={`M13,${19 + f.mouthSpread} a1,0.75 0 0,0 10,0`} fill={f.faceColor} />
        )}
        <rect x={14 - f.eyeSpread} y={14} width={1.5} height={2} rx={1} fill={f.faceColor} />
        <rect x={20 + f.eyeSpread} y={14} width={1.5} height={2} rx={1} fill={f.faceColor} />
      </g>
    </svg>
  );
};
