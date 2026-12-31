// Filter group "kunst": drawn looks, light looks and funny shapes. The art is in kunst/.
import { paint } from './kunst/paint.js';
import { light } from './kunst/light.js';
import { warp } from './kunst/warp.js';

export const filters = [...paint, ...light, ...warp];
