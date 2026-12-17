import { Group } from 'three';
import type { OverlayLayer } from '../ThreeOverlay';

/**
 * Слой Three.js для агентов «живого города» D3 (транспорт, пешеходы, светофоры, поезда).
 * Группы систем добавляются в root из App; системы самостоятельно освобождают свои ресурсы.
 */
export class LivingLayer implements OverlayLayer {
  readonly root = new Group();

  constructor() {
    this.root.name = 'living-layer';
  }

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  dispose(): void {
    this.root.clear();
  }
}
