/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Опциональный токен Cesium ion. Без него используются OSM-подложка и эллипсоидный terrain. */
  readonly VITE_CESIUM_ION_TOKEN?: string;
}
