import * as bindings from 'sm64-binds-frontend';
import { installStateConverter } from './stateFileConverter.js';

installStateConverter(bindings.mupenToPortable ?? bindings.loadMupenState);
