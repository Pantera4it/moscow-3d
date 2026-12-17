/** Настройки «живого города» D3. */
export interface LivingSettings {
  carsEnabled: boolean;
  transitEnabled: boolean;
  pedestriansEnabled: boolean;
  trafficLightsEnabled: boolean;
  trainsEnabled: boolean;
  tramsEnabled: boolean;
  metroTrainsEnabled: boolean;
  /** Подземный режим просмотра метро (поверхность скрывается). */
  metroUnderground: boolean;
  /** Плотность транспорта 0..100. */
  trafficDensity: number;
  /** Плотность пешеходов 0..100. */
  pedestrianDensity: number;
  simulationPaused: boolean;
}

export const DEFAULT_LIVING_SETTINGS: LivingSettings = {
  carsEnabled: true,
  transitEnabled: true,
  pedestriansEnabled: true,
  trafficLightsEnabled: true,
  trainsEnabled: true,
  tramsEnabled: true,
  metroTrainsEnabled: true,
  metroUnderground: false,
  trafficDensity: 60,
  pedestrianDensity: 60,
  simulationPaused: false,
};
