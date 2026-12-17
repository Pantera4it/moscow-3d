/**
 * D6: DOM-слой подписей карты поверх Three/Cesium.
 *
 * Принимает готовые элементы подписей (улицы, дома, парки, учреждения, входы,
 * трамвайные остановки и динамические трамваи), каждый кадр проецирует их в экран
 * и раскладывает с приоритетами и защитой от наложений. Подписи кликабельны
 * (открывают существующую карточку объекта через переданный обработчик).
 */

export type MapLabelKind = 'street' | 'house' | 'park' | 'poi' | 'entrance' | 'tramStop' | 'tram';

export interface MapLabelItem {
  key: string;
  kind: MapLabelKind;
  text: string;
  /** Якорная ENU-точка (x — восток, y — вверх, z — юг). */
  x: number;
  y: number;
  z: number;
  /** Направление улицы в плоскости XZ (для поворота подписи вдоль дороги). */
  dirX?: number;
  dirZ?: number;
  icon?: string;
  color?: string;
  /** Чем больше, тем важнее подпись. */
  priority: number;
  /** Показывать, пока высота камеры не выше этого порога (м). */
  maxHeight: number;
  /** Максимальная дистанция от центра обзора (м); по умолчанию зависит от высоты камеры. */
  maxDistM?: number;
  onClick?: () => void;
}

export interface LabelUpdateFrame {
  cameraHeight: number;
  centerX: number;
  centerZ: number;
  project: (x: number, y: number, z: number) => { x: number; y: number; onScreen: boolean } | null;
  dynamic?: MapLabelItem[];
  selectedKey?: string | null;
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const MAX_LABELS = 76;
const LAYOUT_INTERVAL_MS = 70;

function overlap(a: Rect, b: Rect): boolean {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

export class LabelOverlay {
  readonly container: HTMLDivElement;
  private items: MapLabelItem[] = [];
  private readonly els = new Map<string, HTMLButtonElement>();
  private lastLayout = 0;
  private visibleCount = 0;
  private visibleByKind: Record<string, number> = {};
  private sourceByKind: Record<string, number> = {};
  private dbg = {
    candidates: 0,
    candByKind: {} as Record<string, number>,
    onScreenByKind: {} as Record<string, number>,
    collidedByKind: {} as Record<string, number>,
    offscreenByKind: {} as Record<string, number>,
    samples: [] as { kind: string; x: number; y: number; w: number; h: number; reason: string }[],
  };
  private readonly forbidden: Rect[] = [];

  constructor(parent: HTMLElement) {
    const el = document.createElement('div');
    el.className = 'label-layer';
    el.setAttribute('aria-hidden', 'false');
    parent.appendChild(el);
    this.container = el;
  }

  setItems(items: MapLabelItem[]): void {
    this.items = items;
    this.lastLayout = 0;
    const byKind: Record<string, number> = {};
    for (const it of items) byKind[it.kind] = (byKind[it.kind] ?? 0) + 1;
    this.sourceByKind = byKind;
  }

  getVisibleStats(): {
    total: number;
    byKind: Record<string, number>;
    sourceTotal: number;
    sourceByKind: Record<string, number>;
    debug: {
      candidates: number;
      candByKind: Record<string, number>;
      onScreenByKind: Record<string, number>;
      collidedByKind: Record<string, number>;
      offscreenByKind: Record<string, number>;
      samples: { kind: string; x: number; y: number; w: number; h: number; reason: string }[];
    };
  } {
    return {
      total: this.visibleCount,
      byKind: { ...this.visibleByKind },
      sourceTotal: this.items.length,
      sourceByKind: { ...this.sourceByKind },
      debug: {
        ...this.dbg,
        candByKind: { ...this.dbg.candByKind },
        onScreenByKind: { ...this.dbg.onScreenByKind },
        collidedByKind: { ...this.dbg.collidedByKind },
        offscreenByKind: { ...this.dbg.offscreenByKind },
        samples: this.dbg.samples.map((s) => ({ ...s })),
      },
    };
  }

  clear(): void {
    this.items = [];
    for (const el of this.els.values()) el.remove();
    this.els.clear();
    this.visibleCount = 0;
    this.visibleByKind = {};
    this.lastLayout = 0;
  }

  setVisible(visible: boolean): void {
    this.container.style.display = visible ? '' : 'none';
  }

  dispose(): void {
    this.clear();
    this.container.remove();
  }

  private collectForbidden(): Rect[] {
    this.forbidden.length = 0;
    const selectors = ['.topbar', '.sidebar', '#info-card', '#districts-panel', '.district-banner', '#modebar', '#flight-hud', '#tour-hud'];
    for (const sel of selectors) {
      const el = document.querySelector<HTMLElement>(sel);
      if (!el || el.hidden) continue;
      const cs = window.getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width < 4 || r.height < 4) continue;
      this.forbidden.push({ x0: r.left - 4, y0: r.top - 4, x1: r.right + 4, y1: r.bottom + 4 });
    }
    return this.forbidden;
  }

  private getEl(key: string): HTMLButtonElement {
    let el = this.els.get(key);
    if (!el) {
      el = document.createElement('button');
      el.type = 'button';
      el.dataset.labelKey = key;
      const icon = document.createElement('span');
      icon.className = 'ml-icon';
      const text = document.createElement('span');
      text.className = 'ml-text';
      el.appendChild(icon);
      el.appendChild(text);
      this.container.appendChild(el);
      this.els.set(key, el);
    }
    return el;
  }

  private styleEl(el: HTMLButtonElement, it: MapLabelItem, p: { x: number; y: number }, angleDeg: number | null): void {
    el.className = `map-label kind-${it.kind}`;
    if (it.color) el.style.setProperty('--label-color', it.color);
    else el.style.removeProperty('--label-color');
    const iconEl = el.firstElementChild as HTMLElement;
    const textEl = el.lastElementChild as HTMLElement;
    if (it.icon) {
      if (iconEl.dataset.sig !== it.icon) {
        iconEl.innerHTML = it.icon;
        iconEl.dataset.sig = it.icon;
      }
      iconEl.style.display = '';
      iconEl.style.color = it.color ?? '';
    } else {
      iconEl.style.display = 'none';
    }
    if (textEl.textContent !== it.text) textEl.textContent = it.text;
    let transform: string;
    if (it.kind === 'street') {
      transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%) rotate(${(angleDeg ?? 0).toFixed(1)}deg)`;
    } else if (it.kind === 'park' || it.kind === 'poi' || it.kind === 'tram') {
      transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -100%)`;
    } else {
      transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px) translate(-50%, -50%)`;
    }
    el.style.transform = transform;
    el.style.display = '';
  }

  update(frame: LabelUpdateFrame): void {
    const now = performance.now();
    const dynamic = frame.dynamic ?? [];
    if (now - this.lastLayout < LAYOUT_INTERVAL_MS) return;
    this.lastLayout = now;

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const camH = frame.cameraHeight;
    const cx = frame.centerX;
    const cz = frame.centerZ;
    const maxDistBase = 850 + camH * 1.15;

    // Отбор кандидатов по высоте и дистанции
    const cands: { it: MapLabelItem; d2: number }[] = [];
    const consider = (it: MapLabelItem) => {
      if (camH > it.maxHeight) return;
      const dx = it.x - cx;
      const dz = it.z - cz;
      const d2 = dx * dx + dz * dz;
      const lim = it.maxDistM ?? maxDistBase;
      if (d2 > lim * lim) return;
      cands.push({ it, d2 });
    };
    for (const it of this.items) consider(it);
    for (const it of dynamic) consider(it);
    cands.sort((a, b) => b.it.priority - a.it.priority || a.d2 - b.d2);
    const dbg = {
      candidates: cands.length,
      candByKind: {} as Record<string, number>,
      onScreenByKind: {} as Record<string, number>,
      collidedByKind: {} as Record<string, number>,
      offscreenByKind: {} as Record<string, number>,
      samples: [] as { kind: string; x: number; y: number; w: number; h: number; reason: string }[],
    };
    for (const c of cands) dbg.candByKind[c.it.kind] = (dbg.candByKind[c.it.kind] ?? 0) + 1;

    const forbidden = this.collectForbidden();
    const placed: Rect[] = [];
    const used = new Set<string>();
    const shownEls = new Set<HTMLButtonElement>();
    this.visibleCount = 0;
    const byKind: Record<string, number> = {};
    const KIND_CAP: Record<string, number> = { poi: 26, street: 24, park: 10, house: 26, entrance: 18, tramStop: 8, tram: 14 };
    const shownStreetNames = new Set<string>();

    for (const c of cands) {
      if (this.visibleCount >= MAX_LABELS) break;
      const it = c.it;
      if (used.has(it.key)) continue;
      if ((byKind[it.kind] ?? 0) >= (KIND_CAP[it.kind] ?? 20)) continue;
      if (it.kind === 'street') {
        const norm = it.text.trim().toLowerCase();
        if (shownStreetNames.has(norm)) continue;
      }
      const p = frame.project(it.x, it.y, it.z);
      if (!p || !p.onScreen) {
        dbg.offscreenByKind[it.kind] = (dbg.offscreenByKind[it.kind] ?? 0) + 1;
        continue;
      }
      if (p.x < -90 || p.x > vw + 90 || p.y < -30 || p.y > vh + 30) {
        dbg.offscreenByKind[it.kind] = (dbg.offscreenByKind[it.kind] ?? 0) + 1;
        continue;
      }

      const hasIcon = !!it.icon;
      const w = Math.min(250, it.text.length * (it.kind === 'street' ? 6.4 : 6.7) + (hasIcon ? 18 : 0) + 15);
      const h = it.kind === 'street' ? 18 : it.kind === 'tram' ? 19 : it.kind === 'house' || it.kind === 'entrance' ? 17 : 21;
      let rect: Rect;
      if (it.kind === 'park' || it.kind === 'poi' || it.kind === 'tram') {
        rect = { x0: p.x - w / 2, x1: p.x + w / 2, y0: p.y - h - 3, y1: p.y - 1 };
      } else {
        rect = { x0: p.x - w / 2, x1: p.x + w / 2, y0: p.y - h / 2, y1: p.y + h / 2 };
      }
      let clash = false;
      let clashReason = '';
      for (const r of placed) {
        if (overlap(rect, r)) {
          clash = true;
          clashReason = 'placed';
          break;
        }
      }
      if (!clash) {
        for (const f of forbidden) {
          if (overlap(rect, f)) {
            clash = true;
            clashReason = `forbidden:${Math.round(f.x0)},${Math.round(f.y0)}-${Math.round(f.x1)},${Math.round(f.y1)}`;
            break;
          }
        }
      }
      if (clash) {
        dbg.collidedByKind[it.kind] = (dbg.collidedByKind[it.kind] ?? 0) + 1;
        if (dbg.samples.length < 8) dbg.samples.push({ kind: it.kind, x: Math.round(p.x), y: Math.round(p.y), w: Math.round(w), h: Math.round(h), reason: clashReason });
        continue;
      }
      dbg.onScreenByKind[it.kind] = (dbg.onScreenByKind[it.kind] ?? 0) + 1;

      placed.push(rect);
      used.add(it.key);
      if (it.kind === 'street') shownStreetNames.add(it.text.trim().toLowerCase());
      this.visibleCount++;
      byKind[it.kind] = (byKind[it.kind] ?? 0) + 1;

      let angle: number | null = null;
      if (it.kind === 'street' && it.dirX !== undefined && it.dirZ !== undefined) {
        const p2 = frame.project(it.x + it.dirX * 18, it.y, it.z + it.dirZ * 18);
        if (p2 && p2.onScreen) {
          let a = (Math.atan2(p2.y - p.y, p2.x - p.x) * 180) / Math.PI;
          if (a > 90) a -= 180;
          else if (a < -90) a += 180;
          angle = a;
        }
      }

      const el = this.getEl(it.key);
      this.styleEl(el, it, p, angle);
      el.classList.toggle('selected', frame.selectedKey === it.key);
      el.onclick = (ev) => {
        ev.stopPropagation();
        it.onClick?.();
      };
      shownEls.add(el);
    }

    for (const el of this.els.values()) {
      if (!shownEls.has(el)) el.style.display = 'none';
    }
    this.visibleByKind = byKind;
    this.dbg = dbg;
  }
}
