import type { Zodiac } from '../../../data/songs.js';

export interface ZodiacNode {
  readonly x: number;
  readonly y: number;
  /** node 마다 실제 겉보기 등급. 작을수록 밝다. */
  readonly magnitude: number;
  /** node 마다 실제 분광형. 별빛 색을 정한다. */
  readonly spectralClass: SpectralClass;
}

/**
 * node 는 긴 변을 1 로 정규화한 좌표(동쪽이 왼쪽, 북쪽이 위), edge 는 node index 쌍이다.
 * edge 목록은 첫 edge 를 빼면 한쪽 끝이 앞에서 이미 나온 node 이도록 이어진다.
 */
export interface ZodiacFigure {
  nodes: readonly ZodiacNode[];
  edges: readonly (readonly [from: number, to: number])[];
  mainNodeIndex: number;
  accentNodeIndices: readonly number[];
}

export type SpectralClass = 'B' | 'A' | 'F' | 'G' | 'K' | 'M';

// 실제 주요 별의 적경·적위를 국소 투영한 값이다. 물병자리 물병 부분(γ·η·π)만 ζ 기준 1.6배 벌렸다.
export const ZODIAC_FIGURES: Readonly<Record<Zodiac, ZodiacFigure>> = {
  // 41 Ari, Hamal, Sheratan, Mesarthim
  aries: {
    nodes: [
      {
        x: 0.0,
        y: 0.0,
        magnitude: 3.6,
        spectralClass: 'B',
      },
      {
        x: 0.758,
        y: 0.293,
        magnitude: 2.0,
        spectralClass: 'K',
      },
      {
        x: 0.98,
        y: 0.497,
        magnitude: 2.65,
        spectralClass: 'A',
      },
      {
        x: 1.0,
        y: 0.615,
        magnitude: 3.9,
        spectralClass: 'A',
      },
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
    ],
    mainNodeIndex: 1,
    accentNodeIndices: [1],
  },
  // Elnath, eps, delta, gamma, theta2, Aldebaran, zeta, lambda, omicron
  taurus: {
    nodes: [
      {
        x: 0.085,
        y: 0.0,
        magnitude: 1.65,
        spectralClass: 'B',
      },
      {
        x: 0.52,
        y: 0.3,
        magnitude: 3.5,
        spectralClass: 'K',
      },
      {
        x: 0.563,
        y: 0.352,
        magnitude: 3.8,
        spectralClass: 'K',
      },
      {
        x: 0.586,
        y: 0.413,
        magnitude: 3.65,
        spectralClass: 'K',
      },
      {
        x: 0.519,
        y: 0.405,
        magnitude: 3.4,
        spectralClass: 'A',
      },
      {
        x: 0.465,
        y: 0.385,
        magnitude: 0.85,
        spectralClass: 'K',
      },
      {
        x: 0.0,
        y: 0.238,
        magnitude: 3.0,
        spectralClass: 'B',
      },
      {
        x: 0.73,
        y: 0.513,
        magnitude: 3.4,
        spectralClass: 'B',
      },
      {
        x: 1.0,
        y: 0.623,
        magnitude: 3.6,
        spectralClass: 'G',
      },
    ],
    edges: [
      [5, 4],
      [4, 3],
      [3, 2],
      [2, 1],
      [1, 0],
      [5, 6],
      [3, 7],
      [7, 8],
    ],
    mainNodeIndex: 5,
    accentNodeIndices: [5, 0],
  },
  // Castor, Pollux, tau, eps, mu, eta, iota, delta, zeta, Alhena
  gemini: {
    nodes: [
      {
        x: 0.118,
        y: 0.0,
        magnitude: 1.6,
        spectralClass: 'A',
      },
      {
        x: 0.0,
        y: 0.187,
        magnitude: 1.15,
        spectralClass: 'K',
      },
      {
        x: 0.378,
        y: 0.08,
        magnitude: 4.4,
        spectralClass: 'K',
      },
      {
        x: 0.679,
        y: 0.328,
        magnitude: 3.0,
        spectralClass: 'G',
      },
      {
        x: 0.91,
        y: 0.455,
        magnitude: 2.9,
        spectralClass: 'M',
      },
      {
        x: 1.0,
        y: 0.455,
        magnitude: 3.3,
        spectralClass: 'M',
      },
      {
        x: 0.216,
        y: 0.198,
        magnitude: 3.8,
        spectralClass: 'K',
      },
      {
        x: 0.279,
        y: 0.48,
        magnitude: 3.5,
        spectralClass: 'F',
      },
      {
        x: 0.456,
        y: 0.549,
        magnitude: 3.9,
        spectralClass: 'G',
      },
      {
        x: 0.747,
        y: 0.751,
        magnitude: 1.9,
        spectralClass: 'A',
      },
    ],
    edges: [
      [0, 2],
      [2, 3],
      [3, 4],
      [4, 5],
      [2, 6],
      [6, 1],
      [1, 7],
      [7, 8],
      [8, 9],
    ],
    mainNodeIndex: 1,
    accentNodeIndices: [1, 0],
  },
  // iota, gamma, delta, Acubens, Altarf
  cancer: {
    nodes: [
      {
        x: 0.143,
        y: 0.0,
        magnitude: 4.0,
        spectralClass: 'G',
      },
      {
        x: 0.184,
        y: 0.373,
        magnitude: 4.65,
        spectralClass: 'A',
      },
      {
        x: 0.167,
        y: 0.542,
        magnitude: 3.9,
        spectralClass: 'K',
      },
      {
        x: 0.0,
        y: 0.864,
        magnitude: 4.25,
        spectralClass: 'A',
      },
      {
        x: 0.507,
        y: 1.0,
        magnitude: 3.5,
        spectralClass: 'K',
      },
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [2, 4],
    ],
    mainNodeIndex: 4,
    accentNodeIndices: [4],
  },
  // eps, mu, zeta, Algieba, eta, Regulus, Chertan, Denebola, Zosma
  leo: {
    nodes: [
      {
        x: 1.0,
        y: 0.077,
        magnitude: 3.0,
        spectralClass: 'G',
      },
      {
        x: 0.944,
        y: 0.0,
        magnitude: 3.9,
        spectralClass: 'K',
      },
      {
        x: 0.75,
        y: 0.089,
        magnitude: 3.4,
        spectralClass: 'F',
      },
      {
        x: 0.723,
        y: 0.212,
        magnitude: 2.0,
        spectralClass: 'K',
      },
      {
        x: 0.826,
        y: 0.318,
        magnitude: 3.5,
        spectralClass: 'A',
      },
      {
        x: 0.817,
        y: 0.482,
        magnitude: 1.35,
        spectralClass: 'B',
      },
      {
        x: 0.283,
        y: 0.363,
        magnitude: 3.3,
        spectralClass: 'A',
      },
      {
        x: 0.0,
        y: 0.393,
        magnitude: 2.1,
        spectralClass: 'A',
      },
      {
        x: 0.284,
        y: 0.188,
        magnitude: 2.55,
        spectralClass: 'A',
      },
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
      [5, 6],
      [6, 7],
      [7, 8],
      [8, 3],
    ],
    mainNodeIndex: 5,
    accentNodeIndices: [5, 7, 3],
  },
  // Zavijava, Zaniah, Porrima, Minelauva, Vindemiatrix, Spica, Heze, iota, mu
  virgo: {
    nodes: [
      {
        x: 1.0,
        y: 0.213,
        magnitude: 3.6,
        spectralClass: 'F',
      },
      {
        x: 0.83,
        y: 0.27,
        magnitude: 3.9,
        spectralClass: 'A',
      },
      {
        x: 0.704,
        y: 0.288,
        magnitude: 2.7,
        spectralClass: 'F',
      },
      {
        x: 0.623,
        y: 0.175,
        magnitude: 3.4,
        spectralClass: 'M',
      },
      {
        x: 0.585,
        y: 0.0,
        magnitude: 2.8,
        spectralClass: 'G',
      },
      {
        x: 0.452,
        y: 0.513,
        magnitude: 0.97,
        spectralClass: 'B',
      },
      {
        x: 0.397,
        y: 0.268,
        magnitude: 3.4,
        spectralClass: 'A',
      },
      {
        x: 0.157,
        y: 0.394,
        magnitude: 4.1,
        spectralClass: 'F',
      },
      {
        x: 0.0,
        y: 0.386,
        magnitude: 3.9,
        spectralClass: 'F',
      },
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [2, 5],
      [3, 6],
      [6, 7],
      [7, 8],
    ],
    mainNodeIndex: 5,
    accentNodeIndices: [5],
  },
  // Zubeneschamali, Zubenelgenubi, Zubenelakrab, sigma, upsilon
  libra: {
    nodes: [
      {
        x: 0.253,
        y: 0.0,
        magnitude: 2.6,
        spectralClass: 'B',
      },
      {
        x: 0.583,
        y: 0.355,
        magnitude: 2.75,
        spectralClass: 'A',
      },
      {
        x: 0.019,
        y: 0.289,
        magnitude: 3.9,
        spectralClass: 'K',
      },
      {
        x: 0.416,
        y: 0.848,
        magnitude: 3.3,
        spectralClass: 'M',
      },
      {
        x: 0.0,
        y: 1.0,
        magnitude: 3.6,
        spectralClass: 'K',
      },
    ],
    edges: [
      [0, 1],
      [0, 2],
      [1, 2],
      [1, 3],
      [2, 4],
    ],
    mainNodeIndex: 0,
    accentNodeIndices: [0, 1],
  },
  // Acrab, Dschubba, pi, sigma, Antares, tau, eps, mu1, zeta2, eta, Sargas, kappa, Shaula
  scorpio: {
    nodes: [
      {
        x: 0.882,
        y: 0.0,
        magnitude: 2.6,
        spectralClass: 'B',
      },
      {
        x: 0.929,
        y: 0.12,
        magnitude: 2.3,
        spectralClass: 'B',
      },
      {
        x: 0.942,
        y: 0.269,
        magnitude: 2.9,
        spectralClass: 'B',
      },
      {
        x: 0.739,
        y: 0.247,
        magnitude: 2.9,
        spectralClass: 'B',
      },
      {
        x: 0.665,
        y: 0.283,
        magnitude: 1.0,
        spectralClass: 'M',
      },
      {
        x: 0.606,
        y: 0.359,
        magnitude: 2.8,
        spectralClass: 'B',
      },
      {
        x: 0.476,
        y: 0.618,
        magnitude: 2.3,
        spectralClass: 'K',
      },
      {
        x: 0.46,
        y: 0.778,
        magnitude: 3.0,
        spectralClass: 'B',
      },
      {
        x: 0.435,
        y: 0.962,
        magnitude: 3.6,
        spectralClass: 'K',
      },
      {
        x: 0.276,
        y: 1.0,
        magnitude: 3.3,
        spectralClass: 'F',
      },
      {
        x: 0.047,
        y: 0.99,
        magnitude: 1.85,
        spectralClass: 'F',
      },
      {
        x: 0.0,
        y: 0.82,
        magnitude: 2.4,
        spectralClass: 'B',
      },
      {
        x: 0.081,
        y: 0.738,
        magnitude: 1.6,
        spectralClass: 'B',
      },
    ],
    edges: [
      [0, 1],
      [1, 2],
      [1, 3],
      [3, 4],
      [4, 5],
      [5, 6],
      [6, 7],
      [7, 8],
      [8, 9],
      [9, 10],
      [10, 11],
      [11, 12],
    ],
    mainNodeIndex: 4,
    accentNodeIndices: [4, 12],
  },
  // Alnasl, Kaus Media, Kaus Australis, Kaus Borealis, phi, Nunki, tau, Ascella
  sagittarius: {
    nodes: [
      {
        x: 1.0,
        y: 0.377,
        magnitude: 2.95,
        spectralClass: 'K',
      },
      {
        x: 0.752,
        y: 0.333,
        magnitude: 2.7,
        spectralClass: 'K',
      },
      {
        x: 0.7,
        y: 0.676,
        magnitude: 1.8,
        spectralClass: 'B',
      },
      {
        x: 0.638,
        y: 0.0,
        magnitude: 2.8,
        spectralClass: 'K',
      },
      {
        x: 0.348,
        y: 0.118,
        magnitude: 3.2,
        spectralClass: 'B',
      },
      {
        x: 0.191,
        y: 0.066,
        magnitude: 2.05,
        spectralClass: 'B',
      },
      {
        x: 0.0,
        y: 0.17,
        magnitude: 3.3,
        spectralClass: 'K',
      },
      {
        x: 0.071,
        y: 0.337,
        magnitude: 2.6,
        spectralClass: 'A',
      },
    ],
    edges: [
      [0, 1],
      [0, 2],
      [1, 2],
      [1, 3],
      [3, 4],
      [1, 4],
      [2, 7],
      [7, 4],
      [4, 5],
      [5, 6],
      [6, 7],
    ],
    mainNodeIndex: 2,
    accentNodeIndices: [2, 5],
  },
  // Algedi, Dabih, psi, omega, zeta, Deneb Algedi, Nashira, iota, theta
  capricorn: {
    nodes: [
      {
        x: 1.0,
        y: 0.0,
        magnitude: 3.6,
        spectralClass: 'G',
      },
      {
        x: 0.966,
        y: 0.107,
        magnitude: 3.05,
        spectralClass: 'K',
      },
      {
        x: 0.685,
        y: 0.608,
        magnitude: 4.1,
        spectralClass: 'F',
      },
      {
        x: 0.621,
        y: 0.686,
        magnitude: 4.1,
        spectralClass: 'M',
      },
      {
        x: 0.229,
        y: 0.471,
        magnitude: 3.75,
        spectralClass: 'G',
      },
      {
        x: 0.0,
        y: 0.171,
        magnitude: 2.85,
        spectralClass: 'A',
      },
      {
        x: 0.078,
        y: 0.197,
        magnitude: 3.7,
        spectralClass: 'A',
      },
      {
        x: 0.278,
        y: 0.205,
        magnitude: 4.3,
        spectralClass: 'G',
      },
      {
        x: 0.462,
        y: 0.224,
        magnitude: 4.1,
        spectralClass: 'A',
      },
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
      [5, 6],
      [6, 7],
      [7, 8],
      [8, 1],
    ],
    mainNodeIndex: 5,
    accentNodeIndices: [5, 0],
  },
  // Albali, Sadalsuud, Sadalmelik, Sadachbia, zeta, eta, pi, theta, lambda, tau, Skat, phi, psi1
  aquarius: {
    nodes: [
      {
        x: 1.0,
        y: 0.319,
        magnitude: 3.8,
        spectralClass: 'A',
      },
      {
        x: 0.704,
        y: 0.212,
        magnitude: 2.9,
        spectralClass: 'G',
      },
      {
        x: 0.473,
        y: 0.069,
        magnitude: 2.95,
        spectralClass: 'G',
      },
      {
        x: 0.395,
        y: 0.121,
        magnitude: 3.85,
        spectralClass: 'A',
      },
      {
        x: 0.317,
        y: 0.061,
        magnitude: 3.65,
        spectralClass: 'F',
      },
      {
        x: 0.247,
        y: 0.065,
        magnitude: 4.0,
        spectralClass: 'B',
      },
      {
        x: 0.356,
        y: 0.0,
        magnitude: 4.8,
        spectralClass: 'B',
      },
      {
        x: 0.398,
        y: 0.272,
        magnitude: 4.2,
        spectralClass: 'G',
      },
      {
        x: 0.157,
        y: 0.267,
        magnitude: 3.7,
        spectralClass: 'M',
      },
      {
        x: 0.177,
        y: 0.43,
        magnitude: 4.0,
        spectralClass: 'M',
      },
      {
        x: 0.143,
        y: 0.491,
        magnitude: 3.3,
        spectralClass: 'A',
      },
      {
        x: 0.011,
        y: 0.225,
        magnitude: 4.2,
        spectralClass: 'M',
      },
      {
        x: 0.0,
        y: 0.308,
        magnitude: 4.2,
        spectralClass: 'K',
      },
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 5],
      [4, 6],
      [2, 7],
      [7, 8],
      [8, 9],
      [9, 10],
      [8, 11],
      [11, 12],
    ],
    mainNodeIndex: 1,
    accentNodeIndices: [1, 2],
  },
  // gamma, kappa, lambda, iota, theta, omega, delta, eps, nu, Alrescha, omicron, eta, phi, upsilon, tau
  pisces: {
    nodes: [
      {
        x: 1.0,
        y: 0.676,
        magnitude: 3.7,
        spectralClass: 'G',
      },
      {
        x: 0.941,
        y: 0.726,
        magnitude: 4.9,
        spectralClass: 'A',
      },
      {
        x: 0.849,
        y: 0.713,
        magnitude: 4.5,
        spectralClass: 'A',
      },
      {
        x: 0.862,
        y: 0.616,
        magnitude: 4.1,
        spectralClass: 'F',
      },
      {
        x: 0.934,
        y: 0.597,
        magnitude: 4.3,
        spectralClass: 'K',
      },
      {
        x: 0.744,
        y: 0.585,
        magnitude: 4.0,
        spectralClass: 'F',
      },
      {
        x: 0.445,
        y: 0.567,
        magnitude: 4.4,
        spectralClass: 'K',
      },
      {
        x: 0.358,
        y: 0.559,
        magnitude: 4.3,
        spectralClass: 'K',
      },
      {
        x: 0.125,
        y: 0.62,
        magnitude: 4.4,
        spectralClass: 'K',
      },
      {
        x: 0.0,
        y: 0.689,
        magnitude: 3.8,
        spectralClass: 'A',
      },
      {
        x: 0.101,
        y: 0.527,
        magnitude: 4.25,
        spectralClass: 'G',
      },
      {
        x: 0.185,
        y: 0.371,
        magnitude: 3.6,
        spectralClass: 'G',
      },
      {
        x: 0.293,
        y: 0.139,
        magnitude: 4.65,
        spectralClass: 'K',
      },
      {
        x: 0.258,
        y: 0.071,
        magnitude: 4.75,
        spectralClass: 'A',
      },
      {
        x: 0.306,
        y: 0.0,
        magnitude: 4.5,
        spectralClass: 'K',
      },
    ],
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [4, 0],
      [3, 5],
      [5, 6],
      [6, 7],
      [7, 8],
      [8, 9],
      [9, 10],
      [10, 11],
      [11, 12],
      [12, 13],
      [13, 14],
      [14, 12],
    ],
    mainNodeIndex: 9,
    accentNodeIndices: [9, 11],
  },
};

export type FigurePoint = readonly [x: number, y: number];

/** 긴 변이 span 이 되도록 키워 (centerX, centerY) 가운데에 놓은 node 좌표. */
export function fitZodiacFigure(
  figure: ZodiacFigure,
  centerX: number,
  centerY: number,
  span: number,
): FigurePoint[] {
  const xs = figure.nodes.map(({ x }) => x);
  const ys = figure.nodes.map(({ y }) => y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const scale = span / Math.max(maxX - minX, maxY - minY);
  return figure.nodes.map(({ x, y }) => [
    centerX + (x - (minX + maxX) / 2) * scale,
    centerY + (y - (minY + maxY) / 2) * scale,
  ]);
}
