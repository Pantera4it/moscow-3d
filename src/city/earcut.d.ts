declare module 'earcut' {
  /** Триангуляция полигона (с дырами) — earcut 3.x. */
  export default function earcut(data: ArrayLike<number>, holeIndices?: ArrayLike<number>, dim?: number): number[];
}
