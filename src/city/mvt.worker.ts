/**
 * Web Worker декодирования MVT-тайлов OpenFreeMap.
 * Получает ArrayBuffer тайла (transferable), возвращает TilePayload с готовыми
 * буферами геометрии (transferables). Главный поток не блокируется.
 */
import { collectPayloadTransferables, decodeMvtTile } from './decodeTile';
import type { WorkerDecodeRequest, WorkerDecodeResponse } from './types';

interface WorkerScope {
  onmessage: ((event: MessageEvent<WorkerDecodeRequest>) => void) | null;
  postMessage(message: WorkerDecodeResponse, transfer?: Transferable[]): void;
}

const scope = self as unknown as WorkerScope;

scope.onmessage = (event: MessageEvent<WorkerDecodeRequest>) => {
  const msg = event.data;
  if (!msg || msg.type !== 'decode') return;
  try {
    const payload = decodeMvtTile(msg.buffer, msg.z, msg.x, msg.y, {
      anchor: msg.anchor,
      buildings: msg.includeBuildings,
      lod1: msg.includeLod1,
      trees: msg.includeTrees,
    });
    const transfer: ArrayBuffer[] = [];
    collectPayloadTransferables(payload, transfer);
    scope.postMessage({ type: 'decoded', jobId: msg.jobId, key: msg.key, payload }, transfer as unknown as Transferable[]);
  } catch (error) {
    scope.postMessage({
      type: 'decoded',
      jobId: msg.jobId,
      key: msg.key,
      payload: null,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
