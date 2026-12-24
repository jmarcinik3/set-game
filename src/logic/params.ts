// The reader's limits and fitted values, from a commented JSON file. Every step gets them as a parameter, so another game
// can use the same steps with its own file.
import cards from './cards.jsonc?raw';

// Same keys as cards.jsonc, where each one is explained.
export interface Params {
  card: {
    width: number; height: number; plane: [number, number];
  };
  find: {
    workSize: number; blur: number; edgeQuantile: number; weakEdge: number; snaps: number[]; snapTurn: number;
    snapHalf: number; resnap: number; sideEnds: number; sidesMean: number; third: number; thirdRange: [number, number];
    thirdPrior: number; thirdBetween: number; thirdLoose: number; sureScore: number; ringInset: number;
    ringAt: number[]; ringDrop: number; frameStep: number; frameOut: [number, number]; frameSides: number;
    seedRatio: [number, number]; sizeTolerance: number; cornerScale: number; areaRatio: [number, number];
    ratioTolerance: number; overlap: number; flatScale: number; flatSize: [number, number]; minRows: number;
    touch: number; sameCard: number; agree: number; sizeCards: number; paperDrop: number; inkRing: number;
    inkShare: number; symbolSnaps: number[]; symbolEdges: number; symbolKeep: number;
  };
  outline: {
    workSize: number; window: number; maskStep: number; edgeMin: number; edgeQuantile: number; erode: number;
    minPx: number; minShare: number; sidePart: [number, number]; sideNear: number; sideFit: number; cornerMove: number;
    fill: number; ratio: [number, number]; white: number; whiteFull: number; sizeSpread: number; minScore: number;
    overlap: number; tapScore: number; tapNear: number; tapBright: number; tapCards: number; tapRatio: number;
  };
  symbols: {
    length: number; ratio: number; perCard: number; tiles: number; paperQuantile: number; ink: number; minShare: number;
    ratioRange: [number, number]; minSymbols: number; diamondFill: number; pairArea: number; pairFill: number;
    pairApart: number; spread: { turn: number; length: number; width: number; ratio: number; pair: number };
    limits: number[]; rowWidth: number; rowShift: number; rowApart: [number, number]; rowTurn: number;
  };
  read: {
    lightBorder: number; paperCut: number; whiteBand: [number, number]; margin: [number, number]; glareCell: number;
    glareQuantile: number; inkStep: number; inkReach: number; inkBorder: number; minBlob: number; minSpan: number;
    minSymbol: number; maxCount: number; symbolRatio: number; ratioCost: number; minGap: number; gapCost: number;
    startGap: number; tip: number; insideHalf: [number, number]; paperHalf: number; paperOut: number;
    inkDarkest: number;
  };
  count: {
    minBlob: number; blobOverlap: number; sides: number; ends: number; heights: [number, number]; pitch: number;
  };
  shape: {
    grid: [number, number]; room: number; outline: number; blur: number; inside: number;
  };
  shading: {
    open: number; solid: number; minInk: number;
  };
  colour: {
    darkest: number; minLight: number; base: number; scores: number[][];
  };
  confidence: {
    sure: number; fair: number; weights: { number: number[]; shape: number[]; shading: number[]; colour: number[] };
    maxMargin: { number: number; shape: number; shading: number; colour: number };
    tie: { number: number; shape: number; shading: number; colour: number }; maxCost: number; maxLevelMargin: number;
    minTint: number; minChance: number; tones: number[][]; prior: number; tintShift: number; maxLevel: number;
  };
}

// JSON with whole-line // comments
export const parseParams = (text: string): Params => JSON.parse(text.replace(/^\s*\/\/.*$/gm, '')) as Params;
export const CARDS = parseParams(cards);
