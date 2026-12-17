import { buildImportPreview, type ImportPreviewInput } from './importPreview';

self.onmessage = (event: MessageEvent<ImportPreviewInput>) => {
  self.postMessage(buildImportPreview(event.data));
};
