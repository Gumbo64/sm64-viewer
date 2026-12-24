import { installStateConverter } from './stateFileConverter.js';

// Vite dev injects FileUpload's CSS into document when evaluating the
// package entry point. Only import the UI-free module in this worker.
const modules = import.meta.glob([
  '../../../../sm64-binds/javascript/src/scripts/sm64/Sm64Headless.js',
  '../../node_modules/sm64-binds-frontend/src/scripts/sm64/Sm64Headless.js',
], { eager: true });
const api = Object.values(modules).find(m => m.mupenToPortable || m.loadMupenState);
installStateConverter(api?.mupenToPortable ?? api?.loadMupenState);
